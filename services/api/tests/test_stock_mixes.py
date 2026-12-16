"""Stock mixes (osprey_api/stockmix.py) on Alpaca paper (FakeAlpaca, whose market keeps New York hours by the test
clock), decided by the real osprey_strategies.stock_mix.decide through the engine's endpoints (conftest.engine_round).

The test clock starts on Monday 2026-11-30 at 07:00 New York (12:00 UTC); the trading window is 10:00 to 15:45.
"""

import dataclasses
import threading
import time
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from conftest import (
    ADMIN_TOKEN,
    ENGINE_TOKEN,
    QUIZ_EXPERIENCED,
    SPY_DOWN,
    Env,
    add_rule_test,
    engine_round,
    run_fill,
    save_fixture,
    sign_in,
    take_quiz,
)
from fakes import NEW_YORK
from fastapi.testclient import TestClient
from osprey_strategies import stock_mix as sm
from osprey_strategies.stock_mix import stock_mix_by_slug

from osprey_api import ledger, scheduler, stocks
from osprey_api.broker import BrokerError
from osprey_api.models import BrokerConnection, StockOrder, StockRebalance, StockSubscription, StockTest

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}


V2_SHARES = {
    "stocks-cash-first": (("SPY", 21), ("VXUS", 9), ("BND", 50), ("BIL", 20)),
    "stocks-steady": (("SPY", 35), ("VXUS", 15), ("BND", 40), ("BIL", 10)),
    "stocks-balanced": (("SPY", 49), ("VXUS", 21), ("BND", 25), ("BIL", 5)),
    "stocks-bold": (("SPY", 60), ("VXUS", 25), ("BND", 10), ("BIL", 5)),
    "stocks-explorer": (("SPY", 66), ("VXUS", 29), ("BIL", 5)),
}


@pytest.fixture(autouse=True)
def old_mixes(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> None:
    """Most tests here check how a mix trades (drift, the monthly rebalance, limits, orders) on the mixes as version 2
    ran them: placeholder shares, the monthly rebalance and the 25% drift band, as running v2 mixes and own mixes
    still trade. A test marked `lab_mixes` sees the real mixes (version 3)."""
    if request.node.get_closest_marker("lab_mixes"):
        return
    mixes = tuple(dataclasses.replace(m, version=2, band_points=0, placeholder=True, holdings=V2_SHARES[m.slug])
                  for m in sm.STOCK_MIXES)
    monkeypatch.setattr(sm, "STOCK_MIXES", mixes)
    monkeypatch.setattr(sm, "_BY_SLUG", {m.slug: m for m in mixes})
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}
OWN_SETTINGS = {"holdings": [{"symbol": "SPY", "pct": 60}, {"symbol": "BND", "pct": 30}], "protectPct": 50,
                "dropGuardPct": 0, "bandPct": 25}


@pytest.fixture(autouse=True)
def _market(env: Env) -> None:
    env.alpaca.now = env.clock.now  # the market's hours follow the test clock


def at(env: Env, day: int, hour: int, minute: int = 0, month: int = 12) -> datetime:
    """Moves the test clock to a New York time (2026)."""
    t = datetime(2026, month, day, hour, minute, tzinfo=NEW_YORK).astimezone(UTC)
    env.clock.set(t)
    env.prices.refresh_quotes(t)
    return t


def start(user: TestClient, mix: str = "stocks-steady", usd: float = 1000, **kw: Any) -> httpx.Response:
    return user.post("/api/stocks/subscriptions", json={"mix": mix, "allocationUsd": usd, **kw})


