"""Signals, model-account status and the decisions for customers on their own settings, sent to the Osprey API
from a background thread, which also fetches the list of those customers' subscriptions (the work list).

The API may be down: unexpired signals wait in memory and are retried with backoff; the engine never stops for
it. Logs name the path and the HTTP status, never the token."""

from __future__ import annotations

import logging
import threading
import uuid
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx

SIGNAL_TTL = timedelta(minutes=15)
WORK_EVERY_S = 5.0  # how often the work list is fetched: a new subscription starts within seconds
BATCH = 500  # the API takes at most this many decisions in one request
MAX_BACKOFF_S = 60.0
log = logging.getLogger(__name__)


def iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat().replace("+00:00", "Z")


def build_signals(
    strategy: str,
    old: Mapping[str, float],
    new: Mapping[str, float],
    reason: str,
    prices: Mapping[str, float],
    now: datetime,
) -> list[dict[str, Any]]:
    """One `Signal` (packages/shared) per coin whose target share changed and that has a price."""
    out = []
    for coin, share in new.items():
        before = old.get(coin, 0.0)
        price = prices.get(coin)
        if abs(share - before) < 1e-9 or price is None:
            continue
        out.append(
            {
                "id": str(uuid.uuid4()),
                "strategy": strategy,
                "coin": coin,
                "direction": "buy" if share > before else "sell",
                "targetShare": share,
                "reason": reason,
                "priceAtDecision": price,
                "createdAt": iso(now),
                "expiresAt": iso(now + SIGNAL_TTL),
            }
        )
    return out


