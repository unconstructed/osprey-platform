"""Fakes for real money for crypto, each behind an httpx.MockTransport so the real clients run unchanged. No network.

- FakeChain: Base mainnet in memory, answering the JSON-RPC that realcrypto.chain.Chain sends: contract reads through
  Multicall3 (balances, allowances, decimals, symbols, CoW's settlement contract), logs and receipts. send() is what
  Privy does with a signed transaction (its network fee taken in USDC); mine() runs the waiting ones in a new block,
  then lets the solvers (FakeCow) settle orders in it.
- FakeCow: CoW Protocol's order book on Base (x402.cow.fi). It takes an order as CoW does: the signature must be the
  owner's for exactly this order (its EIP-712 digest worked out here on its own, from CoW's docs, not taken from
  cow.py), the end at least a minute away, the balance and the approval there. In each block the orders it holds are
  settled at `prices`, or not at all when that gives less than the order asks for.
- FakePrivyApi: Privy's server API (users, wallets, signers, policies, eth_signTypedData_v4 and eth_sendTransaction),
  checking Osprey's P-256 authorization signature with the public key, evaluating the signer's policy (default deny),
  replaying idempotency keys, and failing on demand (timeouts, lost answers, 5xx, 429).

The RPC URL and the keys are stand-ins that the tests look for in errors and logs.
"""

import base64
import copy
import json
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from urllib.parse import unquote

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from eth_abi import decode, encode
from eth_hash.auto import keccak

from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto.chain import Chain
from osprey_api.realcrypto.coins import CHAIN_ID, REAL_COINS, RealCoin
from osprey_api.realcrypto.cow import Cow
from osprey_api.realcrypto.privy import API as PRIVY_API
from osprey_api.realcrypto.privy import Privy, canonical_json

RPC_URL = "https://rpc.example/v2/RPCKEY-STANDIN"  # a provider URL holds its key
WALLET = "0x" + "ab" * 20  # the owner's embedded wallet
ATTACKER = "0x" + "66" * 20
SOLVER = "0x" + "50" * 20
OTHER = "0x" + "07" * 20  # another trader, in the same settlements
PAYMASTER = "0x" + "9a" * 20  # takes a transaction's network fee in USDC
SETTLEMENT = "0x9008d19f58aabd9ed0d60971565aa8510560ab41"
RELAYER = "0xc92e8bdf79f0507f65a392b0ab4667716bfe0110"
MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11"
USDBC = "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca"  # bridged USDC: never a real coin
PRICES = {"USDC": "1", "ETH": "2000", "BTC": "50000"}  # conftest's START_PRICES for BTC and ETH

SIGS: dict[str, list[str]] = {
    "approve(address,uint256)": ["address", "uint256"],
    "transfer(address,uint256)": ["address", "uint256"],
    "balanceOf(address)": ["address"],
    "allowance(address,address)": ["address", "address"],
    "decimals()": [],
    "symbol()": [],
    "vaultRelayer()": [],
    "domainSeparator()": [],
    "filledAmount(bytes)": ["bytes"],
    "getBlockNumber()": [],
    "getCurrentBlockTimestamp()": [],
    "aggregate3((address,bool,bytes)[])": ["(address,bool,bytes)[]"],
}
SEL = {sig.split("(")[0]: bytes(keccak(sig.encode()))[:4] for sig in SIGS}
TRANSFER_TOPIC = "0x" + bytes(keccak(b"Transfer(address,address,uint256)")).hex()
APPROVAL_TOPIC = "0x" + bytes(keccak(b"Approval(address,address,uint256)")).hex()
TRADE_TOPIC = "0x" + bytes(keccak(b"Trade(address,address,address,uint256,uint256,uint256,bytes)")).hex()

# What CoW signs (docs.cow.fi, "Signing schemes", read 2026-12-26), written out here on its own.
COW_TYPES = {
    "EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"},
                     {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}],
    "Order": [{"name": "sellToken", "type": "address"}, {"name": "buyToken", "type": "address"},
              {"name": "receiver", "type": "address"}, {"name": "sellAmount", "type": "uint256"},
              {"name": "buyAmount", "type": "uint256"}, {"name": "validTo", "type": "uint32"},
              {"name": "appData", "type": "bytes32"}, {"name": "feeAmount", "type": "uint256"},
              {"name": "kind", "type": "string"}, {"name": "partiallyFillable", "type": "bool"},
              {"name": "sellTokenBalance", "type": "string"}, {"name": "buyTokenBalance", "type": "string"}]}
COW_DOMAIN = {"name": "Gnosis Protocol", "version": "v2", "chainId": 8453, "verifyingContract": SETTLEMENT}


def call(sig: str, *args: Any) -> bytes:
    return bytes(keccak(sig.encode()))[:4] + encode(SIGS[sig], list(args))


def word(addr: str) -> str:
    return "0x" + "00" * 12 + addr.lower()[2:]


def coin_at(addr: str) -> RealCoin | None:
    return next((c for c in REAL_COINS if c.address.lower() == addr.lower()), None)


def token_of(coin: str) -> str:
    return next(c.address.lower() for c in REAL_COINS if c.coin == coin)


