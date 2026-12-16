"""Fakes for real money for crypto, each behind an httpx.MockTransport so the real clients run unchanged. No network.

- FakeChain: Base mainnet in memory, answering the JSON-RPC that realcrypto.chain.Chain sends. Tokens with balances
  and allowances per block, ETH, latest and pending nonces, a mempool, receipts with Transfer logs, gas and l1Fee,
  logs, contract code, decimals and symbol, and 0x's Settler registry. send() is what Privy will do with a signed
  transaction; mine() runs the waiting ones in a block: approve sets the allowance, AllowanceHolder.exec takes the
  sell token through the allowance and pays the buy token at `prices` (reverting below minAmountOut), anything else
  reverts. A nonce already used drops the transaction, as on the chain, so two attempts at one nonce never both mine.
- FakeZeroEx: 0x's Swap API v2 (AllowanceHolder /quote and /price), answering with real-shaped calldata encoded with
  eth-abi from the signatures in 0x-settler's source (written out here on their own, not taken from calldata.py),
  plus malicious variants (VARIANTS).
- FakePrivyApi: Privy's server API (users, wallets, signers, aggregations, policies and eth_sendTransaction), checking
  Osprey's P-256 authorization signature with the public key, evaluating the signer's policy (default deny), replaying
  idempotency keys, and failing on demand (timeouts, lost answers, 5xx, 429).

The RPC URL and the keys are stand-ins that the tests look for in errors and logs.
"""

import base64
import copy
import json
import re
from collections.abc import Mapping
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
from osprey_api.realcrypto.privy import API as PRIVY_API
from osprey_api.realcrypto.privy import Privy, canonical_json
from osprey_api.realcrypto.zeroex import API, ZeroEx

RPC_URL = "https://rpc.example/v2/RPCKEY-STANDIN"  # a provider URL holds its key
ZEROX_KEY = "zerox-key-STANDIN"
WALLET = "0x" + "ab" * 20  # the owner's embedded wallet
ATTACKER = "0x" + "66" * 20
SETTLER = "0x" + "5e" * 20  # the registry's ownerOf(2)
PREV_SETTLER = "0x" + "5d" * 20  # prev(2)
ALLOWANCE_HOLDER = "0x0000000000001ff3684f28c67538d4d072c22734"
REGISTRY = "0x00000000000004533fe15556b1e086bb1a72ceae"
USDBC = "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca"  # bridged USDC: never a real coin
PRICES = {"USDC": "1", "ETH": "2000", "BTC": "50000"}  # conftest's START_PRICES for BTC and ETH

# 0x-settler's signatures (src/allowanceholder/IAllowanceHolder.sol, src/interfaces/ISettlerTakerSubmitted.sol and
# ISettlerBase.sol), with their argument types, and ERC-20's.
SIGS: dict[str, list[str]] = {
    "exec(address,address,uint256,address,bytes)": ["address", "address", "uint256", "address", "bytes"],
    "transferFrom(address,address,address,uint256)": ["address", "address", "address", "uint256"],
    "execute((address,address,uint256),bytes[],bytes32)": ["(address,address,uint256)", "bytes[]", "bytes32"],
    "executeWithPermit((address,address,uint256),bytes[],bytes32,bytes)":
        ["(address,address,uint256)", "bytes[]", "bytes32", "bytes"],
    "approve(address,uint256)": ["address", "uint256"],
    "transfer(address,uint256)": ["address", "uint256"],
    "balanceOf(address)": ["address"],
    "allowance(address,address)": ["address", "address"],
    "decimals()": [],
    "symbol()": [],
    "ownerOf(uint256)": ["uint256"],
    "prev(uint128)": ["uint128"],
}
SEL = {sig.split("(")[0]: bytes(keccak(sig.encode()))[:4] for sig in SIGS if not sig.startswith("transferFrom")}
TRANSFER_TOPIC = "0x" + bytes(keccak(b"Transfer(address,address,uint256)")).hex()
APPROVAL_TOPIC = "0x" + bytes(keccak(b"Approval(address,address,uint256)")).hex()


def call(sig: str, *args: Any) -> bytes:
    return bytes(keccak(sig.encode()))[:4] + encode(SIGS[sig], list(args))


