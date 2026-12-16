"""Real money for crypto: 0x quotes (realcrypto/zeroex.py) and the checks before Osprey's key signs
(realcrypto/calldata.py), against FakeZeroEx and FakeChain. No network.

Every selector is computed with keccak from the signatures in 0x-settler's source; each malicious quote is refused
with its reason; prices are checked against Coinbase; errors never show the key; the liquidity check's lines.
"""

import dataclasses
import logging
import traceback
from collections.abc import Iterator
from decimal import Decimal

import pytest
from eth_abi import encode
from eth_hash.auto import keccak
from fakes_real import (
    ALLOWANCE_HOLDER,
    ATTACKER,
    PREV_SETTLER,
    PRICES,
    SETTLER,
    VARIANTS,
    WALLET,
    ZEROX_KEY,
    FakeChain,
    FakeZeroEx,
)

from osprey_api.config import Settings, get_settings, set_settings
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import liquidity, zeroex
from osprey_api.realcrypto.coins import REAL_COINS, by_coin
from osprey_api.realcrypto.zeroex import Want, ZeroExError

USDC_COIN, ETH_COIN, BTC_COIN = REAL_COINS[:3]
SETTLERS = (SETTLER, PREV_SETTLER)


@pytest.fixture(autouse=True)
def settings() -> Iterator[None]:
    before = get_settings()
    set_settings(Settings())
    yield
    set_settings(before)


def buy_btc(usd: int = 100, slippage: int = 50) -> Want:
    return Want.buy_coin(BTC_COIN, usd * 10**6, WALLET, Decimal(50_000), slippage)


def sell_eth(qty: int = 5 * 10**16) -> Want:
    return Want.sell_coin(ETH_COIN, qty, WALLET, Decimal(2_000), 50)


# --- selectors and addresses ---

def k4(signature: str) -> str:
    return "0x" + bytes(keccak(signature.encode()))[:4].hex()


def test_selectors_are_keccak_of_0x_settlers_signatures() -> None:
    # Written out exactly as in 0x-settler's src (IAllowanceHolder.sol, ISettlerTakerSubmitted.sol, ISettlerBase.sol):
    # exec(address operator, address token, uint256 amount, address payable target, bytes data)
    # transferFrom(address token, address owner, address recipient, uint256 amount)
    # execute(AllowedSlippage{address payable recipient, IERC20 buyToken, uint256 minAmountOut}, bytes[], bytes32)
    # executeWithPermit(AllowedSlippage, bytes[], bytes32, bytes permitData)
    expected = {
        cd.EXEC: k4("exec(address,address,uint256,address,bytes)"),
        cd.AH_TRANSFER_FROM: k4("transferFrom(address,address,address,uint256)"),
        cd.EXECUTE: k4("execute((address,address,uint256),bytes[],bytes32)"),
        cd.EXECUTE_WITH_PERMIT: k4("executeWithPermit((address,address,uint256),bytes[],bytes32,bytes)"),
        cd.OWNER_OF: k4("ownerOf(uint256)"),
        cd.PREV: k4("prev(uint128)"),
    }
    for signature, selector in expected.items():
        assert "0x" + cd.selector(signature).hex() == selector
    assert len({*expected.values()}) == len(expected)
    # keccak, not SHA3-256: the well-known ERC-20 selectors and event topics.
    known = {cd.APPROVE: "0x095ea7b3", cd.TRANSFER: "0xa9059cbb", cd.TRANSFER_FROM: "0x23b872dd",
             cd.BALANCE_OF: "0x70a08231", cd.ALLOWANCE: "0xdd62ed3e", cd.DECIMALS: "0x313ce567",
             cd.SYMBOL: "0x95d89b41", cd.OWNER_OF: "0x6352211e"}
    for signature, selector in known.items():
        assert "0x" + cd.selector(signature).hex() == selector
    assert cd.topic(cd.TRANSFER_EVENT) == "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
    assert cd.topic(cd.APPROVAL_EVENT) == "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925"
    assert cd.arg_types(cd.EXECUTE_WITH_PERMIT) == ["(address,address,uint256)", "bytes[]", "bytes32", "bytes"]
    assert cd.arg_types(cd.DECIMALS) == []