def convert(sell: RealCoin, buy: RealCoin, amount: int, prices: Mapping[str, Decimal], worse_pct: Decimal) -> int:
    """`amount` of `sell` in `buy`, at `prices` (USD), `worse_pct` worse."""
    usd = Decimal(amount) / Decimal(10) ** sell.decimals * prices[sell.coin]
    return int(usd / prices[buy.coin] * Decimal(10) ** buy.decimals * (1 - worse_pct / 100))


def _struct_hash(types: Mapping[str, Any], name: str, values: Mapping[str, Any]) -> bytes:
    fields = types[name]
    out = bytes(keccak(f"{name}({','.join(f['type'] + ' ' + f['name'] for f in fields)})".encode()))
    for f in fields:
        v, kind = values[f["name"]], f["type"]
        if kind == "string":
            out += bytes(keccak(v.encode()))
        elif kind in ("address", "bytes32"):
            out += bytes.fromhex(v[2:]).rjust(32, b"\0")
        else:  # uints and bools
            out += int(v).to_bytes(32, "big")
    return bytes(keccak(out))


def digest712(data: Mapping[str, Any]) -> bytes:
    """EIP-712's digest of typed data, as Privy's JSON has it (types, primary_type, domain, message)."""
    return bytes(keccak(b"\x19\x01" + _struct_hash(data["types"], "EIP712Domain", data["domain"])
                        + _struct_hash(data["types"], data["primary_type"], data["message"])))


# --- the chain ---

class _Revert(Exception):
    pass


class _RpcError(Exception):
    def __init__(self, code: int, message: str) -> None:
        self.code, self.message = code, message


@dataclass
class _State:
    tokens: dict[str, dict[str, int]] = field(default_factory=dict)  # token -> owner -> amount
    allowances: dict[tuple[str, str, str], int] = field(default_factory=dict)  # (token, owner, spender)
    filled: dict[str, int] = field(default_factory=dict)  # an order's UID -> how much the settlement contract took


@dataclass
class Sent:
    tx_hash: str
    sender: str
    to: str
    data: bytes


