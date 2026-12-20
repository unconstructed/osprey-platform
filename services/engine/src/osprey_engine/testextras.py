"""Test it first's power-user extras (docs/power-user-tools.md): the range of outcomes, and the nearby settings.

Pure functions: stocktest.py runs the backtests and hands their values in.

- **Outcome range.** One test is one path through the past. The test's daily returns are resampled into PATHS other
  paths of the same length by a circular block bootstrap (blocks of BLOCK sessions, so calm and rough stretches stay
  together; a fixed seed, so the same test gives the same range). From them: the typical (50th percentile), a bad
  (10th) and the worst 1 in 20 (5th) yearly return, and the worst fall a 1-in-20 bad path has (95th percentile). Plus
  the return per bump (the Sharpe ratio: average daily return over its spread, times the square root of 252) of the
  test and of the S&P 500. As the lab's Monte Carlo (lab/validation/montecarlo.py), on a smaller scale.
- **Nearby settings.** Each number the customer set is nudged down and up by NUDGE (20%), and the test rerun. With
  one or two such settings, every combination (a grid of up to 3 x 3); with more, each setting alone. If any
  neighbour keeps under KEEP (70%) of the pick's yearly return, the pick is fragile: the lab's plateau rule.
"""

from __future__ import annotations

import math
import random
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from itertools import product
from typing import Any

PATHS = 2000
BLOCK = 20  # sessions per resampled block: about a month
SEED = 0
SESSIONS_PER_YEAR = 252
NUDGE = 0.2
KEEP = 0.7  # a neighbour keeps at least this share of the pick's yearly return (the lab's plateau rule)
GRID_MAX_SETTINGS = 2  # up to this many settings: every combination; more: each setting alone


def _percentile(sorted_xs: Sequence[float], q: float) -> float:
    """Linear interpolation between closest ranks (numpy's default), on sorted values."""
    if len(sorted_xs) == 1:
        return sorted_xs[0]
    pos = q / 100 * (len(sorted_xs) - 1)
    lo = math.floor(pos)
    hi = min(lo + 1, len(sorted_xs) - 1)
    return sorted_xs[lo] + (sorted_xs[hi] - sorted_xs[lo]) * (pos - lo)


def daily_returns(values: Sequence[float]) -> list[float]:
    return [b / a - 1 if a > 0 else 0.0 for a, b in zip(values, values[1:], strict=False)]


def sharpe(values: Sequence[float]) -> float:
    """Return per bump, a year: the average daily return over its spread, times sqrt(252). 0 for a flat line."""
    r = daily_returns(values)
    if len(r) < 2:
        return 0.0
    mean = sum(r) / len(r)
    var = sum((x - mean) ** 2 for x in r) / (len(r) - 1)
    sd = math.sqrt(var)
    if sd <= 1e-12 * max(abs(x) for x in r) or sd == 0:
        return 0.0
    return mean / sd * math.sqrt(SESSIONS_PER_YEAR)


def _path(returns: Sequence[float], rng: random.Random, block: int) -> tuple[float, float]:
    """One circular block-bootstrap path: its growth (end over start) and its worst fall (a fraction)."""
    n = len(returns)
    level, peak, worst, taken = 1.0, 1.0, 0.0, 0
    while taken < n:
        start = rng.randrange(n)
        for k in range(min(block, n - taken)):
            level *= 1 + returns[(start + k) % n]
            if level > peak:
                peak = level
            elif peak > 0 and (fall := (peak - level) / peak) > worst:
                worst = fall
        taken += block
    return level, worst


def outcome_range(values: Sequence[float], sp500: Sequence[float], years: float, paths: int = PATHS,
                  block: int = BLOCK, seed: int = SEED) -> dict[str, Any]:
    """StockTestRange (packages/shared/src/api.ts) from the test's value at each session's close."""
    returns = daily_returns(values)
    yearly: list[float] = []
    falls: list[float] = []
    if returns and years > 0:
        rng = random.Random(seed)
        for _ in range(paths):
            growth, fall = _path(returns, rng, block)
            yearly.append((growth ** (1 / years) - 1) * 100 if growth > 0 else -100.0)
            falls.append(fall * 100)
    else:
        yearly, falls = [0.0], [0.0]
    yearly.sort()
    falls.sort()
    return {
        "typicalYearlyPct": round(_percentile(yearly, 50), 2),
        "badYearlyPct": round(_percentile(yearly, 10), 2),
        "worst20YearlyPct": round(_percentile(yearly, 5), 2),
        "worstDropPct": round(min(_percentile(falls, 95), 100.0), 2),
        "sharpe": round(sharpe(values), 2),
        "sp500Sharpe": round(sharpe(sp500), 2),
        "paths": paths,
        "blockSessions": block,
    }


