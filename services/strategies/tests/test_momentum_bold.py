import json
from datetime import UTC, datetime

import pytest

from osprey_strategies.momentum_bold import SPEC, decide

from .series import bars, ramp, upto

H = 12  # bars per hour
BASE = 72 * H  # 72 flat hours at 100, so every return below is measured from 100


def history(**later: tuple[float, ...]) -> dict:
    """Per coin: 72 flat hours, then one hour to the first price, then 24 hours to each next price."""
    days = max((len(p) for p in later.values()), default=1)
    out = {}
    for coin in SPEC.coins:
        prices = later.get(coin, (99.0,))
        prices = prices + (prices[-1],) * (days - len(prices))  # every coin's series ends at the same time
        segments = [(BASE, 100.0), (H, prices[0])] + [(24 * H, p) for p in prices[1:]]
        out[coin] = bars(ramp(100.0, *segments))
    return out


DAY1 = BASE + H  # the first call
DAY2 = DAY1 + 24 * H
DAY3 = DAY2 + 24 * H


def test_starting_position_holds_the_three_strongest():
    h, now = upto(history(SOL=(108.0,), BTC=(103.0,), ETH=(101.0,), LINK=(100.5,)), DAY1)
    state: dict = {}
    d = decide(h, {}, state, now)
    assert d is not None
    assert {c: s for c, s in d.targets.items() if s} == {"SOL": 0.3333, "BTC": 0.3333, "ETH": 0.3333}
    assert d.reason == "Starting position: the 3 strongest coins over 72 hours: SOL +8.0%, BTC +3.0%, ETH +1.0%"
    assert set(d.targets) == set(SPEC.coins)


def test_rotation_waits_for_the_schedule():
    full = history(SOL=(108.0, 108.0, 108.0), BTC=(103.0, 103.0, 103.0), ETH=(101.0, 101.0, 99.0),
                   AVAX=(99.0, 99.0, 120.0))
    state: dict = {}
    h, now = upto(full, DAY1)
    assert decide(h, {}, state, now) is not None
    h, now = upto(full, DAY2 - H)  # 23 hours later: not due
    assert decide(h, {}, state, now) is None
    h, now = upto(full, DAY2)  # due, same leaders: no change, but the clock restarts
    assert decide(h, {}, state, now) is None
    assert state["last_rotation"] == now.timestamp()
    h, now = upto(full, DAY3 - 6 * H)  # AVAX leads already, but not due
    assert decide(h, {}, state, now) is None
    h, now = upto(full, DAY3)
    d = decide(h, {}, state, now)
    assert d is not None
    assert d.reason == "Switched to the 3 strongest coins over 72 hours: AVAX +20.0%, SOL +8.0%, BTC +3.0%"
    assert d.targets["AVAX"] == 0.3333 and d.targets["ETH"] == 0.0


def test_a_held_coin_stays_until_it_drops_out_of_the_top_five():
    full = history(SOL=(108.0, 108.0, 108.0), BTC=(103.0, 103.0, 103.0), ETH=(101.0, 101.0, 101.0),
                   AVAX=(99.0, 102.0, 102.0), LINK=(99.0, 99.0, 105.0), UNI=(99.0, 99.0, 104.0))
    state: dict = {}
    h, now = upto(full, DAY1)
    assert decide(h, {}, state, now) is not None  # SOL, BTC, ETH
    h, now = upto(full, DAY2)  # AVAX passes ETH, which is 4th now: no switch, no fees
    assert decide(h, {}, state, now) is None
    h, now = upto(full, DAY3)  # ETH is 6th: sold for LINK; BTC, 4th, stays
    d = decide(h, {}, state, now)
    assert d is not None
    assert {c: s for c, s in d.targets.items() if s} == {"SOL": 0.3333, "LINK": 0.3333, "BTC": 0.3333}
    assert d.reason == ("Switched to SOL +8.0%, LINK +5.0%, BTC +3.0% over 72 hours (a coin it holds stays until "
                        "it drops out of the top 5)")


def test_switching_more_often_than_every_6_hours_is_refused():
    with pytest.raises(ValueError, match="Switch every must be a whole number from 6 hours to 720 hours."):
        decide({}, {"rotateHours": 1}, {}, datetime.now(UTC))


def test_falling_coins_stay_in_cash():
    state: dict = {}
    h, now = upto(history(SOL=(102.0, 104.0), BTC=(101.0, 98.0)), DAY1)
    d = decide(h, {}, state, now)
    assert d is not None
    assert d.reason == ("Starting position: the 2 coins that rose over 72 hours: SOL +2.0%, BTC +1.0%; "
                        "the rest is in cash")
    assert sum(d.targets.values()) == pytest.approx(0.6666)
    h, now = upto(history(SOL=(102.0, 104.0), BTC=(101.0, 98.0)), DAY2)
    d = decide(h, {}, state, now)
    assert d is not None
    assert d.reason == "Switched to the only coin that rose over 72 hours: SOL +4.0%; the rest is in cash"
    h, now = upto(history(SOL=(102.0, 104.0, 99.0)), DAY3)
    d = decide(h, {}, state, now)
    assert d is not None and sum(d.targets.values()) == 0
    assert d.reason == "No coin rose over the last 72 hours, so it holds cash"


def test_top_two_is_capped_at_the_bold_limit_and_settings_change_rotates_at_once():
    full = history(SOL=(108.0,), BTC=(103.0,), ETH=(101.0,))
    state: dict = {}
    h, now = upto(full, DAY1)
    decide(h, {}, state, now)
    d = decide(h, {"topK": 2}, state, now)  # same moment, new settings
    assert d is not None
    assert {c: s for c, s in d.targets.items() if s} == {"SOL": 0.5, "BTC": 0.5}


def test_not_enough_history_returns_none():
    state: dict = {}
    h, now = upto(history(), 24 * H)
    assert decide(h, {}, state, now) is None
    assert state == {}


def test_state_survives_json():
    full = history(SOL=(108.0, 108.0, 108.0), AVAX=(99.0, 99.0, 120.0))
    plain: dict = {}
    js: dict = {}
    for n in (DAY1, DAY2, DAY3 - H, DAY3):
        h, now = upto(full, n)
        a = decide(h, {}, plain, now)
        b = decide(h, {}, js, now)
        js = json.loads(json.dumps(js))
        assert a == b
    assert plain == js


def test_explorer_ranks_every_coin_and_holds_four():
    from osprey_strategies.momentum_bold import EXPLORER, decide_explorer

    n = 3 * 288 + 2
    rise = {"DOGE": 1.5, "XRP": 1.4, "LTC": 1.3, "ADA": 1.2, "BTC": 1.1}
    history = {c: bars(ramp(100.0, (n, 100.0 * rise.get(c, 0.9)))) for c in EXPLORER.coins}
    h, now = upto(history, n)
    d = decide_explorer(h, {}, {}, now)
    assert d is not None
    assert {c for c, s in d.targets.items() if s > 0} == {"DOGE", "XRP", "LTC", "ADA"}
    assert all(s == 0.25 for s in d.targets.values() if s > 0)
