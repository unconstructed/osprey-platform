"""The live vs backtest check (drift.py): each threshold at its edge, grey for the first 14 days, a new run or version
starts again, the daily job, the owner's notice, the band and status routes, and the owner's page."""

from __future__ import annotations

import math
from datetime import timedelta
from typing import Any

import pytest
from conftest import ADMIN_TOKEN, ENGINE_TOKEN, Env

from osprey_api import drift, scheduler
from osprey_api.drift import Live, judge
from osprey_api.models import DriftCheck, InboxMessage

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
N = drift.HORIZON_DAYS


def band(version: str = "v1", **over: Any) -> dict[str, Any]:
    b: dict[str, Any] = {"slug": "steady-mix", "version": version, "createdAt": "2026-11-01T00:00:00Z",
                         "testFrom": "2023-11-01T00:00:00Z", "testTo": "2026-11-01T00:00:00Z", "testDays": 1096,
                         "testReturnPct": 30.0, "feeRate": 0.003, "paths": 2000, "blockDays": 20, "seed": 7,
                         "tradesPer30d": 4.0, "feesPer30dPct": 0.1, "costPerTradePct": 0.3,
                         "p1": [-10.0] * N, "p5": [-5.0] * N, "p50": [1.0] * N, "p95": [8.0] * N,
                         "fallP95": [12.0] * N}
    return b | over


def live(**over: Any) -> Live:
    base = {"days": 30.0, "return_pct": 0.0, "fall_pct": 5.0, "trades": 4, "traded_usd": 1000.0, "fees_usd": 3.0,
            "slippage_usd": 0.0, "budget_pct": 35.0}
    return Live(**(base | over))


def colours(result: dict[str, Any]) -> dict[str, str]:
    return {c["key"]: c["colour"] for c in result["checks"]}


# --- the four checks at their edges ---------------------------------------------------------------------------------

def test_all_inside_is_green() -> None:
    r = judge(band(), live())
    assert r["colour"] == "green" and r["day"] == 30 and not r["betterThanExpected"]
    assert colours(r) == {"return": "green", "fall": "green", "trades": "green", "cost": "green"}
    assert r["summary"] == "Running as expected"


def test_return_at_the_5th_percentile_is_green_and_one_step_below_is_amber() -> None:
    assert colours(judge(band(), live(return_pct=-5.0)))["return"] == "green"
    r = judge(band(), live(return_pct=math.nextafter(-5.0, -math.inf)))
    assert colours(r)["return"] == "amber" and r["colour"] == "amber"


def test_below_the_1st_percentile_is_red_on_the_7th_day_in_a_row() -> None:
    low = live(return_pct=-10.5)
    r = judge(band(), low, below_p1_before=5)
    assert r["belowP1Days"] == 6 and colours(r)["return"] == "amber"
    r = judge(band(), low, below_p1_before=6)
    assert r["belowP1Days"] == 7 and colours(r)["return"] == "red" and r["colour"] == "red"
    assert judge(band(), live(return_pct=-10.0), below_p1_before=6)["belowP1Days"] == 0  # at p1: the streak ends


def test_above_the_95th_percentile_is_better_than_expected_not_an_alarm() -> None:
    r = judge(band(), live(return_pct=8.01))
    assert r["colour"] == "green" and r["betterThanExpected"]
    assert not judge(band(), live(return_pct=8.0))["betterThanExpected"]


def test_worst_fall_edges() -> None:
    assert colours(judge(band(), live(fall_pct=12.0)))["fall"] == "green"
    assert colours(judge(band(), live(fall_pct=math.nextafter(12.0, 99))))["fall"] == "amber"
    assert colours(judge(band(), live(fall_pct=35.0)))["fall"] == "amber"  # at the budget: not past it
    assert colours(judge(band(), live(fall_pct=35.01)))["fall"] == "red"
    assert colours(judge(band(), live(fall_pct=50.0, budget_pct=None)))["fall"] == "amber"


def test_trades_edges() -> None:
    # 4 a month expected after the first day; 31 days in: 4 expected by now.
    def t(b: dict[str, Any], **over: Any) -> str:
        return colours(judge(b, live(days=31.0, **over)))["trades"]

    assert t(band(), trades=8) == "green"  # exactly 2x
    assert t(band(), trades=9) == "amber"
    assert t(band(), trades=16) == "amber"  # exactly 4x
    assert t(band(), trades=17) == "red"
    assert t(band(), trades=0, traded_usd=0) == "amber"  # none, where 4 were expected
    rare = band(tradesPer30d=0.5)  # 0.5 expected by day 31: none is fine
    assert t(rare, trades=0, traded_usd=0) == "green"
    assert t(band(tradesPer30d=0.0), trades=1) == "red"  # trades where it never did
    # The start position's buys are expected on day 1, not spread over the test: 2 first buys and nothing after.
    held = band(tradesPer30d=0.0, startTrades=2)
    assert colours(judge(held, live(days=14.0, trades=2)))["trades"] == "green"
    assert t(held, trades=2) == "green"
    assert t(held, trades=5) == "amber"  # 2.5x the 2 expected
    # With the start buys: 2 + 4 by day 31.
    assert t(band(startTrades=2), trades=12) == "green" and t(band(startTrades=2), trades=13) == "amber"


