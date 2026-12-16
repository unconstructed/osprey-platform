"""Real money for crypto: reading Base mainnet (chain 8453) over JSON-RPC (BASE_MAINNET_RPC_URL). Read only: nothing
here sends a transaction (Privy sends the signed ones).

- Every call first checks, once per client, that the RPC is Base mainnet (eth_chainId 8453); otherwise nothing is read.
- The wallet's ETH, token balances and allowances to AllowanceHolder, all at one block (snapshot).
- Nonces (latest and pending), receipts, transactions by hash, and the wallet's own Transfer and Approval logs.
- Receipts give the status, the tokens that moved to and from the wallet, the fee (gasUsed x effectiveGasPrice plus
  Base's l1Fee) and any other token that left the wallet (an alert).
- The coins' contract code, decimals() and symbol(), checked against the pinned list.
- 0x's Settler registry: ownerOf(2) and prev(2), kept 10 minutes. A reverting ownerOf means 0x paused the Settler:
  nothing is signed.

5 s to connect and 10 s to read. The URL holds the provider's key, so it is never logged or put in an error: every
failure is a ChainError with a code and a plain sentence, raised without its cause.
"""

import hashlib
import logging
import time
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from typing import Any

import httpx
from eth_abi import decode

from . import calldata as cd
from .coins import CHAIN_ID, RealCoin

log = logging.getLogger(__name__)

TIMEOUT = httpx.Timeout(10.0, connect=5.0)
SETTLER_TTL = 600.0  # seconds the registry's answer is kept
LOG_SPAN = 500  # blocks per eth_getLogs call (providers limit the range)
OFFLINE = "The Base network can't be reached right now."
TRANSFER = cd.topic(cd.TRANSFER_EVENT)
APPROVAL = cd.topic(cd.APPROVAL_EVENT)


class ChainError(Exception):
    """A read that failed: a code (chain_offline, chain_error, reverted, bad_answer, wrong_chain, settler_paused) and
    a plain sentence. Never the URL, a header or the provider's own words."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _int(value: Any) -> int:
    if not isinstance(value, str) or not value.startswith("0x"):
        raise ChainError("bad_answer", "The Base network sent an answer Osprey can't read.")
    try:
        return int(value, 16)
    except ValueError:
        raise ChainError("bad_answer", "The Base network sent an answer Osprey can't read.") from None


def _bytes(value: Any) -> bytes:
    try:
        return cd.from_hex(value)
    except cd.Refused:
        raise ChainError("bad_answer", "The Base network sent an answer Osprey can't read.") from None


def _addr(value: Any) -> str:
    try:
        return cd.address(value if isinstance(value, str | bytes) else "")
    except cd.Refused:
        raise ChainError("bad_answer", "The Base network sent an answer Osprey can't read.") from None


def _word(addr: str) -> str:
    """An address as a 32-byte log topic."""
    return "0x" + "00" * 12 + cd.address(addr)[2:]


# --- what the chain says ---

@dataclass(frozen=True)
class Snapshot:
    """The wallet at one block: ETH (for fees), each token's balance and its allowance to AllowanceHolder (base
    units, keyed by the token's address in lower case)."""

    block: int
    eth_wei: int
    balances: dict[str, int]
    allowances: dict[str, int]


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
    fee_wei: int
    foreign_out: dict[str, int]  # any other token that left the wallet: an alert


@dataclass(frozen=True)
class Receipt:
    tx_hash: str
    ok: bool  # status 1; a revert moves nothing but still costs the fee
    block: int
    gas_used: int
    gas_price: int  # effectiveGasPrice
    l1_fee: int | None  # Base's L1 data fee; None when the RPC doesn't give it
    logs: tuple[Log, ...]  # the ERC-20 Transfer and Approval logs

    @property
    def fee_wei(self) -> int:
        return self.gas_used * self.gas_price + (self.l1_fee or 0)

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
        return SwapResult(max(-self.net(w, sell), 0), max(bought, 0), self.fee_wei, foreign)


@dataclass(frozen=True)
class TxInfo:
    tx_hash: str
    nonce: int
    sender: str
    to: str | None
    data_sha256: str  # matched against real_sign_log, which stores hashes only
    block: int | None  # None while pending


