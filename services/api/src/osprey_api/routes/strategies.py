"""GET /strategies and /strategies/{slug}: the placeholder strategy cards, with the engine's model account, and
Your own mix (its loss limit options are for its default mix's level; the app works out a changed mix's)."""

from datetime import datetime
from typing import Any

from fastapi import APIRouter
from osprey_strategies import ALL, StrategyEntry, by_slug
from sqlalchemy.orm import Session

from ..auth import Db
from ..clock import get_clock
from ..errors import not_found
from ..models import strategy_halted
from ..trading.signals import model_account_json
from ..trading.subscriptions import loss_limit_options

router = APIRouter()


def strategy_json(session: Session, entry: StrategyEntry, now: datetime) -> dict[str, Any]:
    spec = entry.spec
    return spec.to_json() | {"halted": strategy_halted(session, spec.slug),
                             "lossLimitOptions": loss_limit_options(spec.level),
                             "modelAccount": model_account_json(session, spec.slug, now)}


@router.get("/strategies")
def list_strategies(db: Db) -> list[dict[str, Any]]:
    now = get_clock().now()
    return [strategy_json(db, e, now) for e in ALL]


@router.get("/strategies/{slug}")
def get_strategy(slug: str, db: Db) -> dict[str, Any]:
    try:
        entry = by_slug(slug)
    except KeyError:
        raise not_found("We don't have that strategy.") from None
    return strategy_json(db, entry, get_clock().now())
