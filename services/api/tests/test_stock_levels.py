"""The stocks risk quiz, your stock level and the access tiers (Training wheels, Standard, God mode), enforced on hand
stock orders (osprey_api/stocklevels.py; docs/stocks-plan.md section 4). Crypto has no customer level (decision 18)."""

from typing import Any

import httpx
import pytest
from conftest import ADMIN_TOKEN, QUIZ_CAREFUL, QUIZ_EXPERIENCED, QUIZ_MIDDLE, Env, save_fixture, take_quiz
from fastapi.testclient import TestClient

from osprey_api import stocks
from osprey_api.broker import BrokerError
from osprey_api.models import StockOrder, StockProfile
from osprey_api.risklevels import COINS, levels
from osprey_api.stocklevels import CAPS, TIERS, WHY, kind_of, normalize_typed, score


def buy(user: TestClient, symbol: str, usd: float = 50) -> httpx.Response:
    return user.post("/api/stocks/orders", json={"symbol": symbol, "side": "buy", "usd": usd})


def sell(user: TestClient, symbol: str, usd: float = 10) -> httpx.Response:
    return user.post("/api/stocks/orders", json={"symbol": symbol, "side": "sell", "usd": usd})


def error(r: httpx.Response) -> dict[str, str]:
    assert r.status_code == 400, r.text
    out: dict[str, str] = r.json()["error"]
    return out


def ok(r: httpx.Response) -> Any:
    assert r.status_code == 200, r.text
    return r.json()


def activity(user: TestClient) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = user.get("/api/activity").json()
    return out


def ask_for_god_mode(user: TestClient, typed: str = "I understand") -> httpx.Response:
    return user.post("/api/stocks/profile/god-mode", json={"typed": typed})


def test_scoring() -> None:
    highest = QUIZ_EXPERIENCED
    assert score(QUIZ_CAREFUL) == ("cash-first", WHY["cash-first"])
    assert score(QUIZ_MIDDLE) == ("steady", WHY["steady"])
    assert score(highest) == ("explorer", WHY["explorer"])
    first_time = next(why for q, a, _, why in CAPS if (q, a) == ("experience", "none"))
    assert score(highest | {"experience": "none"}) == ("steady", first_time)
    assert first_time == "Since this is your first time with stocks, we suggest starting with funds."
    assert score(highest | {"when": "year"})[0] == "cash-first"
    assert score(highest | {"drop": "sell"})[0] == "steady"
    assert score(highest | {"savings": "most"})[0] == "steady"
    assert score(QUIZ_MIDDLE | {"goal": "most"}) == ("balanced", WHY["balanced"])  # 7 points
    assert score(QUIZ_MIDDLE | {"goal": "most", "income": "steady", "drop": "buy_more"})[0] == "bold"  # 9 points


def test_kind_of() -> None:
    assert kind_of("SPY", "SPDR S&P 500 ETF Trust") == "fund" and kind_of("BND", "Vanguard Total Bond") == "fund"
    assert kind_of("AAPL", "Apple Inc. Common Stock") == "stock"
    assert kind_of("TQQQ", "ProShares UltraPro QQQ") == "leveraged"
    assert kind_of("ZZZZ", "Direxion Daily Something Bull 3X Shares") == "leveraged"  # by a word in its name
    for symbol, name in (("USD", "ProShares Ultra Semiconductors"), ("UYG", "ProShares Ultra Financials"),
                         ("RWM", "ProShares Short Russell2000"), ("SPDN", "Direxion Daily S&P 500 Bear 1X Shares"),
                         ("NVDU", "Direxion Daily NVDA Bull 1.5X Shares"), ("SVIX", "-1x Short VIX Futures ETF")):
        assert kind_of(symbol, name) == "leveraged", symbol
    assert kind_of("TXG", "10x Genomics, Inc. Class A Common Stock") == "stock"  # 10x is no multiple of a fund
    assert kind_of("VGSH", "Vanguard Short-Term Treasury ETF") == "fund"
    assert kind_of("XYZ", "ProShares Short-Term Bond ETF") == "stock"  # Short-Term isn't Short
    assert kind_of("XYZ", "Some Sector ETF") == "stock"  # a fund not on the list counts as a single stock


