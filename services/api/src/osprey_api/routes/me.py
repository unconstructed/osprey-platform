"""GET /me, limits, Pause everything and resume."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import ledger
from ..accounts import current_account, is_coinbase
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..coinbase import gate as coinbase_gate
from ..config import get_settings
from ..errors import bad_request
from ..models import User, iso
from ..money import MAX_AMOUNT_USD, to_cents, usd
from ..realcrypto import gate as real_gate
from ..trading import controls

router = APIRouter()
LOSS_LIMIT_RANGE = (0.5, 95)  # percent; the customer types any value in it, null is off (owner, 2026-12-05)
LIMIT_NAMES = {"maxPerTradeUsd": "most per trade", "maxPerDayUsd": "most per day", "slippagePct": "slippage",
               "dailyLossLimitPct": "daily loss limit", "weeklyLossLimitPct": "weekly loss limit",
               "monthlyLossLimitPct": "monthly loss limit"}
NO_LIMIT = {"maxPerTradeUsd": "no limit per trade", "maxPerDayUsd": "no limit per day"}


def limits_json(db: Db, u: User) -> dict[str, Any]:
    return {"maxPerTradeUsd": usd(u.max_per_trade_cents), "maxPerDayUsd": usd(u.max_per_day_cents),
            "slippagePct": u.slippage_pct, "dailyLossLimitPct": u.daily_loss_limit_pct,
            "weeklyLossLimitPct": u.weekly_loss_limit_pct,
            "monthlyLossLimitPct": controls.monthly_loss_limit(db, u.key)}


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
    did = u.key.partition(":")[2]
    own = "privy:" + did if is_coinbase(u.key) else u.key  # who may use what is asked of the person
    return {"userKey": u.key, "kind": u.kind, "email": u.email, "accountId": acc.id,
            "limits": limits_json(db, u),
            "pause": {"paused": u.paused, "reason": u.pause_reason, "since": iso(u.paused_at)},
            "devTools": get_settings().dev_tools,
            "realMoney": {"allowed": real_gate.allowed(own),
                          "started": real_gate.started(db, u.key) or coinbase_gate.started(db, did),
                          "cryptoStarted": real_gate.crypto_started(db, u.key),
                          "coinbase": coinbase_gate.offered(db, did)}}


@router.get("/me")
def get_me(db: Db, user: CurrentUser) -> dict[str, Any]:
    out = me_json(db, user)
    db.commit()
    return out


class LimitsBody(BaseModel):
    maxPerTradeUsd: float | None = Field(None, ge=1, le=MAX_AMOUNT_USD)
    maxPerDayUsd: float | None = Field(None, ge=1, le=MAX_AMOUNT_USD)
    slippagePct: float | None = Field(None, ge=0.1, le=10)
    dailyLossLimitPct: float | None = None
    weeklyLossLimitPct: float | None = None
    monthlyLossLimitPct: float | None = None


@router.put("/me/limits")
def put_limits(body: LimitsBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    given = body.model_dump(exclude_unset=True)
    for k in ("dailyLossLimitPct", "weeklyLossLimitPct", "monthlyLossLimitPct"):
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
    if "monthlyLossLimitPct" in given:
        controls.set_monthly_loss_limit(db, user.key, given["monthlyLossLimitPct"])
    trade, day = user.max_per_trade_cents, user.max_per_day_cents
    if trade is not None and day is not None and trade > day:
        raise bad_request("bad_limit", "The most per trade can't be more than the most per day.")
    if given:
        lim = limits_json(db, user)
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
