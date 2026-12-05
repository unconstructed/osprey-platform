"""Risk layers (spec section 6.2): kill switch, slippage, level and cut-down, pause, own pauses, limits, permission,
fail closed, idempotency. Helpers here are used by the other test_trading_* files."""

from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from conftest import ADMIN_TOKEN, ENGINE_TOKEN, Env, save_fixture
from fastapi.testclient import TestClient
from sqlalchemy import select

from osprey_api import accounts
from osprey_api.models import InboxMessage, LedgerEntry, Rule, iso
from osprey_api.risklevels import COINS
from osprey_api.trading import risk
from osprey_api.trading.intent import SubmitResult, TradeIntent
from osprey_api.trading.router import submit

ENGINE = {"Authorization": f"Bearer {ENGINE_TOKEN}"}
ADMIN = {"Authorization": f"Bearer {ADMIN_TOKEN}"}


def me(user: TestClient) -> dict[str, Any]:
    out: dict[str, Any] = user.get("/api/me").json()
    return out


def trade(env: Env, user: TestClient, **kw: Any) -> SubmitResult:
    """Submits a TradeIntent for the user's account (default: a $100 recurring BTC buy, mode now)."""
    args: dict[str, Any] = {"account_id": me(user)["accountId"], "pool": "free", "coin": "BTC", "side": "buy",
                            "usd_cents": 10_000, "source": "recurring", "why": "Test."} | kw
    with env.session() as s:
        return submit(s, TradeIntent(**args), env.clock.now())


def signal(env: Env, sig_id: str, share: float, strategy: str = "dip-buy-btc", coin: str = "BTC",
           price: float = 50_000, created: datetime | None = None) -> dict[str, Any]:
    t = created or env.clock.now()
    return {"id": sig_id, "strategy": strategy, "coin": coin, "direction": "buy", "targetShare": share,
            "reason": "BTC fell 3.1% from its 24-hour high (placeholder).", "priceAtDecision": price,
            "createdAt": iso(t), "expiresAt": iso(t + timedelta(minutes=15))}


def post_signals(env: Env, *sigs: dict[str, Any]) -> dict[str, int]:
    r = env.client.post("/api/internal/signals", json={"signals": list(sigs)}, headers=ENGINE)
    assert r.status_code == 200, r.text
    out: dict[str, int] = r.json()
    return out


def kinds(user: TestClient) -> list[str]:
    return [a["kind"] for a in user.get("/api/activity").json()]


def test_kill_switch_blocks_every_trade(env: Env, user: TestClient) -> None:
    assert env.client.post("/api/admin/kill-switch", json={"on": True}).status_code == 401
    assert env.client.post("/api/admin/kill-switch", json={"on": True}, headers=ENGINE).status_code == 401
    assert env.client.post("/api/admin/kill-switch", json={"on": True}, headers=ADMIN).json() == {"ok": True}
    r = user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10})
    assert r.status_code == 400 and r.json()["error"]["code"] == "kill_switch"
    assert trade(env, user).code == "kill_switch"
    env.client.post("/api/admin/kill-switch", json={"on": False}, headers=ADMIN)
    assert user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10}).status_code == 200


def test_signal_trade_is_dropped_when_the_price_moved_and_is_idempotent(env: Env, user: TestClient) -> None:
    user.post("/api/permission/grant")
    env.set_price("BTC", 51_500)  # 3% above the decision price; the default limit is 2%
    kw: dict[str, Any] = {"source": "dev", "mode": "auto", "signal_id": "s1", "price_at_decision": Decimal(50_000)}
    r = trade(env, user, **kw)
    assert r.status == "dropped" and r.code == "price_moved" and "moved too far" in (r.reason or "")
    again = trade(env, user, **kw)
    assert again.duplicate and again.status == "dropped"
    assert kinds(user)[0] == "dropped" and kinds(user).count("dropped") == 1
    env.set_price("BTC", 50_900)  # 1.8%: within the limit
    assert trade(env, user, **kw | {"signal_id": "s2"}).status == "filled"


def test_level_limits_cut_buys_down_then_block_and_sells_pass(env: Env, user: TestClient) -> None:
    r0 = user.post("/api/subscriptions", json={"strategy": "steady-mix", "allocationUsd": 5000, "mode": "approve"})
    assert r0.status_code == 200, r0.text
    sub = r0.json()["id"]
    leg = {"pool": sub, "source": "strategy", "source_id": sub}  # the strategy's level, Steady: a coin at most 60%
    r = trade(env, user, usd_cents=400_000, **leg)
    assert r.status == "filled" and r.fill is not None and 300_000 < r.fill.usd_cents < 301_000
    with env.session() as s:
        pool = accounts.get_pool(s, me(user)["accountId"], sub)
        assert pool is not None
        value = accounts.pool_value_cents(s, pool)
        btc = accounts.holdings(s, pool.id)["BTC"] * 50_000 / 10**10
        assert value is not None and 0.599 < btc / value <= 0.6
    r = trade(env, user, **leg)
    assert r.status == "blocked" and r.code == "level_limit" and "at most 60% in one coin" in (r.reason or "")
    assert trade(env, user, side="sell", **leg).status == "filled"
    r = trade(env, user, coin="SOL", **leg)  # Steady: BTC and ETH
    assert r.status == "blocked" and r.code == "coin_not_allowed"
    # Outside a strategy there is no level (owner, 2026-12-05): a recurring buy of any coin, no cut
    r = trade(env, user, coin="SOL", usd_cents=300_000)
    assert r.status == "filled" and r.fill is not None and r.fill.usd_cents == 300_000


