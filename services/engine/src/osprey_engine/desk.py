"""Deciding for customers on their own settings (owner, 2026-12-05: Nautilus trades each user's preferences).

The API lists a strategy's running subscriptions that are on their own settings, each with the decide() state it
keeps for them. The engine's Nautilus strategy hands that list to a `Desk` with the bars it trades its own model
account on, and the desk calls the same decide() for each: once per closed bar, and at once for a new subscription
or new settings. What changed goes back to the API, which trades that customer's sleeve. The engine holds nothing
about a customer between checks: settings and state live in the API's database."""

from __future__ import annotations

import copy
import json
import logging
from collections.abc import Callable, Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from osprey_strategies import Bar, StrategyEntry

from .api import iso
from .bars import STEP

log = logging.getLogger(__name__)


def _key(value: Any) -> str:
    return json.dumps(value, sort_keys=True)


class Desk:
    def __init__(self, entry: StrategyEntry) -> None:
        self.entry = entry
        self.done: dict[str, tuple[str, int]] = {}  # subscription -> (settings, bar start) last decided for
        self.sent: dict[str, int] = {}  # subscription -> the work list (its number) a decision was sent from
        self.refused: dict[str, str] = {}  # subscription -> settings decide() refused, logged once

    def decide(
        self,
        history: Callable[[], Mapping[str, Sequence[Bar]]],
        last_start: int,
        seq: int,
        jobs: Sequence[Mapping[str, Any]],
        created: datetime,
    ) -> list[dict[str, Any]]:
        """Decisions to post for work list number `seq`: one per subscription whose targets or state changed.

        A subscription is skipped when it was already decided for this bar with these settings, and after a
        decision was sent until a newer list arrives: that list carries the state the API kept, so nothing is ever
        decided twice from the same state. `history` (the closed bars) is read only if someone is due."""
        now = datetime.fromtimestamp(last_start + STEP, UTC)  # the bar's close, as for the model account
        out: list[dict[str, Any]] = []
        bars: Mapping[str, Sequence[Bar]] | None = None
        live = set()
        for job in jobs:
            sub_id = str(job["id"])
            live.add(sub_id)
            settings = _key(job["settings"])
            if self.done.get(sub_id) == (settings, last_start) or seq <= self.sent.get(sub_id, -1):
                continue
            bars = history() if bars is None else bars
            self.done[sub_id] = (settings, last_start)
            try:
                state = copy.deepcopy(dict(job["state"]))
                before = _key(state)
                decision = self.entry.decide(bars, job["settings"], state, now)
            except Exception as exc:  # one customer's failure never stops the others; tried again on the next bar
                if self.refused.get(sub_id) != settings:  # say so once per settings
                    self.refused[sub_id] = settings
                    if isinstance(exc, ValueError):  # settings today's strategy refuses (a range changed)
                        log.warning("Subscription %s: %s", sub_id, exc)
                    else:
                        log.exception("Subscription %s could not be decided", sub_id)
                continue
            if decision is None and _key(state) == before:
                continue
            self.sent[sub_id] = seq
            out.append(
                {
                    "subscriptionId": sub_id,
                    "rev": job["rev"],
                    "state": state,
                    "targets": dict(decision.targets) if decision else None,
                    "reason": decision.reason if decision else None,
                    "at": iso(created),
                }
            )
        for gone in [s for s in (*self.done, *self.sent, *self.refused) if s not in live]:
            self.done.pop(gone, None)
            self.sent.pop(gone, None)
            self.refused.pop(gone, None)
        return out