def started(user: TestClient, mix: str = "stocks-steady", usd: float = 1000, **kw: Any) -> dict[str, Any]:
    r = start(user, mix, usd, **kw)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def waiting(user: TestClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = user.get("/api/stocks/rebalances", params={"status": "waiting"}).json()["rebalances"]
    return out


def run_of(user: TestClient, run_id: str) -> dict[str, Any]:
    return next(s for s in user.get("/api/stocks/subscriptions").json()["subscriptions"] if s["id"] == run_id)


def error(r: httpx.Response) -> tuple[str, str]:
    e = r.json()["error"]
    return e["code"], e["message"]


def activity(user: TestClient) -> list[dict[str, Any]]:
    return user.get("/api/activity").json()  # type: ignore[no-any-return]


def jobs(env: Env, *names: str) -> None:
    for name in names or ("stock_mixes",):
        scheduler.run_job(name, env.clock.now())


def bought(env: Env, user: TestClient, mix: str = "stocks-steady", usd: float = 1000) -> dict[str, Any]:
    """Starts a mix and approves its starting position in Monday's window: every buy fills at once."""
    run = started(user, mix, usd)
    at(env, 30, 10, month=11)
    engine_round(env)
    rb = waiting(user)[-1]
    r = user.post(f"/api/stocks/rebalances/{rb['id']}/approve")
    assert r.status_code == 200, r.text
    return run


# --- the catalog and starting ---

@pytest.mark.lab_mixes
def test_the_catalog_lists_five_mixes_even_with_stocks_off(env: Env, user: TestClient) -> None:
    mixes = user.get("/api/stocks/mixes").json()["mixes"]
    assert [m["slug"] for m in mixes] == ["stocks-cash-first", "stocks-steady", "stocks-balanced", "stocks-bold",
                                          "stocks-explorer"]
    assert [m["level"] for m in mixes] == ["cash-first", "steady", "balanced", "bold", "explorer"]
    steady = mixes[1]
    assert steady["name"] == "Steady mix" and steady["placeholder"] is False and steady["lossLimitPct"] == 20
    assert steady["version"] == 3 and steady["settings"]["bandPoints"] == 5
    assert steady["history"]["falls"][1] == {"name": "2008-09", "pct": 14.3, "sp500Pct": 54.6}
    assert [(h["symbol"], h["pct"], h["part"]) for h in steady["holdings"]] == [
        ("SPY", 21, "stocks"), ("VXUS", 9, "stocks"), ("BND", 40, "bonds"), ("BIL", 30, "tbills")]
    assert steady["holdings"][2]["name"] == "Vanguard Total Bond Market ETF"  # the broker's name
    save_fixture("stock-mixes", {"mixes": mixes})
    stocks.set_stocks(stocks.StockService(None, None))
    off = env.client.get("/api/stocks/mixes").json()["mixes"]
    assert len(off) == 5 and off[1]["holdings"][2]["name"] == "BND"
    assert start(user).status_code == 503 and error(start(user))[0] == "stocks_off"


def test_starting_checks_and_a_good_start(env: Env, user: TestClient) -> None:
    assert error(start(user, "stocks-nope")) == ("unknown_mix", "We don't have that stock mix.")
    assert error(start(user, usd=99)) == ("too_small", "A stock mix starts at $100.")
    assert error(start(user, mode="auto")) == (  # Training wheels may Auto-trade, with the permission
        "permission_needed", "Auto-trade needs the auto-trading permission. Turn it on in Account, or start with "
                             "Approve each trade.")
    assert error(start(user, usd=200_000)) == ("not_enough_cash", "You have $100,000.00 of stock cash free, so this "
                                                                  "mix wasn't started.")
    env.client.post("/api/admin/strategies/stocks-steady/halt", headers=ADMIN, json={"halted": True})
    assert error(start(user)) == ("strategy_halted", "Trading is on hold for this mix while we check something.")
    env.client.post("/api/admin/strategies/stocks-steady/halt", headers=ADMIN, json={"halted": False})

    run = started(user)
    assert run["name"] == "Steady mix" and run["owner"] == "osprey" and run["ownerName"] == "Osprey's Demo account"
    assert run["mode"] == "approve" and run["status"] == "active" and run["lossLimitPct"] == 20
    assert run["allocationUsd"] == 1000 and run["valueUsd"] == 1000 and run["cashUsd"] == 1000
    assert [(h["symbol"], h["qty"], h["targetPct"]) for h in run["holdings"]] == [
        ("SPY", 0, 35), ("VXUS", 0, 15), ("BND", 0, 40), ("BIL", 0, 10)]
    assert run["nextCheckAt"] == "2026-11-30T15:00:00Z"  # 10:00 New York today
    save_fixture("stock-subscription", run)
    assert error(start(user)) == ("already_running", "You're already running Steady mix.")
    e = activity(user)[0]
    assert e["kind"] == "subscription_started" and e["title"] == "Started Steady mix"
    assert e["detail"] == "$1,000.00 kept for it from your stock cash. Approve each trade, in Osprey's Demo account."
    assert user.get("/api/stocks/account").json()["freeCash"] == 99000


def test_auto_trade_needs_only_the_permission(env: Env, user: TestClient) -> None:
    # Any access tier may Auto-trade (owner, 2026-12-15): no quiz yet is Training wheels.
    assert error(start(user, mode="auto")) == (
        "permission_needed", "Auto-trade needs the auto-trading permission. Turn it on in Account, or start with "
                             "Approve each trade.")
    assert user.post("/api/permission/grant", json={}).status_code == 200
    assert started(user, mode="auto")["mode"] == "auto"


def test_your_own_stock_mix_needs_test_it_first_and_your_access(env: Env, user: TestClient) -> None:
    own: dict[str, Any] = {"mix": "own-stocks", "settings": OWN_SETTINGS}
    r = start(user, "own-stocks", settings={"holdings": [{"symbol": "SPY", "pct": 104}]})
    assert error(r) == ("bad_settings", "Each holding is a whole percent from 1 to 100.")
    r = start(user, "own-stocks", settings={"holdings": [{"symbol": "NOPE", "pct": 10}]})
    assert error(r) == ("bad_settings", "NOPE can't be traded here.")
    r = start(user, "own-stocks", settings={"holdings": [{"symbol": "AAPL", "pct": 50}]})
    assert error(r)[0] == "locked" and "Training wheels allows only the funds" in error(r)[1]  # step 3's text
    test_needed = ("test_needed", "Test it first: run the test for these exact holdings before you start.")
    assert error(start(user, **own)) == test_needed
    other = add_test(env, "device:someone-else", OWN_SETTINGS)
    assert error(start(user, **own, testId=other)) == test_needed  # not yours
    changed = add_test(env, key_of(user), OWN_SETTINGS | {"bandPct": 30})
    assert error(start(user, **own, testId=changed)) == test_needed  # other settings
    running = add_test(env, key_of(user), OWN_SETTINGS, status="running")
    assert error(start(user, **own, testId=running)) == test_needed  # not finished
    failed = add_test(env, key_of(user), OWN_SETTINGS, status="failed")  # not enough history: still unlocks
    run = started(user, **own, testId=failed)
    assert run["name"] == "Your own stock mix" and run["own"] is True and run["lossLimitPct"] == 20
    assert [(h["symbol"], h["targetPct"]) for h in run["holdings"]] == [("SPY", 60), ("BND", 30)]
    assert started(user, **own, testId=failed)["own"] is True  # several own mixes may run


def key_of(user: TestClient) -> str:
    return f"device:{user.headers['X-Device-Id']}"


def add_test(env: Env, user_key: str, settings: dict[str, Any], status: str = "done") -> str:
    """A finished Test it first (the engine's part, done by hand here)."""
    with env.session() as db:
        t = StockTest(user_key=user_key, key="k", settings=settings, as_of="2026-11-27", status=status,
                      created_at=env.clock.now())
        db.add(t)
        db.commit()
        return t.id


def test_engine_round_makes_one_rebalance_to_approve(env: Env, user: TestClient) -> None:
    run = started(user)
    assert engine_round(env)["work"] == []  # 07:00 New York: before the window
    at(env, 30, 9, 45, month=11)
    assert engine_round(env)["work"] == []  # open, but before 10:00
    at(env, 30, 10, 5, month=11)
    got = engine_round(env)
    assert len(got["work"]) == 1
    job = got["work"][0]
    assert job["asOf"] == "2026-11-27" and job["book"] == {"weights": {"cash": 1.0}, "value": 1000.0}
    assert got["decisions"][0]["reason"] == "Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL."
    assert got["result"] == {"applied": 1, "dropped": 0}
    again = env.client.post("/api/internal/decisions", headers=ENGINE, json={"decisions": got["decisions"]}).json()
    assert again == {"applied": 0, "dropped": 1}  # one decision a session
    assert engine_round(env)["work"] == []

    rbs = waiting(user)
    assert len(rbs) == 1
    rb = rbs[0]
    assert rb["mixName"] == "Steady mix" and rb["status"] == "waiting" and rb["expiresAt"] == "2026-11-30T20:45:00Z"
    assert rb["kind"] == "mix"
    assert [(leg["symbol"], leg["side"], leg["usd"], leg["status"]) for leg in rb["legs"]] == [
        ("SPY", "buy", 350, None), ("VXUS", "buy", 150, None), ("BND", "buy", 400, None), ("BIL", "buy", 100, None)]
    save_fixture("stock-rebalances", {"rebalances": rbs})
    inbox = user.get("/api/inbox").json()
    assert inbox[0]["kind"] == "approval_waiting" and inbox[0]["title"] == "Steady mix wants to rebalance"
    assert inbox[0]["body"] == ("Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL. Approve by 3:45 pm ET "
                                "today.")
    assert run_of(user, run["id"])["waitingRebalanceId"] == rb["id"]

    done = user.post(f"/api/stocks/rebalances/{rb['id']}/approve").json()
    assert done["status"] == "done" and [leg["status"] for leg in done["legs"]] == ["filled"] * 4
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve")) == ("already_done", "Already approved.")
    mine = run_of(user, run["id"])
    assert mine["valueUsd"] == 1000 and mine["cashUsd"] == 0 and mine["lastRebalanceWhy"] == "Starting position"
    assert [(h["symbol"], h["nowPct"]) for h in mine["holdings"]] == [
        ("SPY", 35), ("VXUS", 15), ("BND", 40), ("BIL", 10)]
    save_fixture("stock-subscriptions", {"subscriptions": [mine]})
    buys = [e for e in activity(user) if e["kind"] == "stock_buy"]
    assert len(buys) == 4 and all(e["detail"].endswith("Steady mix: starting position.") for e in buys)
    assert buys[0]["why"] == "Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL."
    assert user.get("/api/inbox").json()[0]["kind"] == "approval_handled"


# --- placing: sells first, lost answers, refused legs ---

def drifted(env: Env, user: TestClient) -> dict[str, Any]:
    """Steady mix bought on Monday; on Tuesday at 10:00 BND has doubled, so it drifts past its band."""
    run = bought(env, user)
    env.alpaca.prices["BND"] = Decimal("144")
    at(env, 1, 10)
    got = engine_round(env)
    assert got["decisions"][0]["reason"] == "BND drifted to 57.1% against its 40%, so the mix rebalances."
    return run


def test_sells_go_first_and_buys_wait_for_their_cash(env: Env, user: TestClient) -> None:
    run = drifted(env, user)
    rb = waiting(user)[0]
    assert [(leg["symbol"], leg["side"]) for leg in rb["legs"]][0] == ("BND", "sell")
    assert {leg["side"] for leg in rb["legs"][1:]} == {"buy"}
    env.alpaca.auto_fill = False  # orders wait at the broker until filled by hand
    placed = len(env.alpaca.placed)
    out = user.post(f"/api/stocks/rebalances/{rb['id']}/approve").json()
    assert out["status"] == "placing" and out["legs"][0]["status"] == "accepted"
    assert all(leg["status"] is None for leg in out["legs"][1:])  # buys not sent yet
    assert [p[2] for p in env.alpaca.placed[placed:]] == ["sell"]
    assert env.alpaca.placed[-1][3] is None and env.alpaca.placed[-1][4] is not None  # a sell by shares
    jobs(env)
    assert len(env.alpaca.placed) == placed + 1  # the sell isn't final: no buy yet
    env.alpaca.fill_all()
    jobs(env)
    buys = env.alpaca.placed[placed + 1:]
    assert [p[2] for p in buys] == ["buy"] * 3 and all(p[4] is None for p in buys)  # in dollars
    sold = env.alpaca.orders[env.alpaca.placed[placed][0]]
    assert sum(p[3] or 0 for p in buys) <= sold.filled_qty * (sold.filled_avg_price or 0)  # within its cash
    env.alpaca.fill_all()
    jobs(env)
    done = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert done["status"] == "done" and {leg["status"] for leg in done["legs"]} == {"filled"}
    mine = run_of(user, run["id"])
    assert mine["cashUsd"] < 1 and mine["lastRebalanceWhy"] == "Rebalance after a drift"
    assert [(h["symbol"], round(h["nowPct"])) for h in mine["holdings"]] == [
        ("SPY", 35), ("VXUS", 15), ("BND", 40), ("BIL", 10)]
    sells = [e for e in activity(user) if e["kind"] == "stock_sell"]
    assert sells[0]["detail"].endswith("Steady mix: rebalance after a drift.")


def test_a_lost_answer_is_matched_back_and_never_sent_again(env: Env, user: TestClient) -> None:
    drifted(env, user)
    rb = waiting(user)[0]
    env.alpaca.lose_answer = True
    out = user.post(f"/api/stocks/rebalances/{rb['id']}/approve").json()
    assert out["legs"][0]["status"] == "unknown" and all(leg["status"] is None for leg in out["legs"][1:])
    env.alpaca.lose_answer = False
    jobs(env)  # matched back by its id: filled, so the buys go
    ids = [p[0] for p in env.alpaca.placed]
    assert len(ids) == len(set(ids)) and len([p for p in env.alpaca.placed if p[1:3] == ("BND", "sell")]) == 1
    done = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert done["status"] == "done" and {leg["status"] for leg in done["legs"]} == {"filled"}


def test_your_limits_refuse_a_leg_with_its_reason(env: Env, user: TestClient) -> None:
    user.put("/api/me/limits", json={"maxPerTradeUsd": 300, "maxPerDayUsd": 500})
    started(user)
    at(env, 30, 10, month=11)
    engine_round(env)
    out = user.post(f"/api/stocks/rebalances/{waiting(user)[0]['id']}/approve").json()
    assert [(leg["symbol"], leg["status"]) for leg in out["legs"]] == [
        ("SPY", "refused"), ("VXUS", "filled"), ("BND", "refused"), ("BIL", "filled")]
    assert out["status"] == "done"
    assert out["statusReason"] == "2 of its 4 trades were not made: It's over your limit of $300.00 per trade."
    blocked = [e for e in activity(user) if e["kind"] == "blocked"]
    assert blocked[0]["title"] == "Not traded: buy about $400.00 of BND"
    assert blocked[1]["detail"] == ("It's over your limit of $300.00 per trade. Steady mix: starting position.")
    assert user.get("/api/account").json()["tradedTodayUsd"] == 250  # the legs count toward your daily limit


# --- Auto-trade ---

def test_auto_trade_places_at_once_within_the_permissions_caps(env: Env, user: TestClient) -> None:
    take_quiz(user, QUIZ_EXPERIENCED)
    user.post("/api/permission/grant", json={"maxPerTradeUsd": 500})
    run = started(user, "stocks-explorer", mode="auto")
    at(env, 30, 10, month=11)
    engine_round(env)
    assert waiting(user) == []
    rb = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert rb["mode"] == "auto" and rb["status"] == "done"
    assert [(leg["symbol"], leg["status"]) for leg in rb["legs"]] == [
        ("SPY", "refused"), ("VXUS", "filled"), ("BIL", "filled")]
    assert "the auto-trading permission's cap of $500.00 a trade" in rb["statusReason"]

    user.post("/api/permission/revoke")
    at(env, 1, 10)  # Tuesday: SPY is still off its mix, but Auto-trade has no permission now
    engine_round(env)
    rb = waiting(user)[0]
    assert rb["mode"] == "approve" and rb["why"].startswith("SPY drifted to 0% against its 66%")
    assert rb["statusReason"] == "Auto-trade needs the auto-trading permission, so this waits for your OK."
    assert run_of(user, run["id"])["mode"] == "auto"


# --- expiry, skip and pauses ---

def test_a_rebalance_expires_at_the_window_end_and_is_asked_again(env: Env, user: TestClient) -> None:
    started(user)
    at(env, 30, 10, month=11)
    engine_round(env)
    rb = waiting(user)[0]
    at(env, 30, 15, 44, month=11)
    jobs(env)
    assert waiting(user) == [rb]  # not yet
    at(env, 30, 15, 45, month=11)
    assert engine_round(env)["work"] == []  # the window has closed
    jobs(env)
    assert waiting(user) == []
    expired = ("already_expired", "This rebalance expired at 3:45 pm ET. The mix asks again in a later session if "
                                  "it's still off its mix.")
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve")) == expired
    assert activity(user)[0]["kind"] == "approval_expired"
    inbox = user.get("/api/inbox").json()
    assert inbox[0]["kind"] == "approval_expired" and inbox[0]["title"] == "Steady mix's rebalance expired"
    assert inbox[1]["kind"] == "approval_handled"  # the waiting message is closed
    at(env, 1, 10)
    got = engine_round(env)
    # it holds nothing yet, so it starts again (not "VXUS drifted to 0%")
    assert got["decisions"][0]["reason"] == "Starting position: 35% SPY, 15% VXUS, 40% BND, 10% BIL."
    assert len(waiting(user)) == 1


def test_skip_and_pauses(env: Env, user: TestClient) -> None:
    run = started(user)
    at(env, 30, 10, month=11)
    engine_round(env)
    rb = waiting(user)[0]
    out = user.post(f"/api/stocks/rebalances/{rb['id']}/skip").json()
    assert out["status"] == "skipped" and out["statusReason"] == "You skipped it."
    assert user.get("/api/inbox").json()[0]["kind"] == "approval_handled"
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/skip")) == ("already_skipped", "You skipped it.")

    at(env, 1, 10)  # Pause everything skips a waiting rebalance and keeps the mix out of the work list
    engine_round(env)
    rb = waiting(user)[0]
    user.post("/api/me/pause")
    assert waiting(user) == []
    assert user.get("/api/stocks/rebalances").json()["rebalances"][0]["statusReason"] == (
        "Cancelled when you paused everything.")
    at(env, 2, 10)
    assert engine_round(env)["work"] == []
    user.post("/api/me/resume")
    engine_round(env)
    rb = waiting(user)[0]

    r = user.patch(f"/api/stocks/subscriptions/{run['id']}", json={"paused": True})  # the mix's own Pause
    assert r.json()["status"] == "paused" and r.json()["pausedReason"] == "user" and r.json()["nextCheckAt"] is None
    assert waiting(user) == []
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve"))[0] == "already_skipped"
    at(env, 3, 10)
    assert engine_round(env)["work"] == []
    r = user.patch(f"/api/stocks/subscriptions/{run['id']}", json={"paused": False, "lossLimitPct": 30})
    assert r.json()["status"] == "active" and r.json()["lossLimitPct"] == 30
    assert activity(user)[0]["detail"] == "Loss limit 30%; running again."
    assert error(user.patch(f"/api/stocks/subscriptions/{run['id']}", json={"lossLimitPct": 2})) == (
        "bad_loss_limit", "The loss limit is a whole percent from 5 to 95.")
    assert len(engine_round(env)["work"]) == 1


def test_the_kill_switch_and_a_halted_mix_stop_trading(env: Env, user: TestClient) -> None:
    drifted(env, user)
    rb = waiting(user)[0]
    env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True})
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve"))[0] == "kill_switch"
    env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": False})
    env.client.post("/api/admin/strategies/stocks-steady/halt", headers=ADMIN, json={"halted": True})
    assert error(user.post(f"/api/stocks/rebalances/{rb['id']}/approve"))[0] == "strategy_halted"
    assert user.get("/api/inbox").json()[0]["body"].startswith("Steady mix is on hold for everyone")
    env.client.post("/api/admin/strategies/stocks-steady/halt", headers=ADMIN, json={"halted": False})

    env.alpaca.auto_fill = False
    user.post(f"/api/stocks/rebalances/{rb['id']}/approve")  # the sell goes; then the kill switch
    env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True})
    placed = len(env.alpaca.placed)
    env.alpaca.fill_all()
    jobs(env)
    assert len(env.alpaca.placed) == placed  # no buy was sent
    done = user.get("/api/stocks/rebalances").json()["rebalances"][0]
    assert done["status"] == "done" and [leg["status"] for leg in done["legs"]] == ["filled"] + ["refused"] * 3
    assert activity(user)[0]["detail"] == ("Trading is on hold for everyone while we check something. Steady mix: "
                                           "rebalance after a drift.")
    at(env, 2, 10)
    assert engine_round(env)["work"] == []


