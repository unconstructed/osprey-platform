"""Hold this mix: validation, defaults by pool size, the preview math, band math, cap waits, the Steady limit fix
(exempt from the wait), resets, rebalance now in Approve mode."""

from datetime import timedelta
from typing import Any

from conftest import T0, Env, save_fixture
from fastapi.testclient import TestClient
from test_trading_risk import kinds

from osprey_api import scheduler
from osprey_api.freepool.holdmix import defaults_for, label_for, wait_days
from osprey_api.models import HoldMix, iso

MIX = {"enabled": True, "cryptoSharePct": 40, "btcSplitPct": 60, "mode": "auto"}


def put(user: TestClient, **body: Any) -> dict[str, Any]:
    r = user.put("/api/hold-mix", json=body)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def preview(user: TestClient, **body: Any) -> dict[str, Any]:
    r = user.post("/api/hold-mix/preview", json=body)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


def buy(user: TestClient, coin: str, usd: float) -> None:
    assert user.post("/api/trades", json={"coin": coin, "side": "buy", "usd": usd}).status_code == 200


def check(env: Env, user: TestClient, **delta: float) -> list[dict[str, Any]]:
    """Runs the 5-minute check after moving the clock; returns the fills it made (oldest first)."""
    before = {f["id"] for f in fills_of(user)}
    scheduler.run_job("hold_mix", env.advance(**delta))
    return [f for f in fills_of(user) if f["id"] not in before]


def fills_of(user: TestClient) -> list[dict[str, Any]]:
    return [a["fill"] for a in user.get("/api/activity").json() if a["kind"] == "trade"][::-1]


def big_limits(user: TestClient) -> None:
    user.put("/api/me/limits", json={"maxPerTradeUsd": 100_000, "maxPerDayUsd": 1_000_000})


def auto_user(user: TestClient) -> None:
    big_limits(user)
    user.post("/api/permission/grant")


def test_mix_validation_labels_and_defaults(env: Env, user: TestClient) -> None:
    def err(**body: Any) -> str:
        r = user.put("/api/hold-mix", json=body)
        assert r.status_code == 400, r.text
        out: str = r.json()["error"]["message"]
        return out

    assert err(cryptoSharePct=85) == "Pick a crypto share from 0% to 80%, in steps of 5%."
    assert err(cryptoSharePct=42) == "Pick a crypto share from 0% to 80%, in steps of 5%."
    assert err(btcSplitPct=55).endswith("in steps of 10%.")
    assert err(cryptoSharePct=80, btcSplitPct=100) == ("That mix puts 80% in Bitcoin, and the most one coin can have "
                                                       "is 60%. Pick a smaller crypto share or a more even split.")
    assert err(bandPct=40) == "Pick a band of 30% or 50%."
    assert err(capPer30d=3) == "Pick at most 1, 2, 4 or 8 rebalances in 30 days, or no limit."
    assert err(resetDays=30) == "Pick a reset every 90, 180 or 365 days, or none."
    assert err(mode="sometimes") == "Pick Auto-trade or Approve each trade."

    fresh = user.get("/api/hold-mix").json()  # 10,000 USD in the free pool: band 50, cap 1
    assert fresh["enabled"] is False and (fresh["bandPct"], fresh["capPer30d"]) == (50, 1)
    assert defaults_for(500_000) == (30, 2) and defaults_for(500_001) == (50, 1)
    assert [wait_days(c) for c in (1, 2, 4, 8, None)] == [30, 15, 8, 4, None]
    assert [label_for(p) for p in (0, 50, 55, 80)] == ["steady", "steady", "balanced", "balanced"]
    saved = put(user, cryptoSharePct=60, btcSplitPct=50, capPer30d=None, resetDays=180)
    assert saved["label"] == "balanced" and saved["labelPlaceholder"] is True and saved["capPer30d"] is None
    assert saved["resetDays"] == 180 and saved["enabled"] is False and saved["nextAllowedAt"] is None
    assert kinds(user) == ["hold_mix_changed"]
    save_fixture("hold-mix", saved)


def test_preview_shows_current_target_trades_and_fees(env: Env, user: TestClient) -> None:
    p = preview(user, cryptoSharePct=40, btcSplitPct=60)
    assert p["current"] == {"BTC": 0, "ETH": 0, "USDC": 100} and p["target"] == {"BTC": 24, "ETH": 16, "USDC": 60}
    assert p["outsideBand"] is True and p["totalFeeUsd"] == 12
    assert p["trades"] == [{"coin": "BTC", "side": "buy", "usd": 2400, "feeUsd": 7.2},
                           {"coin": "ETH", "side": "buy", "usd": 1600, "feeUsd": 4.8}]
    assert p["defaults"] == {"bandPct": 50, "capPer30d": 1} and p["label"] == "steady"
    assert p["labelPlaceholder"] is True and p["worstFallPct"] is None
    big_limits(user)
    buy(user, "BTC", 5000)  # 0.0997 BTC, worth $4,985 at 50,000
    p = preview(user, cryptoSharePct=40, btcSplitPct=60)
    assert p["current"] == {"BTC": 49.9, "ETH": 0, "USDC": 50.1}
    assert p["trades"] == [{"coin": "BTC", "side": "sell", "usd": 2588.6, "feeUsd": 7.77},
                           {"coin": "ETH", "side": "buy", "usd": 1597.6, "feeUsd": 4.79}]
    assert p["totalFeeUsd"] == 12.56
    save_fixture("hold-mix-preview", p)
    assert user.post("/api/hold-mix/preview", json={"cryptoSharePct": 90, "btcSplitPct": 50}).status_code == 400


