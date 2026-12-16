from decimal import Decimal

import httpx
from conftest import T0, Env, save_fixture
from fastapi.testclient import TestClient

from osprey_api import scheduler
from osprey_api.prices import PRODUCTS, Candle, CoinbaseFeed, Listing, PriceService, usd_listings
from osprey_api.risklevels import COINS, TRADE_COINS


def test_candles_keep_closed_bars_and_backfill(env: Env) -> None:
    t0 = int(T0.timestamp())
    env.feed.bars["BTC"] = [Candle(t0 - 600 + i * 300, 1, 2, 0.5, 1.5 + i) for i in range(3)]  # last one still open
    env.prices.refresh_candles(T0)
    assert [b.t for b in env.prices.candles("BTC")] == [t0 - 600, t0 - 300]
    env.prices.refresh_candles(env.clock.advance(minutes=5))
    assert [b.t for b in env.prices.candles("BTC", since_t=t0 - 300)] == [t0 - 300, t0]


def test_run_due_runs_each_job_on_its_schedule(env: Env) -> None:
    assert scheduler.run_due(T0)[:2] == ["prices", "candles"]
    assert "prices" not in scheduler.run_due(env.clock.advance(seconds=10))
    assert "prices" in scheduler.run_due(env.clock.advance(seconds=5))


# --- every coin Coinbase prices in dollars (Demo) ---

def product(coin: str, price: str = "1.5", **extra: object) -> dict[str, object]:
    """One product as Coinbase's public products endpoint returns it."""
    return {"product_id": f"{coin}-USD", "base_currency_id": coin, "quote_currency_id": "USD", "price": price,
            "base_name": f"{coin} coin", "status": "online", "product_type": "SPOT", "is_disabled": False,
            "trading_disabled": False, "cancel_only": False} | extra


def test_usd_listings_keep_only_online_dollar_markets_with_a_price() -> None:
    got = usd_listings([
        product("BTC", "50000", base_name="Bitcoin"),
        product("PEPE", "0.00001"),
        {**product("ETH"), "product_id": "ETH-EUR", "quote_currency_id": "EUR"},  # not dollars
        product("OLD", status="delisted"),
        product("OFF", trading_disabled=True),
        product("SHUT", is_disabled=True),
        product("CXL", cancel_only=True),
        product("USDC", "1"),  # the cash
        product("NOPRICE", ""),
        product("ZERO", "0"),
        product("bad-id"),
        product("FUT", product_type="FUTURE"),
        "not a product",  # type: ignore[list-item]
    ])
    assert [(li.coin, li.name, li.price) for li in got] == [
        ("BTC", "Bitcoin", Decimal("50000")), ("PEPE", "PEPE coin", Decimal("0.00001"))]


def test_the_coinbase_feed_reads_every_coin_in_one_call_a_page() -> None:
    asked: list[httpx.URL] = []
    pages = [[product(f"C{i}") for i in range(250)], [product("PEPE")]]

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url)
        page = int(request.url.params["offset"]) // 250
        return httpx.Response(200, json={"products": pages[page] if page < len(pages) else [],
                                         "num_products": len(pages[0])})

    feed = CoinbaseFeed(httpx.Client(transport=httpx.MockTransport(answer)))
    got = feed.listings()
    assert len(got) == 251 and got[-1].coin == "PEPE"
    assert [str(u).split("?")[0] for u in asked] == [PRODUCTS] * 2  # never one ticker per coin
    assert asked[0].params["product_type"] == "SPOT" and asked[0].host == "api.coinbase.com"
    assert feed.quoter()("PEPE") == Decimal("1.5")


def test_a_page_that_repeats_stops_the_paging() -> None:
    calls = []

    def answer(request: httpx.Request) -> httpx.Response:  # ignores offset: the same 250 every time
        calls.append(request.url)
        return httpx.Response(200, json={"products": [product(f"C{i}") for i in range(250)]})

    assert len(CoinbaseFeed(httpx.Client(transport=httpx.MockTransport(answer))).listings()) == 250
    assert len(calls) == 2


def test_demo_trades_a_coin_coinbase_lists_that_isnt_featured(env: Env, user: TestClient) -> None:
    env.feed.prices["PEPE"], env.feed.names["PEPE"] = Decimal("0.00002"), "Pepe"
    calls = env.feed.listing_calls
    env.prices.refresh_quotes(env.clock.now())
    assert env.feed.listing_calls == calls + 1  # one call for every coin
    coins = env.client.get("/api/coins").json()
    save_fixture("coins", coins)
    assert coins["cash"] == "USDC" and coins["coins"][0] == {"coin": "BTC", "name": "Bitcoin", "featured": True}
    assert coins["coins"][-1] == {"coin": "PEPE", "name": "Pepe", "featured": False}
    assert [c["coin"] for c in coins["coins"][:-1]] == list(TRADE_COINS)
    assert env.client.get("/api/prices").json()["quotes"]["PEPE"]["price"] == 0.00002
    r = user.post("/api/trades", json={"coin": "PEPE", "side": "buy", "usd": 100})
    assert r.status_code == 200, r.text
    nope = user.post("/api/trades", json={"coin": "NOPE", "side": "buy", "usd": 100}).json()
    assert nope["error"]["code"] == "unknown_coin"
    assert user.post("/api/recurring", json={"coin": "PEPE", "usd": 25, "every": "hour",
                                             "mode": "approve"}).status_code == 200
    rule = user.post("/api/rules", json={"template": "price_drop", "coins": ["PEPE", "BTC"], "mode": "approve",
                                         "params": {"usd": 100, "dropPct": 5, "windowHours": 6, "maxRunsPer30d": 2,
                                                    "stopLossPct": 30}})
    assert rule.status_code == 200, rule.text
    assert rule.json()["coins"] == ["BTC", "PEPE"]  # featured first


