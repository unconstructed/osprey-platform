"""Signals and model-account status for the Osprey API, sent from a background thread.

The API may be down: unexpired signals wait in memory and are retried with backoff; the engine never stops for
it. Logs name the path and the HTTP status, never the token."""

from __future__ import annotations

import logging
import threading
import uuid
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

SIGNAL_TTL = timedelta(minutes=15)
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
) -> dict[str, Any]:
    """The body of POST /internal/model-accounts/{slug} (spec section 12)."""
    return {
        "startedAt": iso(started_at),
        "startUsd": round(start_usd, 2),
        "valueUsd": round(value_usd, 2),
        "maxDrawdownPct": round(max_drawdown_pct, 2),
        "targets": dict(targets),
        "at": iso(now),
    }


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
    ) -> None:
        self.base = api_url.rstrip("/")
        self.strategy = strategy
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        self.client = client or httpx.Client(timeout=10.0)
        self.client.headers.update(headers)
        self.now = now
        self.lock = threading.Lock()
        self.signals: list[dict[str, Any]] = []
        self.status: dict[str, Any] | None = None
        self.failures = 0
        self.next_try: datetime | None = None

    def add_signals(self, signals: list[dict[str, Any]]) -> None:
        with self.lock:
            self.signals.extend(signals)

    def set_status(self, body: dict[str, Any]) -> None:
        with self.lock:
            self.status = body  # only the newest status matters

    def pending(self) -> int:
        with self.lock:
            return len(self.signals) + (self.status is not None)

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
        ok = True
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
            except Exception:  # never let the sender thread die
                log.exception("Outbox flush failed")