def test_pause_own_pauses_and_personal_limits(env: Env, user: TestClient) -> None:
    user.post("/api/me/pause")
    assert trade(env, user).code == "paused"
    assert user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 10}).status_code == 200
    user.post("/api/me/resume")
    with env.session() as s:
        s.add(Rule(id="r1", user_key=me(user)["userKey"], account_id=me(user)["accountId"], template="price_drop",
                   name="Test rule", params={}, mode="auto", status="paused", created_at=env.clock.now()))
        s.commit()
    assert trade(env, user, source="rule", source_id="r1").code == "rule_paused"
    user.put("/api/me/limits", json={"maxPerTradeUsd": 2500})
    r = user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 3000})
    assert r.json()["error"] == {"code": "over_trade_limit",
                                 "message": "This trade is over your limit of $2,500.00 per trade."}
    user.put("/api/me/limits", json={"maxPerDayUsd": 3000})
    assert user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 2500}).status_code == 200
    r = user.post("/api/trades", json={"coin": "ETH", "side": "buy", "usd": 600})
    assert r.json()["error"]["code"] == "over_day_limit"


def test_no_limits_by_default_so_any_amount_goes(env: Env, user: TestClient) -> None:
    assert user.post("/api/trades", json={"coin": "BTC", "side": "buy", "usd": 9000}).status_code == 200
    user.put("/api/me/limits", json={"maxPerTradeUsd": 100})
    r = user.post("/api/trades", json={"coin": "BTC", "side": "sell", "usd": 500})
    assert r.json()["error"]["code"] == "over_trade_limit"
    user.put("/api/me/limits", json={"maxPerTradeUsd": None})  # removed again
    assert user.post("/api/trades", json={"coin": "BTC", "side": "sell", "usd": 500}).status_code == 200


def test_the_default_permission_has_no_caps_unless_you_set_limits(env: Env, user: TestClient) -> None:
    p = user.post("/api/permission/grant").json()
    assert (p["maxPerTradeUsd"], p["maxPerDayUsd"]) == (None, None)
    assert "no cap on the amount" in user.get("/api/activity").json()[0]["detail"]
    for _ in range(3):  # $3,000 each, $9,000 in a day: over the old placeholder caps
        assert trade(env, user, mode="auto", source="dev", usd_cents=300_000).status == "filled"
    p = user.post("/api/permission/grant", json={"maxPerDayUsd": 9_500}).json()  # only a day cap
    assert (p["maxPerTradeUsd"], p["maxPerDayUsd"]) == (None, 9_500)
    assert "up to $9,500.00 a day" in user.get("/api/activity").json()[0]["detail"]
    assert trade(env, user, mode="auto", source="dev", usd_cents=60_000).code == "permission_day_cap"
    user.put("/api/me/limits", json={"maxPerTradeUsd": 400, "maxPerDayUsd": 20_000})
    p = user.post("/api/permission/grant").json()  # no cap asked for: none, though your own limits still apply
    assert (p["maxPerTradeUsd"], p["maxPerDayUsd"]) == (None, None)
    assert trade(env, user, mode="auto", source="dev", usd_cents=50_000).code == "over_trade_limit"
    user.put("/api/me/limits", json={"maxPerTradeUsd": None, "maxPerDayUsd": None})  # limits removed: no old cap
    assert trade(env, user, mode="auto", source="dev", usd_cents=50_000).status == "filled"
    p = user.post("/api/permission/grant", json={"maxPerTradeUsd": 900}).json()
    assert p["maxPerTradeUsd"] == 900
    user.put("/api/me/limits", json={"maxPerTradeUsd": 300})
    p = user.post("/api/permission/grant", json={"maxPerTradeUsd": 900}).json()  # a cap above your limit: the limit
    assert p["maxPerTradeUsd"] == 300
    user.post("/api/permission/revoke")
    assert user.get("/api/permission").json()["maxPerTradeUsd"] is None  # what a grant would give: no cap


def test_auto_needs_the_permission_within_its_caps(env: Env, user: TestClient) -> None:
    r = trade(env, user, mode="auto")
    assert r.status == "blocked" and r.code == "no_permission"
    with env.session() as s:
        msg = s.scalars(select(InboxMessage)).one()
        assert msg.kind == "blocked" and "Auto-trading permission" in msg.body
    p = user.post("/api/permission/grant", json={"maxPerTradeUsd": 50, "maxPerDayUsd": 120}).json()
    assert p["status"] == "active" and p["allowedCoins"] == list(COINS) and p["maxPerTradeUsd"] == 50
    assert trade(env, user, mode="auto").code == "permission_trade_cap"
    assert trade(env, user, mode="auto", usd_cents=5_000).status == "filled"
    assert trade(env, user, mode="auto", usd_cents=5_000).status == "filled"
    assert trade(env, user, mode="auto", usd_cents=5_000).code == "permission_day_cap"
    assert trade(env, user, mode="approve", usd_cents=5_000).status == "pending"  # Approve needs no permission
    p = user.get("/api/permission").json()
    assert p["usedTodayUsd"] == 100
    save_fixture("permission", p)
    assert user.post("/api/permission/revoke").json()["status"] == "revoked"
    assert trade(env, user, mode="auto", usd_cents=1_000).code == "no_permission"


def test_an_error_inside_a_check_blocks_the_trade(env: Env, user: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_: Any) -> bool:
        raise RuntimeError("broken")

    monkeypatch.setattr(risk, "kill_switch_on", boom)
    r = trade(env, user)
    assert r.status == "blocked" and r.code == "check_failed" and r.reason == risk.CHECK_FAILED
    with env.session() as s:
        assert s.scalars(select(LedgerEntry.kind)).all() == ["blocked"]