def test_band_is_a_share_of_each_coins_target(env: Env, user: TestClient) -> None:
    big_limits(user)
    buy(user, "BTC", 3000)  # BTC 29.9% of the pool; target 40% at band 30 trades outside 28% to 52%
    assert preview(user, cryptoSharePct=40, btcSplitPct=100, bandPct=30)["outsideBand"] is False
    buy(user, "BTC", 2500)  # 54.9%
    assert preview(user, cryptoSharePct=40, btcSplitPct=100, bandPct=30)["outsideBand"] is True
    assert preview(user, cryptoSharePct=40, btcSplitPct=100, bandPct=50)["outsideBand"] is False  # 20% to 60%


def test_check_rebalances_then_waits_for_its_cap(env: Env, user: TestClient) -> None:
    auto_user(user)
    put(user, **MIX, bandPct=30, capPer30d=2)
    made = check(env, user, minutes=5)
    assert [(f["coin"], f["side"], f["usd"]) for f in made] == [("BTC", "buy", 2400), ("ETH", "buy", 1600)]
    assert made[0]["source"] == "hold_mix" and made[0]["why"].startswith("Your mix: BTC drifted to 0% of your free")
    hm = user.get("/api/hold-mix").json()
    assert hm["nextAllowedAt"] == iso(T0 + timedelta(minutes=5, days=15))
    assert check(env, user, minutes=5) == []  # back in its bands
    env.set_price("BTC", 80_000)  # BTC 33.5%: outside 16.8% to 31.2%, but the 15-day wait isn't over
    assert check(env, user, minutes=5) == []
    made = check(env, user, days=15)
    assert [(f["coin"], f["side"]) for f in made] == [("BTC", "sell"), ("ETH", "buy")]
    assert made[0]["why"] == ("Your mix: BTC drifted to 33.5% of your free money, outside its band of 16.8% to "
                              "31.2%, so it goes back to 24% BTC, 16% ETH and 60% cash.")


def test_a_steady_limit_fix_ignores_the_wait_and_the_cap(env: Env, user: TestClient) -> None:
    auto_user(user)
    put(user, **MIX, bandPct=30, capPer30d=1)
    check(env, user, minutes=5)
    last = user.get("/api/hold-mix").json()["lastRebalanceAt"]
    env.set_price("BTC", 300_000)  # BTC 65.4% of the pool: over Steady's 60%
    made = check(env, user, days=1)
    assert [(f["coin"], f["side"]) for f in made] == [("BTC", "sell")]  # the fix only: ETH waits
    assert made[0]["why"] == "Your mix: BTC is 65.4% of your free money, over Steady's limit of 60% in one coin."
    assert user.get("/api/hold-mix").json()["lastRebalanceAt"] == last  # not counted as a rebalance
    assert check(env, user, minutes=5) == []


def test_reset_rebalances_on_schedule(env: Env, user: TestClient) -> None:
    auto_user(user)
    put(user, **MIX, bandPct=50, capPer30d=None, resetDays=90)
    check(env, user, minutes=5)
    env.set_price("BTC", 55_000)  # BTC 25.7%: inside its band
    assert check(env, user, days=89) == []
    user.post("/api/permission/grant")  # it lasts 90 days
    made = check(env, user, days=1)
    assert [(f["coin"], f["side"]) for f in made] == [("BTC", "sell"), ("ETH", "buy")]
    assert made[0]["why"] == "Your mix: the 90-day reset, back to 24% BTC, 16% ETH and 60% cash."
    with env.session() as s:
        hm = s.get(HoldMix, user.get("/api/me").json()["userKey"])
        assert hm is not None and hm.last_reset_at == env.clock.now()
    assert check(env, user, minutes=5) == []


def test_rebalance_now_in_approve_mode(env: Env, user: TestClient) -> None:
    shown = user.get("/api/hold-mix").json()  # never saved: the default mix, 40% crypto split 60/40, Approve
    results = user.post("/api/hold-mix/rebalance").json()["results"]  # rebalances to it, and saves it (still off)
    assert user.get("/api/hold-mix").json() == shown | {"lastRebalanceAt": iso(T0),
                                                        "nextAllowedAt": iso(T0 + timedelta(days=30))}
    assert [x["status"] for x in results] == ["pending", "pending"]
    assert results[0]["approval"]["sourceName"] == "Hold this mix" and results[0]["approval"]["usd"] == 2400
    again = user.post("/api/hold-mix/rebalance")
    assert again.status_code == 400 and again.json()["error"]["code"] == "waiting"
    for x in results:
        assert user.post(f"/api/approvals/{x['approval']['id']}/approve").status_code == 200
    assert user.get("/api/hold-mix").json()["lastRebalanceAt"] == iso(T0)
    assert user.get("/api/account").json()["free"]["qty"] == {"BTC": 0.047856, "ETH": 0.7976}
