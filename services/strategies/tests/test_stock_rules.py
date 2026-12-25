import copy
import random
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Any

import pytest

from osprey_strategies import ALL, stock_rules
from osprey_strategies.stock_rules import (
    MAX_LOTS,
    TEMPLATES,
    Lot,
    RuleAction,
    decide,
    default_name,
    holding_cost,
    lot_views,
    open_lots,
    record_split,
    split_ratio,
    summary_text,
    templates_json,
    validate,
)

END = date(2026, 12, 14)  # a Monday


def sessions(n: int, end: date = END) -> list[str]:
    """The last n weekdays up to `end`, oldest first."""
    out: list[str] = []
    d = end
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d.isoformat())
        d -= timedelta(days=1)
    return out[::-1]


def bars(closes: Sequence[float], end: date = END) -> list[tuple[str, float]]:
    return list(zip(sessions(len(closes), end), closes, strict=True))


DAYS = sessions(40)
AS_OF = DAYS[-1]
DIP: dict[str, Any] = {"template": "buy_the_dip", "symbols": ["SPY"], "since": "2026-01-02",
       "params": {"dropPct": 5, "lookbackDays": 20, "buyPctOfCash": 25, "furtherDropPct": 5, "maxPctOfCash": 60,
                  "stopLossPct": 30}}
DROP: dict[str, Any] = {"template": "price_drop", "symbols": ["SPY"], "since": "2026-01-02",
        "params": {"usd": 100, "dropPct": 5, "windowDays": 5, "maxRunsPer30d": 2, "stopLossPct": 30}}
AT: dict[str, Any] = {"template": "buy_at_price", "symbols": ["SPY"], "since": "2026-01-02",
      "params": {"usd": 100, "price": 90, "stopLossPct": 10}}
TP: dict[str, Any] = {"template": "take_profit", "symbols": ["AAPL"], "since": "2026-01-02",
                      "params": {"risePct": 20, "sellPct": 25}}
TRAIL: dict[str, Any] = {"template": "trailing_stop", "symbols": ["AAPL"], "since": "2026-01-02",
                         "params": {"trailPct": 10}}


def buy(i: str, sym: str, qty: float, price: float, day: str, **kw: Any) -> dict[str, Any]:
    return {"id": i, "symbol": sym, "side": "buy", "qty": qty, "price": price, "day": day, **kw}


def sell(i: str, sym: str, qty: float, price: float, day: str, **kw: Any) -> dict[str, Any]:
    return {"id": i, "symbol": sym, "side": "sell", "qty": qty, "price": price, "day": day, **kw}


def flat_then(*last: float, level: float = 100.0, n: int = 40) -> dict[str, list[tuple[str, float]]]:
    return {"SPY": bars([level] * (n - len(last)) + list(last))}


# --- templates and settings ---

def test_five_templates_in_the_rule_template_shape_kept_out_of_the_crypto_list():
    js = templates_json()
    assert [t["template"] for t in js] == ["buy_the_dip", "price_drop", "buy_at_price", "take_profit",
                                           "trailing_stop"]
    assert [t["buys"] for t in js] == [True, True, True, False, False]
    assert [t["oneCoin"] for t in js] == [False, False, True, False, False]
    for t in js:
        assert set(t) == {"template", "name", "summary", "placeholder", "buys", "oneCoin", "note", "params"}
        assert t["placeholder"] is True
        for p in t["params"]:
            assert set(p) == {"key", "label", "min", "max", "unit", "default", "whole", "optional"}
            assert p["unit"] in ("%", "days", "usd", "price", "")
        if t["buys"]:
            stop = next(p for p in t["params"] if p["key"] == "stopLossPct")
            assert (stop["min"], stop["max"], stop["default"], stop["optional"]) == (2, 50, 10, False)
        text = " ".join([t["name"], t["summary"], t["note"], *(p["label"] for p in t["params"])]).lower()
        assert "placeholder" not in text and "coin" not in text
    assert all(e.spec.slug not in TEMPLATES for e in ALL)
    assert stock_rules.NOTE.startswith("Checked once a day, on closing prices.")


def test_validate_fills_defaults_and_normalizes():
    got = validate({"template": "buy_the_dip", "symbols": [" spy", "brk.b"], "params": {"stopLossPct": 10.0},
                    "allocationUsd": 1000.0}, can_trade=lambda s: True)
    assert got == {"template": "buy_the_dip", "symbols": ["SPY", "BRK.B"], "allocationUsd": 1000,
                   "params": {"dropPct": 5, "lookbackDays": 20, "buyPctOfCash": 25, "furtherDropPct": 5,
                              "maxPctOfCash": 100, "stopLossPct": 10}}
    assert isinstance(got["params"]["stopLossPct"], int)
    got = validate({"template": "buy_at_price", "symbols": ["SPY"], "allocationUsd": 250.5,
                    "params": {"usd": 99.99, "price": 531.1234, "stopLossPct": 7.5, "takeProfitPct": 20}})
    assert got["params"] == {"usd": 99.99, "price": 531.1234, "stopLossPct": 7.5, "takeProfitPct": 20}
    assert got["allocationUsd"] == 250.5
    sells = validate({"template": "trailing_stop", "symbols": ["AAPL"], "params": {}})
    assert sells == {"template": "trailing_stop", "symbols": ["AAPL"], "params": {"trailPct": 10}, "allocationUsd": 0}
    assert validate({"template": "take_profit", "symbols": ["AAPL"], "params": {"risePct": 30},
                     "allocationUsd": 0})["params"] == {"risePct": 30, "sellPct": 25}


