import itertools
import json
import random

import pytest

from osprey_strategies import ALL, LEVELS, STOCK_MIXES, by_slug, validate_settings

from .series import bars, upto


def test_lineup():
    assert [e.spec.slug for e in ALL] == [
        "cash-first-mix", "steady-mix", "dip-buy-btc", "momentum-bold", "momentum-explorer", "own-mix"]
    assert by_slug("momentum-bold").spec.level == "bold"
    with pytest.raises(KeyError):
        by_slug("nope")
    for e in ALL:
        assert e.spec.own or (e.spec.placeholder and e.spec.level in LEVELS)
        assert "the lab" not in (e.spec.summary + " ".join(e.spec.risks)).lower()  # owner: not said in the app
        for s in e.spec.settings:
            # every default is one of the picks, but a coin your own mix leaves out (0: the chip turns it on)
            assert s.default in s.options or (e.spec.own and s.default == 0)
            assert all(s.min <= o <= s.max or (s.off and o == 0) for o in s.options)
    # one strategy for each of the five risk levels
    assert sorted(e.spec.level for e in ALL if not e.spec.own) == sorted(LEVELS)
    # the stock mixes stay out of the crypto lineup (GET /strategies, signals, levels)
    assert not {e.spec.slug for e in ALL} & {*(m.slug for m in STOCK_MIXES), "own-stocks"}
    with pytest.raises(KeyError):
        by_slug("stocks-steady")


def random_walk(seed: int, coins: tuple[str, ...], n: int) -> dict:
    rng = random.Random(seed)
    out = {}
    for coin in coins:
        price, closes = 100.0, []
        for _ in range(n):
            price *= 1 + rng.gauss(0, 0.006)
            closes.append(price)
        out[coin] = bars(closes)
    return out


def sample_settings(spec) -> list[dict]:
    combos = list(itertools.product(*(s.options for s in spec.settings)))
    picks = random.Random(1).sample(combos, min(6, len(combos))) + [combos[-1]]
    return [dict(zip((s.key for s in spec.settings), c, strict=True)) for c in picks]


@pytest.mark.parametrize("entry", [e for e in ALL if not e.spec.own], ids=lambda e: e.spec.slug)
def test_guardrails_hold_on_random_markets(entry):
    spec, decide = entry.spec, entry.decide
    level = LEVELS[spec.level]
    start = spec.history_hours * 12
    for seed, settings in enumerate(sample_settings(spec)):
        history = random_walk(seed, spec.coins, start + 3 * 288)
        state: dict = {}
        decisions = 0
        for n in range(start, start + 3 * 288, 6):
            h, now = upto(history, n)
            d = decide(h, validate_settings(spec, settings), state, now)
            state = json.loads(json.dumps(state))
            if d is None:
                continue
            decisions += 1
            assert set(d.targets) <= set(spec.coins) and d.reason and "\n" not in d.reason
            assert all(0 <= s <= level.max_coin_pct / 100 for s in d.targets.values())
            assert sum(d.targets.values()) <= 1 - level.min_cash_pct / 100 + 1e-9
        assert decisions >= 1  # at least the starting position
