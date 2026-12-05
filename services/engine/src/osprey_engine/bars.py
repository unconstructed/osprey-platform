"""Five-minute bars per coin: closed history for decide(), plus the live candle that is still forming."""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable

from osprey_strategies import Bar

STEP = 300  # seconds in a bar
GRACE_S = 10  # a bar counts as closed this long after its end, so the last live update can arrive


def closed_boundary(now_s: float, grace: float = GRACE_S) -> int:
    """Start of the oldest bar that is not final yet at `now_s`: every bar starting before it is closed."""
    return int((now_s - grace) // STEP) * STEP


class BarBook:
    """Closed bars per coin (oldest first, at most `keep`), with gaps filled by flat bars at the last close
    (Coinbase sends no candle for five minutes without trades), and the forming candle per coin."""

    def __init__(self, coins: Iterable[str], keep: int, boundary: int) -> None:
        self.coins = list(coins)
        self.keep = keep
        self.boundary = boundary  # bars starting before this are closed
        self.closed: dict[str, deque[Bar]] = {c: deque(maxlen=keep) for c in self.coins}
        self.forming: dict[str, dict[int, Bar]] = {c: {} for c in self.coins}

    def drop(self, coin: str) -> None:
        if coin in self.coins:
            self.coins.remove(coin)
        self.closed.pop(coin, None)
        self.forming.pop(coin, None)

    def load(self, coin: str, bars: Iterable[Bar]) -> None:
        """Warm-up bars (closed ones only are kept), then flat bars up to the boundary."""
        if coin not in self.closed:
            return
        for bar in sorted(bars, key=lambda b: b.t):
            if bar.t < self.boundary:
                self._append(coin, bar)
        self._fill_to(coin, self.boundary)

    def update(self, coin: str, bar: Bar) -> None:
        """The latest state of a live candle. Ignored once its bar has closed."""
        if coin in self.forming and bar.t >= self.boundary:
            self.forming[coin][bar.t] = bar

    def close(self, boundary: int) -> bool:
        """Close every bar that starts before `boundary`. False if nothing new closed."""
        if boundary <= self.boundary:
            return False
        for coin in self.coins:
            forming = self.forming[coin]
            for t in sorted(t for t in forming if t < boundary):
                self._append(coin, forming.pop(t))
            self._fill_to(coin, boundary)
        self.boundary = boundary
        return True

    def last_start(self) -> int | None:
        """Start of the newest closed bar of any coin."""
        starts = [d[-1].t for d in self.closed.values() if d]
        return max(starts) if starts else None

    def last_price(self, coin: str) -> float | None:
        """The newest price seen: the forming candle's close, else the last closed close."""
        forming = self.forming.get(coin)
        if forming:
            return forming[max(forming)].close
        closed = self.closed.get(coin)
        return closed[-1].close if closed else None

    def history(self) -> dict[str, list[Bar]]:
        return {c: list(d) for c, d in self.closed.items() if d}

    def _append(self, coin: str, bar: Bar) -> None:
        closed = self.closed[coin]
        if closed and bar.t <= closed[-1].t:
            return
        self._fill_to(coin, bar.t)
        closed.append(bar)

    def _fill_to(self, coin: str, end: int) -> None:
        """Flat bars at the last close for every missing start before `end`."""
        closed = self.closed[coin]
        if not closed:
            return
        last = closed[-1]
        t = last.t + STEP
        if (end - t) // STEP > self.keep:  # a long outage: only the newest `keep` bars matter
            t = end - self.keep * STEP
        while t < end:
            closed.append(Bar(t, last.close, last.close, last.close, last.close))
            t += STEP