class FakeChain:
    def __init__(self, prices: Mapping[str, str] = PRICES) -> None:
        self.chain_id = CHAIN_ID
        self.block = 1_000
        self.time = 1_790_000_000
        self.clock: Callable[[], int] | None = None  # blocks follow it (None: only mine() makes one, 2 seconds on)
        self.state = _State()
        self.symbols = {c.address.lower(): c.token for c in REAL_COINS}
        self.decimals = {c.address.lower(): c.decimals for c in REAL_COINS}
        self.relayer = RELAYER  # the settlement contract's
        self.separator = _struct_hash(COW_TYPES, "EIP712Domain", COW_DOMAIN)
        self.prices = {k: Decimal(v) for k, v in prices.items()}
        self.fee_usdc = 2_000  # a transaction's network fee, in USDC units ($0.002)
        self.solvers: list[Callable[[], None]] = []  # called in each new block (FakeCow.solve)
        self.mempool: list[Sent] = []
        self.receipts: dict[str, dict[str, Any]] = {}
        self.logs: list[dict[str, Any]] = []
        self.revert_next = False  # the next transaction mined reverts
        self.hide_logs = False  # the node is behind: its logs and receipts don't show yet
        self.offline = False  # requests fail to connect (the error names the URL)
        self.timeout = False
        self.http_status = 200
        self.errors: dict[str, tuple[int, str]] = {}  # method -> a JSON-RPC error (its message names the URL)
        self.calls: list[tuple[str, list[Any]]] = []  # (method, params) of each JSON-RPC request
        self._sent = 0

    def methods(self) -> list[str]:
        return [m for m, _ in self.calls]

    def client(self, url: str = RPC_URL) -> Chain:
        return Chain(url, httpx.Client(transport=httpx.MockTransport(self.handle)))

    # --- set up ---

    def fund(self, owner: str, coin: str, amount: int) -> None:
        """Adds base units of a real coin to `owner`."""
        held = self.state.tokens.setdefault(token_of(coin), {})
        held[owner.lower()] = held.get(owner.lower(), 0) + amount

    def balance(self, owner: str, coin: str) -> int:
        return self.state.tokens.get(token_of(coin), {}).get(owner.lower(), 0)

    def allow(self, owner: str, coin: str, amount: int = cd.UNLIMITED) -> None:
        """An approval of CoW's relayer the wallet already gave."""
        self.state.allowances[(token_of(coin), owner.lower(), RELAYER)] = amount

    def allowance(self, owner: str, coin: str, spender: str = RELAYER) -> int:
        return self.state.allowances.get((token_of(coin), owner.lower(), spender.lower()), 0)

    # --- transactions ---

    def send(self, sender: str, to: str, data: bytes) -> str:
        """What Privy does with a transaction it signed: it waits for the next block."""
        if self.balance(sender, "USDC") < self.fee_usdc:
            raise ValueError("insufficient funds for gas")
        tx_hash = self._hash(sender, data)
        self.mempool.append(Sent(tx_hash, sender.lower(), to.lower(), data))
        return tx_hash

    def _catch_up(self) -> None:
        """Base makes a block every 2 seconds, also when nothing happens in it."""
        late = (self.clock() - self.time) // 2 if self.clock else 0
        if late > 0:
            self.block, self.time = self.block + late, self.time + 2 * late

    def mine(self) -> int:
        """A new block, with the waiting transactions and the orders the solvers settle in it."""
        self._catch_up()
        self.block += 1
        self.time = max(self.time + 1, self.clock()) if self.clock else self.time + 2
        waiting, self.mempool = self.mempool, []
        for sent in waiting:
            self._run(sent)
        for solve in self.solvers:
            solve()
        return self.block

    def _run(self, sent: Sent) -> None:
        def approve(work: _State, logs: list[dict[str, Any]]) -> None:
            if self.revert_next or sent.to not in self.symbols or sent.data[:4] != SEL["approve"]:
                self.revert_next = False
                raise _Revert
            spender, amount = decode(SIGS["approve(address,uint256)"], sent.data[4:])
            work.allowances[(sent.to, sent.sender, spender.lower())] = amount
            logs.append(self._log(sent.to, [APPROVAL_TOPIC, word(sent.sender), word(spender)], _uint(amount)))

        def fee(work: _State, logs: list[dict[str, Any]]) -> None:
            self._move(work, logs, token_of("USDC"), sent.sender, PAYMASTER, self.fee_usdc)

        self.apply(sent.tx_hash, sent.sender, sent.to, approve, after=fee)

    def apply(self, tx_hash: str, sender: str, to: str, *steps: Any, after: Any = None) -> bool:
        """Runs `steps` as one transaction (all or nothing), then `after` (its network fee, paid either way)."""
        logs: list[dict[str, Any]] = []
        work, ok = copy.deepcopy(self.state), True
        try:
            for step in steps:
                step(work, logs)
        except _Revert:
            work, logs, ok = copy.deepcopy(self.state), [], False
        if after is not None:
            after(work, logs)
        self.state = work
        first = sum(lg["blockNumber"] == hex(self.block) for lg in self.logs)
        for i, lg in enumerate(logs):
            lg |= {"logIndex": hex(first + i), "transactionHash": tx_hash}
        self.logs += logs
        self.receipts[tx_hash] = {"transactionHash": tx_hash, "status": "0x1" if ok else "0x0",
                                  "blockNumber": hex(self.block), "from": sender, "to": to, "logs": logs}
        return ok

    def settle(self, uid: str, owner: str, sell: str, buy: str, sold: int, bought: int, receiver: str,
               steal: tuple[str, int] | None = None) -> bool:
        """One of CoW's settlements: another trader's order, then this one (through the relayer's approval)."""
        sell, buy, owner = sell.lower(), buy.lower(), owner.lower()

        def trade(work: _State, logs: list[dict[str, Any]]) -> None:
            for who, amount, out, order in ((OTHER, 5, 7, "0x" + "0e" * 56), (owner, sold, bought, uid)):
                if who == OTHER:
                    work.tokens.setdefault(sell, {})[OTHER] = amount
                elif work.allowances.get((sell, owner, RELAYER), 0) < amount:
                    raise _Revert
                self._move(work, logs, sell, who, SETTLEMENT, amount)
                logs.append(self._log(SETTLEMENT, [TRADE_TOPIC, word(who)], encode(
                    ["address", "address", "uint256", "uint256", "uint256", "bytes"],
                    [sell, buy, amount, out, 0, bytes.fromhex(order[2:])])))
                held = work.tokens.setdefault(buy, {})
                held[SETTLEMENT] = held.get(SETTLEMENT, 0) + out  # from the pools
                self._move(work, logs, buy, SETTLEMENT, receiver.lower() if who == owner else OTHER, out)
            work.filled[uid] = sold
            if steal is not None:
                self._move(work, logs, steal[0].lower(), owner, ATTACKER, steal[1])

        return self.apply(self._hash(SOLVER, bytes.fromhex(uid[2:])), SOLVER, SETTLEMENT, trade)

    def _move(self, work: _State, logs: list[dict[str, Any]], token: str, a: str, b: str, amount: int) -> None:
        held = work.tokens.setdefault(token, {})
        if held.get(a, 0) < amount:
            raise _Revert
        held[a] = held.get(a, 0) - amount
        held[b] = held.get(b, 0) + amount
        logs.append(self._log(token, [TRANSFER_TOPIC, word(a), word(b)], _uint(amount)))

    def _log(self, at: str, topics: list[str], data: bytes) -> dict[str, Any]:
        return {"address": at, "topics": topics, "data": "0x" + data.hex(), "blockNumber": hex(self.block)}

    def _hash(self, sender: str, data: bytes) -> str:
        self._sent += 1
        return "0x" + bytes(keccak(f"{sender}:{self._sent}".encode() + data)).hex()

    # --- JSON-RPC ---

    def handle(self, request: httpx.Request) -> httpx.Response:
        if self.timeout:
            raise httpx.ReadTimeout(f"timed out reading {request.url}", request=request)
        if self.offline:
            raise httpx.ConnectError(f"can't connect to {request.url}", request=request)
        if self.http_status != 200:
            return httpx.Response(self.http_status, text=f"error at {request.url}")
        self._catch_up()
        body = json.loads(request.content)
        method, params = body["method"], body["params"]
        self.calls.append((method, params))
        try:
            if method in self.errors:
                code, message = self.errors[method]
                raise _RpcError(code, f"{message} at {request.url}")
            result = getattr(self, "_" + method)(*params)
        except _RpcError as e:
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"],
                                             "error": {"code": e.code, "message": e.message}})
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": result})

    def _eth_chainId(self) -> str:
        return hex(self.chain_id)

    def _eth_blockNumber(self) -> str:
        return hex(self.block)

    def _eth_getTransactionReceipt(self, tx_hash: str) -> dict[str, Any] | None:
        return None if self.hide_logs else self.receipts.get(tx_hash)

    def _eth_getLogs(self, where: dict[str, Any]) -> list[dict[str, Any]]:
        lo, hi = int(where["fromBlock"], 16), int(where["toBlock"], 16)
        if hi - lo >= 10:
            raise _RpcError(-32600, "this plan allows 10 blocks")
        if self.hide_logs:
            return []
        return [lg for lg in self.logs if lo <= int(lg["blockNumber"], 16) <= hi
                and lg["address"] == where["address"].lower() and len(lg["topics"]) >= len(where["topics"])
                and all(want.lower() == got for want, got in zip(where["topics"], lg["topics"], strict=False))]

    def _eth_call(self, tx: dict[str, Any], tag: str) -> str:
        data = bytes.fromhex(tx["data"][2:])
        if tag != "latest" or tx["to"].lower() != MULTICALL or data[:4] != SEL["aggregate3"]:
            raise _RpcError(3, "execution reverted")
        (asked,) = decode(["(address,bool,bytes)[]"], data[4:])
        out = []
        for to, may_fail, inner in asked:
            try:
                out.append((True, self._ask(to.lower(), inner[:4], inner[4:])))
            except _Revert:
                if not may_fail:
                    raise _RpcError(3, "execution reverted") from None
                out.append((False, b""))
        return "0x" + encode(["(bool,bytes)[]"], [out]).hex()

    def _ask(self, to: str, sel: bytes, args: bytes) -> bytes:
        if to == MULTICALL and sel == SEL["getBlockNumber"]:
            return _uint(self.block)
        if to == MULTICALL and sel == SEL["getCurrentBlockTimestamp"]:
            return _uint(self.time)
        if to == SETTLEMENT:
            if sel == SEL["vaultRelayer"]:
                return encode(["address"], [self.relayer])
            if sel == SEL["domainSeparator"]:
                return self.separator
            if sel == SEL["filledAmount"]:
                return _uint(self.state.filled.get("0x" + decode(["bytes"], args)[0].hex(), 0))
        if to in self.symbols:
            if sel == SEL["balanceOf"]:
                return _uint(self.state.tokens.get(to, {}).get(decode(["address"], args)[0].lower(), 0))
            if sel == SEL["allowance"]:
                owner, spender = decode(["address", "address"], args)
                return _uint(self.state.allowances.get((to, owner.lower(), spender.lower()), 0))
            if sel == SEL["decimals"]:
                return _uint(self.decimals[to])
            if sel == SEL["symbol"]:
                return encode(["string"], [self.symbols[to]])
        if to not in (*self.symbols, SETTLEMENT, MULTICALL):
            return b""  # no contract there: a call to it answers nothing
        raise _Revert


