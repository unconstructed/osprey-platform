"""Real money for crypto, accepting a swap (trading/router.py, trading/risk.py's real layer, realcrypto/swaps.py and
book.py): a trade on the owner's real book is queued as a swap ("sending") and moves nothing until its receipt is
booked; Osprey's caps (a hand buy over one is refused, an automatic one cut; sells never capped); cash and coins
net of the swaps on their way; one swap per trade. All on fakes, no network.
"""

import dataclasses
from collections.abc import Iterator
from decimal import Decimal

import pytest
from conftest import Env
from fakes_real import WALLET
from real_world import REAL_KEY, REF, World, make, teardown
from sqlalchemy import select

from osprey_api import accounts
from osprey_api.config import get_settings, set_settings
from osprey_api.models import Fill, RealSwap, TradeIntentRecord, User, set_setting
from osprey_api.realcrypto import book, gate, policy, swaps
from osprey_api.trading import router
from osprey_api.trading.intent import TradeIntent

BTC = 10**12  # 1 BTC in the books' 1e-12 units


@pytest.fixture
def w(env: Env) -> Iterator[World]:
    world = make(env)
    world.deposit(500)
    yield world
    teardown()


def test_a_hand_buy_is_queued_once_and_moves_nothing(w: World) -> None:
    r = w.submit("BTC", "buy", 50, key="buy-1")
    assert r.status == "sending" and r.swap is not None and r.fill is None
    body = r.to_json()
    assert body["status"] == "sending" and body["swap"]["status"] == "queued" and body["swap"]["usd"] == 50.0
    again = w.submit("BTC", "buy", 50, key="buy-1")  # the same key: the same swap, nothing new
    assert again.duplicate and again.status == "sending" and again.swap is not None and again.swap.id == r.swap.id
    assert len(w.swaps()) == 1 and w.cash() == 50_000 and w.fills() == []
    with w.env.session() as s:
        rec = s.get(TradeIntentRecord, f"decision:manual:{w.account_id}:buy-1")
        assert rec is not None and rec.status == "sending"
    (swap,) = w.swaps()
    assert (swap.queue_no, swap.deadline) == (1, w.env.clock.now() + book.HAND_DEADLINE)
    # Demo's answer has no swap field: unchanged
    assert "swap" not in router.SubmitResult("filled").to_json()


def test_caps_refuse_a_hand_buy_and_cut_an_automatic_one(w: World) -> None:
    w.deposit(500)
    r = w.submit("BTC", "buy", 150)
    assert (r.status, r.code) == ("blocked", "real_trade_cap")
    assert "at most $100.00" in (r.reason or "")
    r = w.submit("BTC", "buy", 150, source="recurring")
    assert r.status == "sending" and r.swap is not None and r.swap.usd_cents == 10_000
    assert "Cut from $150.00 to $100.00" in r.swap.why
    assert w.swaps()[0].deadline == w.env.clock.now() + book.AUTO_DEADLINE


def test_cash_counts_buys_on_their_way(env: Env) -> None:
    w = make(env)
    try:
        w.deposit(100)
        assert w.submit("BTC", "buy", 60).status == "sending"
        r = w.submit("ETH", "buy", 60)  # by hand: refused, $40 is left
        assert (r.status, r.code) == ("blocked", "not_enough_cash")
        r = w.submit("ETH", "buy", 60, source="rule")  # automatic: cut to the cash there is
        assert r.status == "sending" and r.swap is not None and r.swap.usd_cents == 4_000
        with env.session() as s:
            assert swaps.buy_cents(s, w.account_id) == 10_000 and swaps.buy_cents(s, w.account_id, "free") == 10_000
    finally:
        teardown()