def test_pinned_addresses_are_checksummed() -> None:
    # A mistyped character would break EIP-55's mixed case.
    for pinned in [cd.ALLOWANCE_HOLDER, cd.SETTLER_REGISTRY, *(c.address for c in REAL_COINS)]:
        assert cd.checksum(pinned) == pinned
    assert cd.TAKER_SUBMITTED == 2


# --- approve ---

def test_the_approve_is_exact_and_to_allowance_holder() -> None:
    tx = cd.approve_tx(USDC_COIN.address, 100 * 10**6)
    assert tx.to == USDC_COIN.address.lower() and tx.value == 0
    assert tx.data == bytes.fromhex("095ea7b3") + encode(["address", "uint256"], [ALLOWANCE_HOLDER, 100 * 10**6])
    cd.check_approve(tx, token=USDC_COIN.address, amount=100 * 10**6)
    for bad in (0, -1, 2**128, cd.UNLIMITED):
        with pytest.raises(cd.Refused):
            cd.approve_tx(USDC_COIN.address, bad)


@pytest.mark.parametrize("variant,code", [
    ("unlimited", "unlimited_approve"), ("foreign_spender", "foreign_spender"), ("wrong_token", "wrong_target"),
    ("value", "value_not_zero"), ("less", "wrong_amount"), ("transfer", "wrong_call"), ("trailing", "undecodable")])
def test_a_bad_approve_is_refused(variant: str, code: str) -> None:
    amount = 100 * 10**6
    data = bytes.fromhex("095ea7b3") + encode(["address", "uint256"], [
        ATTACKER if variant == "foreign_spender" else ALLOWANCE_HOLDER,
        cd.UNLIMITED if variant == "unlimited" else amount - 1 if variant == "less" else amount])
    if variant == "transfer":
        data = bytes.fromhex("a9059cbb") + encode(["address", "uint256"], [ATTACKER, amount])
    if variant == "trailing":
        data += b"\x00" * 32
    tx = cd.Tx(BTC_COIN.address if variant == "wrong_token" else USDC_COIN.address, data,
               1 if variant == "value" else 0)
    with pytest.raises(cd.Refused) as e:
        cd.check_approve(tx, token=USDC_COIN.address, amount=amount)
    assert e.value.code == code


# --- quotes ---

def test_a_quote_asks_0x_for_exactly_this_swap() -> None:
    fake = FakeZeroEx()
    zx = fake.client()
    zx.quote(buy_btc(slippage=80))  # asks at most REAL_MONEY_CRYPTO_SLIPPAGE_BPS (50)
    path, params, headers = fake.requests[-1]
    assert path == "/swap/allowance-holder/quote"
    assert params == {"chainId": "8453", "sellToken": USDC_COIN.address, "buyToken": BTC_COIN.address,
                      "sellAmount": str(100 * 10**6), "taker": WALLET, "slippageBps": "50"}  # no fee fields
    assert headers["0x-api-key"] == ZEROX_KEY and headers["0x-version"] == "v2"
    assert (zeroex.TIMEOUT.connect, zeroex.TIMEOUT.read) == (5, 10)
    zx.quote(buy_btc(slippage=20))
    assert fake.requests[-1][1]["slippageBps"] == "20"
    assert repr(zx) == "ZeroEx()"


@pytest.mark.parametrize("want", [buy_btc(), sell_eth()], ids=["buy BTC", "sell ETH"])
@pytest.mark.parametrize("settler", SETTLERS, ids=["current", "previous"])
def test_a_good_quote_passes_every_check(want: Want, settler: str) -> None:
    fake = FakeZeroEx()
    fake.settler = settler
    quote = fake.client().quote(want)
    checked = zeroex.validate(quote, want, SETTLERS)
    assert checked.tx.to == cd.address(cd.ALLOWANCE_HOLDER) and checked.tx.value == 0
    assert checked.settler == settler and checked.sell_amount == want.sell_amount
    assert Decimal("0.19") < checked.gap_pct < Decimal("0.21")  # FakeZeroEx is 0.2% worse than Coinbase
    assert checked.min_out == checked.buy_amount * 9_950 // 10_000  # 0.5% slippage
    assert checked.gap_pct < checked.worst_pct <= Decimal("1.5")
    assert checked.fee_amount == 0 and checked.fee_token is None