@pytest.mark.parametrize(("settings", "message"), [
    ({"template": "buy_the_dip", "symbols": ["SPY"], "params": {}, "allocationUsd": 1000},
     "Every rule needs a stop-loss: pick how far below the buy price to sell (2% to 50%)."),
    ({"template": "buy_at_price", "symbols": ["SPY", "QQQ"], "params": {"price": 90, "stopLossPct": 10},
      "allocationUsd": 1000}, "Pick one stock or fund: this rule buys it at the price you pick."),
    ({"template": "trailing_stop", "symbols": [f"S{i}" for i in range(11)], "params": {}},
     "A rule watches at most 10 stocks or funds."),
    ({"template": "trailing_stop", "symbols": ["SP Y"], "params": {}}, "SP Y can't be traded here."),
    ({"template": "trailing_stop", "symbols": ["SPY", "spy"], "params": {}}, "SPY is in this rule twice."),
    ({"template": "trailing_stop", "symbols": [], "params": {}}, "Pick at least one stock or fund for this rule."),
    ({"template": "price_drop", "symbols": ["SPY"], "params": {"usd": 500, "stopLossPct": 10},
      "allocationUsd": 400}, "The amount to buy can't be more than the money for this rule ($400)."),
    ({"template": "price_drop", "symbols": ["SPY"], "params": {"usd": 1.99, "stopLossPct": 10},
      "allocationUsd": 1000}, "Pick the amount to buy from $2 to $10,000,000."),
    ({"template": "price_drop", "symbols": ["SPY"], "params": {"stopLossPct": 10}, "allocationUsd": 99.99},
     "Money for this rule starts at $100."),
    ({"template": "price_drop", "symbols": ["SPY"], "params": {"stopLossPct": 10}},
     "Please pick the money for this rule."),
    ({"template": "take_profit", "symbols": ["AAPL"], "params": {}, "allocationUsd": 100},
     "This rule sells only your own shares, so it needs no money."),
    ({"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000,
      "params": {"buyPctOfCash": 30, "maxPctOfCash": 20, "stopLossPct": 10}},
     "The most this rule may use must be at least the size of one buy."),
    ({"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000,
      "params": {"lookbackDays": 7.5, "stopLossPct": 10}}, "Please pick how many trading days back to look for the "
                                                          "high as a whole number."),
    ({"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000,
      "params": {"lookbackDays": 61, "stopLossPct": 10}}, "Pick how many trading days back to look for the high "
                                                         "from 5 to 60 trading days."),
    ({"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000, "params": {"stopLossPct": 1}},
     "Pick a stop-loss (how far below the buy price to sell) from 2% to 50%."),
    ({"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000, "params": {"stopLossPct": True}},
     "Please pick a stop-loss (how far below the buy price to sell) as a number."),
    ({"template": "buy_at_price", "symbols": ["SPY"], "allocationUsd": 1000, "params": {"stopLossPct": 10}},
     "Please pick the price to buy at."),
    ({"template": "buy_at_price", "symbols": ["SPY"], "allocationUsd": 1000,
      "params": {"price": 1.23456, "stopLossPct": 10}}, "Please pick the price to buy at with at most 4 decimals."),
    ({"template": "price_drop", "symbols": ["SPY"], "allocationUsd": 1000, "params": {"usd": 10.005,
                                                                                      "stopLossPct": 10}},
     "Please pick the amount to buy in dollars and cents."),
    ({"template": "buy_the_dip", "symbols": ["SPY"], "allocationUsd": 1000, "params": {"windowDays": 5}},
     'This rule has no setting called "windowDays".'),
    ({"template": "rsi", "symbols": ["SPY"], "params": {}},
     "Pick a rule: Buy the dip, Price drop, Buy at a price, Take profit or Trailing stop."),
    ({"template": "trailing_stop", "symbols": ["AAPL"], "params": {}, "name": "x"},
     'A stock rule has no setting called "name".'),
])
def test_validate_refuses_with_the_customers_text(settings, message):
    with pytest.raises(ValueError) as e:
        validate(settings)
    assert str(e.value) == message


def test_validate_asks_the_broker_for_each_symbol():
    with pytest.raises(ValueError, match="^ZZZZ can't be traded here.$"):
        validate({"template": "trailing_stop", "symbols": ["SPY", "ZZZZ"], "params": {}},
                 can_trade=lambda s: s != "ZZZZ")


def test_names_and_what_it_does():
    dip = {"template": "buy_the_dip", "symbols": ["SPY"], "params": {"stopLossPct": 10}}
    assert default_name(dip) == "Buy the SPY dip"
    assert default_name(dip | {"symbols": ["SPY", "QQQ"]}) == "Buy the SPY and QQQ dip"
    assert default_name(dip | {"symbols": ["A", "B", "C", "D"]}) == "Buy the dip in 4 stocks"
    assert default_name({"template": "trailing_stop", "symbols": ["AAPL"], "params": {}}) == \
        "Trailing stop on AAPL at 10%"
    assert default_name({"template": "take_profit", "symbols": ["AAPL", "MSFT"], "params": {}}) == \
        "Take profit on AAPL and MSFT at +20%"
    assert default_name(AT) == "Buy SPY at $90.00"
    assert default_name(DROP) == "Buy SPY after a 5% drop"
    assert summary_text(dip) == (
        "Buys with 25% of its cash when SPY closes 5% below its 20-day high, again every further 5%, up to 100%. "
        "Sells it all when it closes down 10% from the average price paid.")
    assert summary_text(dip | {"symbols": ["SPY", "QQQ"]}) == (
        "Buys with 25% of its cash when SPY or QQQ closes 5% below its 20-day high, again every further 5%, up to "
        "100% for each stock. Sells all of a stock when it closes down 10% from the average price paid.")
    assert summary_text(AT | {"params": AT["params"] | {"takeProfitPct": 15}}) == (
        "Buys $100 of SPY once, when it closes at $90.00 or lower. Sells it when it closes up 15% or down 10%.")
    assert summary_text(DROP | {"params": DROP["params"] | {"windowDays": 1, "maxRunsPer30d": 1}}) == (
        "Buys $100 of SPY when it closes 5% below its 1-day high, at most 1 time in 30 days. Sells each buy when it "
        "closes down 30%.")
    assert summary_text(TP) == ("Sells 25% of your AAPL shares when they close 20% above what you paid, and again at "
                                "each further 20% rise.")
    assert summary_text(TP | {"params": {"sellPct": 100}}) == \
        "Sells all of your AAPL shares when they close 20% above what you paid."
    assert summary_text(TRAIL) == ("Sells all your AAPL shares when they close 10% below their highest close since "
                                   "you've held them.")


# --- lots and what you paid ---

def test_open_lots_from_fills():
    fills = [buy("a", "SPY", 2, 100, DAYS[1]), buy("b", "SPY", 3, 110, DAYS[2]), buy("c", "QQQ", 1, 400, DAYS[2]),
             buy("d", "SPY", 1, 90, DAYS[3])]
    assert open_lots(fills) == [Lot("a", "SPY", 2, 100, DAYS[1]), Lot("b", "SPY", 3, 110, DAYS[2]),
                                Lot("c", "QQQ", 1, 400, DAYS[2]), Lot("d", "SPY", 1, 90, DAYS[3])]
    # A sell closes the lots it names, oldest first, as far as it filled: here part of them.
    named = [*fills, sell("s1", "SPY", 3.5, 95, DAYS[4], lots=["d", "b"])]
    assert [(lot.id, lot.qty) for lot in open_lots(named)] == [("a", 2), ("c", 1), ("d", 0.5)]
    # A sell naming no lots goes first in, first out over the symbol's lots.
    fifo = [*fills, sell("s2", "SPY", 2.5, 95, DAYS[4])]
    assert [(lot.id, lot.qty) for lot in open_lots(fifo)] == [("b", 2.5), ("c", 1), ("d", 1)]
    # Trimmed from the newest down to the book's shares; a symbol the book doesn't hold has no lots.
    assert [(lot.id, lot.qty) for lot in open_lots(fills, {"SPY": 4.25})] == [("a", 2), ("b", 2.25)]
    assert open_lots(fills, {"SPY": 10}) == [lot for lot in open_lots(fills) if lot.symbol == "SPY"]
    assert open_lots([buy("x", "SPY", 0.1, 100, DAYS[1]), sell("y", "SPY", 0.1, 100, DAYS[2], lots=["x"])]) == []


def scan_lots(fills: Sequence[dict[str, Any]]) -> list[Lot]:
    """open_lots as first written: every sell scans every lot. The faster one must give exactly the same."""
    left: dict[str, list[Any]] = {}
    for f in map(stock_rules.fill_of, fills):
        if f.qty <= 0:
            continue
        if f.side == "buy":
            left[f.id] = [f.symbol, f.qty, f.price, f.day]
            continue
        todo = f.qty
        for lot_id, row in left.items():
            if todo <= 0:
                break
            if row[0] != f.symbol or row[1] <= 0 or (f.lots and lot_id not in f.lots):
                continue
            take = min(row[1], todo)
            row[1] -= take
            todo -= take
    return [Lot(i, s, round(q, 9), p, d) for i, (s, q, p, d) in left.items() if round(q, 9) > 0]


def test_open_lots_gives_what_a_scan_of_every_lot_gives():
    rng = random.Random(5)
    for _ in range(200):
        fills: list[dict[str, Any]] = []
        for n in range(rng.randint(1, 60)):
            sym = rng.choice(["SPY", "QQQ"])
            ids = [f["id"] for f in fills if f["side"] == "buy"]
            if ids and rng.random() < 0.4:
                lots = rng.sample(ids, rng.randint(0, min(4, len(ids))))
                lots += rng.sample(lots, len(lots) // 2)  # names repeated, out of order, or another symbol's
                fills.append(sell(f"s{n}", sym, round(rng.uniform(0, 5), 9), 100, DAYS[1], lots=lots))
            else:
                buy_id = rng.choice(ids) if ids and rng.random() < 0.05 else f"b{n}"  # now and then an id again
                fills.append(buy(buy_id, sym, round(rng.choice([0, rng.uniform(0, 3)]), 9), 100 + n, DAYS[1]))
        assert open_lots(fills) == scan_lots(fills)


def test_holding_cost_is_first_in_first_out():
    fills = [buy("a", "AAPL", 10, 100, DAYS[1]), buy("b", "AAPL", 10, 120, DAYS[2]), buy("c", "MSFT", 1, 400, DAYS[2]),
             sell("s", "AAPL", 15, 130, DAYS[3])]
    assert holding_cost(fills, "AAPL") == pytest.approx(120)
    assert holding_cost(fills[:2], "AAPL") == pytest.approx(110)
    assert holding_cost([*fills, sell("t", "AAPL", 5, 140, DAYS[4])], "AAPL") is None
    assert holding_cost(fills[2:3]) == 400
    assert holding_cost([]) is None


def test_lot_view_gives_the_closes_that_sell_it():
    lot = Lot("a", "SPY", 0.41, 590.12, DAYS[30])
    rule = DROP | {"params": {"stopLossPct": 10, "takeProfitPct": 20}}
    assert lot_views(rule, [lot], {}) == [{"symbol": "SPY", "qty": 0.41, "buyPrice": 590.12, "boughtOn": DAYS[30],
                                           "stopPrice": 531.108, "takeProfitPrice": 708.144}]
    assert lot_views(rule | {"params": {"stopLossPct": 10}}, [lot], {})[0]["takeProfitPrice"] is None
    split = {"SPY": {"splits": [{"day": DAYS[31], "asOf": DAYS[32], "ratio": 0.25, "close": 600}]}}
    assert lot_views(rule, [lot], split)[0]["stopPrice"] == pytest.approx(132.777)


def test_buy_the_dips_lots_share_the_closes_that_sell_them():
    lots = [Lot("a", "SPY", 1, 100, DAYS[30]), Lot("q", "QQQ", 2, 400, DAYS[30]), Lot("b", "SPY", 3, 80, DAYS[34])]
    params = {"stopLossPct": 10, "takeProfitPct": 20}
    got = lot_views(DIP | {"params": params}, lots, {})
    assert [(x["symbol"], x["buyPrice"]) for x in got] == [("SPY", 100), ("QQQ", 400), ("SPY", 80)]
    # SPY: (100 + 3 x 80) / 4 shares = $85 a share; QQQ on its own.
    assert [(x["stopPrice"], x["takeProfitPrice"]) for x in got] == [(76.5, 102), (360, 480), (76.5, 102)]
    assert [x["stopPrice"] for x in lot_views(DROP | {"params": params}, lots, {})] == [90, 360, 72]
    # A 4:1 split after the first buy: its $100 share is four at $25, so (100 + 3 x 20) / 7 = $22.857.
    split = {"SPY": {"splits": [{"day": DAYS[31], "asOf": DAYS[32], "ratio": 0.25, "close": 100}]}}
    after = [lots[0], Lot("b", "SPY", 3, 20, DAYS[34])]
    assert lot_views(DIP | {"params": params}, after, split)[0]["stopPrice"] == pytest.approx(160 / 7 * 0.9, abs=1e-4)


# --- Buy the dip ---

def test_buy_the_dip_begins_at_the_fall_and_buys_a_share_of_its_cash():
    d = decide(DIP, flat_then(96), {}, {"cash": 1000, "shares": {}, "fills": []}, AS_OF)
    assert d.actions == ()
    assert d.state == {"SPY": {"seen": [AS_OF, 96]}}
    d = decide(DIP, flat_then(95), {}, {"cash": 1000, "shares": {}, "fills": []}, AS_OF)
    (a,) = d.actions
    assert (a.symbol, a.side, a.usd, a.ref, a.label) == ("SPY", "buy", 250, (AS_OF, 95), "dip buy")
    assert a.why == "SPY closed at $95.00, 5.0% below its high of $100.00 over the last 20 trading days."
    assert d.state["SPY"]["dip"] == {"from": AS_OF, "startCash": 1000}


def test_buy_the_dip_buys_again_at_each_further_fall_up_to_its_cap():
    start = DAYS[-4]
    state = {"SPY": {"seen": [DAYS[-2], 93], "dip": {"from": start, "startCash": 1000}}}
    one = [buy("b1", "SPY", 2.5, 95, DAYS[-3])]
    closes = {"SPY": bars([100] * 36 + [95, 94, 93, 92])}
    # One filled buy since the dip began: the next comes at 10% below the high.
    d = decide(DIP, closes, state, {"cash": 750, "shares": {"SPY": 2.5}, "fills": one}, AS_OF)
    assert d.actions == () and d.state["SPY"]["dip"] == {"from": start, "startCash": 1000}
    closes = {"SPY": bars([100] * 36 + [95, 94, 93, 90])}
    (a,) = decide(DIP, closes, state, {"cash": 750, "shares": {"SPY": 2.5}, "fills": one}, AS_OF).actions
    assert a.usd == 250 and a.why.endswith("Buy 2 of this dip.")
    # Two filled buys ($475): the third at 15% below, with what's left under the 60% cap.
    two = [*one, buy("b2", "SPY", 2.5, 95, DAYS[-2])]
    closes = {"SPY": bars([100] * 36 + [95, 94, 93, 85])}
    (a,) = decide(DIP, closes, state, {"cash": 525, "shares": {"SPY": 5}, "fills": two}, AS_OF).actions
    assert a.usd == 125
    three = [*two, buy("b3", "SPY", 1.4705882, 85, DAYS[-2])]
    closes = {"SPY": bars([100] * 36 + [95, 94, 93, 80])}
    assert decide(DIP, closes, state, {"cash": 400, "shares": {"SPY": 6.4705882}, "fills": three}, AS_OF).actions == ()
    # A buy that wasn't made (skipped or expired) is asked for again while the close is still that low.
    (a,) = decide(DIP, {"SPY": bars([100] * 36 + [95, 94, 93, 94])}, state,
                  {"cash": 1000, "shares": {}, "fills": []}, AS_OF).actions
    assert a.usd == 250


def test_a_dip_ends_on_a_close_above_its_high_or_once_its_start_is_out_of_reach():
    state = {"SPY": {"seen": [DAYS[-2], 95], "dip": {"from": DAYS[-3], "startCash": 1000}}}
    d = decide(DIP, {"SPY": bars([100] * 37 + [95, 95, 100.5])}, state, {"cash": 1000, "fills": []}, AS_OF)
    assert d.actions == () and "dip" not in d.state["SPY"]
    old = {"SPY": {"seen": [DAYS[-2], 95], "dip": {"from": "2025-01-02", "startCash": 5000}}}
    d = decide(DIP, flat_then(99), old, {"cash": 1000, "fills": []}, AS_OF)
    assert d.actions == () and "dip" not in d.state["SPY"]
    # Out of reach, and the close is low: a new dip begins at once, with today's cash.
    d = decide(DIP, flat_then(94), old, {"cash": 1000, "fills": []}, AS_OF)
    assert d.state["SPY"]["dip"] == {"from": AS_OF, "startCash": 1000} and d.actions[0].usd == 250


# --- Price drop and Buy at a price ---

def test_price_drop_measures_from_the_high_after_its_last_buy():
    closes = {"SPY": bars([100] * 34 + [110, 110, 100, 100, 100, 96])}
    (a,) = decide(DROP, closes, {}, {"cash": 1000, "fills": []}, AS_OF).actions
    assert (a.usd, a.label) == (100, "price drop buy")
    assert a.why == "SPY closed at $96.00, 12.7% below its high of $110.00 within 5 trading days."
    after = [buy("b", "SPY", 1, 100, DAYS[-4])]  # the 110s are before it
    assert decide(DROP, closes, {}, {"cash": 900, "shares": {"SPY": 1}, "fills": after}, AS_OF).actions == ()
    lower = {"SPY": bars([100] * 34 + [110, 110, 100, 100, 100, 95])}
    assert decide(DROP, lower, {}, {"cash": 900, "shares": {"SPY": 1}, "fills": after}, AS_OF).actions[0].usd == 100
    # Only the cash it has.
    assert decide(DROP, closes, {}, {"cash": 40, "fills": []}, AS_OF).actions[0].usd == 40
    assert decide(DROP, closes, {}, {"cash": 0.5, "fills": []}, AS_OF).actions == ()


def test_price_drop_buys_at_most_max_runs_in_30_days():
    two = [buy("a", "SPY", 1, 100, "2026-11-16"), buy("b", "SPY", 1, 100, "2026-12-01")]
    lower = {"SPY": bars([100] * 34 + [110, 110, 100, 100, 100, 94])}
    facts = {"cash": 800, "shares": {"SPY": 2}, "fills": two}
    assert decide(DROP, lower, {}, facts, AS_OF).actions == ()
    older = [buy("a", "SPY", 1, 100, "2026-11-13"), two[1]]  # 31 days before
    assert decide(DROP, lower, {}, facts | {"fills": older}, AS_OF).actions[0].usd == 100


def test_buy_at_a_price_buys_once_at_or_below_its_price():
    assert decide(AT, flat_then(90.01), {}, {"cash": 1000, "fills": []}, AS_OF).actions == ()
    (a,) = decide(AT, flat_then(90), {}, {"cash": 1000, "fills": []}, AS_OF).actions
    assert (a.usd, a.label, a.why) == (100, "buy at your price",
                                       "SPY closed at $90.00, at or below the $90.00 you picked.")
    # Asked again after a skipped or expired buy (no fill), never after a filled one, even once it's sold.
    assert decide(AT, flat_then(85), {"SPY": {"seen": [DAYS[-2], 90]}}, {"cash": 1000, "fills": []},
                  AS_OF).actions[0].usd == 100
    sold = [buy("b", "SPY", 1.1, 90, DAYS[-3]), sell("s", "SPY", 1.1, 80, DAYS[-2], lots=["b"])]
    assert decide(AT, flat_then(85), {}, {"cash": 988, "shares": {}, "fills": sold}, AS_OF).actions == ()


# --- exits ---

def test_buy_the_dip_sells_all_its_lots_at_once_from_the_average_paid():
    rule = DIP | {"params": DIP["params"] | {"stopLossPct": 10, "takeProfitPct": 10}}
    fills = [buy("a", "SPY", 1, 100, DAYS[1]), buy("b", "SPY", 3, 80, DAYS[2])]  # $85 a share on average
    facts = {"cash": 0, "shares": {"SPY": 4}, "fills": fills}
    # 88: past the first buy's own stop-loss and the second's own take-profit, but neither for the average.
    assert decide(rule, flat_then(88, level=88), {}, facts, AS_OF).actions == ()
    (a,) = decide(rule, flat_then(93.5, level=93.5), {}, facts, AS_OF).actions
    assert (a.side, a.qty, a.lots, a.label) == ("sell", 4, ("a", "b"), "take-profit")
    assert a.why == "SPY closed at $93.50, 10.0% above the $85.00 average paid."
    (a,) = decide(rule, flat_then(76.5, level=76.5), {}, facts, AS_OF).actions
    assert (a.qty, a.label, a.why) == (4, "stop-loss", "SPY closed at $76.50, 10.0% below the $85.00 average paid.")


def test_a_stop_loss_ends_the_buying_in_its_dip():
    start = DAYS[-6]
    state = {"SPY": {"seen": [DAYS[-2], 88], "dip": {"from": start, "startCash": 1000}}}
    closes = {"SPY": bars([100] * 34 + [95, 94, 88, 88, 88, 84])}
    fills = [buy("a", "SPY", 2.5, 95, DAYS[-5]), sell("s", "SPY", 2.5, 85, DAYS[-3], lots=["a"])]
    facts = {"cash": 960, "shares": {}, "fills": fills}
    d = decide(DIP, closes, state, facts, AS_OF)  # 16% below the high: past the second step
    assert d.actions == () and d.state["SPY"]["dip"] == {"from": start, "startCash": 1000}
    # Sold for more than it paid instead: the second step buys.
    gain = [fills[0], sell("s", "SPY", 2.5, 97, DAYS[-3], lots=["a"])]
    assert decide(DIP, closes, state, facts | {"fills": gain}, AS_OF).actions[0].usd == 250
    # After a sale that only partly filled, the average is of what was still open: 0.1 at 100 and 0.1 at 80, so $90.
    partly = [buy("a", "SPY", 1, 100, DAYS[-5]), buy("b", "SPY", 0.1, 80, DAYS[-5]),
              sell("s", "SPY", 0.9, 120, DAYS[-4], lots=["a", "b"])]
    for price, usd in ((95, [250]), (89, [])):
        done = [*partly, sell("t", "SPY", 0.2, price, DAYS[-3], lots=["a", "b"])]
        assert [a.usd for a in decide(DIP, closes, state, facts | {"fills": done}, AS_OF).actions] == usd
    # A loss from before this dip began doesn't count.
    old = [buy("o", "SPY", 1, 120, DAYS[1]), sell("s", "SPY", 1, 100, DAYS[2], lots=["o"]), fills[0]]
    assert decide(DIP, closes, state, facts | {"fills": old, "shares": {"SPY": 2.5}}, AS_OF).actions[0].usd == 250
    # A close above the high ends the dip, so the next fall buys again.
    d = decide(DIP, {"SPY": bars([100] * 34 + [95, 94, 88, 88, 88, 101])}, state, facts, AS_OF)
    assert d.actions == () and "dip" not in d.state["SPY"]


def test_every_lot_at_its_stop_loss_sells_in_one_action():
    rule = DROP | {"params": DROP["params"] | {"stopLossPct": 10}}
    fills = [buy("a", "SPY", 1, 100, DAYS[1]), buy("b", "SPY", 2, 102, DAYS[2]), buy("c", "SPY", 1, 80, DAYS[3])]
    facts = {"cash": 500, "shares": {"SPY": 4}, "fills": fills}
    (a,) = decide(rule, flat_then(88, level=88), {}, facts, AS_OF).actions
    assert (a.side, a.qty, a.lots, a.label, a.usd, a.pct) == ("sell", 3, ("a", "b"), "stop-loss", None, None)
    assert a.why == "SPY closed at $88.00, with 2 of its buys at or past the 10% stop-loss."
    (a,) = decide(rule, flat_then(88, level=88), {}, facts | {"fills": fills[:1], "shares": {"SPY": 1}},
                  AS_OF).actions
    assert a.why == "SPY closed at $88.00, 12.0% below the $100.00 it was bought at." and a.lots == ("a",)
    # The book holds fewer shares (trimmed): the sell is the lots that are left.
    (a,) = decide(rule, flat_then(88, level=88), {}, facts | {"shares": {"SPY": 1.5}}, AS_OF).actions
    assert (a.qty, a.lots) == (1.5, ("a", "b"))


def test_a_take_profit_lot_sells_and_an_exit_wins_over_a_buy():
    rule = DROP | {"params": DROP["params"] | {"stopLossPct": 10, "takeProfitPct": 10}}
    fills = [buy("a", "SPY", 1, 100, DAYS[1]), buy("c", "SPY", 1, 80, DAYS[3])]
    (a,) = decide(rule, flat_then(88, level=88), {}, {"cash": 500, "shares": {"SPY": 2}, "fills": fills},
                  AS_OF).actions
    assert (a.lots, a.label) == (("a", "c"), "stop-loss and take-profit")
    assert a.why == "SPY closed at $88.00, with 1 of its buys at or past the 10% stop-loss and 1 at or past the 10% " \
                    "take-profit."
    (a,) = decide(rule, flat_then(88, level=88), {}, {"cash": 500, "shares": {"SPY": 1}, "fills": fills[1:]},
                  AS_OF).actions
    assert (a.label, a.why) == ("take-profit", "SPY closed at $88.00, 10.0% above the $80.00 it was bought at.")
    # A dip that would buy, and a lot at its stop-loss: only the sell.
    (a,) = decide(rule, flat_then(89), {}, {"cash": 500, "shares": {"SPY": 1}, "fills": fills[:1]}, AS_OF).actions
    assert a.side == "sell"
    many = [buy(f"l{i}", "SPY", 1, 100, DAYS[1]) for i in range(MAX_LOTS + 5)]
    (a,) = decide(rule, flat_then(80), {}, {"cash": 0, "shares": {"SPY": 1000}, "fills": many}, AS_OF).actions
    assert len(a.lots or ()) == MAX_LOTS and a.qty == MAX_LOTS


# --- splits ---

def test_a_split_scales_lot_prices_and_your_price_but_not_a_dividend():
    rule = DIP | {"params": DIP["params"] | {"stopLossPct": 10}}
    lot = [buy("a", "SPY", 1, 400, DAYS[-5])]
    facts = {"cash": 600, "shares": {"SPY": 1}, "fills": lot}
    seen = {"SPY": {"seen": [DAYS[-2], 400]}}
    after = {"SPY": bars([100] * 38 + [100, 98])}  # a 4:1 split: the bars now show the seen day at 100
    assert decide(rule, after, {}, facts, AS_OF).actions[0].label == "stop-loss"  # what it would do without seen
    d = decide(rule, after, seen, facts, AS_OF)
    assert d.actions == ()
    assert d.state["SPY"]["splits"] == [{"day": DAYS[-2], "asOf": AS_OF, "ratio": 0.25, "close": 400}]
    assert d.state["SPY"]["seen"] == [AS_OF, 98]
    # The next look keeps the record; a real fall still sells.
    nxt = sessions(41, END + timedelta(days=1))
    d2 = decide(rule, {"SPY": list(zip(nxt, [100] * 39 + [98, 89], strict=True))}, d.state, facts, nxt[-1])
    assert d2.actions[0].why == "SPY closed at $89.00, 11.0% below the $100.00 it was bought at."
    # Buy at a price, made before the split: $300 becomes $75.
    at = AT | {"params": AT["params"] | {"price": 300}}
    assert decide(at, after, {}, {"cash": 1000, "fills": []}, AS_OF).actions[0].side == "buy"
    assert decide(at, after, seen, {"cash": 1000, "fills": []}, AS_OF).actions == ()
    (a,) = decide(at, {"SPY": bars([100] * 38 + [100, 75])}, seen, {"cash": 1000, "fills": []}, AS_OF).actions
    assert a.why == "SPY closed at $75.00, at or below the $75.00 you picked."
    # A dividend-sized change is not a split.
    d = decide(rule, {"SPY": bars([392] * 39 + [391])}, seen, facts, AS_OF)
    assert "splits" not in d.state["SPY"] and d.actions == ()


def test_a_lot_bought_after_the_split_is_not_scaled():
    record = {"day": DAYS[-6], "asOf": DAYS[-5], "ratio": 0.25, "close": 400}
    rule = DIP | {"params": DIP["params"] | {"stopLossPct": 10}}
    state = {"SPY": {"seen": [DAYS[-2], 100], "splits": [record]}}
    fills = [buy("a", "SPY", 1, 100, DAYS[-3])]
    (a,) = decide(rule, flat_then(85, level=100), state, {"cash": 0, "shares": {"SPY": 1}, "fills": fills},
                  AS_OF).actions
    assert a.lots == ("a",) and a.why == "SPY closed at $85.00, 15.0% below the $100.00 it was bought at."


def test_split_ratio_for_the_look_before_goes_by_the_fill_price():
    splits = [{"day": DAYS[10], "asOf": DAYS[11], "ratio": 0.25, "close": 400}]
    assert split_ratio(splits, DAYS[9], 900) == 0.25  # on or before the seen day: always
    assert split_ratio(splits, DAYS[11], 404) == 0.25  # the previous look's buy, at the old prices
    assert split_ratio(splits, DAYS[11], 101) == 1.0  # ... or already at the new ones
    assert split_ratio(splits, DAYS[12], 404) == 1.0
    assert split_ratio(splits, DAYS[11]) == 0.25  # a rule's own price, made before the look
    two = [*splits, {"day": DAYS[20], "asOf": DAYS[21], "ratio": 0.5, "close": 120}]
    assert split_ratio(two, DAYS[5], 400) == 0.125
    assert split_ratio(two, DAYS[21], 119) == 0.5
    assert record_split({"seen": [DAYS[10], 400]}, bars([100] * 40), DAYS[-1]) == [
        {"day": DAYS[10], "asOf": DAYS[-1], "ratio": 0.25, "close": 400}]
    assert record_split({"seen": ["2020-01-02", 400]}, bars([100] * 40), DAYS[-1]) == []  # out of reach
    assert record_split({"seen": [DAYS[10], 125]}, bars([100] * 40), DAYS[-1])[0]["ratio"] == 0.8  # 5:4


# --- your own shares: Take profit and Trailing stop ---

def aapl(*closes: float, end: date = END) -> dict[str, list[tuple[str, float]]]:
    return {"AAPL": bars([100.0] * (40 - len(closes)) + list(closes), end)}


def test_holding_start_and_trailing_stop():
    yours = {"AAPL": {"qty": 10, "paid": 90}}
    d = decide(TRAIL, aapl(120), {}, {"fills": [], "yours": yours}, AS_OF)
    assert d.actions == () and d.state["AAPL"] == {"seen": [AS_OF, 120], "from": AS_OF}
    # The next look: the high since `from` is 120 (not the older closes), so 108 sells all.
    nxt = sessions(40, END + timedelta(days=1))
    closes = {"AAPL": list(zip(nxt, [130.0] * 38 + [120, 108], strict=True))}
    (a,) = decide(TRAIL, closes, d.state, {"fills": [], "yours": yours}, nxt[-1]).actions
    assert (a.side, a.pct, a.label, a.qty) == ("sell", 100, "trailing stop", None)
    assert a.why == "AAPL closed at $108.00, 10.0% below $120.00, its highest close since Dec 14."
    # After a gap in looks, `from` starts again: a new high, so no sale.
    gap = {"AAPL": {"seen": [DAYS[-5], 130], "from": DAYS[-20]}}
    d = decide(TRAIL, aapl(130, 130, 130, 130, 100), gap, {"fills": [], "yours": yours}, AS_OF)
    assert d.actions == () and d.state["AAPL"]["from"] == AS_OF
    # Without the gap the old high stands.
    held = {"AAPL": {"seen": [DAYS[-2], 130], "from": DAYS[-20]}}
    assert decide(TRAIL, aapl(130, 130, 130, 130, 100), held, {"fills": [], "yours": yours},
                  AS_OF).actions[0].pct == 100
    # Under $1 of your shares: no holding (and a new one starts a new high).
    d = decide(TRAIL, aapl(100), held, {"fills": [], "yours": {"AAPL": {"qty": 0.009, "paid": 90}}}, AS_OF)
    assert d.actions == () and "from" not in d.state["AAPL"]
    d = decide(TRAIL, aapl(100), held, {"fills": [], "yours": {}}, AS_OF)
    assert "from" not in d.state["AAPL"]


def test_take_profit_sells_a_share_when_up_from_what_you_paid_or_its_last_sale():
    yours = {"AAPL": {"qty": 10, "paid": 100}}
    state = {"AAPL": {"seen": [DAYS[-2], 110], "from": DAYS[-10]}}
    assert decide(TP, aapl(119.99), state, {"fills": [], "yours": yours}, AS_OF).actions == ()
    (a,) = decide(TP, aapl(120), state, {"fills": [], "yours": yours}, AS_OF).actions
    assert (a.side, a.pct, a.label) == ("sell", 25, "take profit")
    assert a.why == "AAPL closed at $120.00, 20.0% above the $100.00 you paid."
    sold = [sell("s", "AAPL", 2.5, 125, DAYS[-5])]
    assert decide(TP, aapl(149), state, {"fills": sold, "yours": yours}, AS_OF).actions == ()
    (a,) = decide(TP, aapl(150), state, {"fills": sold, "yours": yours}, AS_OF).actions
    assert a.why == "AAPL closed at $150.00, 50.0% above the $100.00 you paid, and above the $125.00 it last sold at."
    # A sale from before this holding began doesn't count.
    old_sale = [sell("s", "AAPL", 2.5, 125, DAYS[-12])]
    assert decide(TP, aapl(121), state, {"fills": old_sale, "yours": yours}, AS_OF).actions[0].pct == 25
    # 100 is all; no paid, no sale; a gap keeps `from` (so its last sale still counts).
    all_ = TP | {"params": {"risePct": 20, "sellPct": 100}}
    assert decide(all_, aapl(130), state, {"fills": [], "yours": yours}, AS_OF).actions[0].pct == 100
    assert decide(TP, aapl(130), state, {"fills": [], "yours": {"AAPL": {"qty": 10, "paid": None}}},
                  AS_OF).actions == ()
    gap = {"AAPL": {"seen": [DAYS[-6], 110], "from": DAYS[-10]}}
    d = decide(TP, aapl(140), gap, {"fills": sold, "yours": yours}, AS_OF)
    assert d.actions == () and d.state["AAPL"]["from"] == DAYS[-10]
    # After a split during this holding, what you paid is in the old prices: it waits.
    split = {"AAPL": state["AAPL"] | {"splits": [{"day": DAYS[-6], "asOf": DAYS[-5], "ratio": 4, "close": 25}]}}
    assert decide(TP, aapl(400), split, {"fills": [], "yours": yours}, AS_OF).actions == ()
    # One recorded before this holding began doesn't stop it.
    split = {"AAPL": state["AAPL"] | {"splits": [{"day": DAYS[-20], "asOf": DAYS[-19], "ratio": 4, "close": 25}]}}
    assert decide(TP, aapl(120), split, {"fills": [], "yours": yours}, AS_OF).actions[0].pct == 25


def test_take_profit_waits_after_a_split_until_the_holding_starts_again():
    yours = {"AAPL": {"qty": 10, "paid": 100}}
    d = decide(TP, aapl(100), {}, {"fills": [], "yours": yours}, DAYS[-6])
    assert d.state["AAPL"]["from"] == DAYS[-6]
    # A 10:1 split: the next look's closes (split-adjusted) put the last one seen at a tenth.
    d = decide(TP, {"AAPL": bars([10.0] * 40)}, d.state, {"fills": [], "yours": {"AAPL": {"qty": 100, "paid": 100}}},
               DAYS[-5])
    assert d.state["AAPL"]["splits"][0]["ratio"] == pytest.approx(0.1) and d.state["AAPL"]["from"] == DAYS[-6]
    # The holding goes on: what you paid may be in the old prices, so it waits, even 50% up on the new ones.
    up = {"AAPL": bars([10.0] * 36 + [15.0] * 4)}
    for day in DAYS[-4:-2]:
        d = decide(TP, up, d.state, {"fills": [], "yours": {"AAPL": {"qty": 100, "paid": 10}}}, day)
        assert d.actions == ()
    # You sell it all: the holding ends.
    d = decide(TP, up, d.state, {"fills": [], "yours": {}}, DAYS[-2])
    assert "from" not in d.state["AAPL"] and d.state["AAPL"]["splits"]
    # You hold it again, bought at the new prices: Take profit sells at +20% again.
    (a,) = decide(TP, up, d.state, {"fills": [], "yours": {"AAPL": {"qty": 100, "paid": 10}}}, AS_OF).actions
    assert (a.side, a.pct) == ("sell", 25)
    assert a.why == "AAPL closed at $15.00, 50.0% above the $10.00 you paid."


# --- decide as a whole ---

def test_decide_is_pure_skips_symbols_without_a_close_and_keeps_buys_within_cash():
    rule = DIP | {"symbols": ["SPY", "QQQ", "DIA", "IWM"], "params": DIP["params"] | {"buyPctOfCash": 40,
                                                                                    "maxPctOfCash": 40}}
    closes: dict[str, Any] = {"SPY": bars([100.0] * 39 + [94]), "QQQ": [[d, c] for d, c in bars([200.0] * 39 + [180])],
              "DIA": bars([300.0] * 39 + [280]), "IWM": bars([50.0] * 39 + [40], END - timedelta(days=1))}
    state = {"SPY": {"seen": [DAYS[-2], 100]}, "XLE": {"seen": ["2026-01-02", 80]}}
    facts = {"cash": 1000, "shares": {}, "fills": []}
    before = copy.deepcopy((rule, closes, state, facts))
    d = decide(rule, closes, state, facts, END)
    assert (rule, closes, state, facts) == before
    assert d == decide(rule, closes, state, facts, AS_OF)
    assert [(a.symbol, a.usd) for a in d.actions] == [("SPY", 400), ("QQQ", 400), ("DIA", 200)]
    assert set(d.state) == {"SPY", "QQQ", "DIA", "XLE"}  # IWM's last close isn't on as_of: skipped
    assert d.state["XLE"] == state["XLE"]
    assert len({a.symbol for a in d.actions}) == len(d.actions)
    assert decide(rule, {}, state, facts, AS_OF) == stock_rules.RuleDecision((), state)


def test_rule_action_json():
    a = RuleAction("SPY", "buy", usd=250, label="dip buy", why="x", ref=(AS_OF, 95.0))
    assert a.to_json() == {"symbol": "SPY", "side": "buy", "usd": 250, "qty": None, "lots": None, "pct": None,
                           "label": "dip buy", "why": "x", "ref": [AS_OF, 95.0]}
    s = RuleAction("SPY", "sell", qty=1.5, lots=("a", "b"), label="stop-loss", why="y")
    assert s.to_json()["lots"] == ["a", "b"] and s.to_json()["ref"] is None
