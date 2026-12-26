"""Real money for crypto: Osprey's Privy policy, the lock on what Osprey's key can do with a person's wallet. Privy
applies it to every request the key (PRIVY_AUTH_KEY_ID) makes, and denies anything it doesn't allow. So even someone who
broke into the server and took the key couldn't send a customer's coins anywhere else.

It allows three things, on Base mainnet only:
- "Buy with USDC": signing an order at CoW Protocol (cow.py) that sells USDC, at most REAL_MONEY_CRYPTO_MAX_TRADE_USD
  + 10%, for one of the coins traded;
- "Sell for USDC": signing one that sells a coin for USDC: any amount (a stop-loss sells everything), and any coin on
  Osprey's list, so nobody is left holding one that is no longer traded;
- "Approve CoW's relayer": approve(CoW's relayer) on USDC or a coin on the list, with no ETH. The relayer moves coins
  only for orders the wallet signed.
Both kinds of order must pay the wallet itself ({{wallet.address}}, which Privy fills in), in the token itself, with no
fee field and exactly Osprey's appData (so no hooks and no partner fee). Everything else is denied: transfers, other
contracts, permits, messages, export, other chains and methods.

It holds the coins and one cap, not prices, so it is made again only when those change. How much is traded a day and
held in coins is Osprey's own check (trading/risk.py): Privy can't add up signed orders.

The policy's owner is PRIVY_POLICY_OWNER_ID, a key quorum whose private key never touches the box. Changing it means
a new policy (deploy/devbox/privy-policy.sh), then crypto off and on. problems() checks, at every turn-on and hourly,
that the policy on the signer is exactly this one.

  python -m osprey_api.realcrypto.policy plan     what it would allow; nothing is made
  python -m osprey_api.realcrypto.policy show     the same as the JSON it would send
  python -m osprey_api.realcrypto.policy create   makes it in Privy with the app secret only; prints PRIVY_POLICY_ID

Every condition used here was tried with Privy on the box on 2026-12-26: it signed the right order and refused eight
wrong ones. check.py tries two of those again.
"""

import hashlib
import json
import re
import sys
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import ROUND_DOWN, Decimal
from typing import Any

from ..config import from_env, get_settings, set_settings
from . import calldata as cd
from . import cow, gate
from .coins import CHAIN_ID, by_coin, sellable, tradable
from .privy import PolicyInfo, Privy, PrivyError, canonical_json, without_key

NAME = "Osprey real crypto"
VERSION = "1.0"
CASH_MARGIN = Decimal("1.1")
_NAME = re.compile(r"^Osprey real crypto \d{4}-\d{2}-\d{2}$")

APPROVE_ABI: list[dict[str, Any]] = [{
    "type": "function", "name": "approve", "stateMutability": "nonpayable",
    "inputs": [{"name": "spender", "type": "address"}, {"name": "amount", "type": "uint256"}],
    "outputs": [{"name": "", "type": "bool"}]}]


def buy_limit() -> int:
    """The most USDC one order may sell, in base units."""
    cap = Decimal(str(get_settings().real_money_crypto_max_trade_usd)) * CASH_MARGIN * 10**cow.cash().decimals
    return int(cap.to_integral_value(rounding=ROUND_DOWN))


def name(day: date) -> str:
    """The policy's name: what it is and when it was made."""
    return f"{NAME} {day.isoformat()}"


# --- the JSON Privy gets ---

def _order(rule: str, *conditions: dict[str, Any]) -> dict[str, Any]:
    """An ALLOW rule for signing one kind of order at CoW, paid to the wallet itself."""
    domain = [{"field_source": "ethereum_typed_data_domain", "field": f, "operator": "eq", "value": v}
              for f, v in (("chainId", str(CHAIN_ID)), ("verifyingContract", cd.SETTLEMENT))]
    return {"name": rule, "method": "eth_signTypedData_v4", "action": "ALLOW", "conditions": [
        *domain, *conditions, _field("receiver", "eq", "{{wallet.address}}"), _field("feeAmount", "eq", "0"),
        _field("appData", "eq", cow.APP_HASH), _field("buyTokenBalance", "eq", "erc20")]}


def _field(field: str, operator: str, value: str | list[str]) -> dict[str, Any]:
    return {"field_source": "ethereum_typed_data_message", "field": field, "operator": operator, "value": value,
            "typed_data": {"types": cow.TYPES, "primary_type": cow.PRIMARY}}


def _tx(field: str, operator: str, value: str | list[str]) -> dict[str, Any]:
    return {"field_source": "ethereum_transaction", "field": field, "operator": operator, "value": value}


def rules() -> list[dict[str, Any]]:
    """The three rules, for the coins and the cap now. Addresses are spelled as Osprey signs them (EIP-55)."""
    cash = cd.checksum(cow.cash().address)
    traded, listed = ([cd.checksum(c.address) for c in map(by_coin, coins) if c is not None]
                      for coins in (tradable(), sellable()))
    return [
        _order("Buy with USDC", _field("sellToken", "eq", cash), _field("buyToken", "in", traded),
               _field("sellAmount", "lte", str(buy_limit()))),
        _order("Sell for USDC", _field("sellToken", "in", listed), _field("buyToken", "eq", cash)),
        {"name": "Approve CoW's relayer", "method": "eth_sendTransaction", "action": "ALLOW", "conditions": [
            _tx("chain_id", "eq", str(CHAIN_ID)), _tx("value", "lte", "0"), _tx("to", "in", [cash, *listed]),
            {"field_source": "ethereum_calldata", "field": "approve.spender", "operator": "eq", "value": cd.RELAYER,
             "abi": APPROVE_ABI}]}]


