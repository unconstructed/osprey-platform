"""GET /me, risk level, limits, Pause everything and resume."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import ledger, risklevels
from ..accounts import current_account
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..config import get_settings
from ..errors import bad_request
from ..models import User, iso
from ..money import MAX_AMOUNT_USD, to_cents, usd
from ..trading import controls

router = APIRouter()
LOSS_LIMIT_RANGE = (0.5, 95)  # percent; the customer types any value in it, null is off (owner, 2026-12-05)
LIMIT_NAMES = {"maxPerTradeUsd": "most per trade", "maxPerDayUsd": "most per day", "slippagePct": "slippage",
               "dailyLossLimitPct": "daily loss limit", "weeklyLossLimitPct": "weekly loss limit"}
NO_LIMIT = {"maxPerTradeUsd": "no limit per trade", "maxPerDayUsd": "no limit per day"}


def limits_json(u: User) -> dict[str, Any]:
    return {"maxPerTradeUsd": usd(u.max_per_trade_cents), "maxPerDayUsd": usd(u.max_per_day_cents),
            "slippagePct": u.slippage_pct, "dailyLossLimitPct": u.daily_loss_limit_pct,
            "weeklyLossLimitPct": u.weekly_loss_limit_pct}


def limits_text(lim: dict[str, Any], keys: list[str]) -> str:
    """The changed limits in plain words, e.g. "Most per trade $3,000, no limit per day, daily loss limit 5%."."""
    parts = []
    for k in keys:
        v = lim[k]
        if v is None and k in NO_LIMIT:
            parts.append(NO_LIMIT[k])
            continue
        shown = "off" if v is None else f"${v:,.2f}".removesuffix(".00") if k.endswith("Usd") else f"{v:g}%"
        parts.append(f"{LIMIT_NAMES[k]} {shown}")
    text = ", ".join(parts)
    return f"{text[:1].upper()}{text[1:]}."


def me_json(db: Db, u: User) -> dict[str, Any]:
    acc = current_account(db, u.key, get_clock().now())
    return {"userKey": u.key, "kind": u.kind, "email": u.email, "accountId": acc.id, "riskLevel": u.risk_level,
            "limits": limits_json(u),
            "pause": {"paused": u.paused, "reason": u.pause_reason, "since": iso(u.paused_at)},
            "devTools": get_settings().dev_tools}


@router.get("/me")
def get_me(db: Db, user: CurrentUser) -> dict[str, Any]:
    out = me_json(db, user)
    db.commit()
    return out


class LevelBody(BaseModel):
    level: str
    confirmAbove: bool = False


@router.put("/me/risk-level")
def put_level(body: LevelBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    if body.level not in risklevels.level_ids():
        raise bad_request("unknown_level", "Please pick one of the five risk levels.")
    new = risklevels.get_level(body.level)
    if risklevels.rank(body.level) > risklevels.rank(user.risk_level) and not body.confirmAbove:
        raise bad_request("confirm_needed", f"{new['name']} means bigger swings in value. Please confirm to switch.")
    if body.level != user.risk_level:
        old = risklevels.get_level(user.risk_level)["name"]
        user.risk_level = body.level
        ledger.add_entry(db, user_key=user.key, kind="level_changed", now=get_clock().now(),
                         title=f"Risk level: {new['name']}", detail=f"Changed from {old} to {new['name']}.")
    out = me_json(db, user)
    db.commit()
    return out


class LimitsBody(BaseModel):
    maxPerTradeUsd: float | None = Field(None, ge=1, le=MAX_AMOUNT_USD)
    maxPerDayUsd: float | None = Field(None, ge=1, le=MAX_AMOUNT_USD)
    slippagePct: float | None = Field(None, ge=0.1, le=10)
    dailyLossLimitPct: float | None = None
    weeklyLossLimitPct: float | None = None


@router.put("/me/limits")
def put_limits(body: LimitsBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    given = body.model_dump(exclude_unset=True)
    for k in ("dailyLossLimitPct", "weeklyLossLimitPct"):
        if given.get(k) is not None:
            if not LOSS_LIMIT_RANGE[0] <= given[k] <= LOSS_LIMIT_RANGE[1]:  # NaN fails too
                raise bad_request("bad_limit", "A loss limit can be off, or from 0.5 to 95 percent.")
            given[k] = round(given[k], 1)
    if "slippagePct" in given and given["slippagePct"] is None:
        raise bad_request("bad_limit", "Slippage can't be empty.")
    if "maxPerTradeUsd" in given:  # null: no limit
        user.max_per_trade_cents = None if given["maxPerTradeUsd"] is None else to_cents(given["maxPerTradeUsd"])
    if "maxPerDayUsd" in given:
        user.max_per_day_cents = None if given["maxPerDayUsd"] is None else to_cents(given["maxPerDayUsd"])
    if "slippagePct" in given:
        user.slippage_pct = given["slippagePct"]
    if "dailyLossLimitPct" in given:
        user.daily_loss_limit_pct = given["dailyLossLimitPct"]
    if "weeklyLossLimitPct" in given:
        user.weekly_loss_limit_pct = given["weeklyLossLimitPct"]
    trade, day = user.max_per_trade_cents, user.max_per_day_cents
    if trade is not None and day is not None and trade > day:
        raise bad_request("bad_limit", "The most per trade can't be more than the most per day.")
    if given:
        lim = limits_json(user)
        detail = limits_text(lim, list(given))
        ledger.add_entry(db, user_key=user.key, kind="limits_changed", now=get_clock().now(),
                         title="Limits changed", detail=detail)
    out = me_json(db, user)
    db.commit()
    return out


@router.post("/me/pause")
def pause(db: Db, user: CurrentUser) -> dict[str, Any]:
    controls.pause_everything(db, user, get_clock().now())
    out = me_json(db, user)
    db.commit()
    return out


@router.post("/me/resume")
def resume(db: Db, user: CurrentUser) -> dict[str, Any]:
    controls.resume(db, user, get_clock().now())
    out = me_json(db, user)
    db.commit()
    return out