# ----------------------------------------------------------------------------------------------- nearby settings


@dataclass(frozen=True, slots=True)
class Knob:
    """A number the customer set, that the nearby check nudges: its settings key, its name, its value, its allowed
    range and whether it is whole."""

    key: str
    label: str
    value: float
    lo: float
    hi: float
    whole: bool
    places: int = 2


def nudged(k: Knob, factor: float) -> float:
    """The knob's value times `factor`, rounded as the setting is: whole settings to a whole number (a step of one
    when 20% rounds back to the same number), others to `places` decimals."""
    x = k.value * factor
    if k.whole:
        v = float(math.floor(x + 0.5))
        if v == k.value:
            v = k.value + (1 if factor > 1 else -1)
        return v
    return round(x, k.places)


def _number(k: Knob, v: float) -> int | float:
    return int(v) if k.whole or v == int(v) else v


def neighbours(knobs: Sequence[Knob]) -> tuple[str, list[dict[str, int | float]]]:
    """('grid', every combination of each knob's down / pick / up but the pick itself) for up to GRID_MAX_SETTINGS
    knobs, else ('each', each knob down and up alone). Values outside a knob's range are kept: the caller marks them
    skipped."""
    steps = [[nudged(k, 1 - NUDGE), k.value, nudged(k, 1 + NUDGE)] for k in knobs]
    pick = {k.key: _number(k, k.value) for k in knobs}
    if len(knobs) <= GRID_MAX_SETTINGS:
        out = []
        for combo in product(*steps):
            cell = {k.key: _number(k, v) for k, v in zip(knobs, combo, strict=True)}
            if cell != pick:
                out.append(cell)
        return "grid", out
    out = []
    for k, (down, _, up) in zip(knobs, steps, strict=True):
        for v in (down, up):
            out.append({**pick, k.key: _number(k, v)})
    return "each", out


def in_range(knobs: Sequence[Knob], cell: Mapping[str, float]) -> bool:
    return all(k.lo <= cell[k.key] <= k.hi for k in knobs)


def verdict(pick_yearly: float, cells: Sequence[Mapping[str, Any]]) -> str:
    """'solid' when every neighbour that ran keeps at least KEEP of the pick's yearly return, 'fragile' when one
    doesn't, 'no_gain' when the pick itself doesn't make money (there is no gain to keep), 'none' when no neighbour
    ran."""
    ran = [c["yearlyPct"] for c in cells if c.get("yearlyPct") is not None]
    if not ran:
        return "none"
    if pick_yearly <= 0:
        return "no_gain"
    return "solid" if all(y >= KEEP * pick_yearly for y in ran) else "fragile"


def kept_pct(pick_yearly: float, yearly: float | None) -> float | None:
    """A neighbour's yearly return as a percent of the pick's; None when the pick makes no money."""
    if yearly is None or pick_yearly <= 0:
        return None
    return round(yearly / pick_yearly * 100, 1)


def nearby(knobs: Sequence[Knob], pick_yearly: float, check: Callable[[dict[str, int | float]], str | None],
           run: Callable[[dict[str, int | float]], tuple[float, float] | str], out_of_time: Callable[[], bool]
           ) -> dict[str, Any]:
    """StockTestNearby. `check(cell)` returns why a neighbour can't run (the setting refuses it), or None;
    `run(cell)` returns its (yearlyPct, worstDropPct), or why it couldn't run; `out_of_time()` stops the rest once
    the time budget is spent."""
    if not knobs:
        return {"mode": "none", "settings": [], "pick": {}, "cells": [], "verdict": "none", "keepPct": KEEP * 100}
    mode, cells_in = neighbours(knobs)
    cells: list[dict[str, Any]] = []
    for cell in cells_in:
        row: dict[str, Any] = {"values": cell, "yearlyPct": None, "worstDropPct": None, "keptPct": None,
                               "skipped": None}
        if not in_range(knobs, cell):
            row["skipped"] = "outside the allowed range"
        elif (why := check(cell)) is not None:
            row["skipped"] = why
        elif out_of_time():
            row["skipped"] = "out of time"
        else:
            got = run(cell)
            if isinstance(got, str):
                row["skipped"] = got
            else:
                row["yearlyPct"], row["worstDropPct"] = got
                row["keptPct"] = kept_pct(pick_yearly, got[0])
        cells.append(row)
    return {
        "mode": mode,
        "settings": [{"key": k.key, "label": k.label, "value": _number(k, k.value)} for k in knobs],
        "pick": {k.key: _number(k, k.value) for k in knobs},
        "cells": cells,
        "verdict": verdict(pick_yearly, cells),
        "keepPct": KEEP * 100,
    }
