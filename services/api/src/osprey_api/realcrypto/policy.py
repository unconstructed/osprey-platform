"""Real money for crypto: Osprey's Privy policy, the backstop behind Osprey's own caps. Privy applies it to every
request Osprey's key (PRIVY_AUTH_KEY_ID) makes on the owner's wallet, and denies anything it doesn't allow.

It allows only eth_sendTransaction on Base mainnet (chain_id 8453) with value 0, and only:
- approve(AllowanceHolder, amount) on a listed token (USDC and the real coins' WETH and cbBTC), the amount at most the
  per-approve limit, and while the token's approvals in the last 24 hours are at most its day limit;
- AllowanceHolder.exec(operator, token, amount, target, data) with a listed token and the amount at most the same
  limit. An ABI with exec alone means no other AllowanceHolder call (transferFrom above all) decodes, so none matches.
Everything else is denied: transfer, transferFrom, permit, other contracts, ETH, typed data, messages, export, other
chains and methods.

Limits (base units), from the caps and Coinbase's price of each coin when the policy is made (the reference price):
- USDC: REAL_MONEY_CRYPTO_MAX_TRADE_USD + 10% an approve ($110), REAL_MONEY_CRYPTO_MAX_DAY_USD + 10% a day ($1,100);
- each coin: 4x the trade cap an approve, so a $100 sell still fits after a 75% fall, and 4x the total cap a day.
Osprey's own caps sit inside these. Addresses are listed in both spellings (EIP-55 and lower case), so Privy's
comparison matches either way without allowing anything else.

The policy's owner is PRIVY_POLICY_OWNER_ID, a key quorum whose private key never touches the box, and so are its
24-hour sums (aggregations). Changing it means a new policy (deploy/devbox/privy-policy.sh), then crypto off and on.
Its name carries the reference prices ("Osprey real crypto 2026-12-16 BTC=50000.00 ETH=2000.00"), so problems() can
rebuild it and check, at every turn-on, that the policy on the signer is exactly this one for today's caps and coins.

  python -m osprey_api.realcrypto.policy plan     the limits it would set (Coinbase's prices now); nothing is made
  python -m osprey_api.realcrypto.policy show     the same as the JSON it would send
  python -m osprey_api.realcrypto.policy create   makes it in Privy with the app secret only; prints PRIVY_POLICY_ID

Unverified (fail closed; the owner's check and first $5 swap prove them): the calldata field names ('approve.amount'),
aggregations' method ('eth_signTransaction' is all Privy's types list) and whether they count eth_sendTransaction,
whether a sum includes the request being checked, and the POST /v1/aggregations path.
"""

import hashlib
import json
import re
import sys
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import ROUND_DOWN, Decimal
from typing import Any

from ..config import from_env, get_settings, set_settings
from ..prices import CoinbaseFeed
from . import calldata as cd
from . import gate
from .coins import CASH, CHAIN_ID, by_coin, tradable
from .privy import PolicyInfo, Privy, PrivyError, canonical_json, without_key

NAME = "Osprey real crypto"
VERSION = "1.0"
METHOD = "eth_sendTransaction"
AGGREGATION_METHOD = "eth_signTransaction"  # the only Ethereum method Privy's AggregationMethod type lists
DAY_SECONDS = 86_400
CASH_MARGIN = Decimal("1.1")
COIN_MARGIN = Decimal(4)
_NAME = re.compile(r"^Osprey real crypto (\d{4}-\d{2}-\d{2})((?: [A-Z]{2,10}=\d+\.\d{2})+)$")

APPROVE_ABI: list[dict[str, Any]] = [{
    "type": "function", "name": "approve", "stateMutability": "nonpayable",
    "inputs": [{"name": "spender", "type": "address"}, {"name": "amount", "type": "uint256"}],
    "outputs": [{"name": "", "type": "bool"}]}]
EXEC_ABI: list[dict[str, Any]] = [{  # 0x-settler's IAllowanceHolder.exec, its only function listed
    "type": "function", "name": "exec", "stateMutability": "payable",
    "inputs": [{"name": "operator", "type": "address"}, {"name": "token", "type": "address"},
               {"name": "amount", "type": "uint256"}, {"name": "target", "type": "address"},
               {"name": "data", "type": "bytes"}],
    "outputs": [{"name": "result", "type": "bytes"}]}]


@dataclass(frozen=True)
class Limit:
    """The policy's limits on one token, in its base units."""

    coin: str
    token: str
    address: str
    decimals: int
    per_approve: int
    per_day: int