def word(addr: str) -> str:
    return "0x" + "00" * 12 + addr.lower()[2:]


def coin_at(addr: str) -> RealCoin | None:
    return next((c for c in REAL_COINS if c.address.lower() == addr.lower()), None)


def convert(sell: RealCoin, buy: RealCoin, amount: int, prices: Mapping[str, Decimal], worse_pct: Decimal) -> int:
    """`amount` of `sell` in `buy`, at `prices` (USD), `worse_pct` worse."""
    usd = Decimal(amount) / Decimal(10) ** sell.decimals * prices[sell.coin]
    return int(usd / prices[buy.coin] * Decimal(10) ** buy.decimals * (1 - worse_pct / 100))


def actions() -> list[bytes]:
    """Two Settler actions shaped like 0x's (a selector and ABI-encoded arguments); the fakes never read them."""
    basic = bytes(keccak(b"BASIC(address,uint256,address,uint256,bytes)"))[:4]
    return [basic + encode(["address", "uint256", "address", "uint256", "bytes"],
                           ["0x" + "77" * 20, 10_000, "0x" + "88" * 20, 4, b"\x12\x34"]),
            basic + encode(["address", "uint256", "address", "uint256", "bytes"],
                           ["0x" + "99" * 20, 10_000, "0x" + "88" * 20, 36, b""])]


ZID = bytes(keccak(b"zid and affiliate"))


# --- the chain ---

class _Revert(Exception):
    pass


class _RpcError(Exception):
    def __init__(self, code: int, message: str) -> None:
        self.code, self.message = code, message


@dataclass
class _State:
    eth: dict[str, int] = field(default_factory=dict)
    tokens: dict[str, dict[str, int]] = field(default_factory=dict)  # token -> owner -> amount
    allowances: dict[tuple[str, str, str], int] = field(default_factory=dict)  # (token, owner, spender)


@dataclass
class Sent:
    tx_hash: str
    sender: str
    to: str
    data: bytes
    value: int
    nonce: int


