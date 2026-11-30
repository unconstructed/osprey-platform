"""Custom-settings subscriptions: every 5 minutes the API runs the strategy's decide() with the subscription's own
settings and state on its own 5-minute candles, and turns changed targets into per-subscription signals."""

import copy
import logging
from datetime import datetime

from osprey_strategies import by_slug
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import scheduler
from ..models import Account, Subscription
from .intent import SubmitResult
from .subscriptions import emit, history

log = logging.getLogger(__name__)


def run_one(session: Session, sub: Subscription, now: datetime) -> list[SubmitResult]:
    entry = by_slug(sub.strategy)
    state = copy.deepcopy(sub.state or {})
    d = entry.decide(history(entry.spec, now), sub.settings, state, now)
    sub.state = state
    if d is None:
        session.commit()
        return []
    return emit(session, sub, d.targets, d.reason, now, "run")


def run(session: Session, now: datetime) -> None:
    """Job: one run for every active custom-settings subscription (one failing doesn't stop the others)."""
    subs = session.scalars(select(Subscription).join(Account, Account.id == Subscription.account_id).where(
        Subscription.status == "active", Subscription.custom_settings.is_(True), Account.status == "open"))
    for sub in list(subs):
        try:
            run_one(session, sub, now)
        except Exception:
            log.exception("strategy run for subscription %s failed", sub.id)
            session.rollback()


scheduler.register("strategy_runs", 300, run)