def test_the_total_and_day_caps_count_swaps_on_their_way(w: World) -> None:
    w.deposit(500)
    w.hold("BTC", 8 * BTC // 1000)  # 0.008 BTC: $400 in coins
    assert w.submit("ETH", "buy", 60, source="rule").swap.usd_cents == 6_000  # type: ignore[union-attr]
    r = w.submit("BTC", "buy", 50)  # $400 + $60 on its way: $40 left of $500
    assert (r.status, r.code) == ("blocked", "real_total_cap") and "$40.00 left" in (r.reason or "")
    r = w.submit("BTC", "buy", 50, source="recurring")
    assert r.status == "sending" and r.swap.usd_cents == 4_000  # type: ignore[union-attr]
    # sells are never stopped by the caps
    assert w.submit("BTC", "sell", 300).status == "sending"
    # the day: $1,000 traded with what is on its way ($60 + $40 + $300 sell)
    with w.env.session() as s:
        assert swaps.active_value_cents(s, w.account_id, w.env.prices.latest_prices()) == 40_000


def test_the_day_cap_counts_fills_and_swaps(env: Env) -> None:
    w = make(env, real_money_crypto_max_day_usd=150.0)
    try:
        w.deposit(500)
        assert w.submit("BTC", "buy", 100).status == "sending"
        r = w.submit("ETH", "buy", 60)
        assert (r.status, r.code) == ("blocked", "real_day_cap")
        r = w.submit("ETH", "buy", 60, source="rule")
        assert r.status == "sending" and r.swap.usd_cents == 5_000  # type: ignore[union-attr]
    finally:
        teardown()


def test_what_the_real_book_refuses(w: World) -> None:
    assert w.submit("SOL", "buy", 20).code == "coin_not_real"
    w.hold("ETH", 10**11)  # ETH held, then taken out of the coins traded: a sell says how to sell it
    before = get_settings()
    set_settings(dataclasses.replace(before, real_money_crypto_coins="BTC"))
    try:
        r = w.submit("ETH", "sell", 20)
        assert r.code == "coin_not_real" and r.reason is not None
        assert "add ETH back to REAL_MONEY_CRYPTO_COINS" in r.reason
        assert "REAL_MONEY" not in (w.submit("SOL", "buy", 20).reason or "")
    finally:
        set_settings(before)
    assert w.submit("BTC", "buy", 20, source="dev").code == "not_on_real_money"
    assert w.submit("BTC", "buy", 0.5).code == "too_small"
    assert w.submit("BTC", "sell", 20).code == "not_enough_coin"
    with w.env.session() as s:
        set_setting(s, "kill_switch", True, w.env.clock.now())
        s.commit()
    assert w.submit("BTC", "buy", 20).code == "kill_switch"
    with w.env.session() as s:
        set_setting(s, "kill_switch", False, w.env.clock.now())
        s.commit()
    assert w.owner.post("/api/real-money/crypto", json={"on": False}).status_code == 200
    assert w.submit("BTC", "buy", 20).code == "real_money_off"
    assert w.swaps() == []


def test_a_sell_is_fixed_in_coins_net_of_sells_on_their_way(w: World) -> None:
    w.hold("BTC", 4 * BTC // 1000)  # 0.004 BTC: $200
    r = w.submit("BTC", "sell", 100)
    assert r.status == "sending" and r.swap.qty_e12 == 2 * BTC // 1000  # type: ignore[union-attr]
    r = w.submit("BTC", "sell", 0, source="rule", sell_all=True)  # the rest: what isn't on its way already
    assert r.status == "sending" and r.swap.qty_e12 == 2 * BTC // 1000 and r.swap.sell_all  # type: ignore[union-attr]
    assert w.submit("BTC", "sell", 10).code == "not_enough_coin"  # all of it is on its way
    with w.env.session() as s:
        assert swaps.sell_qty_e12(s, w.account_id, "free", "BTC") == 4 * BTC // 1000
        assert accounts.waiting_cash_cents(s, w.account_id, "free") == 19_700  # $200 less 1.5%
    assert w.held("BTC") == 4 * BTC // 1000  # nothing moved yet


def test_a_trade_without_its_key_fails_closed(w: World) -> None:
    with w.env.session() as s:
        intent = TradeIntent(account_id=w.account_id, pool="free", coin="BTC", side="buy", usd_cents=2_000,
                             source="manual", why="No key.")
        res = router.submit(s, intent, w.env.clock.now())
        assert (res.status, res.code) == ("blocked", "no_intent_key")
        assert s.scalar(select(RealSwap.id)) is None


def test_demo_still_fills_at_once(env: Env) -> None:
    w = make(env)
    try:
        demo = env.device_client()
        r = demo.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 100})
        assert r.status_code == 200 and r.json()["fill"]["usd"] == 100.0 and "swap" not in r.json()
        assert w.swaps() == []
        with env.session() as s:
            assert s.scalars(select(Fill).where(Fill.user_key != REAL_KEY)).first() is not None
    finally:
        teardown()


def test_the_policy_is_above_the_caps_and_sell_legs_fit_it_after_a_fall(w: World) -> None:
    trade, total, day = gate.caps_cents()
    lims = {lim.coin: lim for lim in policy.limits(REF)}
    usdc = lims["USDC"]
    assert usdc.per_approve > book.usdc_units(trade) and usdc.per_day > book.usdc_units(day)
    for lim, price in ((lims["BTC"], REF["BTC"]), (lims["ETH"], REF["ETH"])):
        assert Decimal(lim.per_approve) / 10**lim.decimals * price >= 4 * trade / 100
        assert Decimal(lim.per_day) / 10**lim.decimals * price >= 4 * total / 100
        # 75% down: a $100 leg is 4x the coins; 90% of the per-approve limit still holds it
        fallen = price / 4
        leg = Decimal(trade) / 100 / fallen
        assert leg * 10**lim.decimals <= lim.per_approve
        assert min(leg * 10**lim.decimals, Decimal(lim.per_approve) * 9 / 10) > 0


def test_units_round_so_the_books_never_show_more_than_the_chain() -> None:
    assert book.units_of_e12(123_456_789, 8) == 12_345  # 1e-12 BTC to satoshis: down
    assert book.e12_of_units(12_345, 8) == 123_450_000
    assert book.e12_of_units(1_999_999, 18) == 1 and book.e12_of_units(1_999_999, 18, up=True) == 2
    assert book.cents_of_usdc(1_234_567) == 123 and book.cents_of_usdc(1_234_567, up=True) == 124
    assert book.fee_cents(5 * 10**12, Decimal(2000)) == 1 and book.fee_cents(0, Decimal(2000)) == 0


def test_the_real_layer_reads_the_wallet(w: World) -> None:
    from osprey_api.models import RealWallet

    with w.env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None and row.address == WALLET and row.wallet_id
        row.eth_wei = "1"  # read by reconciliation: too little for fees
        s.commit()
    assert w.submit("BTC", "buy", 20).code == "gas_low"
    with w.env.session() as s:
        row = s.get(RealWallet, REAL_KEY)
        assert row is not None
        row.eth_wei, row.reconcile_status = None, "short"
        s.commit()
    assert w.submit("BTC", "buy", 20).code == "wallet_short"
    with w.env.session() as s:
        user = s.get(User, REAL_KEY)
        assert user is not None and user.kind == "real"