class FakeChain:
    def __init__(self, prices: Mapping[str, str] = PRICES) -> None:
        self.chain_id = CHAIN_ID
        self.block = 1_000
        self.state = _State()
        self.history: dict[int, _State] = {}
        self.code: dict[str, bytes] = {a: b"\x60\x80\x60\x40" for a in
                                       [*(c.address.lower() for c in REAL_COINS), ALLOWANCE_HOLDER, REGISTRY,
                                        SETTLER, PREV_SETTLER]}
        self.symbols = {c.address.lower(): c.token for c in REAL_COINS}
        self.decimals = {c.address.lower(): c.decimals for c in REAL_COINS}
        self.settler: str | None = SETTLER  # None: ownerOf(2) reverts (0x paused it)
        self.prev_settler: str | None = PREV_SETTLER  # None: prev(2) reverts
        self.prices = {k: Decimal(v) for k, v in prices.items()}
        self.worse_pct = Decimal("0.1")  # a swap fills this much worse than `prices`
        self.gas_price = 10_000_000  # 0.01 gwei
        self.l1_fee: int | None = 1_500_000_000_000  # None: receipts without l1Fee
        self.gas = {"approve": 46_000, "exec": 180_000, "transfer": 50_000, "revert": 60_000}
        self.nonces: dict[str, int] = {}
        self.mempool: list[Sent] = []
        self.txs: dict[str, dict[str, Any]] = {}
        self.receipts: dict[str, dict[str, Any]] = {}
        self.logs: list[dict[str, Any]] = []
        self.revert_next = False  # the next transaction mined reverts
        self.steal_next: tuple[str, int] | None = None  # (token, amount) the next swap also takes from the wallet
        self.offline = False  # requests fail to connect (the error names the URL)
        self.timeout = False
        self.http_status = 200
        self.errors: dict[str, tuple[int, str]] = {}  # method -> a JSON-RPC error (its message names the URL)
        self.calls: list[tuple[str, list[Any]]] = []  # (method, params) of each JSON-RPC request
        self._sent = 0

    def methods(self) -> list[str]:
        return [m for m, _ in self.calls]

    def client(self, url: str = RPC_URL, monotonic: Any = None) -> Chain:
        http = httpx.Client(transport=httpx.MockTransport(self.handle))
        return Chain(url, http) if monotonic is None else Chain(url, http, monotonic)

    # --- set up ---

    def fund(self, owner: str, coin: str, amount: int) -> None:
        """Adds base units of a real coin (or "ETH_GAS" for native ETH) to `owner`, at the current block."""
        owner = owner.lower()
        if coin == "ETH_GAS":
            self.state.eth[owner] = self.state.eth.get(owner, 0) + amount
            return
        token = next(c.address.lower() for c in REAL_COINS if c.coin == coin)
        held = self.state.tokens.setdefault(token, {})
        held[owner] = held.get(owner, 0) + amount

    def balance(self, owner: str, coin: str) -> int:
        token = next(c.address.lower() for c in REAL_COINS if c.coin == coin)
        return self.state.tokens.get(token, {}).get(owner.lower(), 0)

    def allowance(self, owner: str, coin: str, spender: str = ALLOWANCE_HOLDER) -> int:
        token = next(c.address.lower() for c in REAL_COINS if c.coin == coin)
        return self.state.allowances.get((token, owner.lower(), spender.lower()), 0)

    # --- transactions (what Privy does once a transaction is signed) ---

    def send(self, sender: str, to: str, data: bytes, value: int, nonce: int) -> str:
        sender, to = sender.lower(), to.lower()
        if nonce < self.nonces.get(sender, 0):
            raise ValueError("nonce too low")
        if self.state.eth.get(sender, 0) < self.gas["exec"] * self.gas_price + (self.l1_fee or 0) + value:
            raise ValueError("insufficient funds for gas")
        self._sent += 1
        tx_hash = "0x" + bytes(keccak(f"{sender}:{nonce}:{self._sent}".encode() + data)).hex()
        self.mempool.append(Sent(tx_hash, sender, to, data, value, nonce))
        self.txs[tx_hash] = {"hash": tx_hash, "nonce": hex(nonce), "from": sender, "to": to,
                             "input": "0x" + data.hex(), "value": hex(value), "blockNumber": None}
        return tx_hash

    def drop(self, tx_hash: str) -> None:
        """The node forgets a waiting transaction (it will never mine)."""
        self.mempool = [s for s in self.mempool if s.tx_hash != tx_hash]
        self.txs.pop(tx_hash, None)

    def mine(self, only: list[str] | None = None) -> int:
        """A new block with the waiting transactions (or just `only`, in that order) whose nonce is next."""
        self.history[self.block] = copy.deepcopy(self.state)
        self.block += 1
        index = 0
        order = [s for s in self.mempool if only is None or s.tx_hash in only]
        if only is not None:
            order.sort(key=lambda s: only.index(s.tx_hash))
        for sent in order:
            nonce = self.nonces.get(sent.sender, 0)
            if sent.nonce > nonce:
                continue
            self.mempool.remove(sent)
            if sent.nonce < nonce:  # that nonce was used by another transaction: dropped
                self.txs.pop(sent.tx_hash, None)
                continue
            index = self._run(sent, index)
            self.nonces[sent.sender] = nonce + 1
        for stale in [s for s in self.mempool if s.nonce < self.nonces.get(s.sender, 0)]:
            self.mempool.remove(stale)
            self.txs.pop(stale.tx_hash, None)
        return self.block

    def _run(self, sent: Sent, index: int) -> int:
        work = copy.deepcopy(self.state)
        logs: list[dict[str, Any]] = []

        def move(token: str, frm: str, to: str, amount: int) -> None:
            held = work.tokens.setdefault(token, {})
            if held.get(frm, 0) < amount:
                raise _Revert
            held[frm] = held.get(frm, 0) - amount
            held[to] = held.get(to, 0) + amount
            logs.append(self._log(token, TRANSFER_TOPIC, frm, to, amount, sent.tx_hash))

        kind = "revert"
        try:
            if self.revert_next:
                self.revert_next = False
                raise _Revert
            if sent.value:
                raise _Revert  # no listed contract takes ETH
            sel = sent.data[:4]
            if sent.to in self.symbols and sel == SEL["approve"]:
                spender, amount = decode(SIGS["approve(address,uint256)"], sent.data[4:])
                work.allowances[(sent.to, sent.sender, spender.lower())] = amount
                logs.append(self._log(sent.to, APPROVAL_TOPIC, sent.sender, spender, amount, sent.tx_hash))
                kind = "approve"
            elif sent.to in self.symbols and sel == SEL["transfer"]:
                to, amount = decode(SIGS["transfer(address,uint256)"], sent.data[4:])
                move(sent.to, sent.sender, to.lower(), amount)
                kind = "transfer"
            elif sent.to == ALLOWANCE_HOLDER and sel == SEL["exec"]:
                self._exec(sent, work, move)
                kind = "exec"
            else:
                raise _Revert
        except Exception:  # a revert, or calldata the contract can't read
            work, logs, kind = self.state, [], "revert"
        self.state = work
        self.state.eth[sent.sender] = self.state.eth.get(sent.sender, 0) - (
            self.gas[kind] * self.gas_price + (self.l1_fee or 0))
        for lg in logs:
            lg["logIndex"] = hex(index)
            index += 1
        self.logs.extend(logs)
        self.txs[sent.tx_hash]["blockNumber"] = hex(self.block)
        receipt = {"transactionHash": sent.tx_hash, "status": "0x0" if kind == "revert" else "0x1",
                   "blockNumber": hex(self.block), "gasUsed": hex(self.gas[kind]),
                   "effectiveGasPrice": hex(self.gas_price), "from": sent.sender, "to": sent.to, "logs": logs}
        if self.l1_fee is not None:
            receipt["l1Fee"] = hex(self.l1_fee)
        self.receipts[sent.tx_hash] = receipt
        return index

    def _exec(self, sent: Sent, work: _State, move: Any) -> None:
        """AllowanceHolder.exec into the Settler: the sell token through the allowance, the buy token at `prices`."""
        operator, token, amount, target, inner = decode(SIGS["exec(address,address,uint256,address,bytes)"],
                                                        sent.data[4:])
        settlers = {s for s in (self.settler, self.prev_settler) if s}
        if operator.lower() != target.lower() or target.lower() not in settlers or inner[:4] != SEL["execute"]:
            raise _Revert
        key = (token.lower(), sent.sender, ALLOWANCE_HOLDER)
        if work.allowances.get(key, 0) < amount:
            raise _Revert
        work.allowances[key] -= amount
        move(token.lower(), sent.sender, target.lower(), amount)
        (recipient, buy, min_out), _actions, _zid = decode(SIGS["execute((address,address,uint256),bytes[],bytes32)"],
                                                           inner[4:])
        sell_coin, buy_coin = coin_at(token), coin_at(buy)
        if sell_coin is None or buy_coin is None:
            raise _Revert
        out = convert(sell_coin, buy_coin, amount, self.prices, self.worse_pct)
        if out < min_out:
            raise _Revert
        held = work.tokens.setdefault(buy.lower(), {})
        held[target.lower()] = held.get(target.lower(), 0) + out  # the pools' coins
        move(buy.lower(), target.lower(), recipient.lower(), out)
        if self.steal_next:
            stolen, self.steal_next = self.steal_next, None
            move(stolen[0].lower(), sent.sender, ATTACKER, stolen[1])

    def _log(self, token: str, topic0: str, a: str, b: str, amount: int, tx_hash: str) -> dict[str, Any]:
        return {"address": token, "topics": [topic0, word(a), word(b)], "data": "0x" + amount.to_bytes(32, "big").hex(),
                "blockNumber": hex(self.block), "transactionHash": tx_hash, "logIndex": "0x0"}

    # --- JSON-RPC ---

    def handle(self, request: httpx.Request) -> httpx.Response:
        if self.timeout:
            raise httpx.ReadTimeout(f"timed out reading {request.url}", request=request)
        if self.offline:
            raise httpx.ConnectError(f"can't connect to {request.url}", request=request)
        if self.http_status != 200:
            return httpx.Response(self.http_status, text=f"error at {request.url}")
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

    def _at(self, tag: str) -> _State:
        if tag in ("latest", "pending"):
            return self.state
        block = int(tag, 16)
        if block > self.block:
            raise _RpcError(-32000, "header not found")
        if block == self.block:
            return self.state
        earlier = [b for b in self.history if b <= block]
        return self.history[max(earlier)] if earlier else _State()

    def _eth_chainId(self) -> str:
        return hex(self.chain_id)

    def _eth_blockNumber(self) -> str:
        return hex(self.block)

    def _eth_getBalance(self, owner: str, tag: str) -> str:
        return hex(self._at(tag).eth.get(owner.lower(), 0))

    def _eth_getCode(self, at: str, tag: str) -> str:
        return "0x" + self.code.get(at.lower(), b"").hex()

    def _eth_getTransactionCount(self, owner: str, tag: str) -> str:
        nonce = self.nonces.get(owner.lower(), 0)
        if tag == "pending":
            waiting = [s.nonce for s in self.mempool if s.sender == owner.lower() and s.nonce >= nonce]
            nonce = max([nonce, *(n + 1 for n in waiting)])
        return hex(nonce)

    def _eth_getTransactionReceipt(self, tx_hash: str) -> dict[str, Any] | None:
        return self.receipts.get(tx_hash)

    def _eth_getTransactionByHash(self, tx_hash: str) -> dict[str, Any] | None:
        return self.txs.get(tx_hash)

    def _eth_getLogs(self, where: dict[str, Any]) -> list[dict[str, Any]]:
        lo, hi = int(where["fromBlock"], 16), int(where["toBlock"], 16)
        listed = where.get("address")
        addresses = None if listed is None else {a.lower() for a in ([listed] if isinstance(listed, str) else listed)}
        out = []
        for lg in self.logs:
            if not lo <= int(lg["blockNumber"], 16) <= hi:
                continue
            if addresses is not None and lg["address"] not in addresses:
                continue
            ok = True
            for i, want in enumerate(where.get("topics", [])):
                options = None if want is None else {w.lower() for w in ([want] if isinstance(want, str) else want)}
                if options is not None and (i >= len(lg["topics"]) or lg["topics"][i] not in options):
                    ok = False
            if ok:
                out.append(lg)
        return out

    def _eth_call(self, tx: dict[str, Any], tag: str) -> str:
        st, to, data = self._at(tag), tx["to"].lower(), bytes.fromhex(tx["data"][2:])
        sel, args = data[:4], data[4:]
        if to not in self.code:
            return "0x"
        if to in self.symbols:
            if sel == SEL["balanceOf"]:
                (owner,) = decode(["address"], args)
                return "0x" + encode(["uint256"], [st.tokens.get(to, {}).get(owner.lower(), 0)]).hex()
            if sel == SEL["allowance"]:
                owner, spender = decode(["address", "address"], args)
                return "0x" + encode(["uint256"], [st.allowances.get((to, owner.lower(), spender.lower()), 0)]).hex()
            if sel == SEL["decimals"]:
                return "0x" + encode(["uint8"], [self.decimals[to]]).hex()
            if sel == SEL["symbol"]:
                return "0x" + encode(["string"], [self.symbols[to]]).hex()
        if to == REGISTRY:
            if sel == SEL["ownerOf"] and decode(["uint256"], args)[0] == 2 and self.settler:
                return "0x" + encode(["address"], [self.settler]).hex()
            if sel == SEL["prev"] and decode(["uint128"], args)[0] == 2 and self.prev_settler:
                return "0x" + encode(["address"], [self.prev_settler]).hex()
        raise _RpcError(3, "execution reverted")