def spellings(addr: str) -> list[str]:
    """An address as EIP-55 and in lower case."""
    return [cd.checksum(addr), cd.address(addr)]


def _units(usd_or_qty: Decimal, decimals: int) -> int:
    return int((usd_or_qty * 10**decimals).to_integral_value(rounding=ROUND_DOWN))


def limits(prices: Mapping[str, Decimal]) -> list[Limit]:
    """USDC's limits, then each traded coin's at its reference price (prices[coin], dollars)."""
    s = get_settings()
    trade, total, day = (Decimal(str(v)) for v in (s.real_money_crypto_max_trade_usd,
                                                    s.real_money_crypto_max_total_usd, s.real_money_crypto_max_day_usd))
    cash = by_coin(CASH)
    assert cash is not None
    out = [Limit(CASH, cash.token, cash.address, cash.decimals, _units(trade * CASH_MARGIN, cash.decimals),
                 _units(day * CASH_MARGIN, cash.decimals))]
    for name in tradable():
        coin, price = by_coin(name), Decimal(prices[name])
        assert coin is not None
        if price <= 0:
            raise ValueError(f"no price for {name}")
        out.append(Limit(name, coin.token, coin.address, coin.decimals,
                         _units(COIN_MARGIN * trade / price, coin.decimals),
                         _units(COIN_MARGIN * total / price, coin.decimals)))
    return out


def reference(prices: Mapping[str, Decimal]) -> dict[str, Decimal]:
    """The reference prices: each traded coin's, to the cent (as its name keeps them)."""
    return {c: Decimal(prices[c]).quantize(Decimal("0.01"), ROUND_DOWN) for c in tradable()}


def name(prices: Mapping[str, Decimal], day: date) -> str:
    """The policy's name: what it is, when it was made and its reference prices (traded coins only)."""
    return f"{NAME} {day.isoformat()} " + " ".join(f"{c}={p}" for c, p in reference(prices).items())


def prices_in(policy_name: str) -> dict[str, Decimal] | None:
    """The reference prices a policy's name carries, or None when it isn't a name Osprey makes."""
    m = _NAME.match(policy_name)
    if not m:
        return None
    pairs = [p.split("=") for p in m.group(2).split()]
    return {coin: Decimal(price) for coin, price in pairs}


FALLEN = Decimal("0.5")


def fallen(prices_now: Mapping[str, Decimal], reference: Mapping[str, Decimal]) -> list[str]:
    """The coins whose price now is under half the policy's reference price: its coin limits (in coins, at that
    price) may no longer fit a sell of the caps' size. Health warns; a new policy fixes it."""
    return sorted(c for c, ref in reference.items() if (p := prices_now.get(c)) is not None and p < ref * FALLEN)


# --- the JSON Privy gets ---

def _tx(field: str, operator: str, value: str | list[str]) -> dict[str, Any]:
    return {"field_source": "ethereum_transaction", "field": field, "operator": operator, "value": value}


def _call(abi: list[dict[str, Any]], field: str, operator: str, value: str | list[str]) -> dict[str, Any]:
    return {"field_source": "ethereum_calldata", "field": field, "operator": operator, "value": value, "abi": abi}


def _base() -> list[dict[str, Any]]:
    return [_tx("chain_id", "eq", str(CHAIN_ID)), _tx("value", "lte", "0")]


def aggregation(limit: Limit, owner_id: str) -> dict[str, Any]:
    """The 24-hour sum of a token's approve amounts (AggregationInput), owned like the policy."""
    return {"name": f"Osprey {limit.token} approvals in 24 hours", "method": AGGREGATION_METHOD,
            "metric": {"field_source": "ethereum_calldata", "field": "approve.amount", "function": "sum",
                       "abi": APPROVE_ABI},
            "window": {"type": "rolling", "seconds": DAY_SECONDS},
            "conditions": [*_base(), _tx("to", "in", spellings(limit.address))],
            "owner_id": owner_id}