def test_levels_guide(env: Env) -> None:
    g = ok(env.client.get("/api/stocks/levels"))  # no sign-in needed
    assert g["placeholder"] is True
    assert [lv["id"] for lv in g["levels"]] == ["cash-first", "steady", "balanced", "bold", "explorer"]
    assert [lv["name"] for lv in g["levels"]] == [lv["name"] for lv in levels()]  # one scale with crypto's
    assert [lv["access"] for lv in g["levels"]] == ["training", "training", "standard", "standard", "standard"]
    assert [t["id"] for t in g["tiers"]] == ["training", "standard", "god"]
    training = g["tiers"][0]
    assert (training["name"], training["holdingCapPct"], training["tradesPerDayPerHolding"]) == (
        "Training wheels", 50, 1)
    assert training["kinds"] == ["fund"] and g["tiers"][2]["kinds"] == ["fund", "stock", "leveraged"]
    assert len(g["quiz"]) == 6 and all(len(q["answers"]) == 3 for q in g["quiz"])
    assert all(set(a) == {"id", "text"} for q in g["quiz"] for a in q["answers"])  # no points leaked
    save_fixture("stock-levels", g)


def test_profile_before_the_quiz_and_without_a_key(env: Env, user: TestClient) -> None:
    stocks.set_stocks(stocks.StockService(None, None))  # these describe the customer, not the broker
    assert env.client.get("/api/stocks/levels").status_code == 200
    p = ok(user.get("/api/stocks/profile"))
    assert p == {"level": None, "suggested": None, "why": None, "quizAt": None, "levelAt": None,
                 "access": "training", "godMode": {"status": "off", "askedAt": None, "onAt": None}}
    with env.session() as s:
        assert s.query(StockProfile).count() == 0  # nothing stored until the quiz
    assert take_quiz(user, QUIZ_MIDDLE)["level"] == "steady"


def test_quiz_sets_the_level(env: Env, user: TestClient) -> None:
    p = take_quiz(user, QUIZ_MIDDLE)
    assert (p["level"], p["suggested"], p["why"], p["access"]) == ("steady", "steady", WHY["steady"], "training")
    assert p["quizAt"] == p["levelAt"] == "2026-11-30T12:00:00Z"
    e = activity(user)[0]
    assert (e["kind"], e["title"]) == ("level_changed", "Stock level: Steady")
    assert e["detail"] == ("From your quiz (Osprey suggests Steady). It applies to stocks only; crypto stays as "
                           "it is.")

    assert take_quiz(user, QUIZ_MIDDLE)["level"] == "steady"
    e = activity(user)[0]
    assert (e["title"], e["detail"]) == ("Quiz retaken: Steady", "Osprey still suggests Steady. Your stock level "
                                                                 "stays the same.")

    p = take_quiz(user, QUIZ_EXPERIENCED)
    assert (p["level"], p["suggested"], p["access"]) == ("explorer", "explorer", "standard")
    e = activity(user)[0]
    assert e["title"] == "Stock level: Explorer" and e["detail"].endswith("Single stocks are allowed now.")


def test_bad_answers_change_nothing(env: Env, user: TestClient) -> None:
    missing = {k: v for k, v in QUIZ_MIDDLE.items() if k != "goal"}
    for answers in (missing, QUIZ_MIDDLE | {"goal": "nope"}, QUIZ_MIDDLE | {"nope": "wait"}):
        r = user.post("/api/stocks/quiz", json={"answers": answers})
        assert error(r) == {"code": "bad_answers", "message": "Answer every question with one of its answers."}
    assert ok(user.get("/api/stocks/profile"))["level"] is None
    assert "level_changed" not in [e["kind"] for e in activity(user)]


