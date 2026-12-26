"""Real money for crypto: orders at CoW Protocol (realcrypto/cow.py) and the calls Osprey reads and builds
(realcrypto/calldata.py), against FakeCow and FakeChain. No network.

The selectors and pinned addresses; exactly what is signed (a known answer, checked with another library, and the fake's
own digest); what is posted; which refusals are final and which pass by themselves; the least a wallet takes; CoW's fee
and prices; the liquidity check's lines; errors that show no raw answer.
"""

import json
import logging
from collections.abc import Iterator
from dataclasses import replace
from decimal import Decimal

import pytest
from eth_hash.auto import keccak
from fakes_real import (
    ATTACKER,
    COW_DOMAIN,
    COW_TYPES,
    MULTICALL,
    PRICES,
    RELAYER,
    SETTLEMENT,
    WALLET,
    FakeChain,
    FakeCow,
    call,
    digest712,
)

from osprey_api.config import Settings, get_settings, set_settings
from osprey_api.realcrypto import calldata as cd
from osprey_api.realcrypto import cow as cw
from osprey_api.realcrypto import liquidity
from osprey_api.realcrypto.coins import REAL_COINS, RealCoin
from osprey_api.realcrypto.cow import Cow, CowError, Order

USDC, ETH, BTC = REAL_COINS[:3]


@pytest.fixture(autouse=True)
def settings() -> Iterator[None]:
    before = get_settings()
    set_settings(Settings())
    yield
    set_settings(before)


# --- selectors, addresses and the one transaction ---

def test_selectors_topics_and_addresses() -> None:
    # keccak, not SHA3-256: the well-known ERC-20 selectors and event topics.
    known = {cd.APPROVE: "095ea7b3", cd.BALANCE_OF: "70a08231", cd.ALLOWANCE: "dd62ed3e", cd.DECIMALS: "313ce567",
             cd.SYMBOL: "95d89b41", cd.AGGREGATE: "82ad56cb", cd.DOMAIN_SEPARATOR: "f698da25"}
    assert {s: cd.selector(s).hex() for s in known} == known
    assert cd.topic(cd.TRANSFER_EVENT) == "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
    assert cd.topic(cd.APPROVAL_EVENT) == "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925"
    # CoW's and Multicall3's addresses, as their docs have them (the mixed case is a checksum: copied right).
    assert [cd.address(a) for a in (cd.SETTLEMENT, cd.RELAYER, cd.MULTICALL)] == [SETTLEMENT, RELAYER, MULTICALL]
    for a in (cd.SETTLEMENT, cd.RELAYER, cd.MULTICALL, *(c.address for c in REAL_COINS)):
        assert cd.checksum(a) == a


def test_the_only_transaction_approves_cows_relayer() -> None:
    tx = cd.approve_tx(BTC.address)
    assert (tx.to, tx.value) == (BTC.address.lower(), 0)
    assert tx.data == call("approve(address,uint256)", RELAYER, 2**256 - 1)
    assert tx.data_hex == "0x" + tx.data.hex()
    with pytest.raises(cd.Refused):
        cd.approve_tx("0x123")


@pytest.mark.parametrize("bad", ["0x" + "12" * 19, "12" * 20, "0x" + "zz" * 20, b"\x01" * 32, b"\x00" * 31])
def test_an_address_that_isnt_one_is_refused(bad: str | bytes) -> None:
    with pytest.raises(cd.Refused):
        cd.address(bad)


# --- what is signed ---

