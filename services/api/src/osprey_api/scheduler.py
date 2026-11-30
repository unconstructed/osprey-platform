"""Background jobs: a registry and one thread. Each job is fn(session, now) and is committed on success.

Modules register their jobs at import (main.py imports them all). Tests call run_job(name, now) or run_due(now).
"""

import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from . import db
from .clock import Clock

log = logging.getLogger(__name__)

JobFn = Callable[[Session, datetime], object]


@dataclass
class Job:
    name: str
    every_seconds: float
    fn: JobFn
    next_at: datetime | None = None


JOBS: dict[str, Job] = {}  # runs in registration order
_stop = threading.Event()
_thread: threading.Thread | None = None


def register(name: str, every_seconds: float, fn: JobFn) -> None:
    JOBS[name] = Job(name, every_seconds, fn)


def run_job(name: str, now: datetime) -> None:
    """Runs one job now in its own session; errors are raised."""
    with db.session_scope() as s:
        JOBS[name].fn(s, now)


def run_due(now: datetime) -> list[str]:
    """Runs every job that is due; errors are logged, not raised. Returns the names run."""
    ran = []
    for job in list(JOBS.values()):
        if job.next_at is not None and now < job.next_at:
            continue
        job.next_at = now + timedelta(seconds=job.every_seconds)
        try:
            run_job(job.name, now)
        except Exception:
            log.exception("job %s failed", job.name)
        ran.append(job.name)
    return ran


def reset() -> None:
    for job in JOBS.values():
        job.next_at = None


def start(clock: Clock) -> None:
    global _thread
    if _thread is not None:
        return
    _stop.clear()

    def loop() -> None:
        while not _stop.is_set():
            run_due(clock.now())
            _stop.wait(1.0)

    _thread = threading.Thread(target=loop, name="osprey-scheduler", daemon=True)
    _thread.start()


def stop() -> None:
    global _thread
    _stop.set()
    if _thread is not None:
        _thread.join(timeout=30)
    _thread = None