def rules(lims: Sequence[Limit], aggregation_ids: Mapping[str, str]) -> list[dict[str, Any]]:
    """Two ALLOW rules a token: its approve to AllowanceHolder, and AllowanceHolder.exec selling it.
    `aggregation_ids`: the token's address (lower case) -> its 24-hour sum's ID."""
    out = []
    holder = spellings(cd.ALLOWANCE_HOLDER)
    for lim in lims:
        out.append({"name": f"Approve {lim.token} for 0x AllowanceHolder", "method": METHOD, "action": "ALLOW",
                    "conditions": [*_base(), _tx("to", "in", spellings(lim.address)),
                                   _call(APPROVE_ABI, "approve.spender", "in", holder),
                                   _call(APPROVE_ABI, "approve.amount", "lte", str(lim.per_approve)),
                                   {"field_source": "reference",
                                    "field": f"aggregation.{aggregation_ids[cd.address(lim.address)]}",
                                    "operator": "lte", "value": str(lim.per_day)}]})
        out.append({"name": f"Swap {lim.token} through 0x AllowanceHolder", "method": METHOD, "action": "ALLOW",
                    "conditions": [*_base(), _tx("to", "in", holder),
                                   _call(EXEC_ABI, "exec.token", "in", spellings(lim.address)),
                                   _call(EXEC_ABI, "exec.amount", "lte", str(lim.per_approve))]})
    return out


def policy_body(policy_name: str, policy_rules: list[dict[str, Any]], owner_id: str) -> dict[str, Any]:
    return {"version": VERSION, "name": policy_name, "chain_type": "ethereum", "rules": policy_rules,
            "owner_id": owner_id}


# --- checking the policy Privy has ---

def _value(v: Any) -> Any:
    if isinstance(v, list):
        return sorted({str(x).lower() for x in v})
    return str(v).lower()


def _abi(abi: Any) -> Any:
    if not isinstance(abi, list):
        return None
    return [{"type": str(f.get("type")), "name": str(f.get("name")),
             "inputs": [[str(i.get("name")), str(i.get("type"))] for i in f.get("inputs") or [] if isinstance(i, dict)]}
            for f in abi if isinstance(f, dict)]


def _norm(policy_rules: Sequence[Mapping[str, Any]]) -> list[Any]:
    """Rules in a form that ignores what Privy may add or reorder (rule IDs, the order of rules and conditions,
    address case, extra ABI fields) and keeps everything that decides what is allowed."""
    out = []
    for r in policy_rules:
        conds = r.get("conditions")
        conds = conds if isinstance(conds, list) else [None]
        norm = [{"field_source": str(c.get("field_source")), "field": str(c.get("field")).lower(),
                 "operator": str(c.get("operator")), "value": _value(c.get("value")), "abi": _abi(c.get("abi"))}
                if isinstance(c, dict) else {"unreadable": True} for c in conds]
        out.append({"name": str(r.get("name")), "method": str(r.get("method")), "action": str(r.get("action")),
                    "conditions": sorted(norm, key=lambda c: canonical_json(c))})
    return sorted(out, key=lambda r: canonical_json(r))


def rules_hash(info: PolicyInfo) -> str:
    """The policy's owner and rules, hashed (kept at turn-on; the hourly health check compares it)."""
    return hashlib.sha256(canonical_json({"owner_id": info.owner_id, "rules": _norm(info.rules)})).hexdigest()


def _aggregation_ids(policy_rules: Sequence[Mapping[str, Any]]) -> dict[str, str]:
    """Each token's 24-hour sum, from the approve rules: token address (lower case) -> aggregation ID."""
    out: dict[str, str] = {}
    for r in policy_rules:
        conds = [c for c in r.get("conditions") or [] if isinstance(c, dict)]
        to = next((c.get("value") for c in conds if c.get("field_source") == "ethereum_transaction"
                   and c.get("field") == "to"), None)
        ref = next((str(c.get("field")) for c in conds if c.get("field_source") == "reference"), "")
        if isinstance(to, list) and ref.startswith("aggregation."):
            for addr in to:
                out[str(addr).lower()] = ref.removeprefix("aggregation.")
    return out


def problems(info: PolicyInfo) -> list[gate.Reason]:
    """Why this policy isn't the one Osprey's key may use (empty when it is): its owner must be PRIVY_POLICY_OWNER_ID
    (never none, the app or Osprey's own key), and its rules exactly what rules() makes for the coins and caps now,
    at the reference prices in its name."""
    s = get_settings()
    out = []
    if info.owner_id is None or info.owner_id in (s.privy_app_id, s.privy_auth_key_id):
        out.append(gate.Reason("policy_owner", "Osprey's Privy policy could be changed from the server. Make a new "
                                               "one owned by the osprey-policy-owner key (privy-policy.sh)."))
    elif info.owner_id != s.privy_policy_owner_id:
        out.append(gate.Reason("policy_owner", "Osprey's Privy policy isn't owned by PRIVY_POLICY_OWNER_ID."))
    remake = "Make a new one with privy-policy.sh, then turn crypto off and on."
    prices = prices_in(info.name)
    if prices is None or info.chain_type not in ("", "ethereum"):
        return [*out, gate.Reason("policy_rules", f"PRIVY_POLICY_ID isn't a policy Osprey made. {remake}")]
    if sorted(prices) != sorted(tradable()):
        return [*out, gate.Reason("policy_rules", f"Osprey's Privy policy is for other coins. {remake}")]
    lims = limits(prices)
    ids = _aggregation_ids(info.rules)
    if any(cd.address(lim.address) not in ids for lim in lims) or _norm(info.rules) != _norm(rules(lims, ids)):
        out.append(gate.Reason("policy_rules", f"Osprey's Privy policy doesn't match the caps and coins now. {remake}"))
    return out


