"""Real money for crypto: reading Base mainnet (realcrypto/chain.py) against FakeChain. No network.

The chain check (8453 or nothing), every balance and approval in one request at one block, how much of an order is
filled, the transaction that filled it (found among other traders' fills, 10 blocks at a time) and the one that approved
a coin, receipts (status, the wallet's token moves, another token leaving it), the coins' and CoW's contracts, and
errors that never show the RPC URL, which holds the provider's key.
"""

import logging
import traceback
from typing import Any

import pytest
from fakes_real import (
    ATTACKER,
    MULTICALL,
    OTHER,
    PAYMASTER,
    RELAYER,
    SETTLEMENT,
    WALLET,
    FakeChain,
    call,
)

from osprey_api.realcrypto.chain import LOG_SPAN, TIMEOUT, ChainError, OrderState
from osprey_api.realcrypto.coins import REAL_COINS, by_coin

USDC, WETH, CBBTC = (c.address.lower() for c in REAL_COINS[:3])
TOKENS = [USDC, WETH, CBBTC]
UID = "0x" + "a1" * 56
START = 200 * 10**6


def funded(usdc: int = START) -> FakeChain:
    fake = FakeChain()
    fake.fund(WALLET, "USDC", usdc)
    return fake


def buy(fake: FakeChain, uid: str = UID, usdc: int = 100 * 10**6, btc: int = 199_800, **more: Any) -> None:
    """One of the wallet's orders filled in a new block: USDC for cbBTC."""
    fake.block += 1
    fake.allow(WALLET, "USDC")
    assert fake.settle(uid, WALLET, USDC, CBBTC, usdc, btc, WALLET, **more)


def test_only_base_mainnet_is_read() -> None:
    fake = funded()
    fake.chain_id = 1
    chain = fake.client()
    with pytest.raises(ChainError) as e:
        chain.snapshot(WALLET, TOKENS)
    assert e.value.code == "wrong_chain"
    assert fake.methods() == ["eth_chainId"]  # nothing else is read
    fake.chain_id = 8453
    chain.snapshot(WALLET, TOKENS)
    chain.block_number()
    assert fake.methods().count("eth_chainId") == 2  # checked once per client, after it passes


def test_a_snapshot_is_one_request_at_one_block() -> None:
    fake = funded()
    chain = fake.client()
    chain.require_base()
    fake.mine()
    fake.fund(WALLET, "BTC", 12_345)
    fake.allow(WALLET, "BTC", 7)
    fake.allow(OTHER, "USDC")  # someone else's
    fake.state.allowances[(WETH, WALLET, ATTACKER)] = 9  # the wallet's, to someone else
    fake.calls.clear()
    snap = chain.snapshot(WALLET.upper().replace("0X", "0x"), [c.address for c in REAL_COINS[:3]])
    assert fake.methods() == ["eth_call"]
    assert (snap.block, snap.time) == (fake.block, fake.time)
    assert snap.balances == {USDC: START, WETH: 0, CBBTC: 12_345}
    assert snap.allowances == {USDC: 0, WETH: 0, CBBTC: 7}
    (params,) = [p for _, p in fake.calls]
    assert params[0]["to"] == MULTICALL and params[1] == "latest" and "value" not in params[0]
    # Every coin Osprey knows, still one request.
    fake.calls.clear()
    assert len(chain.snapshot(WALLET, [c.address for c in REAL_COINS]).balances) == len(REAL_COINS)
    assert fake.methods() == ["eth_call"]


def test_a_token_that_doesnt_answer_stops_the_snapshot() -> None:
    fake = funded()
    with pytest.raises(ChainError) as e:
        fake.client().snapshot(WALLET, [USDC, ATTACKER])  # nothing is there: not a balance of 0
    assert e.value.code == "bad_answer"


