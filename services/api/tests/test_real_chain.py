"""Real money for crypto: reading Base mainnet (realcrypto/chain.py) against FakeChain. No network.

The chain check (8453 or nothing), balances and allowances at one block, nonces, receipts (status, the wallet's
token moves, gas plus l1Fee, a foreign token leaving the wallet), dropped and replaced transactions, the wallet's
logs, the coins' contracts, 0x's Settler registry (kept 10 minutes; paused means nothing is signed), and errors that
never show the RPC URL, which holds the provider's key.
"""

import hashlib
import logging
import traceback

import pytest
from fakes_real import ALLOWANCE_HOLDER, PREV_SETTLER, SETTLER, WALLET, FakeChain, call

from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto.chain import LOG_SPAN, SETTLER_TTL, TIMEOUT, ChainError
from osprey_api.realcrypto.coins import REAL_COINS, by_coin

USDC, WETH, CBBTC = (c.address.lower() for c in REAL_COINS[:3])
TOKENS = [USDC, WETH, CBBTC]
ETH = 10**15  # 0.001 ETH for fees


def funded(usdc: int = 200 * 10**6) -> FakeChain:
    fake = FakeChain()
    fake.fund(WALLET, "USDC", usdc)
    fake.fund(WALLET, "ETH_GAS", ETH)
    return fake


def swap_usdc_for_btc(fake: FakeChain, amount: int, min_out: int = 1, nonce: int = 0) -> tuple[str, str]:
    """Approve then exec through the Settler, the way Osprey's key will (fake calldata, real shape)."""
    approve = fake.send(WALLET, USDC, call("approve(address,uint256)", ALLOWANCE_HOLDER, amount), 0, nonce)
    inner = call("execute((address,address,uint256),bytes[],bytes32)", (WALLET, CBBTC, min_out), [b"\x01"],
                 b"\x00" * 32)
    swap = fake.send(WALLET, ALLOWANCE_HOLDER, call("exec(address,address,uint256,address,bytes)", SETTLER, USDC,
                                                    amount, SETTLER, inner), 0, nonce + 1)
    fake.mine()
    return approve, swap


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


def test_snapshot_reads_every_balance_at_one_block() -> None:
    fake = funded()
    chain = fake.client()
    before = fake.block
    fake.mine()
    fake.fund(WALLET, "BTC", 12_345)
    snap = chain.snapshot(WALLET, [c.address for c in REAL_COINS[:3]])
    assert snap.block == before + 1
    assert snap.eth_wei == ETH
    assert snap.balances == {USDC: 200 * 10**6, WETH: 0, CBBTC: 12_345}
    assert snap.allowances == {USDC: 0, WETH: 0, CBBTC: 0}
    tags = {params[-1] for method, params in fake.calls if method in ("eth_call", "eth_getBalance")}
    assert tags == {hex(snap.block)}
    # An earlier block still reads as it was.
    assert chain.token_balance(CBBTC, WALLET, before) == 0
    assert chain.token_balance(CBBTC, WALLET, snap.block) == 12_345


def test_nonces_latest_and_pending() -> None:
    fake = funded()
    chain = fake.client()
    assert chain.nonces(WALLET) == (0, 0)
    fake.send(WALLET, USDC, call("approve(address,uint256)", ALLOWANCE_HOLDER, 5), 0, 0)
    assert chain.nonces(WALLET) == (0, 1)
    fake.mine()
    assert chain.nonces(WALLET) == (1, 1)


def test_a_swap_receipt_gives_the_moves_and_the_fee_with_l1() -> None:
    fake = funded()
    chain = fake.client()
    approve, swap = swap_usdc_for_btc(fake, 100 * 10**6)
    first = chain.receipt(approve)
    assert first is not None and first.ok
    assert [(lg.event, lg.a, lg.b, lg.amount) for lg in first.logs] == [
        ("approval", WALLET, ALLOWANCE_HOLDER, 100 * 10**6)]
    r = chain.receipt(swap)
    assert r is not None and r.ok
    result = r.swap(WALLET, USDC, CBBTC)
    btc = by_coin("BTC")
    assert btc is not None
    assert result.sold == 100 * 10**6
    assert result.bought == fake.balance(WALLET, "BTC") > 0  # $100 at $50,000, 0.1% worse: 199,800 sats
    assert result.bought == 199_800
    assert result.fee_wei == 180_000 * fake.gas_price + 1_500_000_000_000 == r.fee_wei
    assert r.l1_fee == 1_500_000_000_000
    assert result.foreign_out == {}
    assert chain.allowance(USDC, WALLET) == 0  # the exact approval was used up


def test_a_receipt_without_l1_fee_counts_gas_only() -> None:
    fake = funded()
    fake.l1_fee = None
    _, swap = swap_usdc_for_btc(fake, 10 * 10**6)
    r = fake.client().receipt(swap)
    assert r is not None and r.l1_fee is None and r.fee_wei == 180_000 * fake.gas_price


