"""Real money for crypto: the online check of the owner's wallet (gate's Checker, run when the owner turns crypto on),
and the owner's smoke test on the box:

  cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.check

The online check (wallet_check) passes only when:
- the RPC is Base mainnet, the coins' contracts are what the pinned list says, and 0x's Settler registry answers;
- Osprey's Privy key can be read;
- Privy finds the owner's own embedded wallet (its ID and address come from Privy's server, never from the app), owned
  by the owner (not by Osprey's key, the policy owner or the app);
- Osprey's key (PRIVY_AUTH_KEY_ID) is a signer on it with exactly PRIVY_POLICY_ID as its override policy;
- that policy is owned by PRIVY_POLICY_OWNER_ID and is exactly Osprey's policy for the caps and coins now
  (policy.problems). Its hash is kept, for the hourly health check.

The smoke test prints one line each (OK, FAIL or SKIP) for the settings, Base mainnet, the coins, 0x's registry, a 0x
price, the wallet, Osprey's key on it, the policy, and a request the policy must refuse: a call with no data to a
random address, which Privy must answer with policy_denied and never with a transaction hash. That one runs only once
Osprey's key is on the wallet (after turning crypto on in the app, in a dry run). Exit 0 when nothing failed, 1 when
something did, 2 when the settings aren't complete. Nothing here buys, sells or approves anything.
"""

import secrets
import sys
from collections.abc import Callable
from dataclasses import dataclass
from decimal import Decimal

from .. import realmoney
from ..config import from_env, get_settings, set_settings
from ..prices import CoinbaseFeed
from . import calldata as cd
from . import gate, policy
from .chain import Chain, ChainError
from .coins import CASH, RealCoin, by_coin, tradable
from .privy import PolicyInfo, Privy, PrivyError, WalletInfo, from_settings
from .zeroex import ZeroEx, ZeroExError

PRICE_CHECK_USD = 10  # the 0x price asked for (nothing is signed)


def _coins() -> list[RealCoin]:
    out = [by_coin(c) for c in (CASH, *tradable())]
    return [c for c in out if c is not None]


def chain_reasons(chain: Chain) -> list[gate.Reason]:
    """Base mainnet answers as chain 8453, the coins check out and 0x's Settler registry answers."""
    try:
        chain.block_number()
        bad = chain.coin_problems(_coins())
        chain.settlers()
    except ChainError as e:
        return [gate.Reason("settler_paused" if e.code == "settler_paused" else
                            "wrong_chain" if e.code == "wrong_chain" else "chain_offline", e.message)]
    return [gate.Reason("coin_check", f"{text} Osprey won't trade it: take it out of "
                                     "REAL_MONEY_CRYPTO_COINS (or fix the list).") for text in bad.values()]


@dataclass(frozen=True)
class PrivyFound:
    reasons: list[gate.Reason]
    wallet: WalletInfo | None = None
    policy: PolicyInfo | None = None
    signer_on: bool = False  # Osprey's key is on the wallet with exactly PRIVY_POLICY_ID


def privy_check(privy: Privy, did: str) -> PrivyFound:
    """What Privy's server says about the owner's wallet, Osprey's key on it and the policy."""
    s = get_settings()
    reasons = []
    problem = privy.key_problem()
    if problem:
        reasons.append(gate.Reason("bad_key", problem))
    try:
        found = privy.embedded_wallet(did)
        if found is None:
            return PrivyFound([*reasons, gate.Reason("no_wallet", "Your Privy wallet wasn't found.")])
        if found.wallet_id is None:
            return PrivyFound([*reasons, gate.Reason(
                "no_wallet", "Privy doesn't let a server key use your wallet yet. In Privy's dashboard, check that "
                             "wallets run in TEE mode and signers are on.")])
        wallet = privy.wallet(found.wallet_id)
        if wallet.address != found.address:
            reasons.append(gate.Reason("no_wallet", "Privy gave two different addresses for your wallet."))
        if wallet.owner_id is None or wallet.owner_id in (s.privy_auth_key_id, s.privy_policy_owner_id,
                                                          s.privy_app_id):
            reasons.append(gate.Reason("wallet_owner", "Your wallet isn't owned by you alone in Privy, so Osprey "
                                                       "won't use it."))
        signer = wallet.signer(s.privy_auth_key_id)
        on = signer is not None and signer.policy_ids == (s.privy_policy_id,)
        if signer is None:
            reasons.append(gate.Reason("no_signer", "Osprey's key isn't on your wallet yet. Turning crypto on in "
                                                    "the app adds it."))
        elif not on:
            reasons.append(gate.Reason("wrong_policy", "Osprey's key is on your wallet without exactly Osprey's "
                                                       "policy. Turn crypto off in the app, then on again."))
        info = privy.policy(s.privy_policy_id)
        reasons += policy.problems(info)
        return PrivyFound(reasons, wallet, info, on)
    except PrivyError as e:
        code = "signer_offline" if e.code in ("unavailable", "timeout") else "privy_refused"
        return PrivyFound([*reasons, gate.Reason(code, e.message)])