class Chain:
    """Base mainnet over JSON-RPC. `client` is for tests (an httpx.MockTransport over a FakeChain)."""

    def __init__(self, url: str, client: httpx.Client | None = None,
                 monotonic: Callable[[], float] = time.monotonic) -> None:
        self._url = url
        self._client = client or httpx.Client(timeout=TIMEOUT, headers={"User-Agent": "osprey"})
        self._monotonic = monotonic
        self._id = 0
        self._is_base = False
        self._settlers: tuple[float, tuple[str, ...]] | None = None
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
            raise ChainError("bad_answer", "The Base network sent an answer Osprey can't read.")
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

    def _call(self, to: str, data: bytes, block: int | str = "latest") -> bytes:
        tag = hex(block) if isinstance(block, int) else block
        return _bytes(self._rpc("eth_call", [{"to": cd.address(to), "data": "0x" + data.hex()}, tag]))

    def _uint(self, to: str, data: bytes, block: int | str = "latest") -> int:
        out = self._call(to, data, block)
        if len(out) != 32:
            raise ChainError("bad_answer", "The Base network sent an answer Osprey can't read.")
        return int.from_bytes(out, "big")

    # --- reads ---

    def block_number(self) -> int:
        return _int(self._rpc("eth_blockNumber", []))

    def eth_balance(self, owner: str, block: int | str = "latest") -> int:
        tag = hex(block) if isinstance(block, int) else block
        return _int(self._rpc("eth_getBalance", [cd.address(owner), tag]))

    def token_balance(self, token: str, owner: str, block: int | str = "latest") -> int:
        return self._uint(token, cd.encode_call(cd.BALANCE_OF, cd.address(owner)), block)

    def allowance(self, token: str, owner: str, spender: str = cd.ALLOWANCE_HOLDER,
                  block: int | str = "latest") -> int:
        return self._uint(token, cd.encode_call(cd.ALLOWANCE, cd.address(owner), cd.address(spender)), block)

    def snapshot(self, wallet: str, tokens: Iterable[str]) -> Snapshot:
        """The wallet's ETH, balances and allowances to AllowanceHolder, all at the same block."""
        block = self.block_number()
        listed = [cd.address(t) for t in tokens]
        return Snapshot(block, self.eth_balance(wallet, block),
                        {t: self.token_balance(t, wallet, block) for t in listed},
                        {t: self.allowance(t, wallet, cd.ALLOWANCE_HOLDER, block) for t in listed})

    def nonce(self, owner: str, tag: str = "latest") -> int:
        """The next nonce: "latest" counts mined transactions, "pending" also those waiting."""
        return _int(self._rpc("eth_getTransactionCount", [cd.address(owner), tag]))

    def nonces(self, owner: str) -> tuple[int, int]:
        return self.nonce(owner, "latest"), self.nonce(owner, "pending")

    def code(self, at: str) -> bytes:
        return _bytes(self._rpc("eth_getCode", [cd.address(at), "latest"]))

    def decimals(self, token: str) -> int:
        return self._uint(token, cd.selector(cd.DECIMALS))

    def symbol(self, token: str) -> str:
        out = self._call(token, cd.selector(cd.SYMBOL))
        try:
            (text,) = decode(["string"], out)
        except Exception:
            raise ChainError("bad_answer", "A token's symbol can't be read.") from None
        return str(text)

    def coin_problems(self, coins: Sequence[RealCoin]) -> dict[str, str]:
        """Each pinned coin whose contract isn't what the list says (no code, other decimals or symbol), with a plain
        sentence. Empty: they all check out."""
        out: dict[str, str] = {}
        for c in coins:
            if not self.code(c.address):
                out[c.coin] = f"{c.token} has no contract at {c.address} on Base."
                continue
            try:
                decimals, symbol = self.decimals(c.address), self.symbol(c.address)
            except ChainError as e:
                if e.code != "reverted":
                    raise
                out[c.coin] = f"{c.token}'s contract doesn't answer decimals() and symbol()."
                continue
            if decimals != c.decimals or symbol != c.token:
                out[c.coin] = f"{c.token}'s contract says {symbol} with {decimals} decimals, not {c.decimals}."
        return out

    def settlers(self) -> tuple[str, ...]:
        """0x's Settler for AllowanceHolder quotes: the registry's ownerOf(2), then prev(2) when there is one. Kept
        10 minutes. Raises settler_paused when ownerOf reverts (0x paused it)."""
        now = self._monotonic()
        if self._settlers is not None and now - self._settlers[0] < SETTLER_TTL:
            return self._settlers[1]
        try:
            current = self._call(cd.SETTLER_REGISTRY, cd.encode_call(cd.OWNER_OF, cd.TAKER_SUBMITTED))
        except ChainError as e:
            if e.code == "reverted":
                raise ChainError("settler_paused", "0x has paused its Settler, so no swap is sent.") from None
            raise
        found = [_addr(current)]
        try:
            found.append(_addr(self._call(cd.SETTLER_REGISTRY, cd.encode_call(cd.PREV, cd.TAKER_SUBMITTED))))
        except ChainError as e:
            if e.code != "reverted":
                raise
        settlers = tuple(dict.fromkeys(a for a in found if a != cd.ZERO_ADDRESS))
        if not settlers:
            raise ChainError("settler_paused", "0x's registry has no Settler, so no swap is sent.")
        self._settlers = (now, settlers)
        return settlers

    def receipt(self, tx_hash: str) -> Receipt | None:
        """The receipt once mined; None while pending or when the transaction was dropped."""
        raw = self._rpc("eth_getTransactionReceipt", [tx_hash])
        if raw is None:
            return None
        if not isinstance(raw, dict) or not isinstance(raw.get("logs"), list):
            raise ChainError("bad_answer", "The Base network sent a receipt Osprey can't read.")
        l1 = raw.get("l1Fee")
        return Receipt(str(raw.get("transactionHash", tx_hash)), _int(raw.get("status")) == 1,
                       _int(raw.get("blockNumber")), _int(raw.get("gasUsed")), _int(raw.get("effectiveGasPrice")),
                       None if l1 is None else _int(l1), tuple(_logs(raw["logs"])))

    def transaction(self, tx_hash: str) -> TxInfo | None:
        raw = self._rpc("eth_getTransactionByHash", [tx_hash])
        if raw is None:
            return None
        if not isinstance(raw, dict):
            raise ChainError("bad_answer", "The Base network sent a transaction Osprey can't read.")
        block = raw.get("blockNumber")
        to = raw.get("to")
        return TxInfo(str(raw.get("hash", tx_hash)), _int(raw.get("nonce")), _addr(raw.get("from")),
                      None if to is None else _addr(to), hashlib.sha256(_bytes(raw.get("input"))).hexdigest(),
                      None if block is None else _int(block))

    def logs_from(self, wallet: str, from_block: int, to_block: int | None = None,
                  tokens: Iterable[str] = ()) -> list[Log]:
        """The wallet's own Transfer (from the wallet) and Approval (by the wallet) logs, in order. `tokens` narrows
        them to those contracts."""
        end = self.block_number() if to_block is None else to_block
        where: dict[str, Any] = {"topics": [[TRANSFER, APPROVAL], _word(wallet)]}
        listed = [cd.address(t) for t in tokens]
        if listed:
            where["address"] = listed
        out: list[Log] = []
        start = from_block
        while start <= end:
            stop = min(start + LOG_SPAN - 1, end)
            raw = self._rpc("eth_getLogs", [{**where, "fromBlock": hex(start), "toBlock": hex(stop)}])
            if not isinstance(raw, list):
                raise ChainError("bad_answer", "The Base network sent logs Osprey can't read.")
            out.extend(_logs(raw))
            start = stop + 1
        return out


def _logs(raw: list[Any]) -> list[Log]:
    """The ERC-20 Transfer and Approval logs (three topics and a 32-byte amount; anything else, an NFT's Transfer for
    one, is skipped)."""
    out = []
    for item in raw:
        if not isinstance(item, dict):
            raise ChainError("bad_answer", "The Base network sent logs Osprey can't read.")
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