def test_pick_a_level(env: Env, user: TestClient) -> None:
    r = user.put("/api/stocks/profile/level", json={"level": "bold"})
    assert error(r)["code"] == "quiz_first"
    take_quiz(user, QUIZ_MIDDLE)
    p = ok(user.put("/api/stocks/profile/level", json={"level": "bold"}))
    assert (p["level"], p["suggested"], p["access"]) == ("bold", "steady", "standard")
    e = activity(user)[0]
    assert (e["kind"], e["title"]) == ("level_changed", "Stock level: Bold")
    assert e["detail"] == "Changed from Steady. Osprey suggested Steady. Single stocks are allowed now."
    assert error(user.put("/api/stocks/profile/level", json={"level": "nope"}))["code"] == "unknown_level"
    n = len(activity(user))
    assert ok(user.put("/api/stocks/profile/level", json={"level": "bold"}))["level"] == "bold"
    assert len(activity(user)) == n  # the same level: nothing to record
    ok(user.put("/api/stocks/profile/level", json={"level": "cash-first"}))
    assert activity(user)[0]["detail"] == ("Changed from Bold. Osprey suggested Steady. Funds only now; stocks you "
                                           "hold stay, and you can still sell them.")


def test_training_wheels_on_stock_orders(env: Env, user: TestClient) -> None:
    # A fresh user has no quiz: Training wheels.
    e = error(buy(user, "AAPL"))
    assert e == {"code": "locked", "message": "Training wheels allows only the funds on Osprey’s list until you take "
                                              "the quiz (Strategies, Stocks). Single stocks and other funds unlock "
                                              "at Balanced, or in God mode (Account)."}
    e = error(buy(user, "TQQQ"))
    assert e == {"code": "locked", "message": "TQQQ is a leveraged or inverse fund: those need God mode (Account)."}
    ok(buy(user, "SPY", 100))
    e = error(buy(user, "SPY"))
    assert e == {"code": "one_a_day", "message": "Training wheels allows one trade a day in each holding, and "
                                                 "you’ve traded SPY today. Try again tomorrow, New York time."}
    assert error(sell(user, "SPY"))["code"] == "one_a_day"  # sells count too

    env.advance(days=1)  # the next New York day
    ok(sell(user, "SPY", 10))
    e = error(buy(user, "VOO", 60_000))  # the shared account's equity is 100,000: at most 50,000 in one
    assert e == {"code": "holding_cap", "message": "Training wheels keeps each holding to 50% of your stock money, "
                                                   "so you can buy up to $50,000.00 more of VOO."}
    assert len(env.alpaca.placed) == 2  # nothing refused ever reached Alpaca
    with env.session() as s:
        assert s.query(StockOrder).count() == 2  # and none was recorded


def test_a_rejected_order_does_not_use_up_the_day(env: Env, user: TestClient) -> None:
    env.alpaca.refuse = "insufficient buying power"
    assert error(buy(user, "SPY"))["code"] == "broker_said_no"
    env.alpaca.refuse = None
    ok(buy(user, "SPY"))


