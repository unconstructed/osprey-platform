"""Real money for crypto: reading Base mainnet (chain 8453) over JSON-RPC (BASE_MAINNET_RPC_URL). Read only: nothing
here sends a transaction (Privy sends the signed ones).

- Every call first checks, once per client, that the RPC is Base mainnet (eth_chainId 8453); otherwise nothing is read.
- The wallet's token balances and allowances to CoW's relayer, all at one block (snapshot). Many reads go in one
  request, through Multicall3, so a wallet with 26 coins costs one request, not 53.
- An order at CoW (order: how much of it is filled, with the block and its time) and the transaction that filled it
  (fill: found by the settlement contract's own Trade log). The same for a coin's approval.
- Receipts give the tokens that moved to and from the wallet, and any other token that left it (an alert).
- The coins' decimals() and symbol() against the pinned list, and CoW's contracts against the pinned ones.

5 s to connect and 10 s to read. The URL holds the provider's key, so it is never logged or put in an error: every
failure is a ChainError with a code and a plain sentence, raised without its cause.
"""

import logging
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from typing import Any

import httpx
from eth_abi import decode

from . import calldata as cd
from . import cow
from .coins import CHAIN_ID, RealCoin

log = logging.getLogger(__name__)

TIMEOUT = httpx.Timeout(10.0, connect=5.0)
LOG_SPAN = 10  # blocks per eth_getLogs call (a free plan allows no more)
OFFLINE = "The Base network can't be reached right now."
TRANSFER = cd.topic(cd.TRANSFER_EVENT)
APPROVAL = cd.topic(cd.APPROVAL_EVENT)
TRADE = cd.topic(cd.TRADE_EVENT)
UNREADABLE = "The Base network sent an answer Osprey can't read."


