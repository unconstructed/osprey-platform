from conftest import T0, Env

from osprey_api import scheduler
from osprey_api.prices import Candle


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
