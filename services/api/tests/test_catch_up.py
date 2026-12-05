"""Catch-up (spec section 7, owner decision): a strategy's money follows its latest targets once what stopped a trade
clears (Resume, a grant, a subscription's resume or mode change), passing causes are retried every 5 minutes for 24
hours, declined trades are never retried, two triggers trade once, and a repeat block writes nothing new. Recurring
buys retry a run until the next one is due."""

import threading
from datetime import timedelta
from typing import Any

from conftest import ADMIN_TOKEN, Env
from fastapi.testclient import TestClient
from sqlalchemy import select
from test_trading_risk import kinds, post_signals, signal
from test_trading_subscriptions import model_account, subscribe

from osprey_api import db, scheduler
from osprey_api.models import CatchUp, Fill, InboxMessage, LedgerEntry, Subscription, User
from osprey_api.trading import approvals, catchup, controls, subscriptions

ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}


def ok(r: Any) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def sleeve(user: TestClient, sub_id: str) -> dict[str, Any]:
    out: dict[str, Any] = next(s for s in ok(user.get("/api/subscriptions")) if s["id"] == sub_id)["sleeve"]
    return out


def activity(user: TestClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = ok(user.get("/api/activity"))
    return out


def counts(env: Env) -> tuple[int, int, int]:
    """(ledger entries, inbox messages, fills) of everyone."""
    with env.session() as s:
        return (len(s.scalars(select(LedgerEntry)).all()), len(s.scalars(select(InboxMessage)).all()),
                len(s.scalars(select(Fill)).all()))


def owed(env: Env) -> dict[str, str]:
    with env.session() as s:
        return {r.coin: r.cause for r in s.scalars(select(CatchUp))}


def pending(user: TestClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = ok(user.get("/api/approvals?status=pending"))
    return out


# --- the triggers ---

def test_subscribed_while_paused_the_starting_position_is_taken_on_resume(env: Env, user: TestClient) -> None:
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    ok(user.post("/api/me/pause"))
    ok(user.post("/api/permission/grant"))  # granted while paused (the app's subscribe flow does this)
    sub = subscribe(user)
    assert sleeve(user, sub["id"])["cash"] == 1000 and owed(env) == {"BTC": "paused", "ETH": "paused"}
    blocked = activity(user)[0]
    assert blocked["kind"] == "blocked" and blocked["detail"].endswith("The strategy catches up when you resume.")
    env.advance(minutes=30)
    ok(user.post("/api/me/resume"))
    fills = [a for a in activity(user) if a["kind"] == "trade"]
    assert sorted(f["fill"]["coin"] for f in fills) == ["BTC", "ETH"] and owed(env) == {}
    assert all(f["why"].startswith("Made after you resumed trading. Starting position: 24% BTC, 16% ETH")
               for f in fills)
    assert 599 < sleeve(user, sub["id"])["cash"] < 601


def test_after_a_user_pause_auto_waits_for_the_grant_then_catches_up(env: Env, user: TestClient) -> None:
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    ok(user.post("/api/permission/grant"))
    ok(user.post("/api/me/pause"))  # also turns the permission off
    sub = subscribe(user)
    before = len(activity(user))
    ok(user.post("/api/me/resume"))  # blocked again, now by the permission: one new entry per coin, said once
    new = activity(user)[: len(activity(user)) - before]
    assert [a["kind"] for a in new] == ["blocked", "blocked", "resumed"]
    assert owed(env) == {"BTC": "no_permission", "ETH": "no_permission"}
    ok(user.post("/api/permission/grant"))
    fills = [a for a in activity(user) if a["kind"] == "trade"]
    assert len(fills) == 2 and all(f["why"].startswith("Made after you turned on the auto-trading permission.")
                                   for f in fills)
    assert sleeve(user, sub["id"])["qty"].keys() == {"BTC", "ETH"}


def test_a_grant_naming_the_strategy_fills_an_above_level_start_at_once(env: Env, user: TestClient) -> None:
    model_account(env, "momentum-bold", {"BTC": 0.3, "SOL": 0.3, "LINK": 0.3})
    p = ok(user.post("/api/permission/grant", json={"strategy": "momentum-bold"}))
    assert p["allowedCoins"] == ["BTC", "ETH", "USDC", "SOL", "LINK", "AAVE", "UNI", "AERO", "AVAX"]
    sub = subscribe(user, strategy="momentum-bold", allocationUsd=3000, confirmAboveLevel=True)
    assert set(sub["sleeve"]["qty"]) == {"BTC", "SOL", "LINK"} and "blocked" not in kinds(user)
    r = user.post("/api/permission/grant", json={"strategy": "nope"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "unknown_strategy"


def test_a_grant_again_catches_up_the_coins_it_did_not_cover(env: Env, user: TestClient) -> None:
    model_account(env, "momentum-bold", {"BTC": 0.3, "SOL": 0.3, "LINK": 0.3})
    ok(user.post("/api/permission/grant"))  # Steady's coins only
    sub = subscribe(user, strategy="momentum-bold", allocationUsd=3000, confirmAboveLevel=True)
    assert set(sub["sleeve"]["qty"]) == {"BTC"} and owed(env) == {"SOL": "permission_coin", "LINK": "permission_coin"}
    ok(user.post("/api/permission/grant"))
    assert set(sleeve(user, sub["id"])["qty"]) == {"BTC", "SOL", "LINK"} and owed(env) == {}


def test_a_loss_limit_pause_catches_up_when_the_user_resumes(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    with env.session() as s:  # as the loss-limit job does
        u = s.get(User, ok(user.get("/api/me"))["userKey"])
        assert u is not None
        controls.pause_everything(s, u, env.clock.now(), "daily_loss_limit", detail="Fell 5%.")
        s.commit()
    post_signals(env, signal(env, "sig-1", 0.5))
    assert activity(user)[0]["kind"] == "blocked" and owed(env) == {"BTC": "paused"}
    assert ok(user.get("/api/permission"))["status"] == "active"  # a loss-limit pause keeps it
    ok(user.post("/api/me/resume"))
    assert activity(user)[0]["why"].startswith("Made after you resumed trading. BTC fell 3.1%")
    assert sleeve(user, sub["id"])["cash"] == 500


def test_a_paused_subscription_records_new_targets_and_catches_up_on_its_resume(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"status": "paused"}))
    n = counts(env)
    post_signals(env, signal(env, "sig-1", 0.5))
    assert counts(env) == n and owed(env) == {"BTC": "subscription_paused"}  # nothing written, nothing traded
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"status": "active"}))
    fill = activity(user)[0]
    assert fill["kind"] == "trade" and fill["why"].startswith("Made after you turned this strategy back on.")
    assert owed(env) == {}