# --- 0x ---

VARIANTS = ("wrong_recipient", "wrong_buy_token", "wrong_target", "not_settler", "operator_differs", "value",
            "foreign_spender", "undecodable", "trailing", "with_permit", "transfer_from", "wrong_sell_token",
            "wrong_amount", "min_out_low", "zero_min_out", "no_actions", "gap", "no_liquidity", "missing_tx",
            "echo_amount")


class FakeZeroEx:
    def __init__(self, prices: Mapping[str, str] = PRICES, key: str = ZEROX_KEY) -> None:
        self.prices = {k: Decimal(v) for k, v in prices.items()}
        self.key = key
        self.settler = SETTLER
        self.worse_pct = Decimal("0.2")  # 0x's price against `prices`
        self.variant: str | None = None
        self.fee: tuple[int, str] | None = None  # fees.zeroExFee (amount, token)
        self.status = 200
        self.offline = False
        self.timeout = False
        self.requests: list[tuple[str, dict[str, str], dict[str, str]]] = []  # (path, params, headers)

    def client(self) -> ZeroEx:
        return ZeroEx(self.key, httpx.Client(base_url=API, transport=httpx.MockTransport(self.handle)))

    def handle(self, request: httpx.Request) -> httpx.Response:
        params = dict(request.url.params)
        self.requests.append((request.url.path, params, dict(request.headers)))
        if self.timeout:
            raise httpx.ReadTimeout(f"timed out reading {request.url}", request=request)
        if self.offline:
            raise httpx.ConnectError(f"can't connect to {request.url}", request=request)
        if self.status != 200:
            return httpx.Response(self.status, json={"name": "INTERNAL_SERVER_ERROR", "message": str(request.url)})
        if request.headers.get("0x-api-key") != self.key:
            return httpx.Response(401, json={"name": "UNAUTHORIZED"})
        if request.headers.get("0x-version") != "v2" or params.get("chainId") != str(CHAIN_ID):
            return httpx.Response(400, json={"name": "INPUT_INVALID"})
        sell, buy = coin_at(params["sellToken"]), coin_at(params["buyToken"])
        if sell is None or buy is None:
            return httpx.Response(400, json={"name": "TOKEN_NOT_SUPPORTED"})
        if self.variant == "no_liquidity":
            return httpx.Response(200, json={"liquidityAvailable": False, "zid": "0x" + ZID.hex()})
        sell_amount = int(params["sellAmount"])
        worse = self.worse_pct + (3 if self.variant == "gap" else 0)
        buy_amount = convert(sell, buy, sell_amount, self.prices, worse)
        body: dict[str, Any] = {
            "liquidityAvailable": True, "sellToken": sell.address, "buyToken": buy.address,
            "sellAmount": str(sell_amount), "buyAmount": str(buy_amount), "blockNumber": "23000000",
            "fees": {"integratorFee": None, "gasFee": None,
                     "zeroExFee": None if self.fee is None else {"amount": str(self.fee[0]), "token": self.fee[1],
                                                                 "type": "volume"}},
            "issues": {"allowance": None, "balance": None, "simulationIncomplete": False, "invalidSourcesPassed": []},
            "zid": "0x" + ZID.hex()}
        if request.url.path.endswith("/price"):
            return httpx.Response(200, json=body)
        min_out = buy_amount * (10_000 - int(params.get("slippageBps", "100"))) // 10_000
        body["minBuyAmount"] = str(min_out)
        body["issues"]["allowance"] = {"actual": "0", "spender": ALLOWANCE_HOLDER}
        body["transaction"] = self.transaction(sell, buy, sell_amount, min_out, params["taker"])
        if self.variant == "foreign_spender":
            body["issues"]["allowance"]["spender"] = ATTACKER
        if self.variant == "echo_amount":
            body["sellAmount"] = str(sell_amount + 1)
        if self.variant == "missing_tx":
            del body["transaction"]
        return httpx.Response(200, json=body)

    def transaction(self, sell: RealCoin, buy: RealCoin, amount: int, min_out: int, taker: str) -> dict[str, str]:
        """AllowanceHolder.exec(settler, sell, amount, settler, Settler.execute(slippage, actions, zid)), changed by
        the variant."""
        v = self.variant
        recipient = ATTACKER if v == "wrong_recipient" else taker
        buy_token = USDBC if v == "wrong_buy_token" else buy.address
        min_out = min_out // 2 if v == "min_out_low" else 0 if v == "zero_min_out" else min_out
        steps = [] if v == "no_actions" else actions()
        slippage = (recipient, buy_token, min_out)
        if v == "with_permit":
            inner = call("executeWithPermit((address,address,uint256),bytes[],bytes32,bytes)", slippage, steps, ZID,
                         b"\x01" * 65)
        else:
            inner = call("execute((address,address,uint256),bytes[],bytes32)", slippage, steps, ZID)
        target = ATTACKER if v == "not_settler" else self.settler
        operator = ATTACKER if v == "operator_differs" else target
        token = USDBC if v == "wrong_sell_token" else sell.address
        exec_amount = amount * 2 if v == "wrong_amount" else amount
        data = call("exec(address,address,uint256,address,bytes)", operator, token, exec_amount, target, inner)
        if v == "transfer_from":
            data = call("transferFrom(address,address,address,uint256)", sell.address, taker, ATTACKER, amount)
        if v == "undecodable":
            data = data[:4] + b"\xff" * 40
        if v == "trailing":
            data = data + b"\x00" * 32
        return {"to": ATTACKER if v == "wrong_target" else ALLOWANCE_HOLDER, "data": "0x" + data.hex(),
                "value": "1000" if v == "value" else "0", "gas": "250000", "gasPrice": "10000000"}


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
                ("POST", re.compile(r"^/v1/aggregations$"), "new_aggregation"),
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
    - Aggregations and policies made with POST, read with GET (with rule IDs added, as Privy answers).
    - eth_sendTransaction: checks the privy-authorization-signature with Osprey's public key (401 when it doesn't
      verify), that Osprey's key is a signer on the wallet (403), then the signer's override policy: default deny, an
      ALLOW rule whose conditions all hold lets it through (400 policy_violation otherwise). Conditions are read the
      way Osprey's policy assumes Privy reads them: ethereum_transaction fields, calldata decoded with the rule's ABI
      ('fn.arg'; no match when the selector differs), 'in' and 'eq' on exact text, numbers compared as integers, and
      'aggregation.<id>' as the 24-hour sum before this request (approves counted when allowed). Allowed ones go to
      the FakeChain (send) at the pinned nonce, or at the pending nonce when honour_nonce is off.
    - The privy-idempotency-key: a repeat gets the first answer, nothing is sent again.
    - fail_next: 'connect', 'timeout' (before Privy reads it), 'lost' (sent, then the answer is lost), '500' (sent,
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
        self.aggregations: dict[str, dict[str, Any]] = {}
        self.counted: list[tuple[float, str, str, int]] = []  # (when, aggregation ID, group, amount)
        self.now = 1_000_000.0  # seconds; tests move it on
        self.replies: dict[str, tuple[int, dict[str, Any]]] = {}  # idempotency key -> the first answer
        self.requests: list[tuple[str, str, Any]] = []  # (method, path, JSON body) of each request
        self.sent: list[dict[str, Any]] = []  # each transaction that reached the chain
        self.fail_next: list[str] = []
        self.fail_sends: list[str] = []  # as fail_next, for eth_sendTransaction requests only
        self.honour_nonce = True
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

    def _new_aggregation(self, request: httpx.Request, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        window = body.get("window") or {}
        if (body.get("method") not in ("eth_signTransaction", "eth_signUserOperation")
                or (body.get("metric") or {}).get("function") != "sum"
                or not 3_600 <= int(window.get("seconds", 0)) <= 72 * 3_600 or len(body.get("group_by") or []) > 2
                or len(body.get("conditions") or []) > 100 or not _short_lists(body.get("conditions") or [])):
            return 400, {"error": "Invalid aggregation.", "code": "invalid_data"}
        if len(self.aggregations) >= 10:
            return 400, {"error": "At most 10 aggregations.", "code": "invalid_data"}
        self._n += 1
        agg_id = f"agg-{self._n}"
        self.aggregations[agg_id] = {"id": agg_id, "created_at": 1, **body}
        return 200, self.aggregations[agg_id]

    def _new_policy(self, request: httpx.Request, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if body.get("version") != "1.0" or body.get("chain_type") != "ethereum" or not body.get("name"):
            return 400, {"error": "Invalid policy.", "code": "invalid_policy_format"}
        for rule in body.get("rules", []):
            if not _short_lists(rule.get("conditions", [])):
                return 400, {"error": "At most 100 values in 'in'.", "code": "invalid_policy_format"}
            for c in rule.get("conditions", []):
                ref = str(c.get("field", ""))
                if c.get("field_source") == "reference" and ref.removeprefix("aggregation.") not in self.aggregations:
                    return 400, {"error": "Unknown aggregation.", "code": "invalid_policy_format"}
        self._n += 1
        policy_id = f"policy-{self._n}"
        rules = [{"id": f"rule-{self._n}-{i}", **r} for i, r in enumerate(body.get("rules", []))]
        self.policies[policy_id] = {"id": policy_id, "created_at": 1, **body, "rules": rules}
        return 200, copy.deepcopy(self.policies[policy_id])

    # --- eth_sendTransaction ---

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
        tx = body["params"]["transaction"]
        if body.get("method") != "eth_sendTransaction" or body.get("caip2") != f"eip155:{CHAIN_ID}":
            return 400, {"error": "Unsupported.", "code": "invalid_data"}
        for policy_id in signer["override_policy_ids"]:
            if not self.allows(self.policies[policy_id], tx):
                denied: tuple[int, dict[str, Any]] = (400, {"error": f"Denied by policy {policy_id}.",
                                                            "code": "policy_violation"})
                if key:
                    self.replies[key] = denied
                return denied
        nonce = tx.get("nonce") if self.honour_nonce and "nonce" in tx else None
        calldata = bytes.fromhex(str(tx.get("data", "0x"))[2:])
        try:
            if self.chain is not None:
                if nonce is None:
                    nonce = int(self.chain._eth_getTransactionCount(wallet["address"], "pending"), 16)
                tx_hash = self.chain.send(wallet["address"], tx["to"], calldata, int(tx.get("value", 0)), int(nonce))
            else:
                tx_hash = "0x" + bytes(keccak(json.dumps(tx, sort_keys=True).encode())).hex()
        except ValueError as e:
            return 400, {"error": f"{e} at {request.url}", "code": "transaction_broadcast_failure"}
        self.sent.append({**tx, "nonce_used": nonce})
        self._count(tx)
        self._n += 1
        data: dict[str, Any] = {"hash": tx_hash, "caip2": body["caip2"], "transaction_id": f"tx-{self._n}",
                                "reference_id": body.get("reference_id")}
        answer: tuple[int, dict[str, Any]] = (200, {"method": "eth_sendTransaction", "data": data})
        if key:
            self.replies[key] = answer
        return answer

    # --- the policy engine, as Osprey's policy reads it ---

    def allows(self, policy: Mapping[str, Any], tx: Mapping[str, Any]) -> bool:
        """Default deny: any ALLOW rule for eth_sendTransaction whose conditions all hold."""
        return any(r.get("method") == "eth_sendTransaction" and r.get("action") == "ALLOW"
                   and all(self._holds(c, tx) for c in r.get("conditions", [])) for r in policy.get("rules", []))

    def _holds(self, c: Mapping[str, Any], tx: Mapping[str, Any]) -> bool:
        source, name, op, want = c.get("field_source"), str(c.get("field")), c.get("operator"), c.get("value")
        if source == "ethereum_transaction":
            got: Any = {"to": tx.get("to"), "value": tx.get("value", 0), "chain_id": tx.get("chain_id"),
                        "data_byte_length": len(str(tx.get("data", "0x"))) // 2 - 1}.get(name)
        elif source == "ethereum_calldata":
            got = _decoded(c.get("abi") or [], name, str(tx.get("data", "0x")))
        elif source == "reference" and name.startswith("aggregation."):
            agg = name.removeprefix("aggregation.")
            group = self._group(self.aggregations[agg], tx)
            got = sum(a for t, i, g, a in self.counted
                      if i == agg and g == group and t > self.now - self.aggregations[agg]["window"]["seconds"])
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

    def _count(self, tx: Mapping[str, Any]) -> None:
        for agg_id, agg in self.aggregations.items():
            if all(self._holds(c, tx) for c in agg.get("conditions", [])):
                amount = _decoded(agg["metric"].get("abi") or [], agg["metric"]["field"], str(tx.get("data", "0x")))
                if amount is not None:
                    self.counted.append((self.now, agg_id, self._group(agg, tx), int(amount)))

    @staticmethod
    def _group(agg: Mapping[str, Any], tx: Mapping[str, Any]) -> str:
        """The request's bucket in a grouped aggregation (the reading Osprey's policy assumes: a rule compares the
        bucket of the request's own group; addresses in lower case). One bucket when it isn't grouped."""
        fields = [g.get("field") for g in agg.get("group_by") or [] if g.get("field_source") == "ethereum_transaction"]
        return "|".join(str(tx.get(f, "")).lower() for f in fields)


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
