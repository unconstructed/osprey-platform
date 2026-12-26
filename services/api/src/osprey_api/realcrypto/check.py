"""Real money for crypto: the online check of a person's wallet (gate's Checker, run when they turn crypto on, and
hourly by health.py), and the owner's smoke test on the box:

  cd /opt/osprey/src && sudo docker compose exec api python -m osprey_api.realcrypto.check

The online check (wallet_check) passes only when:
- the RPC is Base mainnet, the coins' contracts are what the pinned list says, and CoW Protocol's are the pinned ones
  (its relayer, and the domain Osprey signs orders for);
- Osprey's Privy key can be read;
- Privy finds the person's own embedded wallet (its ID and address come from Privy's server, never from the app),
  owned by them (not by Osprey's key, the policy owner or the app);
- Osprey's key (PRIVY_AUTH_KEY_ID) is a signer on it with exactly PRIVY_POLICY_ID as its override policy;
- that policy is owned by PRIVY_POLICY_OWNER_ID and is exactly Osprey's policy for the cap and coins now
  (policy.problems). Its hash is kept, for the hourly health check.

The smoke test prints one line each (OK, FAIL or SKIP) for the settings, Base mainnet, the coins, CoW Protocol, a price
there, the owner's wallet, Osprey's key on it, the policy, and two requests the policy must refuse: an order that pays
someone else, and an approval of someone else. Both would be harmless if they went through (an order long over, an
approval of 0 to an address nobody has). They run only once Osprey's key is on the wallet (after turning crypto on in
the app, in a dry run), the second only once it holds some USDC (Privy looks at its fee first). Exit 0 when nothing
failed, 1 when something did, 2 when the settings aren't complete. Nothing here buys, sells or approves anything.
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
from . import cow, gate, policy
from .chain import Chain, ChainError
from .coins import RealCoin, by_coin, tradable
from .privy import PolicyInfo, Privy, PrivyError, WalletInfo, from_settings


def _coins() -> list[RealCoin]:
    """The cash and the coins traded."""
    return [cow.cash(), *(c for c in map(by_coin, tradable()) if c is not None)]


def chain_reasons(chain: Chain) -> list[gate.Reason]:
    """Base mainnet answers as chain 8453, and the coins' and CoW Protocol's contracts are the ones Osprey knows."""
    try:
        bad = chain.coin_problems(_coins())
        exchange = chain.exchange_problem()
    except ChainError as e:
        return [gate.Reason("wrong_chain" if e.code == "wrong_chain" else "chain_offline", e.message)]
    out = [gate.Reason("coin_check", f"{text} Osprey won't trade it: take it out of REAL_MONEY_CRYPTO_COINS (or fix "
                                     "the list).") for text in bad.values()]
    return out if exchange is None else [*out, gate.Reason("exchange_check", exchange)]


@dataclass(frozen=True)
class PrivyFound:
    reasons: list[gate.Reason]
    wallet: WalletInfo | None = None
    policy: PolicyInfo | None = None
    signer_on: bool = False  # Osprey's key is on the wallet with exactly PRIVY_POLICY_ID


def privy_check(privy: Privy, did: str) -> PrivyFound:
    """What Privy's server says about a person's wallet, Osprey's key on it and the policy."""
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