def test_cost_per_trade_edges() -> None:
    # modelled 0.3% a trade; live (fees + slippage) / traded on 1,000 USD traded
    assert colours(judge(band(), live(fees_usd=3.0, slippage_usd=1.49)))["cost"] == "green"
    assert colours(judge(band(), live(fees_usd=3.0, slippage_usd=1.5)))["cost"] == "amber"  # 0.45%: 1.5x
    assert colours(judge(band(), live(fees_usd=3.0, slippage_usd=2.99)))["cost"] == "amber"
    assert colours(judge(band(), live(fees_usd=3.0, slippage_usd=3.0)))["cost"] == "red"  # 0.6%: 2x
    r = judge(band(), live(trades=0, traded_usd=0.0, fees_usd=0.0))
    assert colours(r)["cost"] == "grey"


def test_it_is_judged_from_day_1_and_marked_early_before_day_14() -> None:
    bad = {"return_pct": -50.0, "fall_pct": 60.0, "trades": 40}
    r = judge(band(), live(days=1.0, **bad), below_p1_before=10)
    assert r["colour"] == "red" and r["summary"].endswith("(early: day 1, so less certain)")
    r = judge(band(), live(days=14.0, **bad))
    assert r["colour"] == "red" and "early" not in r["summary"]


def test_the_band_day_follows_the_days_since_start() -> None:
    p5 = [-float(d) for d in range(1, N + 1)]  # day d: -d%
    assert colours(judge(band(p5=p5, p1=[-999.0] * N), live(days=20.5, return_pct=-20.0)))["return"] == "green"
    assert colours(judge(band(p5=p5, p1=[-999.0] * N), live(days=20.5, return_pct=-20.01)))["return"] == "amber"
    # past a year the last day's band is used
    assert colours(judge(band(p5=p5, p1=[-999.0] * N), live(days=500, return_pct=-365.0)))["return"] == "green"


# --- the routes and the daily job ------------------------------------------------------------------------------------

def status_post(env: Env, days_in: float, value: float, version: str | None = "v1", trades: int = 4,
                drawdown: float = 3.0, slug: str = "steady-mix", started: Any = None) -> dict[str, Any]:
    now = env.clock.now()
    body: dict[str, Any] = {"startedAt": (started or now - timedelta(days=days_in)).isoformat(), "startUsd": 10_000,
                            "valueUsd": value, "maxDrawdownPct": drawdown, "targets": {"BTC": 0.24, "ETH": 0.16},
                            "at": now.isoformat()}
    if version is not None:
        body |= {"version": version, "trades": trades, "tradedUsd": 4000.0, "feesUsd": 12.0, "slippageUsd": 0.0}
    r = env.client.post(f"/api/internal/model-accounts/{slug}", headers=ENGINE, json=body)
    assert r.status_code == 200, r.text
    return body


def run_check(env: Env) -> DriftCheck:
    scheduler.run_job("drift", env.clock.now())
    with env.session() as s:
        row = s.get(DriftCheck, "steady-mix")
        assert row is not None
        s.expunge(row)
        return row


def test_the_band_route_needs_the_engine_token_and_a_full_band(env: Env) -> None:
    assert env.client.post("/api/internal/bands/steady-mix", json=band()).status_code == 401
    assert env.client.post("/api/internal/bands/steady-mix", headers=ENGINE,
                           json=band(p5=[-5.0] * 10)).status_code == 422
    assert env.client.post("/api/internal/bands/dip-buy-btc", headers=ENGINE, json=band()).status_code == 400
    assert env.client.post("/api/internal/bands/own-mix", headers=ENGINE,
                           json=band(slug="own-mix")).status_code == 404
    assert env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band()).json() == {"ok": True}
    assert env.client.get("/api/internal/bands/steady-mix/v1").status_code == 401
    assert env.client.get("/api/internal/bands/steady-mix/v1", headers=ENGINE).json() == {"exists": True}
    assert env.client.get("/api/internal/bands/steady-mix/v2", headers=ENGINE).json() == {"exists": False}


def test_the_daily_job_colours_a_model_account_once_a_day(env: Env) -> None:
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    status_post(env, 20, 9_000)  # -10%: below p5 (-5%), not below p1
    row = run_check(env)
    assert row.colour == "amber" and row.version == "v1" and row.result["day"] == 20
    status_post(env, 20, 9_700)
    assert run_check(env).colour == "amber"  # judged once a UTC day
    env.clock.advance(days=1)
    status_post(env, 21, 9_700)
    assert run_check(env).colour == "green"


def test_below_p1_counts_daily_checks_in_a_row_to_red(env: Env) -> None:
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    start = env.clock.now() - timedelta(days=20)
    for day in range(7):
        status_post(env, 0, 8_500, started=start)
        row = run_check(env)
        assert row.below_p1_days == day + 1
        assert row.colour == ("red" if day == 6 else "amber")
        env.clock.advance(days=1)


