"""Real money for crypto: the only two transactions Osprey's key ever signs, built and checked here before signing.

1. approve(AllowanceHolder, exact amount) on a real coin's token (USDC, WETH or cbBTC).
2. AllowanceHolder.exec(operator, token, amount, target, data) from a 0x quote, where data is the Settler's
   execute(AllowedSlippage{recipient, buyToken, minAmountOut}, actions, zid).

Every quote transaction is decoded in full and checked against what Osprey asked for: `to` is AllowanceHolder, value
0, exec's token and amount are the sell token and amount, operator and target are the same Settler and that Settler is
the 0x registry's current or previous one (ownerOf(2) or prev(2); never hardcoded, never approved), and the coins go
to the owner's own wallet, in the buy token, with a minimum the Coinbase price allows. AllowanceHolder.transferFrom,
executeWithPermit, any other call, and anything that doesn't decode to exactly the same bytes are refused (fail
closed).

The contract addresses and signatures were read first-hand on 2026-12-16 from 0x-settler's README and source
(src/allowanceholder/IAllowanceHolder.sol, src/interfaces/ISettlerTakerSubmitted.sol, ISettlerBase.sol). Every
selector and event topic is computed here with keccak from those signatures; test_real_quotes checks them.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from eth_abi import decode, encode
from eth_hash.auto import keccak as _keccak

ALLOWANCE_HOLDER = "0x0000000000001fF3684f28c67538d4D072C22734"  # 0x's AllowanceHolder on Cancun chains, Base too
SETTLER_REGISTRY = "0x00000000000004533Fe15556B1E086BB1A72cEae"  # 0x's Settler deployer and registry
TAKER_SUBMITTED = 2  # the registry's featureId for the Settler that AllowanceHolder quotes use
ZERO_ADDRESS = "0x" + "00" * 20
UNLIMITED = 2**256 - 1

# The signatures, exactly as in 0x-settler's src/ (IAllowanceHolder, ISettlerTakerSubmitted, ISettlerBase) and ERC-20.
EXEC = "exec(address,address,uint256,address,bytes)"  # the only AllowanceHolder call Osprey signs
AH_TRANSFER_FROM = "transferFrom(address,address,address,uint256)"  # AllowanceHolder's: never signed
EXECUTE = "execute((address,address,uint256),bytes[],bytes32)"  # Settler, taker submitted
EXECUTE_WITH_PERMIT = "executeWithPermit((address,address,uint256),bytes[],bytes32,bytes)"  # refused
APPROVE = "approve(address,uint256)"
TRANSFER = "transfer(address,uint256)"  # never signed: Osprey never moves coins out of the wallet
TRANSFER_FROM = "transferFrom(address,address,uint256)"  # never signed
BALANCE_OF = "balanceOf(address)"
ALLOWANCE = "allowance(address,address)"
DECIMALS = "decimals()"
SYMBOL = "symbol()"
OWNER_OF = "ownerOf(uint256)"  # the registry: the current Settler of a featureId (reverts when paused)
PREV = "prev(uint128)"  # the registry: the Settler before it, still served by 0x for a while
TRANSFER_EVENT = "Transfer(address,address,uint256)"
APPROVAL_EVENT = "Approval(address,address,uint256)"


class Refused(Exception):
    """A quote or transaction Osprey won't sign: a code and a plain sentence (never a key, a URL or raw data)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


# --- keccak, selectors, encoding ---

def keccak(data: bytes) -> bytes:
    return bytes(_keccak(data))


def selector(signature: str) -> bytes:
    return keccak(signature.encode())[:4]


def topic(event: str) -> str:
    return "0x" + keccak(event.encode()).hex()


def arg_types(signature: str) -> list[str]:
    """The argument types of a signature, e.g. "f((address,uint256),bytes[])" -> ["(address,uint256)", "bytes[]"]."""
    inner = signature[signature.index("(") + 1:-1]
    out, depth, start = [], 0, 0
    for i, ch in enumerate(inner):
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        elif ch == "," and depth == 0:
            out.append(inner[start:i])
            start = i + 1
    if inner:
        out.append(inner[start:])
    return out


def encode_call(signature: str, *args: Any) -> bytes:
    return selector(signature) + encode(arg_types(signature), list(args))