def test_an_order_is_signed_as_cow_reads_it() -> None:
    """The known answer was worked out with eth_account (encode_typed_data) on 2026-12-26; Privy's signature of an order
    like it, made on the box that day, came back to the wallet's address."""
    order = Order(USDC, BTC, 50_000_000, 98_400, "0xa23092dc2d02d4f40c549c2db4e665c69b62c025", 1_798_297_058)
    assert order.digest().hex() == "4dbf19f526a931c8c38a6da5a144ecf1f08bd624729be62be081321eace9a1a4"
    assert order.uid() == ("0x4dbf19f526a931c8c38a6da5a144ecf1f08bd624729be62be081321eace9a1a4"
                           "a23092dc2d02d4f40c549c2db4e665c69b62c0256b2fd5e2")
    assert cw.SEPARATOR.hex() == "d72ffa789b6fae41254d0b5a13e6e1e92ed947ec6a251edf1cf0b6c02c257b4b"
    data = order.typed_data()
    assert (data["domain"], data["types"], data["primary_type"]) == (COW_DOMAIN | {
        "verifyingContract": cd.SETTLEMENT}, COW_TYPES, "Order")
    assert digest712(data) == order.digest()  # the fake's own reading of EIP-712
    assert data["message"] == {
        "sellToken": USDC.address, "buyToken": BTC.address, "receiver": "0xA23092dc2D02D4F40c549C2dB4e665C69b62C025",
        "sellAmount": "50000000", "buyAmount": "98400", "validTo": 1_798_297_058, "appData": cw.APP_HASH,
        "feeAmount": "0", "kind": "sell", "partiallyFillable": False, "sellTokenBalance": "erc20",
        "buyTokenBalance": "erc20"}


def test_osprey_s_app_data_says_who_and_nothing_else() -> None:
    assert json.loads(cw.APP_DATA) == {"appCode": "Osprey", "metadata": {}, "version": "1.3.0"}  # no hooks, no fee
    assert cw.APP_HASH == "0x" + bytes(keccak(cw.APP_DATA.encode())).hex()
    assert cw.APP_HASH == "0xd802ff29403821dc22847ceccc52573bd79ffceeaabd96a478052c6b3e278854"


def test_any_change_makes_another_order() -> None:
    order = Order(USDC, BTC, 50_000_000, 98_400, WALLET, 1_798_297_058)
    others = [replace(order, sell=ETH), replace(order, buy=ETH), replace(order, sell_amount=50_000_001),
              replace(order, least=98_399), replace(order, wallet=ATTACKER), replace(order, valid_to=1_798_297_059)]
    assert len({o.uid() for o in [order, *others]}) == 7
    assert len({o.digest() for o in [order, *others]}) == 7


# --- the least a wallet takes ---

def test_the_floor_is_coinbases_price_less_the_gap_and_the_network_fee() -> None:
    # 100 USDC of BTC at 50,000: 100 - 1.5% - 0.05 = 98.45 USD.
    assert cw.floor(USDC, BTC, 100 * 10**6, Decimal(50_000)) == 196_900
    # 0.05 ETH at 2,000: 100 USD too, in USDC.
    assert cw.floor(ETH, USDC, 5 * 10**16, Decimal(2_000)) == 98_450_000
    set_settings(replace(Settings(), real_money_crypto_max_gap_pct=3.0))
    assert cw.floor(USDC, BTC, 100 * 10**6, Decimal(50_000)) == 193_900
    # Too small to be worth its network fee: 0, which is never signed.
    assert cw.floor(USDC, BTC, 50_000, Decimal(50_000)) == 0
    assert cw.floor(BTC, USDC, 1, Decimal(50_000)) == 0


# --- placing it ---

class Exchange:
    """A wallet with 200 USDC approved to CoW, and orders signed the way Privy signs them."""

    def __init__(self) -> None:
        self.chain = FakeChain()
        self.chain.fund(WALLET, "USDC", 200 * 10**6)
        self.chain.allow(WALLET, "USDC")
        self.signed: dict[str, tuple[str, bytes]] = {}
        self.fake = FakeCow(self.chain, self.signed)
        self.cow = self.fake.client()

    def order(self, usdc: int = 100 * 10**6, least: int = 196_900, lasts: int = 90) -> Order:
        return Order(USDC, BTC, usdc, least, WALLET, self.chain.time + lasts)

    def sign(self, order: Order) -> str:
        signature = "0x" + order.digest().hex() * 2 + "1b"
        self.signed[signature] = (WALLET, digest712(order.typed_data()))
        return signature