def test_orders_waiting_for_the_open_count(env: Env, user: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """Orders queued while the market is closed (nights, weekends) fill at one open: they can't stack up past one a
    day in each holding, or past the cap, by being sent on different New York days."""
    env.alpaca.is_open = False
    ok(buy(user, "SPY", 100))
    env.advance(days=1)  # still closed: the order still waits
    e = error(buy(user, "SPY"))
    assert e == {"code": "one_a_day", "message": "Training wheels allows one trade a day in each holding, and your "
                                                 "last SPY order is still waiting to fill. Try again once it has."}

    monkeypatch.setitem(TIERS["training"], "tradesPerDayPerHolding", None)  # the cap alone counts waiting buys too
    ok(buy(user, "VOO", 40_000))
    env.advance(days=1)
    e = error(buy(user, "VOO", 40_000))  # nothing has filled: equity 100,000, 40,000 waiting
    assert e == {"code": "holding_cap", "message": "Training wheels keeps each holding to 50% of your stock money, "
                                                   "so you can buy up to $10,000.00 more of VOO."}
    monkeypatch.undo()

    env.alpaca.open_market()  # both fill; the next order brings them up to date first
    env.advance(days=1)
    ok(buy(user, "SPY", 100))
    assert len(env.alpaca.placed) == 3


def test_the_shared_account_counts_your_own_shares(env: Env, user: TestClient) -> None:
    """Osprey's shared Demo account holds every Demo customer's shares: the cap counts only yours."""
    other = env.device_client()
    take_quiz(other, QUIZ_EXPERIENCED)  # Standard: no cap
    ok(buy(other, "VOO", 60_000))
    ok(buy(user, "VOO", 100))  # Training wheels, holding no VOO of their own
    ok(sell(other, "VOO", 30_000))  # frees the shared account's cash for the next buy
    env.advance(days=1)
    e = error(buy(user, "VOO", 50_000))  # 50% of the shared account's 100,000, less your own $100
    assert e == {"code": "holding_cap", "message": "Training wheels keeps each holding to 50% of your stock money, "
                                                   "so you can buy up to $49,900.00 more of VOO."}


def test_a_lost_order_is_checked_before_another(env: Env, user: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def lost(*args: Any, **kwargs: Any) -> Any:
        raise BrokerError(0, "Alpaca can't be reached right now. Try again in a minute.")

    monkeypatch.setattr(env.alpaca, "place_order", lost)  # never reached Alpaca, but Osprey can't know yet
    assert error(buy(user, "SPY"))["code"] == "broker_said_no"
    monkeypatch.undo()
    env.advance(minutes=1)
    e = error(buy(user, "SPY"))  # it may have reached Alpaca: it counts, with its own words
    assert e == {"code": "one_a_day", "message": "We’re still checking your last SPY order with the broker. Look at "
                                                 "your orders in a few minutes."}
    env.advance(minutes=5)  # Alpaca never got it: marked failed, so the day is free again
    ok(buy(user, "SPY"))


def test_a_lost_answer_that_reached_alpaca_counts_as_traded(env: Env, user: TestClient) -> None:
    env.alpaca.lose_answer = True  # sent and filled, but the answer was lost
    assert error(buy(user, "SPY"))["code"] == "broker_said_no"
    env.alpaca.lose_answer = False
    env.advance(minutes=1)
    assert "you’ve traded SPY today" in error(buy(user, "SPY"))["message"]


def test_access_drop_never_traps_a_holding(env: Env, user: TestClient) -> None:
    take_quiz(user, QUIZ_EXPERIENCED)
    ok(buy(user, "AAPL", 50))
    ok(user.put("/api/stocks/profile/level", json={"level": "steady"}))
    assert error(sell(user, "AAPL"))["code"] == "one_a_day"  # Training wheels counts today's buy
    env.advance(days=1)
    ok(sell(user, "AAPL", 10))  # sells are never locked
    e = error(buy(user, "AAPL"))
    assert e == {"code": "locked", "message": "Steady holds funds on Osprey’s list only. Single stocks and other "
                                              "funds unlock at Balanced: change your stock level or unlock God mode "
                                              "in Account."}


def test_standard_allows_single_stocks_not_leveraged(env: Env, user: TestClient) -> None:
    take_quiz(user, QUIZ_EXPERIENCED)
    ok(buy(user, "AAPL", 50))
    ok(buy(user, "AAPL", 60_000))  # no daily count, no cap on a holding
    e = error(buy(user, "TQQQ"))
    assert e["code"] == "locked" and "God mode" in e["message"]


def test_god_mode_typed_then_24_hours(env: Env, user: TestClient) -> None:
    take_quiz(user, QUIZ_MIDDLE)
    e = error(ask_for_god_mode(user, "yes"))
    assert e == {"code": "type_it", "message": "Type “I understand” to unlock God mode."}
    p = ok(ask_for_god_mode(user, " i understand. "))
    g = p["godMode"]
    assert g == {"status": "waiting", "askedAt": "2026-11-30T12:00:00Z", "onAt": "2026-12-01T12:00:00Z"}
    assert p["access"] == "training" and error(buy(user, "TQQQ"))["code"] == "locked"
    save_fixture("stock-profile", p)
    e = activity(user)[0]
    assert (e["kind"], e["title"]) == ("god_mode", "God mode asked for")
    assert e["detail"].startswith("It turns on 1 Dec 12:00 UTC, 24 hours from now.")
    n = len(activity(user))
    assert ok(ask_for_god_mode(user, "“I Understand”"))["godMode"] == g  # already waiting: unchanged
    assert len(activity(user)) == n

    env.advance(hours=23, minutes=59)
    assert ok(user.get("/api/stocks/profile"))["godMode"]["status"] == "waiting"
    env.advance(minutes=1)
    p = ok(user.get("/api/stocks/profile"))
    assert (p["godMode"]["status"], p["access"]) == ("on", "god")
    ok(buy(user, "TQQQ"))
    ok(buy(user, "VOO", 60_000))  # no cap on a holding

    admin = {"Authorization": f"Bearer {ADMIN_TOKEN}"}  # the kill switch and your own limits still apply
    env.client.post("/api/admin/kill-switch", headers=admin, json={"on": True})
    assert error(buy(user, "TQQQ"))["code"] == "kill_switch"
    env.client.post("/api/admin/kill-switch", headers=admin, json={"on": False})
    user.put("/api/me/limits", json={"maxPerTradeUsd": 40})
    assert error(buy(user, "TQQQ"))["code"] == "over_trade_limit"

    p = ok(user.delete("/api/stocks/profile/god-mode"))
    assert (p["godMode"]["status"], p["access"]) == ("off", "training")
    e = activity(user)[0]
    assert (e["title"], e["detail"]) == ("God mode turned off", "You’re back to Training wheels. Turning it on "
                                                                "again takes another 24 hours.")
    ok(ask_for_god_mode(user))
    assert ok(user.delete("/api/stocks/profile/god-mode"))["godMode"]["status"] == "off"
    assert activity(user)[0]["title"] == "God mode cancelled"
    n = len(activity(user))
    ok(user.delete("/api/stocks/profile/god-mode"))  # already off: nothing to record
    assert len(activity(user)) == n
    assert [e["kind"] for e in activity(user) if "God mode" in e["title"]] == ["god_mode"] * 4


def test_god_mode_needs_no_quiz(env: Env, user: TestClient) -> None:
    ok(ask_for_god_mode(user))
    env.advance(hours=24)
    p = ok(user.get("/api/stocks/profile"))
    assert (p["level"], p["access"]) == (None, "god")
    ok(buy(user, "AAPL"))


def test_typed_text_is_checked_loosely() -> None:  # the app's typedIt mirrors this
    for typed in ("I understand", " i understand. ", "“I understand”", "‘I understand.’", '"I understand".'):
        assert normalize_typed(typed) == "i understand", typed
    for typed in ("I understand it", "", "I understand..", "understand"):
        assert normalize_typed(typed) != "i understand", typed


def test_crypto_is_unchanged_by_a_stock_level(env: Env, user: TestClient) -> None:
    assert take_quiz(user, QUIZ_CAREFUL)["level"] == "cash-first"
    ok(ask_for_god_mode(user))
    env.advance(hours=24)
    assert ok(user.get("/api/stocks/profile"))["access"] == "god"
    assert "riskLevel" not in ok(user.get("/api/me"))
    fill = ok(user.post("/api/trades", json={"coin": "AERO", "side": "buy", "usd": 500}))["fill"]
    assert fill["usd"] == 500  # the free pool: any coin, no cut
    ok(user.post("/api/subscriptions", json={"strategy": "momentum-explorer", "allocationUsd": 1000,
                                             "mode": "auto"}))  # no confirm, whatever the stock level
    assert ok(user.post("/api/permission/grant"))["allowedCoins"] == list(COINS)
