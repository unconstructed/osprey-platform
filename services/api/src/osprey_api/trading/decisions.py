"""Deciding for subscriptions on their own settings (and Your own mix, always) is the engine's job, inside Nautilus
(owner, 2026-12-05). The API never runs a strategy's decide(): it keeps each subscription's settings and decide()
state, hands the engine the list to decide for, and trades a sleeve to the targets the engine sends back."""

import hashlib
import json
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import accounts
from ..models import Account, Subscription
from .subscriptions import SIGNAL_MINUTES, emit

log = logging.getLogger(__name__)


def rev(sub: Subscription) -> str:
    """Names the settings and state a decision was made from: a decision for an older pair is dropped."""
    return hashlib.sha256(json.dumps([sub.settings, sub.state or {}], sort_keys=True).encode()).hexdigest()[:16]


def work(session: Session, slug: str) -> list[dict[str, Any]]:
    """What the engine of `slug` decides for: every running subscription on its own settings."""
    subs = session.scalars(select(Subscription).join(Account, Account.id == Subscription.account_id).where(
        Subscription.strategy == slug, Subscription.status == "active", Subscription.custom_settings.is_(True),
        Account.status == "open").order_by(Subscription.created_at))
    return [{"id": s.id, "settings": s.settings, "state": s.state or {}, "rev": rev(s)} for s in subs]


@dataclass(frozen=True)
class DecisionIn:
    subscription_id: str
    rev: str
    state: dict[str, Any]
    targets: dict[str, float] | None  # None: only the state moved on
    reason: str | None
    at: datetime
    actions: list[dict[str, Any]] | None = None  # a stock rule's (stockrules.decided); never a mix's or crypto's


def take(session: Session, decisions: list[DecisionIn], now: datetime) -> tuple[int, int]:
    """Keeps each decision's state and trades its sleeve to the new targets. Dropped (the engine decides again
    from what is stored now): a decision made from other settings or state than the subscription has, for one that
    no longer runs, or older than a signal may be. Returns (applied, dropped). Commits."""
    applied = dropped = 0
    for d in decisions:
        try:
            sub = session.get(Subscription, d.subscription_id)
            if sub is None:
                dropped += 1
                continue
            with accounts.account_lock(sub.account_id):  # nothing is read for the check before the lock is held
                session.refresh(sub)
                if (sub.status != "active" or not sub.custom_settings or rev(sub) != d.rev
                        or now - d.at > timedelta(minutes=SIGNAL_MINUTES)):
                    session.rollback()
                    dropped += 1
                    continue
                sub.state = d.state
                if d.targets is None or d.reason is None:
                    session.commit()
                else:
                    emit(session, sub, d.targets, d.reason, now, "run")
            applied += 1
        except Exception:  # one subscription failing must not stop the others
            log.exception("decision for subscription %s failed", d.subscription_id)
            session.rollback()
    return applied, dropped