def test_what_is_posted() -> None:
    x = Exchange()
    order = x.order()
    signature = x.sign(order)
    x.cow.post(order, signature)
    (body,) = x.fake.posts()
    message = order.message()
    assert body == message | {"appData": cw.APP_DATA, "appDataHash": cw.APP_HASH, "from": cd.checksum(WALLET),
                              "signingScheme": "eip712", "signature": signature}
    assert list(x.fake.orders) == [order.uid()]  # CoW gives it the UID Osprey worked out
    x.chain.mine()
    assert x.chain.state.filled[order.uid()] == 100 * 10**6
    # Posted again (its first answer was lost, say): CoW has it, so that is fine too.
    x.cow.post(order, signature)
    assert len(x.fake.orders) == 1


def test_which_refusals_are_final() -> None:
    def refused(x: Exchange, order: Order, signature: str | None = None) -> bool:
        with pytest.raises(CowError) as e:
            x.cow.post(order, signature or x.sign(order))
        assert e.value.message in ("The exchange on Base is busy right now.",
                                   "The exchange on Base didn't take the order, so nothing was swapped.",
                                   "The exchange on Base can't be reached right now.")
        return e.value.final

    x = Exchange()
    assert refused(x, x.order(), "0x" + "11" * 65)  # not the wallet's signature
    assert refused(x, x.order(lasts=30))  # over too soon
    x.fake.refuse = "UnsupportedToken"
    assert refused(x, x.order())
    x.fake.refuse = None
    # These pass by themselves: the same order is posted again.
    assert not refused(x, x.order(usdc=201 * 10**6))  # CoW's node hasn't seen the money
    x.chain.allow(WALLET, "USDC", 0)
    assert not refused(x, x.order())  # nor the approval
    for status in (429, 500, 503):
        x.fake.status = status
        assert not refused(x, x.order())
    x.fake.status, x.fake.offline = 200, True
    assert not refused(x, x.order())
    assert x.fake.orders == {}


def test_errors_and_logs_never_show_cows_words(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG, logger="osprey_api")
    x = Exchange()
    for name, value in (("status", 500), ("status", 403), ("offline", True), ("refuse", "Odd<Kind>")):
        setattr(x.fake, name, value)
        with pytest.raises(CowError) as e:
            x.cow.post(x.order(), "0xSECRET-SIGNATURE")
        shown = f"{e.value}{e.value!r}{caplog.text}"
        for text in ("oops", "why", "Odd<Kind>", "SECRET-SIGNATURE", WALLET, cd.checksum(WALLET)):
            assert text not in shown, (name, text)
        assert e.value.__cause__ is None
        x.fake.status, x.fake.offline, x.fake.refuse = 200, False, None


# --- what CoW says afterwards ---

def test_cows_fee_for_a_filled_order() -> None:
    x = Exchange()
    order = x.order()
    x.cow.post(order, x.sign(order))
    assert x.cow.fee(order.uid()) is None  # not filled yet
    x.fake.fees_said = False
    x.chain.mine()
    assert x.cow.fee(order.uid()) is None  # filled, but CoW doesn't say so yet
    x.fake.fees_said = True
    assert x.cow.fee(order.uid()) == (399, BTC.address.lower())  # 0.2% of 199,800
    x.fake.fee_in_sell = True
    assert x.cow.fee(order.uid()) is not None and x.cow.fee(order.uid())[1] == USDC.address.lower()  # type: ignore[index]
    assert x.cow.fee("0x" + "ab" * 56) is None  # an order CoW doesn't know
    x.fake.offline = True
    assert x.cow.fee(order.uid()) is None


def test_prices_as_cow_sees_them() -> None:
    x = Exchange()
    waits: list[float] = []
    cow = Cow(x.cow._client, sleep=waits.append)
    prices = cow.prices([ETH, BTC])
    assert {c: round(p, 6) for c, p in prices.items()} == {"ETH": 2_000, "BTC": 50_000}
    assert waits == [cw.PAUSE] * 2 and 1 / cw.PAUSE < 5  # CoW allows 5 requests a second
    assert [p for m, p, _ in x.fake.requests] == [f"/token/{c.address}/native_price" for c in (USDC, ETH, BTC)]
    x.fake.no_price = {BTC.address.lower()}
    assert set(cow.prices([ETH, BTC])) == {"ETH"}
    gap = cw.gap_pct({"BTC": Decimal(50_500)}, "BTC", Decimal(50_000))
    assert gap == 1 and cw.gap_pct({}, "BTC", Decimal(50_000)) is None
    x.fake.status = 429
    with pytest.raises(CowError, match="busy"):
        cow.prices([ETH])