def test_a_revert_moves_nothing_but_costs_gas() -> None:
    fake = funded()
    chain = fake.client()
    # Below the minimum: the Settler reverts.
    _, swap = swap_usdc_for_btc(fake, 100 * 10**6, min_out=10**8)
    r = chain.receipt(swap)
    assert r is not None and not r.ok and r.logs == ()
    assert r.swap(WALLET, USDC, CBBTC).sold == r.swap(WALLET, USDC, CBBTC).bought == 0
    assert r.fee_wei == 60_000 * fake.gas_price + 1_500_000_000_000
    assert fake.balance(WALLET, "USDC") == 200 * 10**6
    assert chain.eth_balance(WALLET) < ETH


def test_another_token_leaving_the_wallet_is_flagged() -> None:
    fake = funded()
    fake.fund(WALLET, "ETH", 5 * 10**17)
    fake.steal_next = (WETH, 10**17)
    _, swap = swap_usdc_for_btc(fake, 100 * 10**6)
    r = fake.client().receipt(swap)
    assert r is not None and r.ok
    assert r.swap(WALLET, USDC, CBBTC).foreign_out == {WETH: 10**17}


def test_dropped_and_replaced_transactions() -> None:
    fake = funded()
    chain = fake.client()
    data = call("approve(address,uint256)", ALLOWANCE_HOLDER, 7)
    dropped = fake.send(WALLET, USDC, data, 0, 0)
    pending = chain.transaction(dropped)
    assert pending is not None and pending.block is None and pending.nonce == 0
    assert pending.data_sha256 == hashlib.sha256(data).hexdigest()  # matched against the sign log's hash
    fake.drop(dropped)
    assert chain.transaction(dropped) is None and chain.receipt(dropped) is None
    # Two attempts at one nonce: the first to mine wins, the other can never mine.
    first = fake.send(WALLET, USDC, data, 0, 0)
    second = fake.send(WALLET, USDC, call("approve(address,uint256)", ALLOWANCE_HOLDER, 8), 0, 0)
    fake.mine([second])
    fake.mine()
    assert chain.receipt(second) is not None and chain.receipt(first) is None
    assert chain.transaction(first) is None
    assert chain.nonces(WALLET) == (1, 1)
    assert fake.allowance(WALLET, "USDC") == 8
    with pytest.raises(ValueError, match="nonce too low"):
        fake.send(WALLET, USDC, data, 0, 0)


def test_the_wallets_own_logs_in_chunks() -> None:
    fake = funded()
    chain = fake.client()
    start = fake.block
    fake.block += 2 * LOG_SPAN  # a long way back
    approve, swap = swap_usdc_for_btc(fake, 50 * 10**6)
    fake.calls.clear()
    found = chain.logs_from(WALLET, start)
    assert fake.methods().count("eth_getLogs") == 3
    # The approval and the USDC leaving the wallet; the cbBTC coming in is the Settler's Transfer "from".
    assert [(lg.event, lg.token, lg.tx_hash) for lg in found] == [("approval", USDC, approve), ("transfer", USDC, swap)]
    assert chain.logs_from(WALLET, start, tokens=[CBBTC]) == []


def test_the_coins_contracts_are_checked() -> None:
    fake = FakeChain()
    chain = fake.client()
    assert chain.coin_problems(REAL_COINS) == {}
    fake.decimals[CBBTC] = 18
    fake.symbols[WETH] = "WETH9"
    del fake.code[USDC]
    problems = chain.coin_problems(REAL_COINS)
    assert set(problems) == {"USDC", "ETH", "BTC"}
    assert "no contract" in problems["USDC"] and "18 decimals" in problems["BTC"] and "WETH9" in problems["ETH"]


def test_the_settler_registry_is_read_and_kept_ten_minutes() -> None:
    fake = FakeChain()
    clock = [0.0]
    chain = fake.client(monotonic=lambda: clock[0])
    assert chain.settlers() == (SETTLER, PREV_SETTLER)
    calls = fake.methods().count("eth_call")
    fake.settler = "0x" + "44" * 20
    clock[0] += SETTLER_TTL - 1
    assert chain.settlers() == (SETTLER, PREV_SETTLER)
    assert fake.methods().count("eth_call") == calls
    clock[0] += 2
    assert chain.settlers() == ("0x" + "44" * 20, PREV_SETTLER)
    # Asked with ownerOf(2) and prev(2) at the registry.
    asked = [params[0] for method, params in fake.calls if method == "eth_call"]
    assert {a["to"] for a in asked} == {cd.address(cd.SETTLER_REGISTRY)}
    assert {a["data"] for a in asked} == {"0x" + call("ownerOf(uint256)", 2).hex(),
                                          "0x" + call("prev(uint128)", 2).hex()}


def test_a_paused_settler_or_no_previous_one() -> None:
    fake = FakeChain()
    fake.prev_settler = None
    assert fake.client().settlers() == (SETTLER,)
    fake.settler = None
    chain = fake.client()
    with pytest.raises(ChainError) as e:
        chain.settlers()
    assert e.value.code == "settler_paused"
    fake.settler = SETTLER
    assert chain.settlers() == (SETTLER,)  # a failure isn't kept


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


def test_a_revert_on_a_read_is_its_own_code() -> None:
    fake = FakeChain()
    with pytest.raises(ChainError) as e:
        fake.client().decimals(ALLOWANCE_HOLDER)  # not a token: the fake reverts
    assert e.value.code == "reverted"