def decode_call(signature: str, data: bytes) -> tuple[Any, ...]:
    """The arguments of a call to `signature`. Refused unless the selector matches and the arguments re-encode to
    exactly the same bytes (no hidden trailing data, no odd offsets)."""
    if data[:4] != selector(signature):
        raise Refused("wrong_call", "The transaction isn't the call Osprey expected.")
    types = arg_types(signature)
    try:
        values = decode(types, data[4:])
        same = encode(types, list(values)) == data[4:]
    except Exception:  # eth-abi raises several kinds; any of them means it can't be read
        raise Refused("undecodable", "Osprey can't read the transaction, so it won't sign it.") from None
    if not same:
        raise Refused("undecodable", "Osprey can't read the transaction, so it won't sign it.")
    return tuple(values)


def address(word: str | bytes) -> str:
    """A 20-byte address in lower case, from "0x..." text or a 32-byte word; refused when it isn't one."""
    if isinstance(word, bytes):
        if len(word) != 32 or any(word[:12]):
            raise Refused("undecodable", "Osprey can't read an address.")
        return "0x" + word[12:].hex()
    text = word.lower()
    if len(text) != 42 or not text.startswith("0x") or any(c not in "0123456789abcdef" for c in text[2:]):
        raise Refused("undecodable", "Osprey can't read an address.")
    return text


def same(a: str, b: str) -> bool:
    return address(a) == address(b)


def checksum(addr: str) -> str:
    """EIP-55 mixed case (used to check the pinned addresses were copied right)."""
    low = address(addr)[2:]
    h = keccak(low.encode()).hex()
    return "0x" + "".join(c.upper() if c.isalpha() and int(h[i], 16) >= 8 else c for i, c in enumerate(low))


def from_hex(text: object) -> bytes:
    if not isinstance(text, str) or not text.startswith("0x") or len(text) % 2:
        raise Refused("undecodable", "Osprey can't read the transaction, so it won't sign it.")
    try:
        return bytes.fromhex(text[2:])
    except ValueError:
        raise Refused("undecodable", "Osprey can't read the transaction, so it won't sign it.") from None


# --- the two transactions ---

@dataclass(frozen=True)
class Tx:
    """A transaction for Osprey's key: always on Base mainnet (chain 8453), always with value 0."""

    to: str
    data: bytes
    value: int = 0

    @property
    def data_hex(self) -> str:
        return "0x" + self.data.hex()


def approve_tx(token: str, amount: int) -> Tx:
    """approve(AllowanceHolder, amount) on `token`: exactly what the next swap sells, never unlimited."""
    if not 0 < amount < 2**128:
        raise Refused("bad_amount", "The amount to approve isn't a plain amount.")
    return Tx(address(token), encode_call(APPROVE, address(ALLOWANCE_HOLDER), amount))


def check_approve(tx: Tx, *, token: str, amount: int) -> None:
    """Refused unless `tx` is approve(AllowanceHolder, exactly `amount`) on `token`, with value 0."""
    if tx.value != 0:
        raise Refused("value_not_zero", "The transaction would send ETH.")
    if not same(tx.to, token):
        raise Refused("wrong_target", "The approval isn't on the coin being sold.")
    spender, approved = decode_call(APPROVE, tx.data)
    if not same(spender, ALLOWANCE_HOLDER):
        raise Refused("foreign_spender", "The approval is for a contract other than 0x's AllowanceHolder.")
    if approved != amount:
        raise Refused("unlimited_approve" if approved > amount else "wrong_amount",
                      "The approval isn't exactly the amount being sold.")


@dataclass(frozen=True)
class SwapCall:
    """What a checked AllowanceHolder.exec does."""

    settler: str
    sell_token: str
    sell_amount: int
    recipient: str
    buy_token: str
    min_out: int  # the least the wallet gets, enforced on chain by the Settler
    actions: int