def test_a_decision_from_another_book_is_dropped_and_crypto_decisions_still_count(env: Env,
                                                                                  user: TestClient) -> None:
    bought(env, user)
    crypto = user.post("/api/subscriptions", json={"strategy": "own-mix", "allocationUsd": 1000,
                                                   "mode": "approve"}).json()
    at(env, 1, 10)
    job = env.client.get("/api/internal/strategies/own-mix/work", headers=ENGINE).json()["subscriptions"][0]
    crypto_state = {"subscriptionId": crypto["id"], "rev": job["rev"], "state": {"seen": 1}, "targets": None,
                    "at": env.clock.now().isoformat()}
    stock = env.client.get("/api/internal/strategies/stock-mix/work", headers=ENGINE).json()["subscriptions"][0]
    assert stock["asOf"] == "2026-11-30" and stock["book"]["value"] == 990.63  # at the last close
    old = {"subscriptionId": stock["id"], "rev": stock["rev"], "state": {"month": "2026-11"}, "targets": None,
           "at": env.clock.now().isoformat()}
    env.alpaca.prices["BND"] = Decimal("80")  # the book is worth another amount now (as after a fill)
    env.clock.advance(seconds=20)  # past the quotes' 15 seconds
    r = env.client.post("/api/internal/decisions", headers=ENGINE, json={"decisions": [crypto_state, old]})
    assert r.json() == {"applied": 1, "dropped": 1}  # the crypto one still reached its desk
    assert env.client.get("/api/internal/strategies/own-mix/work", headers=ENGINE).json()[
        "subscriptions"][0]["state"] == {"seen": 1}
    again = engine_round(env)  # offered again, from the book as it is now
    assert again["work"][0]["rev"] != stock["rev"] and again["result"] == {"applied": 1, "dropped": 0}

    at(env, 2, 15, 50)  # a decision after the window is dropped
    late = {**old, "rev": again["work"][0]["rev"], "at": env.clock.now().isoformat()}
    assert env.client.post("/api/internal/decisions", headers=ENGINE, json={"decisions": [late]}).json() == {
        "applied": 0, "dropped": 1}