EXPECTED = {"wrong_recipient": "wrong_recipient", "wrong_buy_token": "wrong_buy_token", "wrong_target": "wrong_target",
            "not_settler": "not_settler", "operator_differs": "not_settler", "value": "value_not_zero",
            "foreign_spender": "foreign_spender", "undecodable": "undecodable", "trailing": "undecodable",
            "with_permit": "with_permit", "transfer_from": "wrong_call", "wrong_sell_token": "wrong_sell_token",
            "wrong_amount": "wrong_amount", "min_out_low": "min_out_low", "zero_min_out": "min_out_low",
            "no_actions": "undecodable", "gap": "price_gap", "echo_amount": "wrong_amount",
            "no_liquidity": "no_liquidity", "missing_tx": "quote_failed"}


@pytest.mark.parametrize("variant", VARIANTS)
def test_each_malicious_quote_is_refused(variant: str) -> None:
    fake = FakeZeroEx()
    fake.variant = variant
    want = buy_btc()
    with pytest.raises((cd.Refused, ZeroExError)) as e:
        zeroex.validate(fake.client().quote(want), want, SETTLERS)
    err = e.value
    assert isinstance(err, cd.Refused | ZeroExError) and err.code == EXPECTED[variant]


def test_every_variant_is_covered() -> None:
    assert set(EXPECTED) == set(VARIANTS)


def test_without_the_registrys_settler_nothing_passes() -> None:
    want = buy_btc()
    quote = FakeZeroEx().client().quote(want)
    for settlers in [(), (cd.ZERO_ADDRESS,)]:
        with pytest.raises(cd.Refused) as e:
            zeroex.validate(quote, want, settlers)
        assert e.value.code == "no_settler"
    with pytest.raises(cd.Refused) as e:
        zeroex.validate(quote, want, ("0x" + "44" * 20,))  # the registry moved on to another Settler
    assert e.value.code == "not_settler"


@pytest.mark.parametrize("side,worse,code", [
    ("sell", "1.2", "price_gap"), ("sell", "0.9", None),
    # better than Coinbase: a sell may get up to 5% more (Coinbase moves first in a fall), a buy no more than the gap
    ("sell", "-2", None), ("sell", "-4.9", None), ("sell", "-5.5", "price_gap"),
    ("buy", "1.2", "price_gap"), ("buy", "-0.9", None), ("buy", "-1.2", "price_gap")])
def test_the_price_is_within_the_gap_of_coinbase(side: str, worse: str, code: str | None) -> None:
    fake = FakeZeroEx()
    fake.worse_pct = Decimal(worse)
    want = sell_eth() if side == "sell" else Want.buy_coin(ETH_COIN, 100 * 10**6, WALLET, Decimal(2_000), 50)
    quote = fake.client().quote(want)
    if code is None:
        assert zeroex.validate(quote, want, SETTLERS).gap_pct < 1
        return
    with pytest.raises(cd.Refused) as e:
        zeroex.validate(quote, want, SETTLERS)
    assert e.value.code == code


def test_the_gap_and_slippage_come_from_the_settings() -> None:
    fake = FakeZeroEx()
    want = buy_btc()
    quote = fake.client().quote(want)
    set_settings(dataclasses.replace(get_settings(), real_money_crypto_max_gap_pct=0.1))
    with pytest.raises(cd.Refused) as e:
        zeroex.validate(quote, want, SETTLERS)
    assert e.value.code == "price_gap"
    # The least the wallet may get: the gap plus the slippage. Quoted 0.2% worse with 0.5% slippage: 0.7%.
    set_settings(dataclasses.replace(get_settings(), real_money_crypto_max_gap_pct=0.3))
    assert zeroex.validate(quote, want, SETTLERS).worst_pct <= Decimal("0.8")
    set_settings(dataclasses.replace(get_settings(), real_money_crypto_slippage_bps=10))
    with pytest.raises(cd.Refused) as e:
        zeroex.validate(quote, want, SETTLERS)  # 0.3% + 0.1% allowed now
    assert e.value.code == "min_out_low"


