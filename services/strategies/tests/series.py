"""Synthetic 5-minute bar series for the tests (no network)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime

from osprey_strategies import Bar

T0 = 1_700_000_100  # a 5-minute boundary
STEP = 300


def ramp(start: float, *segments: tuple[int, float]) -> list[float]:
    """Closes moving in straight lines: each segment is (number of bars, price at its last bar)."""
    closes: list[float] = []
    price = start
    for count, end in segments:
        closes += [price + (end - price) * (i + 1) / count for i in range(count)]
        price = end
    return closes


def bars(closes: Sequence[float]) -> list[Bar]:
    return [Bar(T0 + i * STEP, c, c, c, c) for i, c in enumerate(closes)]


def upto(history: Mapping[str, list[Bar]], n: int) -> tuple[dict[str, list[Bar]], datetime]:
    """The first n bars of each coin, and the moment the n-th bar closes."""
    return {c: b[:n] for c, b in history.items()}, datetime.fromtimestamp(T0 + n * STEP, UTC)