class ChainError(Exception):
    """A read that failed: a code (chain_offline, chain_error, reverted, bad_answer, wrong_chain) and
    a plain sentence. Never the URL, a header or the provider's own words."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _int(value: Any) -> int:
    if not isinstance(value, str) or not value.startswith("0x"):
        raise ChainError("bad_answer", UNREADABLE)
    try:
        return int(value, 16)
    except ValueError:
        raise ChainError("bad_answer", UNREADABLE) from None


def _bytes(value: Any) -> bytes:
    try:
        return cd.from_hex(value)
    except cd.Refused:
        raise ChainError("bad_answer", UNREADABLE) from None


def _addr(value: Any) -> str:
    try:
        return cd.address(value if isinstance(value, str | bytes) else "")
    except cd.Refused:
        raise ChainError("bad_answer", UNREADABLE) from None


def _uint(answer: bytes | None) -> int:
    if answer is None or len(answer) != 32:
        raise ChainError("bad_answer", UNREADABLE)
    return int.from_bytes(answer, "big")


def _word(addr: str) -> str:
    """An address as a 32-byte log topic."""
    return "0x" + "00" * 12 + cd.address(addr)[2:]


# --- what the chain says ---

@dataclass(frozen=True)
class Snapshot:
    """The wallet at one block (and its time, unix seconds): each token's balance and its allowance to CoW's relayer
    (base units, keyed by the token's address in lower case)."""

    block: int
    time: int
    balances: dict[str, int]
    allowances: dict[str, int]


@dataclass(frozen=True)
class OrderState:
    """What the settlement contract says of an order at one block: how much of its sell amount it took (0: none)."""

    block: int
    time: int
    filled: int


@dataclass(frozen=True)
class Log:
    """One ERC-20 Transfer (a = from, b = to) or Approval (a = owner, b = spender)."""

    event: str  # "transfer" or "approval"
    token: str
    a: str
    b: str
    amount: int
    block: int
    tx_hash: str
    index: int


@dataclass(frozen=True)
class SwapResult:
    sold: int  # of the sell token, net, out of the wallet
    bought: int  # of the buy token, net, into the wallet
    foreign_out: dict[str, int]  # any other token that left the wallet: an alert


@dataclass(frozen=True)
class Receipt:
    tx_hash: str
    ok: bool  # status 1; a revert moves nothing
    block: int
    logs: tuple[Log, ...]  # the ERC-20 Transfer and Approval logs

    def net(self, wallet: str, token: str) -> int:
        """How much of `token` came into the wallet, less what left it."""
        w, t = cd.address(wallet), cd.address(token)
        moved = [lg for lg in self.logs if lg.event == "transfer" and lg.token == t]
        return sum(lg.amount for lg in moved if lg.b == w) - sum(lg.amount for lg in moved if lg.a == w)

    def swap(self, wallet: str, sell_token: str, buy_token: str) -> SwapResult:
        w, sell, buy = cd.address(wallet), cd.address(sell_token), cd.address(buy_token)
        others = {lg.token for lg in self.logs if lg.event == "transfer" and lg.a == w} - {sell, buy}
        foreign = {t: -self.net(w, t) for t in sorted(others) if self.net(w, t) < 0}
        bought = self.net(w, buy)
        if bought < 0:
            foreign[buy] = -bought
        return SwapResult(max(-self.net(w, sell), 0), max(bought, 0), foreign)


class Chain:
    """Base mainnet over JSON-RPC. `client` is for tests (an httpx.MockTransport over a FakeChain)."""

    def __init__(self, url: str, client: httpx.Client | None = None) -> None:
        self._url = url
        self._client = client or httpx.Client(timeout=TIMEOUT, headers={"User-Agent": "osprey"})
        self._id = 0
        self._is_base = False
        for name in ("httpx", "httpcore"):  # they would log the URL, which holds the key
            logging.getLogger(name).setLevel(logging.WARNING)

    def __repr__(self) -> str:
        return "Chain(Base mainnet)"

    # --- JSON-RPC ---

    def _rpc(self, method: str, params: list[Any]) -> Any:
        if method != "eth_chainId" and not self._is_base:
            self.require_base()
        self._id += 1
        try:
            r = self._client.post(self._url, json={"jsonrpc": "2.0", "id": self._id, "method": method,
                                                   "params": params})
        except httpx.TimeoutException:
            log.warning("rpc %s: timeout", method)
            raise ChainError("chain_offline", "The Base network didn't answer in time.") from None
        except httpx.HTTPError as e:
            log.warning("rpc %s: %s", method, type(e).__name__)
            raise ChainError("chain_offline", OFFLINE) from None
        if r.status_code != 200:
            log.warning("rpc %s: HTTP %s", method, r.status_code)
            raise ChainError("chain_offline", OFFLINE)
        try:
            body = r.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise ChainError("bad_answer", UNREADABLE)
        error = body.get("error")
        if error is not None:
            code = error.get("code") if isinstance(error, dict) else None
            said = str(error.get("message", "")) if isinstance(error, dict) else ""
            if code == 3 or "revert" in said.lower():
                raise ChainError("reverted", "The contract refused the read.")
            log.warning("rpc %s: error %s", method, code if isinstance(code, int) else "?")
            raise ChainError("chain_error", "The Base network refused a read.")
        return body.get("result")

    def require_base(self) -> None:
        """Refuses (wrong_chain) unless the RPC is Base mainnet. Checked once per client."""
        if _int(self._rpc("eth_chainId", [])) != CHAIN_ID:
            raise ChainError("wrong_chain", "BASE_MAINNET_RPC_URL isn't a Base mainnet RPC.")
        self._is_base = True

    def _read(self, calls: Sequence[tuple[str, bytes]]) -> tuple[int, int, list[bytes | None]]:
        """Contract reads, all at one block, in one request (Multicall3). Returns the block, its time, and each
        call's answer (None where the contract refused it)."""
        every = [*calls, (cd.MULTICALL, cd.selector(cd.BLOCK_NUMBER)), (cd.MULTICALL, cd.selector(cd.BLOCK_TIME))]
        data = cd.encode_call(cd.AGGREGATE, [(cd.address(to), True, asked) for to, asked in every])
        out = _bytes(self._rpc("eth_call", [{"to": cd.address(cd.MULTICALL), "data": "0x" + data.hex()}, "latest"]))
        try:
            (answers,) = decode(["(bool,bytes)[]"], out)
        except Exception:  # eth_abi raises many kinds
            raise ChainError("bad_answer", UNREADABLE) from None
        got = [bytes(said) if ok else None for ok, said in answers]
        if len(got) != len(every):
            raise ChainError("bad_answer", UNREADABLE)
        return _uint(got[-2]), _uint(got[-1]), got[:-2]

    # --- reads ---

    def block_number(self) -> int:
        return _int(self._rpc("eth_blockNumber", []))

    def snapshot(self, wallet: str, tokens: Iterable[str]) -> Snapshot:
        """The wallet's balances and allowances to CoW's relayer, all at the same block."""
        w, listed = cd.address(wallet), [cd.address(t) for t in tokens]
        block, time, got = self._read(
            [(t, cd.encode_call(cd.BALANCE_OF, w)) for t in listed]
            + [(t, cd.encode_call(cd.ALLOWANCE, w, cd.address(cd.RELAYER))) for t in listed])
        amounts = [_uint(g) for g in got]
        n = len(listed)
        return Snapshot(block, time, dict(zip(listed, amounts[:n], strict=True)),
                        dict(zip(listed, amounts[n:], strict=True)))

    def order(self, uid: str) -> OrderState:
        block, time, got = self._read([(cd.SETTLEMENT, cd.encode_call(cd.FILLED, cd.from_hex(uid)))])
        return OrderState(block, time, _uint(got[0]))

    def coin_problems(self, coins: Sequence[RealCoin]) -> dict[str, str]:
        """Each pinned coin whose contract isn't what the list says (no code, other decimals or symbol), with a plain
        sentence. Empty: they all check out."""
        _, _, got = self._read([(c.address, cd.selector(sig)) for c in coins for sig in (cd.DECIMALS, cd.SYMBOL)])
        out: dict[str, str] = {}
        for i, c in enumerate(coins):
            try:
                decimals = _uint(got[2 * i])
                (symbol,) = decode(["string"], got[2 * i + 1] or b"")
            except Exception:  # nothing there, a refusal, or an answer that isn't a token's
                out[c.coin] = f"{c.token} isn't a token at {c.address} on Base."
                continue
            if decimals != c.decimals or symbol != c.token:
                out[c.coin] = f"{c.token}'s contract says {symbol} with {decimals} decimals, not {c.decimals}."
        return out

    def exchange_problem(self) -> str | None:
        """Why CoW's contracts on Base aren't the ones Osprey signs for (None when they are)."""
        _, _, (relayer, separator) = self._read([(cd.SETTLEMENT, cd.selector(cd.VAULT_RELAYER)),
                                                 (cd.SETTLEMENT, cd.selector(cd.DOMAIN_SEPARATOR))])
        if separator != cow.SEPARATOR or relayer is None or len(relayer) != 32 or not cd.same(
                _addr(relayer), cd.RELAYER):
            return "CoW Protocol's contracts on Base aren't the ones Osprey knows, so nothing is swapped."
        return None

    # --- which transaction did it ---

    def fill(self, uid: str, wallet: str, start: int, end: int) -> Receipt | None:
        """The transaction that filled an order, from the settlement contract's Trade log in these blocks (both
        counted), or None when there is none (or the node doesn't show it yet)."""
        for item in self._find(cd.SETTLEMENT, [TRADE, _word(wallet)], start, end):
            try:
                *_, found = decode(["address", "address", "uint256", "uint256", "uint256", "bytes"],
                                   _bytes(item.get("data")))
            except ChainError:
                raise
            except Exception:
                raise ChainError("bad_answer", UNREADABLE) from None
            if bytes(found) == cd.from_hex(uid):
                return self.receipt(str(item.get("transactionHash", "")))
        return None

    def approval(self, token: str, wallet: str, start: int, end: int) -> Receipt | None:
        """The transaction that approved `token` to CoW's relayer, from its Approval log in these blocks."""
        for item in self._find(token, [APPROVAL, _word(wallet), _word(cd.RELAYER)], start, end):
            return self.receipt(str(item.get("transactionHash", "")))
        return None

    def _find(self, at: str, topics: list[str], start: int, end: int) -> Iterator[dict[str, Any]]:
        while start <= end:
            stop = min(start + LOG_SPAN - 1, end)
            raw = self._rpc("eth_getLogs", [{"address": cd.address(at), "topics": topics, "fromBlock": hex(start),
                                             "toBlock": hex(stop)}])
            if not isinstance(raw, list) or not all(isinstance(item, dict) for item in raw):
                raise ChainError("bad_answer", UNREADABLE)
            yield from raw
            start = stop + 1

    def receipt(self, tx_hash: str) -> Receipt | None:
        """The receipt once mined; None while the node doesn't show it."""
        raw = self._rpc("eth_getTransactionReceipt", [tx_hash])
        if raw is None:
            return None
        if not isinstance(raw, dict) or not isinstance(raw.get("logs"), list):
            raise ChainError("bad_answer", UNREADABLE)
        return Receipt(str(raw.get("transactionHash", tx_hash)), _int(raw.get("status")) == 1,
                       _int(raw.get("blockNumber")), tuple(_logs(raw["logs"])))


def _logs(raw: list[Any]) -> list[Log]:
    """The ERC-20 Transfer and Approval logs (three topics and a 32-byte amount; anything else, an NFT's Transfer for
    one, is skipped)."""
    out = []
    for item in raw:
        if not isinstance(item, dict):
            raise ChainError("bad_answer", UNREADABLE)
        topics = [str(t).lower() for t in item.get("topics") or []]
        if len(topics) != 3 or topics[0] not in (TRANSFER, APPROVAL):
            continue
        data = _bytes(item.get("data"))
        if len(data) != 32:
            continue
        out.append(Log("transfer" if topics[0] == TRANSFER else "approval", _addr(item.get("address")),
                       _addr(_bytes(topics[1])), _addr(_bytes(topics[2])), int.from_bytes(data, "big"),
                       _int(item.get("blockNumber")), str(item.get("transactionHash", "")),
                       _int(item.get("logIndex"))))
    return sorted(out, key=lambda lg: (lg.block, lg.index))