def _uint(n: int) -> bytes:
    return n.to_bytes(32, "big")


# --- CoW Protocol ---

@dataclass
class Placed:
    """An order CoW holds, or held."""

    uid: str
    body: dict[str, Any]
    status: str = "open"  # open | fulfilled
    fee: int = 0


class FakeCow:
    """CoW's order book on Base. `signed`: FakePrivyApi's signatures (who signed what)."""

    def __init__(self, chain: FakeChain, signed: Mapping[str, tuple[str, bytes]] | None = None) -> None:
        self.chain = chain
        self.signed = {} if signed is None else signed
        self.prices = chain.prices
        self.worse_pct = Decimal("0.1")  # an order fills this much worse than `prices`, its fee aside
        self.fee_pct = Decimal("0.2")  # what CoW keeps of what comes in (network and protocol fee)
        self.fee_in_sell = False  # CoW names its fee in the coin sold instead
        self.fees_said = True  # False: an order's fee isn't known yet
        self.fills = True  # False: nobody fills anything
        self.steal_next: tuple[str, int] | None = None  # (token, amount) the next settlement also takes
        self.orders: dict[str, Placed] = {}
        self.no_price: set[str] = set()  # tokens (lower case) nobody trades
        self.refuse: str | None = None  # an errorType every order is refused with
        self.status = 200
        self.offline = False
        self.lose = 0  # how many orders it takes without its answer arriving
        self.requests: list[tuple[str, str, Any]] = []  # (method, path, JSON body)
        chain.solvers.append(self.solve)

    def client(self) -> Cow:
        return Cow(httpx.Client(transport=httpx.MockTransport(self.handle)), sleep=lambda _s: None)

    def posts(self) -> list[dict[str, Any]]:
        return [body for method, _, body in self.requests if method == "POST"]

    def handle(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        path = request.url.path.removeprefix("/base/api/v1")
        self.requests.append((request.method, path, body))
        if str(request.url).split("/base/")[0] != "https://x402.cow.fi":
            return httpx.Response(404)
        if self.offline:
            raise httpx.ConnectError(f"can't connect to {request.url}", request=request)
        if self.status != 200:
            return httpx.Response(self.status, json={"error": f"oops at {request.url}"})
        if request.method == "POST" and path == "/orders":
            status, said = self._place(body)
            if status == 201 and self.lose:
                self.lose -= 1
                raise httpx.ReadTimeout(f"timed out reading {request.url}", request=request)
            return httpx.Response(status, json=said)
        if m := re.fullmatch(r"/orders/(0x[0-9a-f]{112})", path):
            placed = self.orders.get(m[1])
            return httpx.Response(200, json=self._show(placed)) if placed else httpx.Response(
                404, json={"errorType": "NotFound", "description": "no such order"})
        if m := re.fullmatch(r"/token/(0x[0-9a-fA-F]{40})/native_price", path):
            coin = coin_at(m[1])
            if coin is None or coin.coin not in self.prices or coin.address.lower() in self.no_price:
                return httpx.Response(404, json={"errorType": "NoLiquidity", "description": "no route found"})
            eth = self.prices[coin.coin] / self.prices["ETH"]
            return httpx.Response(200, json={"price": float(eth * 10**18 / 10**coin.decimals)})
        return httpx.Response(404, json={"errorType": "NotFound"})

    def _place(self, o: Any) -> tuple[int, Any]:
        def no(kind: str) -> tuple[int, Any]:
            return 400, {"errorType": kind, "description": "why"}

        if self.refuse:
            return no(self.refuse)
        if "0x" + bytes(keccak(o["appData"].encode())).hex() != o["appDataHash"]:
            return no("AppDataHashMismatch")
        message = {f["name"]: o[f["name"]] for f in COW_TYPES["Order"]} | {"appData": o["appDataHash"]}
        digest = digest712({"types": COW_TYPES, "primary_type": "Order", "domain": COW_DOMAIN, "message": message})
        if o["signingScheme"] != "eip712" or self.signed.get(o["signature"]) != (o["from"].lower(), digest):
            return no("WrongOwner")
        if o["validTo"] < self.chain.time + 60:
            return no("InsufficientValidTo")
        if o["feeAmount"] != "0":
            return no("NonZeroFee")
        uid = "0x" + (digest + bytes.fromhex(o["from"][2:]) + int(o["validTo"]).to_bytes(4, "big")).hex()
        if uid in self.orders:
            return no("DuplicatedOrder")
        sell, amount = o["sellToken"].lower(), int(o["sellAmount"])
        if self.chain.state.tokens.get(sell, {}).get(o["from"].lower(), 0) < amount:
            return no("InsufficientBalance")
        if self.chain.state.allowances.get((sell, o["from"].lower(), RELAYER), 0) < amount:
            return no("InsufficientAllowance")
        self.orders[uid] = Placed(uid, o)
        return 201, uid

    def _show(self, p: Placed) -> dict[str, Any]:
        said = {"uid": p.uid, "status": p.status if p.status != "open" or self.chain.time <= p.body["validTo"]
                else "expired", "executedFee": "0", "executedFeeToken": p.body["sellToken"]}
        if p.status == "fulfilled" and not self.fees_said:
            return said | {"status": "open"}  # its own records come a little after the chain's
        if p.status == "fulfilled":
            said |= {"executedFee": str(p.fee),
                     "executedFeeToken": p.body["sellToken" if self.fee_in_sell else "buyToken"]}
        return said

    def solve(self) -> None:
        """Fills the open orders that `prices` can fill, in the block being made."""
        for p in self.orders.values():
            o = p.body
            sell, buy = coin_at(o["sellToken"]), coin_at(o["buyToken"])
            if not self.fills or p.status != "open" or self.chain.time > o["validTo"] or not sell or not buy:
                continue
            amount = int(o["sellAmount"])
            whole = convert(sell, buy, amount, self.prices, self.worse_pct)
            fee = int(whole * self.fee_pct / 100)
            if whole - fee < int(o["buyAmount"]):
                continue
            stolen, self.steal_next = self.steal_next, None
            if self.chain.settle(p.uid, o["from"], o["sellToken"], o["buyToken"], amount, whole - fee,
                                 o["receiver"], stolen):
                p.status = "fulfilled"
                p.fee = int(amount * self.fee_pct / 100) if self.fee_in_sell else fee


# --- Privy ---

PRIVY_APP_ID = "privy-app-1"
PRIVY_SECRET = "privy-app-secret-STANDIN"
AUTH_KEY_ID = "auth-key-id-1"  # Osprey's key quorum ('osprey-signer')
POLICY_OWNER_ID = "key-quorum-1"  # 'osprey-policy-owner'
USER_QUORUM_ID = "user-quorum-1"  # the owner's own, owning the wallet
OWNER_DID = "did:privy:owner-1"
WALLET_ID = "wallet-1"
_PRIVY_PATHS = [("GET", re.compile(r"^/v1/users/([^/]+)$"), "user"),
                ("GET", re.compile(r"^/v1/wallets/([^/]+)$"), "wallet"),
                ("GET", re.compile(r"^/v1/policies/([^/]+)$"), "policy"),
                ("POST", re.compile(r"^/v1/policies$"), "new_policy"),
                ("POST", re.compile(r"^/v1/wallets/([^/]+)/rpc$"), "rpc")]


def new_auth_key() -> tuple[str, ec.EllipticCurvePublicKey]:
    """A P-256 key made here for the tests, as Privy's dashboard shows one: 'wallet-auth:' and base64 PKCS#8 DER."""
    key = ec.generate_private_key(ec.SECP256R1())
    der = key.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption())
    return "wallet-auth:" + base64.b64encode(der).decode(), key.public_key()