def wallet_check(privy: Privy, chain: Chain, did: str) -> gate.WalletCheck:
    """gate's online check: why crypto can't be turned on (none when it can), the wallet and the policy's hash."""
    reasons = chain_reasons(chain)
    found = privy_check(privy, did)
    reasons += found.reasons
    w = found.wallet
    return gate.WalletCheck(tuple(reasons), w.wallet_id if w else None, w.address if w else None,
                            policy.rules_hash(found.policy) if found.policy else None)


def checker(privy: Privy, chain: Chain) -> gate.Checker:
    """The Checker main.create_app sets when the config is complete."""
    return lambda did: wallet_check(privy, chain, did)


# --- the smoke test ---

def probe(privy: Privy, wallet_id: str) -> tuple[bool, str]:
    """A request the policy must refuse: value 0, no data, to a random address. Never a hash."""
    to = "0x" + secrets.token_hex(20)
    try:
        sent = privy.send_transaction(wallet_id, cd.Tx(to, b""), key=f"check-{secrets.token_hex(8)}")
    except PrivyError as e:
        if e.code == "policy_denied":
            return True, "Privy's policy refused a call Osprey never makes, as it should."
        return False, f"Privy answered {e.code}, not policy_denied: {e.message}"
    return False, (f"DANGER: Privy sent a call its policy should refuse ({sent.tx_hash}). Turn crypto off in the app "
                   "and remove Osprey's key in Privy's dashboard.")


def run(privy: Privy, chain: Chain, zx: ZeroEx, coinbase: Callable[[str], Decimal], did: str,
        say: Callable[[str], None] = print) -> bool:
    """Prints a line per check; True when none failed."""
    failed = False

    def line(good: bool | None, label: str, text: str) -> None:
        nonlocal failed
        failed = failed or good is False
        say(f"{'SKIP' if good is None else 'OK  ' if good else 'FAIL'} {label}: {text}")

    try:
        block = chain.block_number()
        line(True, "Base mainnet", f"chain 8453, block {block}")
        bad = chain.coin_problems(_coins())
        for c in _coins():
            line(c.coin not in bad, f"{c.coin} ({c.token})", bad.get(c.coin, f"{c.address} checks out"))
        line(True, "0x Settler registry", f"{len(chain.settlers())} Settler(s) for quotes")
    except ChainError as e:
        line(False, "Base mainnet", e.message)
    cash, coin = by_coin(CASH), by_coin(tradable()[0])
    assert cash is not None and coin is not None
    try:
        p = zx.price(cash, coin, PRICE_CHECK_USD * 10**cash.decimals)
        gap = cd.gap_pct(PRICE_CHECK_USD * 10**cash.decimals, cash.decimals, Decimal(1), p.buy_amount,
                         coin.decimals, Decimal(coinbase(coin.coin)))
        good = abs(gap) <= Decimal(str(get_settings().real_money_crypto_max_gap_pct))
        line(good, "0x price", f"${PRICE_CHECK_USD} of {coin.coin}: {gap:.2f}% from Coinbase")
    except (ZeroExError, cd.Refused) as e:
        line(False, "0x price", e.message)
    except Exception:  # Coinbase's feed: anything it raises means no price
        line(False, "0x price", "Coinbase's price can't be read right now.")
    found = privy_check(privy, did)
    for r in found.reasons:
        line(None if r.code == "no_signer" else False, "Privy", r.message)
    if found.wallet is not None:
        line(True, "Your wallet", f"{found.wallet.address} (Privy wallet found)")
    if found.policy is not None and not any(r.code.startswith("policy") for r in found.reasons):
        line(True, "Osprey's Privy policy", "owned by PRIVY_POLICY_OWNER_ID; " +
             "; ".join(policy.plan_lines(policy.prices_in(found.policy) or {})))
        reference = policy.prices_in(found.policy) or {}
        try:
            low = policy.fallen({c: Decimal(coinbase(c)) for c in reference}, reference)
            line(not low, "Policy prices", f"{', '.join(low)} under half the policy's price: make a new policy" if low
                 else "every coin at least half the policy's price")
        except Exception:  # Coinbase's feed: anything it raises means no price
            line(None, "Policy prices", "Coinbase's price can't be read right now.")
    if found.wallet is None or not found.signer_on:
        line(None, "Policy refusal", "Osprey's key isn't on your wallet yet. Turn crypto on in the app (in a dry "
                                     "run), then run this again.")
    else:
        good, text = probe(privy, found.wallet.wallet_id)
        line(good, "Policy refusal", text)
    return not failed


def main(argv: list[str] | None = None) -> int:
    set_settings(from_env())
    reasons = gate.config_reasons()
    for r in reasons:
        print(f"FAIL Settings: {r.message}")
    did = realmoney.owner_did()
    if reasons or did is None:
        return 2
    s = get_settings()
    ok = run(from_settings(s), Chain(s.base_mainnet_rpc_url), ZeroEx(s.zerox_api_key), CoinbaseFeed().quoter(), did)
    print("All checks passed." if ok else "Something failed: real money for crypto must stay off until it passes.")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