def test_how_much_of_an_order_is_filled() -> None:
    fake = funded()
    chain = fake.client()
    assert chain.order(UID) == OrderState(fake.block, fake.time, 0)
    buy(fake)
    assert chain.order(UID) == OrderState(fake.block, fake.time, 100 * 10**6)
    assert chain.order("0x" + "a2" * 56).filled == 0
    asked = [p[0]["data"] for m, p in fake.calls if m == "eth_call"]
    assert call("filledAmount(bytes)", bytes.fromhex(UID[2:])).hex() in asked[0]


def test_the_transaction_that_filled_an_order() -> None:
    fake = funded()
    chain = fake.client()
    chain.require_base()
    start = fake.block
    fake.block += LOG_SPAN  # some blocks later
    buy(fake, "0x" + "a2" * 56, usdc=20 * 10**6, btc=39_960)  # another order of the same wallet's
    buy(fake)
    fake.calls.clear()
    r = chain.fill(UID, WALLET, start, fake.block)
    assert fake.methods() == ["eth_getLogs", "eth_getLogs", "eth_getTransactionReceipt"]  # 10 blocks at a time
    assert r is not None and r.ok and r.block == fake.block
    # The settlement also filled another trader's order: only the wallet's own moves count.
    result = r.swap(WALLET, USDC, CBBTC)
    assert (result.sold, result.bought, result.foreign_out) == (100 * 10**6, 199_800, {})
    assert r.net(OTHER, CBBTC) == 7
    # Only the wallet's trades at CoW's settlement contract are asked for.
    asked = [p[0] for m, p in fake.calls if m == "eth_getLogs"]
    assert {a["address"] for a in asked} == {SETTLEMENT} and {len(a["topics"]) for a in asked} == {2}
    assert [(int(a["fromBlock"], 16), int(a["toBlock"], 16)) for a in asked] == [
        (start, start + LOG_SPAN - 1), (start + LOG_SPAN, fake.block)]
    assert chain.fill(UID, WALLET, start, fake.block - 1) is None  # not in these blocks
    assert chain.fill("0x" + "a3" * 56, WALLET, start, fake.block) is None
    fake.hide_logs = True  # the node is behind
    assert chain.fill(UID, WALLET, start, fake.block) is None


def test_the_transaction_that_approved_a_coin() -> None:
    fake = funded()
    chain = fake.client()
    start = fake.block
    fake.send(WALLET, USDC, call("approve(address,uint256)", ATTACKER, 5))  # to someone else: not it
    tx = fake.send(WALLET, USDC, call("approve(address,uint256)", RELAYER, 2**256 - 1))
    fake.mine()
    r = chain.approval(USDC, WALLET, start, fake.block)
    assert r is not None and r.ok and r.tx_hash == tx
    assert [(lg.event, lg.a, lg.b) for lg in r.logs] == [("approval", WALLET, RELAYER), ("transfer", WALLET, PAYMASTER)]
    assert r.net(WALLET, USDC) == -fake.fee_usdc  # its network fee, in USDC
    assert chain.approval(WETH, WALLET, start, fake.block) is None
    assert chain.approval(USDC, OTHER, start, fake.block) is None


def test_a_revert_moves_nothing_but_its_fee() -> None:
    fake = funded()
    fake.revert_next = True
    tx = fake.send(WALLET, USDC, call("approve(address,uint256)", RELAYER, 1))
    assert fake.client().receipt(tx) is None  # not mined yet
    fake.mine()
    r = fake.client().receipt(tx)
    assert r is not None and not r.ok
    assert fake.allowance(WALLET, "USDC") == 0 and r.net(WALLET, USDC) == -fake.fee_usdc


def test_another_token_leaving_the_wallet_is_flagged() -> None:
    fake = funded()
    fake.fund(WALLET, "ETH", 5 * 10**17)
    start = fake.block
    buy(fake, steal=(WETH, 10**17))
    r = fake.client().fill(UID, WALLET, start, fake.block)
    assert r is not None and r.swap(WALLET, USDC, CBBTC).foreign_out == {WETH: 10**17}
    # So is the coin being bought, when more of it leaves than comes in.
    fake.fund(WALLET, "BTC", 10**6)
    buy(fake, "0x" + "a4" * 56, steal=(CBBTC, 200_800))
    r = fake.client().fill("0x" + "a4" * 56, WALLET, fake.block, fake.block)
    assert r is not None
    assert (r.swap(WALLET, USDC, CBBTC).bought, r.swap(WALLET, USDC, CBBTC).foreign_out) == (0, {CBBTC: 1_000})