def test_a_new_run_or_version_starts_again(env: Env) -> None:
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    start = env.clock.now() - timedelta(days=20)
    status_post(env, 0, 8_500, started=start)
    assert run_check(env).below_p1_days == 1
    # the engine restarted: a new run, marked early, the streak gone (same UTC day, judged again)
    status_post(env, 2, 10_000)
    row = run_check(env)
    assert row.below_p1_days == 0 and "(early: day" in row.result["summary"]
    # a new version with no band yet: grey, with the reason
    status_post(env, 30, 8_500, version="v2")
    row = run_check(env)
    assert row.colour == "grey" and row.version == "v2" and "No backtest band for version v2" in row.result["summary"]
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band("v2"))
    env.clock.advance(days=1)
    status_post(env, 31, 8_500, version="v2")
    assert run_check(env).colour == "amber"


def test_an_engine_without_trade_figures_is_grey(env: Env) -> None:
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    status_post(env, 30, 5_000, version=None)
    row = run_check(env)
    assert row.colour == "grey" and "version" in row.result["summary"]


def test_amber_or_red_notifies_the_owner_when_it_gets_worse(env: Env, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(drift.realmoney, "owner_did", lambda: "did:privy:owner")
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    start = env.clock.now() - timedelta(days=20)

    def notices() -> list[str]:
        with env.session() as s:
            return [m.title for m in s.query(InboxMessage).filter_by(user_key="privy:did:privy:owner",
                                                                     kind="drift_alert")]

    status_post(env, 0, 9_000, started=start)
    run_check(env)
    assert notices() == ["Steady mix is amber against its backtest"]
    env.clock.advance(days=1)
    status_post(env, 0, 9_000, started=start)
    run_check(env)
    assert len(notices()) == 1  # still amber: no second notice
    env.clock.advance(days=1)
    status_post(env, 0, 5_800, started=start)  # a daily close 42% under the start: past the Steady budget of 35%
    run_check(env)
    assert notices()[-1] == "Steady mix is red against its backtest"


def test_no_owner_means_a_log_line_only(env: Env, caplog: pytest.LogCaptureFixture) -> None:
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    status_post(env, 20, 9_000)
    run_check(env)
    assert "steady-mix is amber" in caplog.text
    with env.session() as s:
        assert s.query(InboxMessage).filter_by(kind="drift_alert").count() == 0


def test_the_admin_status_shows_the_check_the_live_line_and_the_band(env: Env) -> None:
    assert env.client.get("/api/admin/drift").status_code == 401
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    start = env.clock.now() - timedelta(days=2)
    for _ in range(3):
        status_post(env, 0, 10_100, started=start)
        env.clock.advance(hours=12)
    run_check(env)
    [s] = env.client.get("/api/admin/drift", headers=ADMIN).json()["strategies"]
    assert s["slug"] == "steady-mix" and s["name"] == "Steady mix" and s["version"] == "v1"
    assert s["check"]["colour"] == "amber" and s["check"]["checkedOn"] == env.clock.now().date().isoformat()
    assert s["live"] == [{"day": 3, "returnPct": 1.0}, {"day": 4, "returnPct": 1.0}]  # the last value each day
    assert len(s["band"]["p5"]) == 60 and s["band"]["costPerTradePct"] == 0.3 and s["bands"] == ["v1"]


def test_the_owner_page_holds_no_data(env: Env) -> None:
    r = env.client.get("/api/drift-check")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    assert "/api/admin/drift" in r.text and ADMIN_TOKEN not in r.text


def test_the_live_fall_is_measured_on_daily_closes_as_the_band_is() -> None:
    assert drift.daily_fall_pct([]) == 0.0
    assert drift.daily_fall_pct([{"day": 1, "returnPct": -10.0}]) == pytest.approx(10.0)  # from the start
    series = [{"day": 1, "returnPct": 10.0}, {"day": 2, "returnPct": -1.0}, {"day": 3, "returnPct": 20.0},
              {"day": 4, "returnPct": 8.0}]
    assert drift.daily_fall_pct(series) == pytest.approx(11 / 1.1)  # 110 to 99, deeper than 120 to 108


def test_a_dip_inside_a_day_is_not_a_fall(env: Env) -> None:
    """The engine's own worst fall sees every 5-minute status; the check uses the daily closes, as the band does."""
    env.client.post("/api/internal/bands/steady-mix", headers=ENGINE, json=band())
    start = env.clock.now() - timedelta(days=20)
    status_post(env, 0, 10_000, started=start, drawdown=40.0)
    run_check(env)
    with env.session() as s:
        row = s.get(drift.DriftCheck, "steady-mix")
        assert row is not None and colours(row.result)["fall"] == "green"


def test_one_trade_is_always_allowed_for_in_the_first_days() -> None:
    def t(trades: int) -> str:
        return colours(judge(band(), live(days=2.0, trades=trades)))["trades"]

    assert t(1) == "green" and t(2) == "green" and t(3) == "amber" and t(5) == "red"