@pytest.mark.lab_mixes
def test_osprey_mixes_run_the_labs_plain_mixes(env: Env, user: TestClient) -> None:
    run = started(user)
    assert run["version"] == 3 and run["settings"]["protectPct"] == 0 and run["settings"]["bandPoints"] == 5
    at(env, 30, 10, month=11)
    got = engine_round(env, SPY_DOWN)  # the S&P 500 below its average changes nothing
    assert got["decisions"][0]["reason"] == "Starting position: 21% SPY, 9% VXUS, 40% BND, 30% BIL."
    assert [(leg["symbol"], leg["usd"]) for leg in waiting(user)[0]["legs"]] == [
        ("SPY", 210), ("VXUS", 90), ("BND", 400), ("BIL", 300)]


def test_a_running_version_1_mix_keeps_its_gain_protection(env: Env, user: TestClient) -> None:
    run = started(user)
    with env.session() as db:  # as Steady v1 started it: the trend switch on most of the stocks part
        row = db.get(StockSubscription, run["id"])
        assert row is not None
        row.version, row.settings = 1, row.settings | {"protectPct": 75}
        db.commit()
    at(env, 30, 10, month=11)
    got = engine_round(env, SPY_DOWN)
    assert got["decisions"][0]["reason"] == "Starting position: 8.8% SPY, 3.8% VXUS, 40% BND, 47.5% BIL."
    assert [(leg["symbol"], leg["usd"]) for leg in waiting(user)[0]["legs"]] == [
        ("SPY", 87.5), ("VXUS", 37.5), ("BND", 400), ("BIL", 475)]