def test_a_mode_change_asks_for_what_auto_could_not_make(env: Env, user: TestClient) -> None:
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)  # Auto, no permission
    post_signals(env, signal(env, "sig-1", 0.5))
    assert owed(env) == {"BTC": "no_permission"}
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"mode": "approve"}))
    asked = pending(user)
    assert len(asked) == 1 and asked[0]["why"].startswith("Made after you switched to Approve each trade.")
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"mode": "auto"}))  # already waiting: not asked again
    assert len(pending(user)) == 1


# --- passing causes: retried every 5 minutes, at most 24 hours ---

def test_a_slippage_drop_is_retried_at_todays_price(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    post_signals(env, signal(env, "sig-1", 0.5, price=45_000))  # 11% away from today's 50,000
    dropped = activity(user)[0]
    assert dropped["kind"] == "dropped" and "tries again at the new price" in dropped["detail"]
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))
    fill = activity(user)[0]
    assert fill["kind"] == "trade" and fill["why"].startswith("Retried at today's price")
    assert fill["fill"]["price"] == 50_000 and sleeve(user, sub["id"])["cash"] == 500 and owed(env) == {}


def test_live_prices_offline_retry_quietly_then_fill_or_give_up_after_24_hours(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    env.clock.advance(minutes=5)  # quotes not refreshed: stale
    post_signals(env, signal(env, "sig-1", 0.5))
    assert activity(user)[0]["kind"] == "blocked" and owed(env) == {"BTC": "prices_offline"}
    n = counts(env)
    for _ in range(3):  # still offline: no new entries, no messages
        scheduler.run_job("catch_up_retries", env.clock.advance(minutes=5))
    assert counts(env) == n
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))  # prices are back
    fill = activity(user)[0]
    assert fill["why"].startswith("Retried: live prices are back.") and sleeve(user, sub["id"])["cash"] == 500

    post_signals(env, signal(env, "sig-2", 0.0, price=50_000, created=env.clock.now()))  # sell all, still fresh
    env.clock.advance(minutes=5)
    post_signals(env, signal(env, "sig-3", 0.5))  # stale again
    assert owed(env) == {"BTC": "prices_offline"}
    env.clock.advance(hours=24)
    scheduler.run_job("catch_up_retries", env.clock.now())
    scheduler.run_job("catch_up_retries", env.clock.advance(minutes=5))
    notes = [m for m in ok(user.get("/api/inbox")) if m["kind"] == "catch_up_stopped"]
    assert len(notes) == 1 and "We tried every 5 minutes for 24 hours" in notes[0]["body"] and owed(env) == {}