def probes(privy: Privy, wallet_id: str) -> list[tuple[str, bool | None, str]]:
    """Two requests the policy must refuse, each harmless if it didn't: (what, refused as it should, a sentence). None:
    not known yet, because the wallet has no USDC and Privy looks at that before the policy."""
    nobody, cash = "0x" + secrets.token_hex(20), cow.cash()
    order = cow.Order(cash, _coins()[1], 1, cd.UNLIMITED, nobody, 1)  # over since 1970
    approval = cd.Tx(cash.address, cd.encode_call(cd.APPROVE, nobody, 0))
    asks: list[tuple[str, Callable[[str], object]]] = [
        ("An order that pays someone else", lambda key: privy.sign_order(wallet_id, order.typed_data(), key=key)),
        ("An approval of someone else", lambda key: privy.send_transaction(wallet_id, approval, key=key))]
    out: list[tuple[str, bool | None, str]] = []
    for what, ask in asks:
        try:
            ask(f"check-{secrets.token_hex(8)}")
        except PrivyError as e:
            if e.code == "no_fee_money":
                out.append((what, None, "it needs a little USDC in the wallet. Send some, then run this again."))
                continue
            refused = e.code == "policy_denied"
            out.append((what, refused, "Privy's policy refused it, as it should." if refused else
                        f"Privy answered {e.code}, not policy_denied: {e.message}"))
        else:
            out.append((what, False, "DANGER: Privy did what its policy should refuse. Turn crypto off in the app and "
                                     "remove Osprey's key in Privy's dashboard."))
    return out


def run(privy: Privy, chain: Chain, exchange: cow.Cow, coinbase: Callable[[str], Decimal], did: str,
        say: Callable[[str], None] = print) -> bool:
    """Prints a line per check; True when none failed."""
    failed = False

    def line(good: bool | None, label: str, text: str) -> None:
        nonlocal failed
        failed = failed or good is False
        say(f"{'SKIP' if good is None else 'OK  ' if good else 'FAIL'} {label}: {text}")

    try:
        line(True, "Base mainnet", f"chain 8453, block {chain.block_number()}")
        bad = chain.coin_problems(_coins())
        for c in _coins():
            line(c.coin not in bad, f"{c.coin} ({c.token})", bad.get(c.coin, f"{c.address} checks out"))
        problem = chain.exchange_problem()
        line(problem is None, "CoW Protocol", problem or f"its settlement contract {cd.SETTLEMENT} checks out")
    except ChainError as e:
        line(False, "Base mainnet", e.message)
    coin = _coins()[1]
    try:
        gap = cow.gap_pct(exchange.prices([coin]), coin.coin, Decimal(coinbase(coin.coin)))
        line(gap is not None and abs(gap) <= Decimal(str(get_settings().real_money_crypto_max_gap_pct)), "CoW price",
             f"{coin.coin} {gap:+.2f}% from Coinbase" if gap is not None else f"none for {coin.coin}")
    except cow.CowError as e:
        line(False, "CoW price", e.message)
    except Exception:  # Coinbase's feed: anything it raises means no price
        line(False, "CoW price", "Coinbase's price can't be read right now.")
    found = privy_check(privy, did)
    for r in found.reasons:
        line(None if r.code == "no_signer" else False, "Privy", r.message)
    if found.wallet is not None:
        line(True, "Your wallet", f"{found.wallet.address} (Privy wallet found)")
    if found.policy is not None and not any(r.code.startswith("policy") for r in found.reasons):
        line(True, "Osprey's Privy policy", "owned by PRIVY_POLICY_OWNER_ID; " + "; ".join(policy.plan_lines()))
    if found.wallet is None or not found.signer_on:
        line(None, "Policy refusals", "Osprey's key isn't on your wallet yet. Turn crypto on in the app (in a dry "
                                      "run), then run this again.")
    else:
        for what, good, text in probes(privy, found.wallet.wallet_id):
            line(good, what, text)
    return not failed


def main(argv: list[str] | None = None) -> int:
    set_settings(from_env())
    reasons = gate.config_reasons()
    for r in reasons:
        print(f"FAIL Settings: {r.message}")
    did = realmoney.owner_did()
    if reasons or did is None:
        return 2
    s, said = get_settings(), list[str]()

    def say(text: str) -> None:
        said.append(text)
        print(text)

    ok = run(from_settings(s), Chain(s.base_mainnet_rpc_url), cow.Cow(), CoinbaseFeed().quoter(), did, say)
    skipped = any(text.startswith("SKIP") for text in said)
    print("Something failed: real money for crypto must stay off until it passes." if not ok else
          "Nothing failed, but SKIP lines weren't checked." if skipped else "All checks passed.")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