# --- one shared Demo account, your own account ---

def test_the_shared_demo_account_keeps_each_book_apart(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    other = env.device_client()
    take_quiz(user, QUIZ_EXPERIENCED)
    mine, theirs = started(user), started(other)
    r = user.post("/api/stocks/orders", json={"symbol": "BND", "side": "buy", "usd": 600})
    assert error(r) == ("not_enough_cash", "You have $500.00 of stock cash free, so this buy wasn't sent. "
                                           "($2,000.00 is kept for stock mixes and rules.)")
    assert error(start(env.device_client(), usd=600)) == (
        "not_enough_cash", "You have $500.00 of stock cash free, so this mix wasn't started.")
    at(env, 30, 10, month=11)
    engine_round(env)
    for client in (user, other):
        assert client.post(f"/api/stocks/rebalances/{waiting(client)[0]['id']}/approve").json()["status"] == "done"
    bnd = Decimal("400") / 72  # each book bought $400 of BND
    for client, run in ((user, mine), (other, theirs)):
        h = {x["symbol"]: x for x in run_of(client, run["id"])["holdings"]}
        assert h["BND"]["qty"] == pytest.approx(float(bnd)) and run_of(client, run["id"])["valueUsd"] == 1000

    acc = user.get("/api/stocks/account").json()
    assert acc["freeCash"] == 500
    pos = next(p for p in acc["positions"] if p["symbol"] == "BND")
    assert pos["inMixesQty"] == pos["qty"] == pytest.approx(float(2 * bnd))
    save_fixture("stock-account-mixes", acc)
    sell = {"symbol": "BND", "side": "sell", "usd": 10}
    assert error(user.post("/api/stocks/orders", json=sell)) == (
        "in_mixes", "You hold 11.111111 BND; 11.111111 of it is in stock mixes and rules on the shared Demo account, "
                    "so there's none to sell by hand.")
    assert user.post("/api/stocks/orders", json={"symbol": "BND", "side": "buy", "usd": 72}).status_code == 200
    assert error(user.post("/api/stocks/orders", json=sell | {"usd": 100})) == (
        "over_holding", "You hold 12.111111 BND; 11.111111 of it is in stock mixes and rules on the shared Demo "
                        "account. You can sell up to 1.0 (about $72.00).")
    assert user.post("/api/stocks/orders", json=sell | {"all": True}).json()["usd"] == 72
    assert env.alpaca.placed[-1][4] == Decimal("1.000000000")  # only the free share

    env.alpaca.held["BND"] -= Decimal("0.8")  # sold outside Osprey (Alpaca's dashboard)
    jobs(env, "stock_mix_checks")
    for client, run in ((user, mine), (other, theirs)):
        h = {x["symbol"]: x for x in run_of(client, run["id"])["holdings"]}
        assert h["BND"]["qty"] == pytest.approx(float(bnd) - 0.4)
        note = next(e for e in activity(client) if e["title"] == "Steady mix: book trimmed")
        assert note["detail"] == ("The paper account held 0.8 BND fewer than the books of its stock mixes and rules "
                                  "(traded outside Osprey), so Steady mix's book now holds 0.4 BND less.")
    jobs(env, "stock_mix_checks")
    assert len([e for e in activity(user) if e["title"] == "Steady mix: book trimmed"]) == 1  # once

    placed, held = len(env.alpaca.placed), dict(env.alpaca.held)
    out = user.delete(f"/api/stocks/subscriptions/{mine['id']}").json()
    assert out["status"] == "stopped" and out["valueUsd"] is None
    assert env.alpaca.placed[placed:] == [] and env.alpaca.held == held  # nothing sold
    assert activity(user)[0]["detail"] == ("Nothing was sold: its shares stay in your paper account and are yours "
                                           "to sell by hand, and its cash is free stock cash again.")
    pos = next(p for p in user.get("/api/stocks/account").json()["positions"] if p["symbol"] == "BND")
    assert pos["inMixesQty"] == pytest.approx(float(bnd) - 0.4)  # only theirs now
    assert user.post("/api/stocks/orders", json=sell).status_code == 200  # the stopped mix's shares are free


def test_your_own_account_is_pinned_and_disconnecting_stops_the_mix(env: Env, user: TestClient) -> None:
    sign_in(env, user)
    own = env.oauth.accounts["token-abc"]
    run = started(user)
    assert run["owner"] == "own" and run["ownerName"] == "Your own paper account"
    at(env, 30, 10, month=11)
    engine_round(env)
    user.post(f"/api/stocks/rebalances/{waiting(user)[0]['id']}/approve")
    assert len(own.placed) == 4 and env.alpaca.placed == []

    with env.session() as db:  # the token can no longer be read (the key changed)
        db.query(BrokerConnection).update({"token_enc": "not-a-token"})
        db.commit()
    signin = ("broker_signin", "Sign in to Alpaca again in Account.")
    assert error(user.post("/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 10})) == signin
    env.alpaca.prices["BND"] = Decimal("144")
    at(env, 1, 10)
    got = engine_round(env)
    assert got["decisions"][0]["reason"].startswith("BND drifted")
    assert got["result"] == {"applied": 0, "dropped": 1}  # not kept: it is decided again, not lost
    assert waiting(user) == [] and env.alpaca.placed == [] and len(own.placed) == 4  # never Osprey's account
    note = activity(user)[0]
    assert note["kind"] == "blocked" and note["title"] == "Not traded: Steady mix rebalance"
    assert note["detail"] == ("Sign in to Alpaca again in Account. Nothing was traded; Steady mix tries again after "
                              "that.")
    msg = user.get("/api/inbox").json()[0]
    assert msg["kind"] == "blocked" and msg["title"] == "Steady mix couldn't rebalance"
    assert msg["body"].endswith("Sign in to Alpaca again in Account. Nothing was traded; it tries again after that.")
    at(env, 1, 10, 20)
    assert engine_round(env)["result"] == {"applied": 0, "dropped": 1}  # asked again; told once a session
    assert len([e for e in activity(user) if e["title"] == "Not traded: Steady mix rebalance"]) == 1
    assert len([m for m in user.get("/api/inbox").json() if m["kind"] == "blocked"]) == 1

    held = dict(own.held)
    assert user.delete("/api/brokers/alpaca").status_code == 200
    out = run_of(user, run["id"])
    assert out["status"] == "stopped" and out["pausedReason"] == "disconnected"
    assert own.held == held and len(own.placed) == 4  # nothing sold
    e = next(e for e in activity(user) if e["kind"] == "subscription_stopped")
    assert e["detail"] == "Your own paper account was disconnected, so Steady mix stopped. Nothing was sold."


def test_the_loss_limit_pauses_the_mix_and_sells_nothing(env: Env, user: TestClient) -> None:
    run = bought(env, user)
    placed = len(env.alpaca.placed)
    jobs(env, "stock_mix_checks")
    assert run_of(user, run["id"])["status"] == "active"
    for sym in ("SPY", "VXUS", "BND", "BIL"):
        env.alpaca.prices[sym] *= Decimal("0.75")
    env.clock.advance(seconds=20)
    jobs(env, "stock_mix_checks")
    out = run_of(user, run["id"])
    assert out["status"] == "paused" and out["pausedReason"] == "loss_limit"
    assert len(env.alpaca.placed) == placed
    msg = user.get("/api/inbox").json()[0]
    assert msg["kind"] == "loss_limit" and msg["title"] == "Steady mix paused: it fell 25% from its high"
    assert msg["body"] == ("It fell 25% from its high ($1,000.00 to $750.00), past its loss limit of 20%. Nothing was "
                           "sold. Resume it in Strategies when you're ready.")
    user.patch(f"/api/stocks/subscriptions/{run['id']}", json={"paused": False})
    with env.session() as db:
        row = db.get(StockSubscription, run["id"])
        assert row is not None and row.peak_cents == 75000  # its high starts again from today's value
    jobs(env, "stock_mix_checks")
    assert run_of(user, run["id"])["status"] == "active"


# --- hand orders beside the mixes, decisions that can't be planned, races, holidays ---

def books_of(client: TestClient, run: dict[str, Any]) -> dict[str, float]:
    return {h["symbol"]: h["qty"] for h in run_of(client, run["id"])["holdings"]}


def test_a_hand_sell_goes_by_shares_so_a_lower_fill_never_takes_a_mixs_shares(env: Env, user: TestClient) -> None:
    env.alpaca.cash = Decimal("2500")
    other = env.device_client()
    take_quiz(user, QUIZ_EXPERIENCED)
    mine, theirs = started(user), started(other)
    at(env, 30, 10, month=11)
    engine_round(env)
    for c in (user, other):
        assert c.post(f"/api/stocks/rebalances/{waiting(c)[0]['id']}/approve").json()["status"] == "done"
    assert user.post("/api/stocks/orders", json={"symbol": "BND", "side": "buy", "usd": 72}).status_code == 200
    before = (books_of(user, mine), books_of(other, theirs))
    at(env, 30, 17, month=11)  # closed: the sell waits for the open
    r = user.post("/api/stocks/orders", json={"symbol": "BND", "side": "sell", "usd": 72})
    assert r.status_code == 200, r.text
    assert env.alpaca.placed[-1][2:] == ("sell", None, Decimal("1.000000000"))  # the free share, not $72
    assert activity(user)[0]["title"] == "Sent: sell about $72.00 of BND"
    env.alpaca.prices["BND"] = Decimal("68")  # it opens lower
    at(env, 1, 9, 35)
    env.alpaca.fill_all()
    with env.session() as db:
        stocks.sync_orders(db, env.clock.now())
    jobs(env, "stock_mix_checks")
    assert (books_of(user, mine), books_of(other, theirs)) == before  # every book untouched
    assert not [e for c in (user, other) for e in activity(c) if e["title"] == "Steady mix: book trimmed"]


def test_a_decision_that_cant_be_planned_is_decided_again_so_the_monthly_rebalance_comes(
        env: Env, user: TestClient) -> None:
    run = bought(env, user)
    env.alpaca.prices["BND"] = Decimal("76")  # a little off its mix, inside its band
    at(env, 2, 10, 1)  # Wednesday Dec 2: the first session decided on December's closes
    real = env.alpaca.account

    def down() -> Any:
        raise BrokerError(0, "Alpaca can't be reached right now.")

    env.alpaca.account = down  # type: ignore[method-assign]
    got = engine_round(env)
    env.alpaca.account = real  # type: ignore[method-assign]
    assert got["decisions"][0]["reason"].startswith("Monthly rebalance")
    assert got["result"] == {"applied": 0, "dropped": 1}
    with env.session() as db:
        row = db.get(StockSubscription, run["id"])
        assert row is not None and row.last_session == "2026-11-30" and row.state["month"] == "2026-11"
    assert waiting(user) == [] and activity(user)[0]["kind"] != "blocked"  # a blip: nothing to tell
    at(env, 2, 10, 17)  # the engine asks again 15 minutes on
    got = engine_round(env)
    assert got["result"] == {"applied": 1, "dropped": 0}
    assert waiting(user)[0]["why"] == "Monthly rebalance: back to 35% SPY, 15% VXUS, 40% BND, 10% BIL."


def test_two_starts_at_once_make_one_run(env: Env, user: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    real = env.alpaca.positions
    done: list[int] = []

    def positions() -> Any:  # the other tap's start commits while this one reads the account
        if not done:
            done.append(1)
            with env.session() as db:
                db.add(StockSubscription(user_key=key_of(user), mix="stocks-steady", owner="osprey", mode="approve",
                                         allocation_cents=100_000, settings=stock_mix_by_slug("stocks-steady").settings,
                                         loss_limit_pct=20.0, peak_cents=100_000, created_at=env.clock.now()))
                db.commit()
        return real()

    monkeypatch.setattr(env.alpaca, "positions", positions)
    assert error(start(user)) == ("already_running", "You're already running Steady mix.")
    assert len(user.get("/api/stocks/subscriptions").json()["subscriptions"]) == 1


def test_pause_everything_and_approve_at_once_never_both_win(env: Env, user: TestClient,
                                                             monkeypatch: pytest.MonkeyPatch) -> None:
    started(user)
    at(env, 30, 10, month=11)
    engine_round(env)
    rb = waiting(user)[0]
    real, answers = ledger.close_approval_message, []

    def approve_now() -> None:
        answers.append(env.device_client(user.headers["X-Device-Id"]).post(f"/api/stocks/rebalances/{rb['id']}/approve"))

    def closing(session: Any, approval_id: str, status: str) -> None:  # the pause has picked the rebalance to skip
        if approval_id == rb["id"] and status == "skipped" and not answers:
            t = threading.Thread(target=approve_now)
            t.start()
            time.sleep(0.3)  # the Approve arrives now, while the pause is mid-way
            threads.append(t)
        real(session, approval_id, status)

    threads: list[threading.Thread] = []
    monkeypatch.setattr(ledger, "close_approval_message", closing)
    assert user.post("/api/me/pause").status_code == 200
    for t in threads:
        t.join(10)
    assert len(answers) == 1 and error(answers[0]) == ("already_skipped", "Cancelled when you paused everything.")
    with env.session() as db:
        row = db.get(StockRebalance, rb["id"])
        assert row is not None and row.status == "skipped"
    assert env.alpaca.placed == []  # nothing traded


def test_disconnecting_stops_following_its_orders_so_no_cash_stays_kept(env: Env, user: TestClient) -> None:
    sign_in(env, user, "abc")
    env.oauth.accounts["token-abc"].now = env.clock.now
    at(env, 27, 18, month=11)  # Friday evening: the buy waits for Monday's open
    assert user.post("/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 500}).status_code == 200
    at(env, 28, 12, month=11)
    assert user.delete("/api/brokers/alpaca").status_code == 200
    with env.session() as db:
        assert [o.status for o in db.query(StockOrder)] == ["canceled"]
    note = next(e for e in activity(user) if e["title"] == "No longer followed: buy $500.00 of SPY")
    assert note["detail"] == ("You disconnected the paper account it was sent to, so Osprey no longer follows it. If "
                              "it fills, it shows in that account at Alpaca.")
    sign_in(env, user, "xyz")  # another paper account
    acc = user.get("/api/stocks/account").json()
    assert acc["freeCash"] == acc["cash"] == 5000


def test_an_order_the_connected_account_doesnt_know_is_no_longer_followed(env: Env, user: TestClient) -> None:
    sign_in(env, user, "abc")
    env.oauth.accounts["token-abc"].now = env.clock.now
    at(env, 27, 18, month=11)
    assert user.post("/api/stocks/orders", json={"symbol": "SPY", "side": "buy", "usd": 500}).status_code == 200
    sign_in(env, user, "xyz")  # connected again, to another account, without disconnecting first
    at(env, 27, 18, 6, month=11)
    with env.session() as db:
        stocks.sync_orders(db, env.clock.now())
        assert [o.status for o in db.query(StockOrder)] == ["canceled"]
    note = next(e for e in activity(user) if e["title"] == "No longer followed: buy $500.00 of SPY")
    assert note["detail"].startswith("The paper account it was sent to isn't the one connected now")
    assert user.get("/api/stocks/account").json()["freeCash"] == 5000


def test_after_a_holiday_the_mix_decides_on_the_last_real_session(env: Env, user: TestClient) -> None:
    bought(env, user)
    at(env, 2, 10, 1)
    assert engine_round(env)["decisions"][0]["reason"].startswith("Monthly rebalance")  # still on its mix: no trades
    env.alpaca.holidays = {date(2027, 1, 1)}  # New Year's Day, a Friday

    def on(day: int) -> None:
        t = datetime(2027, 1, day, 10, 1, tzinfo=NEW_YORK).astimezone(UTC)
        env.clock.set(t)
        env.prices.refresh_quotes(t)

    on(4)  # Monday: the last session that closed is Dec 31, so not a new month yet (as in Test it first)
    got = engine_round(env)
    assert got["work"][0]["asOf"] == "2026-12-31" and got["decisions"][0]["targets"] is None
    on(5)
    got = engine_round(env)
    assert got["work"][0]["asOf"] == "2027-01-04"
    assert got["decisions"][0]["reason"] == "Monthly rebalance: back to 35% SPY, 15% VXUS, 40% BND, 10% BIL."


# --- stock rules beside the mixes (stockrules.py: runs in the same table, with books of their own) ---

DIP: dict[str, Any] = {"template": "buy_the_dip", "symbols": ["BND"], "params": {"stopLossPct": 10},
                       "allocationUsd": 500}


def a_rule(env: Env, user: TestClient) -> dict[str, Any]:
    r = user.post("/api/stocks/rules", json={**DIP, "testId": add_rule_test(env, key_of(user), DIP)})
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def test_the_stock_mix_routes_never_see_a_rule(env: Env, user: TestClient) -> None:
    rule = a_rule(env, user)
    mix = started(user)
    assert [s["id"] for s in user.get("/api/stocks/subscriptions").json()["subscriptions"]] == [mix["id"]]
    for r in (user.patch(f"/api/stocks/subscriptions/{rule['id']}", json={"paused": True}),
              user.delete(f"/api/stocks/subscriptions/{rule['id']}")):
        assert r.status_code == 404 and error(r) == ("not_found", "We couldn't find that stock mix.")
    assert [r["status"] for r in user.get("/api/stocks/rules").json()["rules"]] == ["active"]
    assert error(start(user, "rule:buy_the_dip")) == ("unknown_mix", "We don't have that stock mix.")
    with env.session() as db:  # a rule's Test it first never unlocks Your own stock mix
        row = db.get(StockSubscription, rule["id"])
        assert row is not None and row.test_id is not None
        test_id = row.test_id
    r = start(user, "own-stocks", settings=OWN_SETTINGS, testId=test_id)
    assert error(r) == ("test_needed", "Test it first: run the test for these exact holdings before you start.")


def test_hand_sells_and_mixes_never_take_a_rules_book(env: Env, user: TestClient) -> None:
    at(env, 30, 11, month=11)
    rule = a_rule(env, user)
    run_fill(env, rule["id"], "BND", "buy", "5", "72")  # the rule's book: 5 BND and $140 cash
    sell = {"symbol": "BND", "side": "sell", "usd": 10}
    assert error(user.post("/api/stocks/orders", json=sell)) == (
        "in_mixes", "You hold 5.0 BND; 5.0 of it is in stock mixes and rules on the shared Demo account, so there's "
                    "none to sell by hand.")
    acc = user.get("/api/stocks/account").json()
    assert acc["freeCash"] == 99500 and acc["positions"][0]["inMixesQty"] == 5  # $140 of the rule's cash kept too
    user.delete(f"/api/stocks/rules/{rule['id']}")  # deleted: its shares and cash are yours
    assert user.get("/api/stocks/account").json()["freeCash"] == 99640
    assert user.post("/api/stocks/orders", json=sell).status_code == 200



def test_a_monthly_check_has_its_own_short_reason() -> None:
    from osprey_api.stockmix import short_why

    why = "Monthly check: SPY is at 27% against its 21%, more than 5 points off, so the mix trades back to 21% SPY."
    assert short_why(why) == "monthly check"