def status_body(
    started_at: datetime, start_usd: float, value_usd: float, max_drawdown_pct: float, targets: Mapping[str, float],
    now: datetime,
    fills: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """The body of POST /internal/model-accounts/{slug} (spec section 12). `fills`: the model account's trades since
    start and the strategy version (`ModelAccountStrategy.fill_stats`), for the live vs backtest check."""
    body: dict[str, Any] = {
        "startedAt": iso(started_at),
        "startUsd": round(start_usd, 2),
        "valueUsd": round(value_usd, 2),
        "maxDrawdownPct": round(max_drawdown_pct, 2),
        "targets": dict(targets),
        "at": iso(now),
    }
    if fills is not None:
        body.update(fills)
    return body


def _utcnow() -> datetime:
    return datetime.now(UTC)


class Outbox:
    """Holds what the API hasn't accepted yet. `flush()` makes one attempt when one is due; `run()` loops."""

    def __init__(
        self,
        api_url: str,
        token: str,
        strategy: str,
        client: httpx.Client | None = None,
        now: Callable[[], datetime] = _utcnow,
        alive: Path | None = None,
    ) -> None:
        self.base = api_url.rstrip("/")
        self.strategy = strategy
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        self.client = client or httpx.Client(timeout=10.0)
        self.client.headers.update(headers)
        self.now = now
        self.alive = alive  # a file touched each time the API answers with a work list (compose.yaml's health check)
        self.lock = threading.Lock()
        self.signals: list[dict[str, Any]] = []
        self.status: dict[str, Any] | None = None
        self.decisions: list[dict[str, Any]] = []
        self.added = 0  # counts add_decisions calls: a work list fetched across one is thrown away
        self.work_seq = 0  # the number of the newest work list (0: none yet)
        self.work_jobs: list[dict[str, Any]] = []
        self.next_poll: datetime | None = None
        self.failures = 0
        self.next_try: datetime | None = None

    def add_signals(self, signals: list[dict[str, Any]]) -> None:
        with self.lock:
            self.signals.extend(signals)

    def set_status(self, body: dict[str, Any]) -> None:
        with self.lock:
            self.status = body  # only the newest status matters

    def add_decisions(self, decisions: list[dict[str, Any]]) -> None:
        with self.lock:
            self.decisions.extend(decisions)
            self.added += 1

    def work(self) -> tuple[int, list[dict[str, Any]]]:
        """The newest work list and its number. Each list was fetched with no decision waiting to be sent, so it
        shows what the API made of every decision before it."""
        with self.lock:
            return self.work_seq, self.work_jobs

    def poll(self) -> bool:
        """Fetch the work list if one is due and no decision is waiting. True when a new list was taken."""
        now = self.now()
        with self.lock:
            if self.decisions or (self.next_poll is not None and now < self.next_poll):
                return False
            added = self.added
        self.next_poll = now + timedelta(seconds=WORK_EVERY_S)
        path = f"/internal/strategies/{self.strategy}/work"
        try:
            response = self.client.get(self.base + path)
            jobs = response.json()["subscriptions"] if response.status_code == 200 else None
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            log.warning("GET %s failed: %s", path, type(exc).__name__)
            return False
        if not isinstance(jobs, list):
            log.warning("GET %s answered %d", path, response.status_code)
            return False
        if self.alive is not None:
            try:
                self.alive.touch()
            except OSError:
                pass
        with self.lock:
            if self.added != added:  # a decision was made from the older list meanwhile: this one is out of date
                return False
            self.work_seq += 1
            self.work_jobs = jobs
        return True

    def pending(self) -> int:
        with self.lock:
            return len(self.signals) + (self.status is not None) + len(self.decisions)

    def flush(self) -> bool:
        """Send what is waiting if a try is due. True when nothing is left waiting."""
        now = self.now()
        if self.next_try is not None and now < self.next_try:
            return False
        with self.lock:
            fresh = [s for s in self.signals if datetime.fromisoformat(s["expiresAt"]) > now]
            if len(fresh) < len(self.signals):
                log.warning("Dropped %d expired signal(s) the API never took", len(self.signals) - len(fresh))
            self.signals = fresh
            signals, status = list(fresh), self.status
            current = [d for d in self.decisions if datetime.fromisoformat(d["at"]) + SIGNAL_TTL > now]
            if len(current) < len(self.decisions):
                log.warning("Dropped %d old decision(s) the API never took", len(self.decisions) - len(current))
            self.decisions = current
            decisions = current[:BATCH]
        ok = True
        if decisions and self._post("/internal/decisions", {"decisions": decisions}):
            with self.lock:
                self.decisions = self.decisions[len(decisions):]
            log.info("Sent %d decision(s) for customers on their own settings", len(decisions))
        elif decisions:
            ok = False
        if signals and self._post("/internal/signals", {"signals": signals}):
            sent = {s["id"] for s in signals}
            with self.lock:
                self.signals = [s for s in self.signals if s["id"] not in sent]
            log.info("Sent %d signal(s)", len(signals))
        elif signals:
            ok = False
        if ok and status is not None and self._post(f"/internal/model-accounts/{self.strategy}", status):
            with self.lock:
                if self.status is status:
                    self.status = None
        elif status is not None:
            ok = False
        if ok:
            self.failures, self.next_try = 0, None
        else:
            self.failures += 1
            delay = min(2.0**self.failures, MAX_BACKOFF_S)
            self.next_try = now + timedelta(seconds=delay)
            log.warning("API not reachable; retrying in %.0f s", delay)
        return self.pending() == 0

    def _post(self, path: str, body: dict[str, Any]) -> bool:
        """True when the API took it, or refused it for good (a 4xx: retrying won't help; logged)."""
        try:
            response = self.client.post(self.base + path, json=body)
        except httpx.HTTPError as exc:
            log.warning("POST %s failed: %s", path, type(exc).__name__)
            return False
        code = response.status_code
        if code < 400:
            return True
        if code in (408, 429) or code >= 500:
            log.warning("POST %s answered %d", path, code)
            return False
        log.error("POST %s refused with %d; dropped (check API_URL and ENGINE_TOKEN)", path, code)
        return True

    def run(self, stop: threading.Event, interval_s: float = 1.0) -> None:
        while not stop.wait(interval_s):
            try:
                self.flush()
                self.poll()
            except Exception:  # never let the sender thread die
                log.exception("Outbox flush failed")
