"""The stocks risk quiz, your stock level and God mode (stocklevels.py; docs/stocks-plan.md section 4). These describe
the customer, not the broker, so they work without an Alpaca key. Stocks only: crypto has no customer level."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import ledger, stocklevels
from ..auth import CurrentUser, Db
from ..clock import get_clock
from ..errors import bad_request
from ..models import StockProfile
from ..risklevels import get_level, level_ids

router = APIRouter()
GOD_PHRASE = "i understand"


def _name(level_id: str) -> str:
    return str(get_level(level_id)["name"])


def _access_change(before: str, after: str) -> str:
    """A sentence when a change of level changes what can be bought, else ""."""
    if before == after:
        return ""
    if after == "standard":
        return " Single stocks are allowed now."
    if after == "training":
        return " Funds only now; stocks you hold stay, and you can still sell them."
    return ""


@router.get("/stocks/levels")
def levels() -> dict[str, Any]:
    """The quiz, the five levels for stocks and the three access tiers. Public: the same for everyone."""
    return stocklevels.guide_json()


@router.get("/stocks/profile")
def profile(db: Db, user: CurrentUser) -> dict[str, Any]:
    """Your stock level and access. Nothing is stored until the quiz is taken or God mode is asked for."""
    out = stocklevels.profile_json(stocklevels.get_profile(db, user.key), get_clock().now())
    db.commit()  # the user row, on a first call
    return out


class QuizBody(BaseModel):
    answers: dict[str, str]  # question id -> answer id


@router.post("/stocks/quiz")
def take_quiz(body: QuizBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Scores the answers and sets your stock level to the suggestion (a retake too)."""
    if not stocklevels.valid_answers(body.answers):
        raise bad_request("bad_answers", "Answer every question with one of its answers.")
    now = get_clock().now()
    level, why = stocklevels.score(body.answers)
    p = stocklevels.get_profile(db, user.key)
    if p is None:
        p = StockProfile(user_key=user.key)
        db.add(p)
    first, old_level, old_suggested = p.quiz_at is None, p.level, p.suggested
    before = stocklevels.access_of(p, now)
    p.answers, p.suggested, p.why, p.quiz_at, p.level, p.level_at = dict(body.answers), level, why, now, level, now
    name = _name(level)
    if first or old_level is None:
        title = f"Stock level: {name}"
        detail = f"From your quiz (Osprey suggests {name}). It applies to stocks only; crypto stays as it is."
    elif old_level == level:
        title = f"Quiz retaken: {name}"
        detail = (f"Osprey {'still' if old_suggested == level else 'now'} suggests {name}. Your stock level stays "
                  "the same.")
    else:
        title = f"Stock level: {name}"
        detail = (f"Quiz retaken: changed from {_name(old_level)} (Osprey suggests {name})."
                  + _access_change(before, stocklevels.access_of(p, now)))
    ledger.add_entry(db, user_key=user.key, kind="level_changed", now=now, title=title, detail=detail)
    out = stocklevels.profile_json(p, now)
    db.commit()
    return out


class LevelBody(BaseModel):
    level: str = Field(max_length=20)


@router.put("/stocks/profile/level")
def pick_level(body: LevelBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Any of the five, once the quiz is taken. The app asks before a level above the suggestion."""
    now = get_clock().now()
    p = stocklevels.get_profile(db, user.key)
    if p is None or p.quiz_at is None or p.level is None:
        raise bad_request("quiz_first", "Take the quiz first: Osprey suggests a level, then you can pick any of "
                                        "the five.")
    if body.level not in level_ids():
        raise bad_request("unknown_level", "Please pick one of the five levels.")
    if body.level != p.level:
        old, before = p.level, stocklevels.access_of(p, now)
        p.level, p.level_at = body.level, now
        suggested = f" Osprey suggested {_name(p.suggested)}." if p.suggested else ""
        ledger.add_entry(db, user_key=user.key, kind="level_changed", now=now, title=f"Stock level: {_name(p.level)}",
                         detail=f"Changed from {_name(old)}.{suggested}"
                                + _access_change(before, stocklevels.access_of(p, now)))
    out = stocklevels.profile_json(p, now)
    db.commit()
    return out


class GodBody(BaseModel):
    typed: str = Field(max_length=40)


@router.post("/stocks/profile/god-mode")
def ask_for_god_mode(body: GodBody, db: Db, user: CurrentUser) -> dict[str, Any]:
    """Asks for God mode: it turns on 24 hours later. Asking again while waiting or on changes nothing."""
    if stocklevels.normalize_typed(body.typed) != GOD_PHRASE:
        raise bad_request("type_it", "Type “I understand” to unlock God mode.")
    now = get_clock().now()
    p = stocklevels.get_profile(db, user.key)
    if stocklevels.god_status(p, now) == "off":
        if p is None:
            p = StockProfile(user_key=user.key)
            db.add(p)
        p.god_asked_at = now
        on = now + stocklevels.GOD_WAIT
        ledger.add_entry(db, user_key=user.key, kind="god_mode", now=now, title="God mode asked for",
                         detail=f"It turns on {on.day} {on:%b %H:%M} UTC, 24 hours from now. You can cancel until "
                                "then. Never: margin, options or shorting.")
    out = stocklevels.profile_json(p, now)
    db.commit()
    return out


@router.delete("/stocks/profile/god-mode")
def cancel_god_mode(db: Db, user: CurrentUser) -> dict[str, Any]:
    """Cancels God mode while it waits, or turns it off at once."""
    now = get_clock().now()
    p = stocklevels.get_profile(db, user.key)
    status = stocklevels.god_status(p, now)
    if p is not None and status != "off":
        p.god_asked_at = None
        if status == "waiting":
            title, detail = "God mode cancelled", "It was still waiting, so nothing changed."
        else:
            tier = stocklevels.TIERS[stocklevels.access_of(p, now)]["name"]
            title = "God mode turned off"
            detail = f"You’re back to {tier}. Turning it on again takes another 24 hours."
        ledger.add_entry(db, user_key=user.key, kind="god_mode", now=now, title=title, detail=detail)
    out = stocklevels.profile_json(p, now)
    db.commit()
    return out