# --- the liquidity check the owner runs ---

def liquidity_run(x: Exchange, coinbase: dict[str, str] | None = None) -> tuple[bool, list[str]]:
    out: list[str] = []
    quoted = {**PRICES, **(coinbase or {})}
    ok = liquidity.check(x.cow, lambda c: Decimal(quoted[c]), x.chain.client(), out.append, [ETH, BTC])
    return ok, out


def test_the_liquidity_check() -> None:
    x = Exchange()
    assert liquidity_run(x) == (True, [
        "OK   ETH (WETH): +0.00% from Coinbase", "OK   BTC (cbBTC): +0.00% from Coinbase",
        "2 of 2 coins passed. Only these can be bought (privy-policy.sh saves the line below):",
        "REAL_MONEY_CRYPTO_COINS=ETH,BTC"])
    # More than 1% away, either way.
    ok, out = liquidity_run(x, {"ETH": "1975", "BTC": "50600"})
    assert not ok and out == ["FAIL ETH (WETH): +1.27% from Coinbase", "FAIL BTC (cbBTC): -1.19% from Coinbase",
                              "No coin passed: keep real money for crypto off."]
    # Nobody trades it, Coinbase has no price, or its contract isn't the pinned one.
    x.fake.no_price = {ETH.address.lower()}
    ok, out = liquidity_run(x)
    assert not ok and out[0] == "FAIL ETH (WETH): nobody trades it at CoW Protocol"
    assert out[-1] == "REAL_MONEY_CRYPTO_COINS=BTC"
    x.fake.no_price = set()
    x.chain.decimals[ETH.address.lower()] = 8
    ok, out = liquidity_run(x)
    assert not ok and out[0] == ("FAIL ETH (WETH): WETH's contract says WETH with 8 decimals, not 18. Osprey won't "
                                 "trade it.")
    x.chain.decimals[ETH.address.lower()] = 18
    del x.fake.prices["BTC"]
    lines: list[str] = []
    assert liquidity.passing(x.cow, {"ETH": Decimal(2_000)}.__getitem__, x.chain.client(), lines.append,
                             [ETH, BTC]) == ["ETH"]
    assert lines[1] == "FAIL BTC (cbBTC): no Coinbase price"


def test_the_liquidity_check_without_base_or_cow() -> None:
    x = Exchange()
    x.fake.offline = True
    assert liquidity_run(x)[1] == ["FAIL The exchange on Base can't be reached right now.",
                                   "No coin passed: keep real money for crypto off."]
    x.fake.offline, x.chain.offline = False, True
    assert liquidity_run(x)[1][0] == "FAIL The Base network can't be reached right now."


def test_the_liquidity_check_needs_the_rpc_url(monkeypatch: pytest.MonkeyPatch,
                                               capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(liquidity, "from_env", lambda: Settings())
    assert liquidity.main() == 2
    assert capsys.readouterr().out == "BASE_MAINNET_RPC_URL is not set in /opt/osprey/.env.\n"


def test_the_liquidity_check_of_every_coin_or_only_those_traded_now(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[list[str] | None] = []

    def check(*_: object, coins: list[RealCoin] | None) -> bool:
        asked.append(None if coins is None else [c.coin for c in coins])
        return True

    before = get_settings()
    s = Settings(base_mainnet_rpc_url="https://rpc.example/k", real_money_crypto_coins="SOL,BTC")
    monkeypatch.setattr(liquidity, "from_env", lambda: s)
    monkeypatch.setattr(liquidity, "check", check)
    try:
        assert liquidity.main([]) == 0 and liquidity.main(["now"]) == 0
    finally:
        set_settings(before)
    assert asked == [None, ["BTC", "SOL"]]
