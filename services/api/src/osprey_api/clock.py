"""All code takes `now` from here, so tests can fix the time. UTC only."""

from datetime import UTC, datetime, timedelta
from typing import Protocol


class Clock(Protocol):
    def now(self) -> datetime: ...


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)


class FixedClock:
    def __init__(self, t: datetime) -> None:
        self.t = t

    def now(self) -> datetime:
        return self.t

    def set(self, t: datetime) -> None:
        self.t = t

    def advance(self, **delta: float) -> datetime:
        """advance(seconds=30), advance(minutes=5), ..."""
        self.t += timedelta(**delta)
        return self.t


_clock: Clock = SystemClock()


def get_clock() -> Clock:
    return _clock


def set_clock(c: Clock) -> None:
    global _clock
    _clock = c
