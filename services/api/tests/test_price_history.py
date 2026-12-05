"""A coin's price history for the app's chart: GET /prices/{coin}/history?range=1d|1w|1m|1y."""

from conftest import Env, save_fixture

from osprey_api.prices import Candle


def set_bars(env: Env, coin: str, step: int, n: int, first: float) -> None:
    """`n` bars `step` seconds apart, the newest starting before now, rising by 1 each."""
    end = (int(env.clock.now().timestamp()) - 1) // step * step
    env.feed.bars[coin] = [Candle(end - (n - 1 - i) * step, *[first + i] * 4) for i in range(n)]


def history(env: Env, coin: str = "BTC", span: str = "1d") -> list[dict[str, float]]:
    r = env.client.get(f"/api/prices/{coin}/history", params={"range": span})
    assert r.status_code == 200, r.text
    points: list[dict[str, float]] = r.json()["points"]
    return points


def test_a_day_ends_at_the_live_price(env: Env) -> None:
    set_bars(env, "BTC", 300, 289, 49_000)
    r = env.client.get("/api/prices/BTC/history", params={"range": "1d"}).json()
    points = r["points"]
    now = env.clock.now().timestamp()
    assert r["coin"] == "BTC" and r["range"] == "1d" and 286 <= len(points) <= 290
    assert [p["t"] for p in points] == sorted(p["t"] for p in points) and points[0]["t"] >= now - 86_400
    assert points[-2]["price"] == 49_288 and points[-1] == {"t": now, "price": 50_000}  # the live price closes it
    assert env.feed.calls == [("BTC", 300)]  # one call: at most 300 bars each
    save_fixture("price-history", r | {"points": points[-3:]})


def test_it_is_kept_a_while_then_asked_again(env: Env) -> None:
    set_bars(env, "ETH", 3600, 169, 1_900)
    first = history(env, "ETH", "1w")
    set_bars(env, "ETH", 3600, 169, 1_000)
    assert history(env, "ETH", "1w") == first and len(env.feed.calls) == 1  # kept for 10 minutes
    env.advance(minutes=11)
    assert history(env, "ETH", "1w")[0]["price"] < 1_100 and env.feed.calls[-1] == ("ETH", 3600)  # the new bars


def test_a_year_takes_two_calls(env: Env) -> None:
    set_bars(env, "SOL", 86_400, 366, 50)
    points = history(env, "SOL", "1y")
    assert env.feed.calls == [("SOL", 86_400), ("SOL", 86_400)]
    assert 365 <= len(points) <= 367 and points[-2]["price"] == 50 + 365


def test_errors(env: Env) -> None:
    for coin in ("USDC", "NOPE"):
        assert env.client.get(f"/api/prices/{coin}/history").status_code == 404
    assert env.client.get("/api/prices/BTC/history", params={"range": "5y"}).status_code == 422
    env.feed.fail = True
    r = env.client.get("/api/prices/BTC/history", params={"range": "1m"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "history_unavailable"
    env.feed.fail = False
    set_bars(env, "BTC", 21_600, 121, 40_000)
    kept = history(env, "BTC", "1m")
    env.advance(minutes=31)
    env.feed.fail = True  # Coinbase down: what was kept is shown
    assert history(env, "BTC", "1m")[:-1] == kept[:-1] and len(env.feed.calls) == 3