def check_swap(tx: Tx, *, sell_token: str, sell_amount: int, buy_token: str, wallet: str,
               settlers: Iterable[str]) -> SwapCall:
    """Refused unless `tx` is AllowanceHolder.exec(settler, sell token, sell amount, settler, Settler.execute(
    {recipient: the wallet, buyToken: the buy token, minAmountOut > 0}, actions, zid)) with value 0, where settler is
    one of `settlers` (the registry's ownerOf(2) and prev(2))."""
    known = {address(s) for s in settlers} - {ZERO_ADDRESS}
    if not known:
        raise Refused("no_settler", "0x's registry gave no Settler, so nothing is signed.")
    if tx.value != 0:
        raise Refused("value_not_zero", "The transaction would send ETH.")
    if not same(tx.to, ALLOWANCE_HOLDER):
        raise Refused("wrong_target", "The transaction isn't to 0x's AllowanceHolder.")
    if tx.data[:4] != selector(EXEC):
        raise Refused("wrong_call", "The transaction isn't AllowanceHolder.exec.")
    operator, token, amount, target, inner = decode_call(EXEC, tx.data)
    if not same(operator, target) or address(target) not in known:
        raise Refused("not_settler", "The swap isn't run by 0x's current Settler.")
    if not same(token, sell_token):
        raise Refused("wrong_sell_token", "The swap would take a coin other than the one being sold.")
    if amount != sell_amount:
        raise Refused("wrong_amount", "The swap would take a different amount than asked.")
    if inner[:4] == selector(EXECUTE_WITH_PERMIT):
        raise Refused("with_permit", "The swap asks for a signed permit, which Osprey never gives.")
    (recipient, buy, min_out), actions, _zid = decode_call(EXECUTE, inner)
    if not same(recipient, wallet):
        raise Refused("wrong_recipient", "The swap would send the coins somewhere other than your wallet.")
    if not same(buy, buy_token):
        raise Refused("wrong_buy_token", "The swap would buy a different coin.")
    if min_out <= 0:
        raise Refused("min_out_low", "The swap has no minimum, so the price isn't protected.")
    if not actions:
        raise Refused("undecodable", "The swap has no steps.")
    return SwapCall(address(target), address(token), amount, address(recipient), address(buy), min_out, len(actions))


# --- prices against Coinbase ---

def usd_value(amount: int, decimals: int, price: Decimal) -> Decimal:
    return Decimal(amount) / (Decimal(10) ** decimals) * price


def gap_pct(sell_amount: int, sell_decimals: int, sell_usd: Decimal, buy_amount: int, buy_decimals: int,
            buy_usd: Decimal) -> Decimal:
    """How much less the coins bought are worth than the coins sold, at Coinbase's prices, in percent (negative:
    more)."""
    paid = usd_value(sell_amount, sell_decimals, sell_usd)
    if paid <= 0 or buy_usd <= 0:
        raise Refused("no_price", "There's no Coinbase price to check the swap against.")
    return (paid - usd_value(buy_amount, buy_decimals, buy_usd)) / paid * 100


@dataclass(frozen=True)
class PriceCheck:
    gap_pct: Decimal  # the expected price against Coinbase
    worst_pct: Decimal  # the least the wallet can get, against Coinbase


FAVOURABLE_GAP_PCT = Decimal(5)  # a sell may get up to this much more than Coinbase says (a fast fall: Base lags)


def check_price(*, sell_amount: int, sell_decimals: int, sell_usd: Decimal, buy_amount: int, min_out: int,
                buy_decimals: int, buy_usd: Decimal, max_gap_pct: float, slippage_bps: int,
                favourable_pct: Decimal | None = None) -> PriceCheck:
    """Refused when the expected price is more than `max_gap_pct` worse than Coinbase's, or better by more than
    `favourable_pct` (default: `max_gap_pct` too; more only for sells, where a better price can't hurt and Coinbase
    moves first in a fall), or when the least the wallet can get is worse than the gap plus the slippage."""
    gap = gap_pct(sell_amount, sell_decimals, sell_usd, buy_amount, buy_decimals, buy_usd)
    worst = gap_pct(sell_amount, sell_decimals, sell_usd, min_out, buy_decimals, buy_usd)
    better = Decimal(str(max_gap_pct)) if favourable_pct is None else max(favourable_pct, Decimal(str(max_gap_pct)))
    if gap > Decimal(str(max_gap_pct)) or -gap > better:
        raise Refused("price_gap", f"0x's price is {abs(gap):.2f}% from Coinbase's, more than "
                                   f"{max_gap_pct if gap > 0 else better}%.")
    if min_out > buy_amount:
        raise Refused("bad_quote", "0x's minimum is above its own price.")
    if worst > Decimal(str(max_gap_pct)) + Decimal(slippage_bps) / 100:
        raise Refused("min_out_low", "The swap's minimum is below what Osprey allows.")
    return PriceCheck(gap, worst)