def test_a_newer_signal_replaces_what_is_owed(env: Env, user: TestClient) -> None:
    ok(user.post("/api/me/pause"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.5))
    env.advance(minutes=1)
    post_signals(env, signal(env, "sig-2", 0.2))
    with env.session() as s:
        row = s.scalars(select(CatchUp)).one()
        assert row.target_share == 0.2 and row.subscription_id == sub["id"]
    ok(user.post("/api/me/resume"))
    assert [a["usd"] for a in pending(user)] == [200]


def test_the_emergency_stop_and_a_strategy_on_hold_are_retried_once_lifted(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    ok(env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": True}))
    post_signals(env, signal(env, "sig-1", 0.5))
    blocked = activity(user)[0]
    assert blocked["kind"] == "blocked" and "until trading is back on" in blocked["detail"]
    assert owed(env) == {"BTC": "kill_switch"}
    n = counts(env)
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))  # still on: tried quietly, nothing new
    assert counts(env) == n
    ok(env.client.post("/api/admin/kill-switch", headers=ADMIN, json={"on": False}))
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))
    fill = activity(user)[0]
    assert fill["kind"] == "trade" and fill["why"].startswith("Retried: trading is back on.") and owed(env) == {}

    ok(env.client.post("/api/admin/strategies/dip-buy-btc/halt", headers=ADMIN, json={"halted": True}))
    post_signals(env, signal(env, "sig-2", 0.0))  # sell all, while the strategy is on hold
    assert owed(env) == {"BTC": "strategy_halted"}
    ok(env.client.post("/api/admin/strategies/dip-buy-btc/halt", headers=ADMIN, json={"halted": False}))
    assert "made within 5 minutes" in ok(user.get("/api/inbox"))[0]["body"]
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))
    assert activity(user)[0]["why"].startswith("Retried: the strategy is back on.") and owed(env) == {}
    assert 990 < sleeve(user, sub["id"])["cash"] < 1000


# --- never what the customer declined ---

def test_skipped_and_expired_approvals_are_never_retried(env: Env, user: TestClient) -> None:
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.5))
    ok(user.post(f"/api/approvals/{pending(user)[0]['id']}/skip"))
    env.advance(minutes=1)
    post_signals(env, signal(env, "sig-2", 0.3))
    scheduler.run_job("approval_expiry", env.advance(minutes=20))  # expired
    assert pending(user) == [] and owed(env) == {}
    ok(user.post("/api/me/pause"))
    ok(user.post("/api/me/resume"))
    ok(user.post("/api/permission/grant"))
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"mode": "auto"}))
    scheduler.run_job("catch_up_retries", env.advance(minutes=5))
    assert pending(user) == [] and "trade" not in kinds(user)