class FakePrivyApi:
    """Privy's server API in memory, behind an httpx.MockTransport.

    - Basic auth and privy-app-id on every request (401 otherwise).
    - The owner's user (OWNER_DID) with an embedded wallet (WALLET_ID at WALLET, owned by the owner's own quorum);
      add_signer() is what the app's addSigners does when the owner turns crypto on.
    - Policies made with POST, read with GET (with rule IDs added, as Privy answers). A policy is refused as Privy
      refused Osprey's on 2026-12-20: a rule name of 50 characters or more, or a 'reference' condition (a 24-hour
      sum) on a method other than eth_signTransaction and eth_signUserOperation.
    - eth_signTypedData_v4 and eth_sendTransaction: checks the privy-authorization-signature with Osprey's public key
      (401 when it doesn't verify), that Osprey's key is a signer on the wallet (403), then the signer's override
      policy: default deny, an ALLOW rule whose conditions all hold lets it through (400 policy_violation otherwise).
      Conditions are read as Privy read them on 2026-12-26 (the route check on the box): typed data's domain and
      message fields, {{wallet.address}}, ethereum_transaction fields, calldata decoded with the rule's ABI ('fn.arg';
      no match when the selector differs), 'in' and 'eq' on exact text, numbers compared as integers.
    - A signature stands for (the wallet, the digest) in `signed`. An allowed transaction goes to the FakeChain, its
      network fee in USDC ("sponsor" with the asset "usdc"; without it the wallet would need ETH, which it hasn't).
    - The privy-idempotency-key: a repeat gets the first answer, nothing is done again.
    - fail_next: 'connect', 'timeout' (before Privy reads it), 'lost' (done, then the answer is lost), '500' (done,
      then a 500), '429'.
    """

    def __init__(self, chain: FakeChain | None = None) -> None:
        self.chain = chain
        self.auth_key, self.public_key = new_auth_key()
        self.app_id, self.secret = PRIVY_APP_ID, PRIVY_SECRET
        self.users: dict[str, dict[str, Any]] = {OWNER_DID: self.make_user(OWNER_DID, WALLET_ID, WALLET)}
        self.wallets: dict[str, dict[str, Any]] = {WALLET_ID: {
            "id": WALLET_ID, "address": cd.checksum(WALLET), "chain_type": "ethereum", "created_at": 1,
            "owner_id": USER_QUORUM_ID, "additional_signers": [], "policy_ids": [], "exported_at": None,
            "imported_at": None}}
        self.policies: dict[str, dict[str, Any]] = {}
        self.replies: dict[str, tuple[int, dict[str, Any]]] = {}  # idempotency key -> the first answer
        self.requests: list[tuple[str, str, Any]] = []  # (method, path, JSON body) of each request
        self.sent: list[dict[str, Any]] = []  # each transaction that reached the chain
        self.fee_token = True  # Base and USDC under Fee sponsorship, Custom gas payment tokens, in the dashboard
        self.signed: dict[str, tuple[str, bytes]] = {}  # each signature -> (the wallet's address, the digest)
        self.fail_next: list[str] = []
        self.fail_sends: list[str] = []  # as fail_next, for signing requests only (rpc)
        self._n = 0

    @staticmethod
    def make_user(did: str, wallet_id: str | None, address: str) -> dict[str, Any]:
        wallet = {"type": "wallet", "id": wallet_id, "address": cd.checksum(address), "chain_type": "ethereum",
                  "chain_id": "eip155:84532", "connector_type": "embedded", "wallet_client": "privy",
                  "wallet_client_type": "privy", "wallet_index": 0, "delegated": False, "imported": False,
                  "recovery_method": "privy-v2", "user_can_sign": True, "verified_at": 1,
                  "first_verified_at": 1, "latest_verified_at": 1}
        return {"id": did, "created_at": 1, "has_accepted_terms": True, "is_guest": False, "mfa_methods": [],
                "linked_accounts": [{"type": "email", "address": "owner@example.com", "verified_at": 1}, wallet]}

    def add_signer(self, signer_id: str = AUTH_KEY_ID, policy_ids: list[str] | None = None,
                   wallet_id: str = WALLET_ID) -> None:
        signers = self.wallets[wallet_id]["additional_signers"]
        signers[:] = [s for s in signers if s["signer_id"] != signer_id]
        signers.append({"signer_id": signer_id, "override_policy_ids": list(policy_ids or [])})

    def client(self) -> httpx.Client:
        return httpx.Client(base_url=PRIVY_API, transport=httpx.MockTransport(self.handle))

    def privy(self, auth_key: str | None = None) -> Privy:
        return Privy(self.app_id, self.secret, self.auth_key if auth_key is None else auth_key, self.client(),
                     sleep=lambda _s: None)

    def rpc_requests(self) -> list[Any]:
        return [b for m, p, b in self.requests if p.endswith("/rpc")]

    # --- HTTP ---

    def handle(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        self.requests.append((request.method, request.url.path, body))
        fail = self.fail_next.pop(0) if self.fail_next else None
        if fail is None and self.fail_sends and request.url.path.endswith("/rpc"):
            fail = self.fail_sends.pop(0)
        if fail == "connect":
            raise httpx.ConnectError(f"can't connect to {request.url}", request=request)
        if fail == "timeout":
            raise httpx.ReadTimeout(f"timed out reading {request.url}", request=request)
        if fail == "429":
            return httpx.Response(429, json={"error": f"slow down, {request.url}", "code": "too_many_requests"})
        basic = "Basic " + base64.b64encode(f"{self.app_id}:{self.secret}".encode()).decode()
        if request.headers.get("authorization") != basic or request.headers.get("privy-app-id") != self.app_id:
            return httpx.Response(401, json={"error": "Invalid app ID or app secret.", "code": "invalid_credentials"})
        for method, path, name in _PRIVY_PATHS:
            m = path.match(request.url.path)
            if m and method == request.method:
                status, answer = getattr(self, "_" + name)(request, body, *[unquote(g) for g in m.groups()])
                if fail in ("lost", "500"):  # Privy did it, then the answer didn't arrive
                    if fail == "lost":
                        raise httpx.ReadTimeout(f"timed out reading {request.url}", request=request)
                    return httpx.Response(500, json={"error": f"oops at {request.url}", "code": "internal"})
                return httpx.Response(status, json=answer)
        return httpx.Response(404, json={"error": "Not found.", "code": "not_found"})

    def _user(self, request: httpx.Request, body: Any, did: str) -> tuple[int, dict[str, Any]]:
        user = self.users.get(did)
        return (200, copy.deepcopy(user)) if user else (404, {"error": f"No user {did}.", "code": "not_found"})

    def _wallet(self, request: httpx.Request, body: Any, wallet_id: str) -> tuple[int, dict[str, Any]]:
        w = self.wallets.get(wallet_id)
        return (200, copy.deepcopy(w)) if w else (404, {"error": "No wallet.", "code": "not_found"})

    def _policy(self, request: httpx.Request, body: Any, policy_id: str) -> tuple[int, dict[str, Any]]:
        p = self.policies.get(policy_id)
        return (200, copy.deepcopy(p)) if p else (404, {"error": "No policy.", "code": "not_found"})

    def _new_policy(self, request: httpx.Request, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if body.get("version") != "1.0" or body.get("chain_type") != "ethereum" or not body.get("name"):
            return 400, {"error": "Invalid policy.", "code": "invalid_policy_format"}
        for rule in body.get("rules", []):
            if not _short_lists(rule.get("conditions", [])):
                return 400, {"error": "At most 100 values in 'in'.", "code": "invalid_policy_format"}
            if len(str(rule.get("name", ""))) >= 50:
                return 400, {"error": "Rule name must be fewer than 50 characters.", "code": "invalid_policy_format"}
            if (any(c.get("field_source") == "reference" for c in rule.get("conditions", []))
                    and rule.get("method") not in ("eth_signTransaction", "eth_signUserOperation")):
                return 400, {"error": "The 'reference' field_source is only supported for the 'eth_signTransaction' "
                                      "and 'eth_signUserOperation' methods.", "code": "invalid_policy_format"}
        self._n += 1
        policy_id = f"policy-{self._n}"
        rules = [{"id": f"rule-{self._n}-{i}", **r} for i, r in enumerate(body.get("rules", []))]
        self.policies[policy_id] = {"id": policy_id, "created_at": 1, **body, "rules": rules}
        return 200, copy.deepcopy(self.policies[policy_id])

    # --- signing ---

    def _rpc(self, request: httpx.Request, body: dict[str, Any], wallet_id: str) -> tuple[int, dict[str, Any]]:
        key = request.headers.get("privy-idempotency-key")
        if key and key in self.replies:
            return self.replies[key]
        payload = {"version": 1, "method": request.method, "url": str(request.url), "body": body,
                   "headers": {"privy-app-id": request.headers["privy-app-id"],
                               **({"privy-idempotency-key": key} if key else {})}}
        try:
            self.public_key.verify(base64.b64decode(request.headers.get("privy-authorization-signature", "")),
                                   canonical_json(payload), ec.ECDSA(hashes.SHA256()))
        except (InvalidSignature, ValueError):
            return 401, {"error": "Invalid authorization signature.", "code": "invalid_authorization_signature"}
        wallet = self.wallets.get(wallet_id)
        if wallet is None:
            return 404, {"error": "No wallet.", "code": "not_found"}
        signer = next((s for s in wallet["additional_signers"] if s["signer_id"] == AUTH_KEY_ID), None)
        if signer is None:
            return 403, {"error": "Not a signer on this wallet.", "code": "unauthorized"}
        address = str(wallet["address"])
        if body.get("sponsor") is True and (refused := self._fee_refused(address)) is not None:
            return 400, {"error": refused, "code": "invalid_data"}
        answer: tuple[int, dict[str, Any]]
        if not all(self.allows(self.policies[p], body, address) for p in signer["override_policy_ids"]):
            answer = 400, {"error": "Denied by a policy.", "code": "policy_violation"}
        elif body.get("method") == "eth_signTypedData_v4":
            digest = digest712(body["params"]["typed_data"])
            signature = "0x" + (bytes(keccak(address.lower().encode() + digest)) + digest).hex() + "1b"
            self.signed[signature] = (address.lower(), digest)
            answer = 200, {"method": body["method"], "data": {"signature": signature, "encoding": "hex"}}
        elif body.get("method") == "eth_sendTransaction" and body.get("caip2") == f"eip155:{CHAIN_ID}":
            answer = self._send(body, address)
            if answer[0] != 200:
                return answer
        else:
            return 400, {"error": "Unsupported.", "code": "invalid_data"}
        if key:
            self.replies[key] = answer
        return answer

    def _fee_refused(self, address: str) -> str | None:
        """A network fee in USDC Privy won't take, in its own words; it says so before it reads the policy."""
        if not self.fee_token:
            return f"Asset usdc is not configured for gas payments on chain eip155:{CHAIN_ID}."
        if self.chain is not None and self.chain.balance(address, "USDC") == 0:
            return "ERC-20 gas sponsorship unavailable: sender has no balance of the token for ERC20 sponsorship"
        return None

    def _send(self, body: dict[str, Any], address: str) -> tuple[int, dict[str, Any]]:
        tx = body["params"]["transaction"]
        try:
            if body.get("sponsor") is not True or body.get("sponsor_options") != {"asset": "usdc"}:
                raise ValueError("insufficient funds for gas")  # it would be paid in ETH
            if self.chain is not None:
                self.chain.send(address, tx["to"], bytes.fromhex(str(tx.get("data", "0x"))[2:]))
        except ValueError as e:
            return 400, {"error": f"{e} for {address}", "code": "transaction_broadcast_failure"}
        self.sent.append(tx)
        self._n += 1
        return 200, {"method": "eth_sendTransaction", "data": {  # no hash yet: a bundler sends it later
            "hash": "", "caip2": body["caip2"], "transaction_id": f"tx-{self._n}", "user_operation_hash": "0x1"}}

    # --- the policy engine, as Osprey's policy reads it ---

    def allows(self, policy: Mapping[str, Any], body: Mapping[str, Any], wallet: str) -> bool:
        """Default deny: any ALLOW rule for the method whose conditions all hold."""
        return any(r.get("method") == body.get("method") and r.get("action") == "ALLOW"
                   and all(self._holds(c, body["params"], wallet) for c in r.get("conditions", []))
                   for r in policy.get("rules", []))

    def _holds(self, c: Mapping[str, Any], params: Mapping[str, Any], wallet: str) -> bool:
        source, name, op, want = c.get("field_source"), str(c.get("field")), c.get("operator"), c.get("value")
        data, tx = params.get("typed_data", {}), params.get("transaction", {})
        want = wallet if want == "{{wallet.address}}" else want
        if source == "ethereum_typed_data_domain":
            got = data.get("domain", {}).get(name)
        elif source == "ethereum_typed_data_message":
            read = c.get("typed_data") or {}
            same = all(read.get(k) == data.get(k) for k in ("types", "primary_type"))
            got = data.get("message", {}).get(name) if same else None
        elif source == "ethereum_transaction":
            got = {"to": tx.get("to"), "value": tx.get("value", 0), "chain_id": tx.get("chain_id"),
                        "data_byte_length": len(str(tx.get("data", "0x"))) // 2 - 1}.get(name)
        elif source == "ethereum_calldata":
            got = _decoded(c.get("abi") or [], name, str(tx.get("data", "0x")))
        else:
            return False
        if got is None:
            return False
        if op == "in":
            return isinstance(want, list) and str(got) in want
        if op == "eq":
            return str(got) == want
        try:
            a, b = int(got), int(str(want))
        except ValueError:
            return False
        return {"lte": a <= b, "lt": a < b, "gte": a >= b, "gt": a > b}.get(str(op), False)


def _short_lists(conditions: list[Any]) -> bool:
    """Privy takes at most 100 values in an 'in' condition."""
    return all(len(c.get("value") or []) <= 100
               for c in conditions if isinstance(c, dict) and c.get("operator") == "in")


def _decoded(abi: list[Mapping[str, Any]], field: str, data_hex: str) -> Any:
    """One argument of the call in `data_hex`, decoded with `abi` ('fn.arg'), or None when it isn't that call."""
    fn, _, arg = field.partition(".")
    item = next((f for f in abi if f.get("name") == fn and f.get("type") == "function"), None)
    if item is None:
        return None
    types = [i["type"] for i in item.get("inputs", [])]
    data = bytes.fromhex(data_hex[2:])
    if data[:4] != bytes(keccak(f"{fn}({','.join(types)})".encode()))[:4]:
        return None
    try:
        values = decode(types, data[4:])
    except Exception:
        return None
    names = [i.get("name") for i in item.get("inputs", [])]
    if arg not in names:
        return None
    value = values[names.index(arg)]
    return cd.checksum(value) if types[names.index(arg)] == "address" else value