def test_the_coins_contracts_are_checked() -> None:
    fake = FakeChain()
    chain = fake.client()
    assert chain.coin_problems(REAL_COINS) == {}
    assert fake.methods() == ["eth_chainId", "eth_call"]  # every coin in one request
    fake.decimals[CBBTC] = 18
    fake.symbols[WETH] = "WETH9"
    del fake.symbols[USDC]
    coins = {name: by_coin(name) for name in ("USDC", "ETH", "BTC")}
    assert chain.coin_problems(REAL_COINS) == {
        "USDC": f"USDC isn't a token at {coins['USDC'].address} on Base.",  # type: ignore[union-attr]
        "ETH": "WETH's contract says WETH9 with 18 decimals, not 18.",
        "BTC": "cbBTC's contract says cbBTC with 18 decimals, not 8."}


def test_cows_contracts_are_the_ones_osprey_signs_for() -> None:
    fake = FakeChain()
    chain = fake.client()
    assert chain.exchange_problem() is None
    problem = "CoW Protocol's contracts on Base aren't the ones Osprey knows, so nothing is swapped."
    fake.relayer = ATTACKER
    assert chain.exchange_problem() == problem
    fake.relayer, fake.separator = RELAYER, b"\x01" * 32  # another chain's domain, say
    assert chain.exchange_problem() == problem


@pytest.mark.parametrize("failure", ["offline", "timeout", "http", "rpc_error", "bad_answer"])
def test_errors_never_show_the_rpc_url(failure: str, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    fake = FakeChain()
    chain = fake.client()
    if failure == "offline":
        fake.offline = True
    elif failure == "timeout":
        fake.timeout = True
    elif failure == "http":
        fake.http_status = 500
    elif failure == "rpc_error":
        fake.errors["eth_chainId"] = (-32000, "limit exceeded")
    else:
        fake.__dict__["_eth_chainId"] = lambda: 8453  # not hex text
    with pytest.raises(ChainError) as e:
        chain.block_number()
    assert e.value.code == {"offline": "chain_offline", "timeout": "chain_offline", "http": "chain_offline",
                            "rpc_error": "chain_error", "bad_answer": "bad_answer"}[failure]
    shown = "".join(traceback.format_exception(e.value)) + caplog.text + repr(chain) + e.value.message
    assert "RPCKEY-STANDIN" not in shown and "rpc.example" not in shown
    assert e.value.__cause__ is None
    assert (TIMEOUT.connect, TIMEOUT.read) == (5, 10)


def test_answers_that_make_no_sense_are_refused() -> None:
    fake = funded()
    chain = fake.client()
    chain.require_base()
    answers: list[tuple[str, Any, Any]] = [
        ("_eth_call", "0x", lambda: chain.snapshot(WALLET, TOKENS)),
        ("_eth_call", "nonsense", lambda: chain.order(UID)),
        ("_eth_getLogs", {"not": "a list"}, lambda: chain.fill(UID, WALLET, 1, 2)),
        ("_eth_getLogs", [{"data": "0x01", "transactionHash": "0x1"}], lambda: chain.fill(UID, WALLET, 1, 2)),
        ("_eth_getTransactionReceipt", {"status": "0x1"}, lambda: chain.receipt("0x1"))]
    for method, answer, ask in answers:
        fake.__dict__[method] = lambda *_a, answer=answer: answer
        with pytest.raises(ChainError) as e:
            ask()
        assert e.value.code == "bad_answer", method
        del fake.__dict__[method]
    fake.errors["eth_call"] = (3, "execution reverted")
    with pytest.raises(ChainError) as e:
        chain.order(UID)
    assert e.value.code == "reverted"