def policy_body(policy_name: str, owner_id: str) -> dict[str, Any]:
    return {"version": VERSION, "name": policy_name, "chain_type": "ethereum", "rules": rules(), "owner_id": owner_id}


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


def _typed(data: Any) -> Any:
    """What a typed-data condition reads: the struct's fields, in order."""
    types = data.get("types") if isinstance(data, dict) else None
    if not isinstance(types, dict):
        return None
    return [str(data.get("primary_type")), {str(k): [[str(f.get("name")), str(f.get("type"))] for f in v
                                                     if isinstance(f, dict)]
                                            for k, v in types.items() if isinstance(v, list)}]


def _norm(policy_rules: Sequence[Mapping[str, Any]]) -> list[Any]:
    """Rules in a form that ignores what Privy may add or reorder (rule IDs, the order of rules and conditions,
    address case, extra ABI fields) and keeps everything that decides what is allowed."""
    out = []
    for r in policy_rules:
        conds = r.get("conditions")
        conds = conds if isinstance(conds, list) else [None]
        norm = [{"field_source": str(c.get("field_source")), "field": str(c.get("field")).lower(),
                 "operator": str(c.get("operator")), "value": _value(c.get("value")), "abi": _abi(c.get("abi")),
                 "typed_data": _typed(c.get("typed_data"))}
                if isinstance(c, dict) else {"unreadable": True} for c in conds]
        out.append({"name": str(r.get("name")), "method": str(r.get("method")), "action": str(r.get("action")),
                    "conditions": sorted(norm, key=lambda c: canonical_json(c))})
    return sorted(out, key=lambda r: canonical_json(r))


def rules_hash(info: PolicyInfo) -> str:
    """The policy's owner and rules, hashed (kept at turn-on; the hourly health check compares it)."""
    return hashlib.sha256(canonical_json({"owner_id": info.owner_id, "rules": _norm(info.rules)})).hexdigest()


def problems(info: PolicyInfo) -> list[gate.Reason]:
    """Why this policy isn't the one Osprey's key may use (empty when it is): its owner must be PRIVY_POLICY_OWNER_ID
    (never none, the app or Osprey's own key), and its rules exactly what rules() makes for the coins and cap now."""
    s = get_settings()
    out = []
    if info.owner_id is None or info.owner_id in (s.privy_app_id, s.privy_auth_key_id):
        out.append(gate.Reason("policy_owner", "Osprey's Privy policy could be changed from the server. Make a new "
                                               "one owned by the osprey-policy-owner key (privy-policy.sh)."))
    elif info.owner_id != s.privy_policy_owner_id:
        out.append(gate.Reason("policy_owner", "Osprey's Privy policy isn't owned by PRIVY_POLICY_OWNER_ID."))
    remake = "Make a new one with privy-policy.sh, then turn crypto off and on."
    if not _NAME.match(info.name) or info.chain_type not in ("", "ethereum"):
        return [*out, gate.Reason("policy_rules", f"PRIVY_POLICY_ID isn't a policy Osprey made. {remake}")]
    if _norm(info.rules) != _norm(rules()):
        out.append(gate.Reason("policy_rules", f"Osprey's Privy policy doesn't match the coins and the cap now. "
                                               f"{remake}"))
    return out


# --- making it (the CLI; app secret only) ---

def create(privy: Privy, owner_id: str, day: date) -> str:
    """Makes the policy, owned by `owner_id`. Returns its ID."""
    return privy.create_policy(policy_body(name(day), owner_id))


def plan_lines() -> list[str]:
    cash = cow.cash()
    return [f"Buy {', '.join(tradable())}, with at most {Decimal(buy_limit()) / 10**cash.decimals:f} USDC an order",
            f"Sell any of the {len(sellable())} coins on Osprey's list, only for USDC",
            "Every order pays only the wallet it came from",
            f"Approve only CoW Protocol's relayer ({cd.RELAYER})"]


def setup_problems() -> list[str]:
    """What stops the policy from being made, as plain sentences (names only, never values)."""
    s = get_settings()
    need = {"PRIVY_APP_ID": s.privy_app_id, "PRIVY_APP_SECRET": s.privy_app_secret,
            "PRIVY_AUTH_KEY_ID": s.privy_auth_key_id, "PRIVY_POLICY_OWNER_ID": s.privy_policy_owner_id}
    out = [f"{n} isn't set in /opt/osprey/.env." for n, v in need.items() if not v]
    out += [r.message for r in gate.config_reasons() if r.code in ("bad_caps", "bad_policy_owner", "no_coins")]
    return out


def main(argv: list[str] | None = None, privy: Privy | None = None, say: Callable[[str], None] = print) -> int:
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
    if cmd == "show":
        say(json.dumps({"policy": policy_body(name(datetime.now(UTC).date()), s.privy_policy_owner_id)}, indent=2))
        return 0
    for line in plan_lines():
        say(line)
    if cmd == "plan":
        return 0
    try:
        policy_id = create(privy or without_key(s), s.privy_policy_owner_id, datetime.now(UTC).date())
    except PrivyError as e:
        say(f"Stopped: {e.message} Nothing is used until PRIVY_POLICY_ID is set.")
        return 1
    say(f"PRIVY_POLICY_ID={policy_id}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