def test_waiting_trades_cancelled_by_pause_everything_are_asked_again_on_resume(env: Env, user: TestClient) -> None:
    subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.5))
    ok(user.post("/api/me/pause"))
    assert pending(user) == [] and owed(env) == {"BTC": "paused"}
    ok(user.post("/api/me/resume"))
    again = pending(user)
    assert len(again) == 1 and again[0]["why"] == "Made after you resumed trading. BTC fell 3.1% from its 24-hour " \
                                                  "high (placeholder)."


def test_a_stopped_subscription_is_never_caught_up(env: Env, user: TestClient) -> None:
    ok(user.post("/api/me/pause"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.5))
    ok(user.delete(f"/api/subscriptions/{sub['id']}"))
    assert owed(env) == {}
    ok(user.post("/api/me/resume"))
    assert pending(user) == []


# --- no double trades, no repeated entries ---

def test_a_repeat_block_writes_nothing_new(env: Env, user: TestClient) -> None:
    ok(user.post("/api/me/pause"))
    subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    post_signals(env, signal(env, "sig-1", 0.5))
    n = counts(env)
    ok(user.post("/api/permission/grant"))  # still paused: blocked again for the same reason
    assert counts(env) == (n[0] + 1, n[1], n[2])  # only the grant's own entry
    assert owed(env) == {"BTC": "paused"}


def test_two_triggers_at_once_trade_once(env: Env, user: TestClient) -> None:
    model_account(env, "steady-mix", {"BTC": 0.24, "ETH": 0.16})
    ok(user.post("/api/me/pause"))
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user)
    key = ok(user.get("/api/me"))["userKey"]
    with env.session() as s:  # unpaused without the resume route's own catch-up, to race three triggers
        u = s.get(User, key)
        assert u is not None
        u.paused, u.pause_reason = False, None
        s.commit()
    now, errors = env.clock.now(), []

    def trigger(name: str) -> None:
        s = db.new_session()
        try:
            catchup.catch_up(s, key, now, name)
        except Exception as e:  # reported below
            errors.append(e)
        finally:
            s.close()

    threads = [threading.Thread(target=trigger, args=(t,)) for t in ("resume", "grant", "resume")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    with env.session() as s:
        assert sorted(f.coin for f in s.scalars(select(Fill))) == ["BTC", "ETH"]  # one each, not three
    assert 599 < sleeve(user, sub["id"])["cash"] < 601 and owed(env) == {}
    catchup.catch_up(env.session(), key, now, "resume")  # again at the same moment: nothing more
    assert kinds(user).count("trade") == 2


# --- what is owed is always the strategy's latest decision ---

def _half_btc_then_approve(env: Env, user: TestClient) -> dict[str, Any]:
    """dip-buy-btc in Auto buys 50% BTC, then switches to Approve with an older decision (sell all) waiting."""
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    post_signals(env, signal(env, "sig-1", 0.5))
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"mode": "approve"}))
    env.advance(minutes=1)
    post_signals(env, signal(env, "sig-2", 0.0))  # waits: sell all
    return sub


def test_a_newer_decision_replaces_the_older_waiting_trade(env: Env, user: TestClient) -> None:
    _half_btc_then_approve(env, user)
    old = pending(user)[0]
    env.advance(minutes=1)
    post_signals(env, signal(env, "sig-3", 0.6))  # the strategy changed its mind: 60% BTC
    assert [a["side"] for a in pending(user)] == ["buy"]  # one waiting trade per coin: the newest
    replaced = next(e for e in ok(user.get("/api/activity")) if e["title"].startswith("Replaced"))
    assert replaced["title"] == f"Replaced: sell ${old['usd']:,.2f} of BTC"
    assert "Nothing was traded." in replaced["detail"]
    r = user.post(f"/api/approvals/{old['id']}/approve")  # it can't be approved any more, and says why
    assert r.status_code == 400 and r.json()["error"]["message"] == approvals.REPLACED
    inbox = [m["kind"] for m in ok(user.get("/api/inbox"))]
    assert inbox.count("approval_waiting") == 1  # the newer trade's: the older one's message is closed
    ok(user.post("/api/me/pause"))
    with env.session() as s:
        assert s.scalars(select(CatchUp)).one().target_share == 0.6
    ok(user.post("/api/me/resume"))
    assert [a["side"] for a in pending(user)] == ["buy"]