def test_a_failed_or_empty_listing_keeps_the_last_one(env: Env) -> None:
    env.feed.prices["PEPE"] = Decimal("0.00002")
    env.prices.refresh_quotes(env.clock.now())
    env.feed.listing_fail = True
    env.prices.refresh_quotes(env.advance(seconds=15))
    assert env.prices.listed("PEPE")
    env.feed.listing_fail, env.feed.prices = False, {}
    env.prices.refresh_quotes(env.clock.now())
    assert env.prices.listed("PEPE") and env.prices.listed("BTC")


def test_the_featured_coins_stand_in_until_coinbase_answers() -> None:
    class Down:
        def listings(self) -> list[Listing]:
            raise RuntimeError("offline")

        def candles(self, *a: object, **k: object) -> list[Candle]:
            return []

    p = PriceService(Down())
    p.refresh_quotes(T0)
    assert p.coins == TRADE_COINS and p.names()["BTC"] == "Bitcoin" and p.stale(T0)


def test_stale_prices_count_only_the_featured_coins_coinbase_lists(env: Env) -> None:
    env.feed.prices["PEPE"] = Decimal("0.00002")
    del env.feed.prices["AERO"]  # a featured coin Coinbase stops listing
    env.prices.refresh_quotes(env.advance(seconds=100))
    assert not env.prices.listed("AERO") and env.client.get("/api/prices").json()["stale"] is False


def test_candles_only_for_the_coins_that_need_them(env: Env) -> None:
    env.feed.prices["PEPE"] = Decimal("0.00002")
    env.prices.refresh_quotes(T0)
    env.prices.refresh_candles(T0)
    assert {c for c, _ in env.feed.calls} == set(TRADE_COINS)  # the featured coins, not every coin listed
    t0 = int(T0.timestamp())
    env.feed.bars["PEPE"] = [Candle(t0 - 600, 1, 2, 0.5, 1.5)]
    env.feed.calls.clear()
    assert env.prices.candles("PEPE") == [] and env.feed.calls == []  # a rule's first read calls nothing
    env.prices.refresh_candles(T0)  # the next candles job backfills it
    assert "PEPE" in {c for c, _ in env.feed.calls} and [b.t for b in env.prices.candles("PEPE")] == [t0 - 600]
    env.feed.calls.clear()
    env.prices.refresh_candles(env.clock.advance(minutes=5))
    assert "PEPE" in {c for c, _ in env.feed.calls}  # and it keeps its candles from then on
    del env.feed.prices["PEPE"]  # Coinbase stops listing it: no more candles, its bars go
    env.prices.refresh_quotes(env.clock.now())
    env.feed.calls.clear()
    env.prices.refresh_candles(env.clock.advance(minutes=5))
    assert "PEPE" not in {c for c, _ in env.feed.calls} and env.prices.candles("PEPE") == []
    env.prices.refresh_candles(env.clock.advance(minutes=5))
    assert "PEPE" not in {c for c, _ in env.feed.calls}  # reading it doesn't add it back while it isn't listed


def test_a_grant_covers_every_coin_coinbase_lists(env: Env, user: TestClient) -> None:
    env.feed.prices["PEPE"] = Decimal("0.00002")
    env.prices.refresh_quotes(env.clock.now())
    allowed = user.post("/api/permission/grant").json()["allowedCoins"]
    assert allowed == [*COINS, "PEPE"]  # the featured coins (cash included) first


def test_the_bulk_prices_cover_every_real_money_coin(env: Env) -> None:
    """The real-money check compares 0x with Coinbase's price: every Base coin's symbol comes through the listing."""
    from osprey_api.realcrypto.coins import CASH, REAL_COINS

    real = [c.coin for c in REAL_COINS if c.coin != CASH]
    got = usd_listings([product(c, "1.5") for c in real])
    assert [li.coin for li in got] == real
    for c in real:
        env.feed.prices[c] = Decimal("1.5")
    env.prices.refresh_quotes(env.clock.now())
    assert all(env.prices.price(c, env.clock.now()) == Decimal("1.5") for c in real)


def test_new_coins_backfill_a_few_a_run_so_prices_keep_refreshing(env: Env) -> None:
    from osprey_api.prices import BACKFILLS_PER_RUN

    new = [f"NEW{i}" for i in range(BACKFILLS_PER_RUN + 2)]
    for c in new:
        env.feed.prices[c] = Decimal("1")
    env.prices.refresh_quotes(T0)
    env.prices.refresh_candles(T0)
    t0 = int(T0.timestamp())
    for c in new:
        env.feed.bars[c] = [Candle(t0 - 600, 1, 2, 0.5, 1.5)]
        env.prices.candles(c)  # a rule asks for each
    env.feed.calls.clear()
    env.prices.refresh_candles(T0)
    assert {c for c, _ in env.feed.calls} & set(new) == set(new[:BACKFILLS_PER_RUN])
    env.feed.calls.clear()
    env.prices.refresh_candles(env.clock.advance(minutes=5))
    assert set(new[BACKFILLS_PER_RUN:]) <= {c for c, _ in env.feed.calls}  # the rest come with the next job