def test_a_minimum_above_the_price_is_refused() -> None:
    with pytest.raises(cd.Refused) as e:
        cd.check_price(sell_amount=10**6, sell_decimals=6, sell_usd=Decimal(1), buy_amount=100, min_out=101,
                       buy_decimals=8, buy_usd=Decimal(1_000_000), max_gap_pct=1.0, slippage_bps=50)
    assert e.value.code == "bad_quote"


def test_a_0x_fee_is_shown() -> None:
    fake = FakeZeroEx()
    fake.fee = (150_000, BTC_COIN.address)
    want = buy_btc()
    checked = zeroex.validate(fake.client().quote(want), want, SETTLERS)
    assert checked.fee_amount == 150_000 and checked.fee_token == BTC_COIN.address.lower()


def test_a_validated_quote_swaps_on_the_chain() -> None:
    zx, chain = FakeZeroEx(), FakeChain()
    chain.worse_pct = zx.worse_pct
    chain.fund(WALLET, "USDC", 100 * 10**6)
    chain.fund(WALLET, "ETH_GAS", 10**15)
    want = buy_btc()
    checked = zeroex.validate(zx.client().quote(want), want, chain.client().settlers())
    approve = cd.approve_tx(USDC_COIN.address, want.sell_amount)
    cd.check_approve(approve, token=USDC_COIN.address, amount=want.sell_amount)
    chain.send(WALLET, approve.to, approve.data, 0, 0)
    sent = chain.send(WALLET, checked.tx.to, checked.tx.data, 0, 1)
    chain.mine()
    receipt = chain.client().receipt(sent)
    assert receipt is not None and receipt.ok
    result = receipt.swap(WALLET, USDC_COIN.address, BTC_COIN.address)
    assert result.sold == want.sell_amount and result.bought == checked.buy_amount >= checked.min_out


@pytest.mark.parametrize("failure,said", [
    ("timeout", "didn't answer in time"), ("offline", "can't be reached"), (401, "refused Osprey's API key"),
    (429, "busy"), (400, "no quote"), (500, "had a problem"), ("key", "refused Osprey's API key")])