def test_an_older_waiting_trade_never_replaces_a_newer_owed_one(env: Env, user: TestClient) -> None:
    _half_btc_then_approve(env, user)
    old = pending(user)[0]
    with env.session() as s:  # a loss-limit pause keeps waiting trades
        u = s.get(User, ok(user.get("/api/me"))["userKey"])
        assert u is not None
        controls.pause_everything(s, u, env.clock.now(), "daily_loss_limit", detail="Fell 5%.")
        s.commit()
    env.advance(minutes=1)
    post_signals(env, signal(env, "sig-3", 0.6))  # blocked by the pause: owed
    assert user.post(f"/api/approvals/{old['id']}/approve").status_code == 400  # paused too
    with env.session() as s:
        assert s.scalars(select(CatchUp)).one().target_share == 0.6
    ok(user.post("/api/me/resume"))
    assert [a["side"] for a in pending(user)] == ["buy"]


def test_a_newer_decision_owed_for_stale_prices_cancels_the_older_waiting_trade(env: Env, user: TestClient) -> None:
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.3))
    old = pending(user)[0]
    env.clock.advance(minutes=5)  # live prices go stale
    post_signals(env, signal(env, "sig-2", 0.6))  # the newer decision cancels the older 30% trade
    assert owed(env) == {"BTC": "prices_offline"} and pending(user) == []
    assert user.post(f"/api/approvals/{old['id']}/approve").status_code == 400
    scheduler.run_job("catch_up_retries", env.advance(minutes=1))  # prices back
    again = pending(user)
    assert [a["side"] for a in again] == ["buy"] and again[0]["why"].startswith("Retried: live prices are back.")
    ok(user.post(f"/api/approvals/{again[0]['id']}/approve"))
    assert 399 < sleeve(user, sub["id"])["cash"] < 401 and owed(env) == {}


def test_a_custom_run_replaces_the_older_waiting_trade_too(env: Env, user: TestClient) -> None:
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.3))
    assert [a["usd"] for a in pending(user)] == [300]
    with env.session() as s:  # a decision through subscriptions.emit (custom settings, a catch-up)
        row = s.get(Subscription, sub["id"])
        assert row is not None
        subscriptions.emit(s, row, {"BTC": 0.6}, "A newer decision (placeholder).", env.clock.now(), "run")
    assert [a["usd"] for a in pending(user)] == [600]
    env.clock.advance(minutes=5)  # prices go stale: the next decision is owed, and still replaces the waiting one
    with env.session() as s:
        row = s.get(Subscription, sub["id"])
        assert row is not None
        subscriptions.emit(s, row, {"BTC": 0.2}, "Another decision (placeholder).", env.clock.now(), "run")
    assert pending(user) == [] and owed(env) == {"BTC": "prices_offline"}


def test_new_settings_drop_what_the_old_settings_owed(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    sub = subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"status": "paused"}))
    post_signals(env, signal(env, "sig-1", 0.5))  # the default settings' decision: owed
    assert owed(env) == {"BTC": "subscription_paused"}
    assert ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"settings": {"dropPct": 8}}))["customSettings"]
    assert owed(env) == {}
    ok(user.patch(f"/api/subscriptions/{sub['id']}", json={"status": "active"}))
    assert "trade" not in kinds(user)


def test_a_waiting_trade_past_its_time_is_not_owed_after_pause_everything(env: Env, user: TestClient) -> None:
    subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True, mode="approve")
    post_signals(env, signal(env, "sig-1", 0.5))  # waits 15 minutes
    env.advance(minutes=15, seconds=10)  # past its time; the expiry job hasn't run yet
    ok(user.post("/api/me/pause"))
    assert owed(env) == {}
    ok(user.post("/api/me/resume"))
    assert pending(user) == []


