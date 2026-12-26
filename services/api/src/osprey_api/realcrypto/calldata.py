"""Real money for crypto: the contracts Osprey uses on Base, and reading and building calls to them.

Osprey's key signs two things only: an order at CoW Protocol (cow.py; a signature, not a transaction), and, once for
each coin, approve(CoW's relayer) on the coin's token (approve_tx, the only transaction built here). The relayer takes
a coin only when CoW's settlement contract shows it an order the wallet signed.

The addresses are CoW Protocol's on every chain (its docs, read 2026-12-26) and Multicall3's; check.py asks the chain
that they are what this file says. Every selector and event topic is computed here with keccak from its signature.
"""

from dataclasses import dataclass
from typing import Any

from eth_abi import encode
from eth_hash.auto import keccak as _keccak

SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41"  # CoW's GPv2Settlement: fills orders, pays their owners
RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110"  # CoW's GPv2VaultRelayer: what each coin is approved to
MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11"  # Multicall3: many reads in one call, at one block
UNLIMITED = 2**256 - 1
ENOUGH = 2**90  # an allowance at least this counts as approved (some tokens keep "unlimited" as 2**96 - 1)

APPROVE = "approve(address,uint256)"
BALANCE_OF = "balanceOf(address)"
ALLOWANCE = "allowance(address,address)"
DECIMALS = "decimals()"
SYMBOL = "symbol()"
VAULT_RELAYER = "vaultRelayer()"  # the settlement contract's: must be RELAYER
DOMAIN_SEPARATOR = "domainSeparator()"  # the settlement contract's: must be the one cow.py signs with
FILLED = "filledAmount(bytes)"  # the settlement contract's: how much of an order (its UID) it has taken
BLOCK_NUMBER = "getBlockNumber()"  # Multicall3's
BLOCK_TIME = "getCurrentBlockTimestamp()"  # Multicall3's
AGGREGATE = "aggregate3((address,bool,bytes)[])"  # Multicall3's
TRANSFER_EVENT = "Transfer(address,address,uint256)"
APPROVAL_EVENT = "Approval(address,address,uint256)"
TRADE_EVENT = "Trade(address,address,address,uint256,uint256,uint256,bytes)"  # the settlement contract's, one an order


class Refused(Exception):
    """Something Osprey won't sign or can't read: a code and a plain sentence (never a key, a URL or raw data)."""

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


# --- the one transaction ---

@dataclass(frozen=True)
class Tx:
    """A transaction for Osprey's key: always on Base mainnet (chain 8453), always with value 0."""

    to: str
    data: bytes
    value: int = 0

    @property
    def data_hex(self) -> str:
        return "0x" + self.data.hex()


def approve_tx(token: str) -> Tx:
    """approve(CoW's relayer, everything) on `token`: once for each coin, so a sell never waits for one."""
    return Tx(address(token), encode_call(APPROVE, address(RELAYER), UNLIMITED))