def test_0x_errors_never_show_the_key_or_url(failure: object, said: str, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    fake = FakeZeroEx()
    zx = fake.client()
    if failure == "timeout":
        fake.timeout = True
    elif failure == "offline":
        fake.offline = True
    elif failure == "key":
        fake.key = "another-key"
    else:
        assert isinstance(failure, int)
        fake.status = failure
    with pytest.raises(ZeroExError) as e:
        zx.quote(buy_btc())
    assert e.value.code == "quote_failed" and said in e.value.message
    shown = "".join(traceback.format_exception(e.value)) + caplog.text + repr(zx)
    assert ZEROX_KEY not in shown and "api.0x.org" not in shown and "sellAmount" not in shown


# --- the liquidity check ---

COINBASE = {"BTC": Decimal(50_000), "ETH": Decimal(2_000)}


def test_the_liquidity_check_passes_within_half_a_percent() -> None:
    fake, lines = FakeZeroEx(), list[str]()
    assert liquidity.check(fake.client(), COINBASE.__getitem__, FakeChain().client(), lines.append,
                           [ETH_COIN, BTC_COIN])
    assert len(lines) == 8 + 2  # BTC and ETH, buy and sell, $100 and $500; then the setting
    assert all(line.startswith("OK") and "0.20% from Coinbase, no 0x fee" in line for line in lines[:8])
    assert lines[-1] == "REAL_MONEY_CRYPTO_COINS=ETH,BTC"
    assert {p for p, _, _ in fake.requests} == {"/swap/allowance-holder/price"}  # never a quote to sign
    assert "taker" not in fake.requests[0][1]


def test_the_liquidity_check_prints_the_setting_with_the_passing_coins_only() -> None:
    aero, xrp, sol = (by_coin(c) for c in ("AERO", "XRP", "SOL"))
    assert aero is not None and xrp is not None and sol is not None
    prices = {**PRICES, "AERO": "1.20", "XRP": "2.00"}
    fake, chain, lines = FakeZeroEx(prices), FakeChain(), list[str]()
    chain.decimals[xrp.address.lower()] = 18  # cbXRP's decimals weren't confirmed: the chain says otherwise
    coinbase = {c: Decimal(v) for c, v in prices.items()}  # no Coinbase price for SOL
    assert not liquidity.check(fake.client(), coinbase.__getitem__, chain.client(), lines.append,
                               [ETH_COIN, BTC_COIN, xrp, sol, aero])
    assert "FAIL XRP (cbXRP): cbXRP's contract says cbXRP with 18 decimals, not 6. Osprey won't trade it." in lines
    assert "FAIL SOL: no Coinbase price" in lines
    assert not any(xrp.address.lower() in str(params).lower() for _, params, _ in fake.requests)  # 0x never asked
    assert lines[-2].startswith("3 of 5 coins passed.")
    assert lines[-1] == "REAL_MONEY_CRYPTO_COINS=ETH,BTC,AERO"  # the list's order, failing coins left out


def test_the_liquidity_check_fails_a_coin_the_policy_cant_carry() -> None:
    aero = by_coin("AERO")
    assert aero is not None
    prices = {**PRICES, "AERO": "1E+25"}  # its limits (4x $100 at this price) round to 0 AERO
    fake, lines = FakeZeroEx(prices), list[str]()
    coinbase = {c: Decimal(v) for c, v in prices.items()}
    assert not liquidity.check(fake.client(), coinbase.__getitem__, FakeChain().client(), lines.append,
                               [ETH_COIN, aero])
    assert any(line.startswith("FAIL AERO (AERO): ") and "round to nothing" in line for line in lines)
    assert not any(aero.address.lower() in str(params).lower() for _, params, _ in fake.requests)
    assert lines[-1] == "REAL_MONEY_CRYPTO_COINS=ETH"


def test_the_liquidity_check_fails_on_a_gap_or_no_liquidity() -> None:
    fake, lines = FakeZeroEx(), list[str]()
    fake.worse_pct = Decimal("0.6")
    fake.fee = (10, USDC_COIN.address)
    chain = FakeChain().client()
    assert not liquidity.check(fake.client(), COINBASE.__getitem__, chain, lines.append, [ETH_COIN, BTC_COIN])
    assert all(line.startswith("FAIL") and "0x fee 10 of" in line for line in lines[:8])
    assert lines[-1] == "No coin passed: keep real money for crypto off."  # never an empty setting (BTC and ETH)
    assert not any(line.startswith("REAL_MONEY_CRYPTO_COINS") for line in lines)
    fake.variant, lines = "no_liquidity", []
    assert not liquidity.check(fake.client(), COINBASE.__getitem__, chain, lines.append, [ETH_COIN, BTC_COIN])
    assert lines[0] == "FAIL ETH (WETH) buy $100: There isn't enough to trade on Base for this swap right now."


def test_the_liquidity_check_reads_every_listed_coin_by_default() -> None:
    fake, chain, lines = FakeZeroEx(), FakeChain(), list[str]()
    chain.offline = True
    assert liquidity.passing(fake.client(), COINBASE.__getitem__, chain.client(), lines.append) == []
    assert lines[0].startswith("FAIL Base mainnet")
    lines.clear()
    liquidity.check(fake.client(), COINBASE.__getitem__, FakeChain().client(), lines.append)
    assert lines[-2].startswith("2 of 35 coins passed.") and lines[-1] == "REAL_MONEY_CRYPTO_COINS=ETH,BTC"


def test_the_liquidity_check_needs_the_0x_key_and_the_rpc(monkeypatch: pytest.MonkeyPatch,
                                                         capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.delenv("ZEROX_API_KEY", raising=False)
    monkeypatch.delenv("BASE_MAINNET_RPC_URL", raising=False)
    assert liquidity.main([]) == 2
    assert "ZEROX_API_KEY and BASE_MAINNET_RPC_URL are not set" in capsys.readouterr().out
    assert by_coin("USDC") is USDC_COIN