def test_the_retry_job_gives_up_only_on_what_is_still_a_day_old(env: Env, user: TestClient, monkeypatch: Any) -> None:
    ok(user.post("/api/permission/grant"))
    first, second = sorted(subscribe(user, strategy="dip-buy-btc", confirmAboveLevel=True)["id"] for _ in range(2))
    env.clock.advance(minutes=5)  # stale prices: both owed
    post_signals(env, signal(env, "sig-1", 0.5))
    env.clock.advance(hours=24, minutes=1)
    real = catchup._sleeve

    def meanwhile(session: Any, sub_id: str, now: Any, *args: Any, **kw: Any) -> None:
        if sub_id == first:  # while the job handles the first sleeve, a new decision for the second arrives
            with env.session() as s2:
                sub2 = s2.get(Subscription, second)
                assert sub2 is not None
                catchup.note(s2, sub2, "BTC", 0.7, "BTC fell 8% (newer decision).", "price_moved", now)
                s2.commit()
        real(session, sub_id, now, *args, **kw)

    monkeypatch.setattr(catchup, "_sleeve", meanwhile)
    scheduler.run_job("catch_up_retries", env.clock.now())
    with env.session() as s:
        assert [(r.subscription_id, r.target_share) for r in s.scalars(select(CatchUp))] == [(second, 0.7)]
    assert len([m for m in ok(user.get("/api/inbox")) if m["kind"] == "catch_up_stopped"]) == 1


# --- recurring buys ---

def test_a_recurring_run_blocked_by_stale_prices_is_retried_until_the_next_run(env: Env, user: TestClient) -> None:
    ok(user.post("/api/permission/grant"))
    ok(user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "auto"}))
    env.clock.advance(hours=1)  # 13:00, quotes stale
    scheduler.run_job("recurring_buys", env.clock.now())
    blocked = activity(user)[0]
    assert blocked["kind"] == "blocked" and owed(env) == {"BTC": "prices_offline"}
    n = counts(env)
    scheduler.run_job("recurring_retries", env.clock.advance(minutes=5))  # still stale: quiet
    assert counts(env) == n
    scheduler.run_job("recurring_retries", env.advance(minutes=5))
    fill = activity(user)[0]
    assert fill["kind"] == "trade" and fill["why"] == "Retried: live prices are back. Your recurring buy: $25 of BTC " \
                                                      "every hour"
    scheduler.run_job("recurring_retries", env.advance(minutes=5))
    assert kinds(user).count("trade") == 1  # made once

    env.clock.advance(minutes=45)  # 14:00, stale again
    scheduler.run_job("recurring_buys", env.clock.now())
    env.clock.advance(minutes=61)  # the next run is due: this one is not made up
    env.prices.refresh_quotes(env.clock.now())
    scheduler.run_job("recurring_retries", env.clock.now())
    assert kinds(user).count("trade") == 1 and owed(env) == {}


def test_a_recurring_run_missed_while_paused_is_not_made_up(env: Env, user: TestClient) -> None:
    ok(user.post("/api/recurring", json={"coin": "BTC", "usd": 25, "every": "hour", "mode": "approve"}))
    ok(user.post("/api/me/pause"))
    scheduler.run_job("recurring_buys", env.advance(hours=1))
    ok(user.post("/api/me/resume"))
    scheduler.run_job("recurring_retries", env.advance(minutes=5))
    assert pending(user) == [] and owed(env) == {}
    assert ok(user.get("/api/recurring"))[0]["nextRunAt"] == "2026-11-30T14:00:00Z"


def test_job_is_registered() -> None:
    assert scheduler.JOBS["catch_up_retries"].every_seconds == 300 == scheduler.JOBS["recurring_retries"].every_seconds
    assert timedelta(hours=catchup.RETRY_HOURS) == timedelta(days=1)