def limits_of(info: PolicyInfo) -> list[Limit]:
    """The limits of a policy problems() passed (a sell leg must fit its per-approve limit)."""
    prices = prices_in(info.name)
    if prices is None:
        raise ValueError("not a policy Osprey made")
    return limits(prices)


# --- making it (the CLI; app secret only) ---

def create(privy: Privy, prices: Mapping[str, Decimal], owner_id: str, day: date,
           say: Callable[[str], None] = print) -> str:
    """Makes each token's 24-hour sum, then the policy, owned by `owner_id`. Returns the policy's ID."""
    prices = reference(prices)
    lims = limits(prices)
    ids = {}
    for lim in lims:
        ids[cd.address(lim.address)] = privy.create_aggregation(aggregation(lim, owner_id))
        say(f"Made the 24-hour limit for {lim.token}.")
    return privy.create_policy(policy_body(name(prices, day), rules(lims, ids), owner_id))


def plan_lines(prices: Mapping[str, Decimal]) -> list[str]:
    out = []
    for lim in limits(prices):
        at = "" if lim.coin == CASH else f" (at ${Decimal(prices[lim.coin]):,.2f} a {lim.coin})"
        out.append(f"{lim.token}: at most {Decimal(lim.per_approve) / 10**lim.decimals:f} an approve and "
                   f"{Decimal(lim.per_day) / 10**lim.decimals:f} approved in 24 hours{at}")
    return out


def setup_problems() -> list[str]:
    """What stops the policy from being made, as plain sentences (names only, never values)."""
    s = get_settings()
    need = {"PRIVY_APP_ID": s.privy_app_id, "PRIVY_APP_SECRET": s.privy_app_secret,
            "PRIVY_AUTH_KEY_ID": s.privy_auth_key_id, "PRIVY_POLICY_OWNER_ID": s.privy_policy_owner_id}
    out = [f"{n} isn't set in /opt/osprey/.env." for n, v in need.items() if not v]
    out += [r.message for r in gate.config_reasons() if r.code in ("bad_caps", "bad_policy_owner", "no_coins")]
    return out


def main(argv: list[str] | None = None, privy: Privy | None = None,
         coinbase: Callable[[str], Decimal] | None = None, say: Callable[[str], None] = print) -> int:
    """0 done, 1 failed, 2 not set up or a wrong command."""
    cmd = (argv or [""])[0]
    if cmd not in ("plan", "show", "create"):
        say("Use: python -m osprey_api.realcrypto.policy plan | show | create")
        return 2
    if privy is None:  # from the box's .env (tests pass their own settings and fakes)
        set_settings(from_env())
    stops = setup_problems()
    for p in stops:
        say(f"Stopped: {p}")
    if stops:
        return 2
    s = get_settings()
    quote = coinbase or CoinbaseFeed().quoter()
    try:
        prices = reference({c: Decimal(quote(c)) for c in tradable()})
    except Exception:  # any failure of the price feed: nothing is made
        say("Stopped: Coinbase's prices can't be read right now. Try again in a minute.")
        return 1
    if cmd == "show":
        ids = {cd.address(lim.address): f"<{lim.token} 24-hour sum>" for lim in limits(prices)}
        body = policy_body(name(prices, datetime.now(UTC).date()), rules(limits(prices), ids),
                           s.privy_policy_owner_id)
        say(json.dumps(body, indent=2))
        return 0
    for line in plan_lines(prices):
        say(line)
    if cmd == "plan":
        return 0
    try:
        policy_id = create(privy or without_key(s), prices, s.privy_policy_owner_id, datetime.now(UTC).date(), say)
    except PrivyError as e:
        say(f"Stopped: {e.message} Nothing is used until PRIVY_POLICY_ID is set.")
        return 1
    say(f"PRIVY_POLICY_ID={policy_id}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
