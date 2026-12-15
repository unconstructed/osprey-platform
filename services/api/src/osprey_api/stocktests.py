"""Test it first (docs/stocks-plan.md section 6): Your own stock mix's settings, or a stock rule's, run on real past
prices before the mix or rule can start (stockmix.start and stockrules.start ask for a finished test of the same
settings). A rule's test keeps `settings` = {rule: StockRuleSettings}, which no mix's settings can match.

The API keeps each test (StockTest) and hands it to engine-stocks, which claims it, runs it in a Nautilus
BacktestEngine on the API's daily bars (GET /internal/stocks/daily) and posts back its result or the reason it
couldn't run. The API never runs a backtest itself.

A test names its settings and the last closed session (as_of): asking for the same within a day gives the same test
back. A customer has one test in flight at a time. The engine holds a claimed test for a few minutes (its lease); one
that isn't back by then is offered again, and after the last try it ends as failed, as does any test not finished
within ten minutes (engine-stocks down, say). A failed test still lets the mix start: a data gap never blocks a
customer. A result that comes back late still counts.

PLACEHOLDERS: reuse for 24 hours, a 3-minute lease, 2 tries, 10 minutes in all.
"""

import hashlib
import json
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from osprey_strategies import stock_mix as sm
from osprey_strategies import stock_rules as sr
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from . import accounts, stocks
from .errors import ApiError, bad_request, not_found
from .models import StockTest, iso
from .stockmix import last_weekday
from .stocks import NEW_YORK, get_stocks

REUSE = timedelta(hours=24)
LEASE = timedelta(minutes=3)
MAX_TRIES = 2
GIVE_UP = timedelta(minutes=10)
IN_FLIGHT = ("waiting", "running")
STILL_RUNNING = "Your last test is still running. It takes about a minute."
DIDNT_FINISH = "The test didn't finish. Try again."


def as_of(now: datetime) -> str:
    """The last closed session's New York date (the weekday before today), where a test asked now ends."""
    return last_weekday(now.astimezone(NEW_YORK).date()).isoformat()


def key_of(settings: Mapping[str, Any], as_of: str) -> str:
    return hashlib.sha256(json.dumps([settings, as_of], sort_keys=True).encode()).hexdigest()


def _give_up(session: Session, now: datetime, user_key: str | None = None) -> None:
    """Ends the tests that won't finish: the lease of the last try is over, or ten minutes have passed."""
    q = select(StockTest).where(StockTest.status.in_(IN_FLIGHT), or_(
        StockTest.created_at <= now - GIVE_UP,
        and_(StockTest.status == "running", StockTest.tries >= MAX_TRIES, StockTest.leased_until <= now)))
    if user_key is not None:
        q = q.where(StockTest.user_key == user_key)
    for t in session.scalars(q):
        t.status, t.error, t.finished_at, t.leased_until = "failed", DIDNT_FINISH, now, None


def is_rule_test(t: StockTest) -> bool:
    return "rule" in (t.settings or {})


def request(session: Session, user_key: str, settings: Mapping[str, Any] | None, now: datetime) -> StockTest:
    """A test of these settings: the same one asked within a day (still running or done), or a new one waiting for
    the engine. 400 bad_settings with the customer's text; 400 test_running while another test (a mix's or a rule's)
    is in flight. Commits."""
    svc = get_stocks()
    if not svc.on:
        raise ApiError(503, "stocks_off", stocks.OFF)
    try:
        full = sm.validate_stock_settings(settings, can_trade=lambda s: svc.asset(s, now) is not None)
    except ValueError as e:
        raise bad_request("bad_settings", str(e)) from None
    return _request(session, user_key, full, now)


def request_rule(session: Session, user_key: str, rule: Mapping[str, Any] | None, now: datetime) -> StockTest:
    """A test of a stock rule's settings (StockRuleSettings: template, symbols, params, allocationUsd), as request():
    reused within a day, one test in flight. Commits."""
    svc = get_stocks()
    if not svc.on:
        raise ApiError(503, "stocks_off", stocks.OFF)
    try:
        full = sr.validate(rule, can_trade=lambda s: svc.asset(s, now) is not None)
    except ValueError as e:
        raise bad_request("bad_settings", str(e)) from None
    return _request(session, user_key, {"rule": full}, now)


def _request(session: Session, user_key: str, full: Mapping[str, Any], now: datetime) -> StockTest:
    day = as_of(now)
    key = key_of(full, day)
    with accounts.account_lock(f"stocktests:{user_key}"):
        _give_up(session, now, user_key)
        session.commit()
        mine = session.scalars(select(StockTest).where(StockTest.user_key == user_key, or_(
            StockTest.status.in_(IN_FLIGHT),
            and_(StockTest.key == key, StockTest.status == "done", StockTest.created_at > now - REUSE)))
            .order_by(StockTest.created_at.desc())).all()
        same = next((t for t in mine if t.key == key), None)
        if same is not None:
            return same
        if mine:
            raise bad_request("test_running", STILL_RUNNING)
        t = StockTest(user_key=user_key, key=key, settings=dict(full), as_of=day, status="waiting", tries=0,
                      created_at=now)
        session.add(t)
        session.commit()
        return t


def get(session: Session, user_key: str, test_id: str, now: datetime, rule: bool = False) -> StockTest:
    """One of your tests: a mix's, or with `rule` a stock rule's."""
    _give_up(session, now, user_key)
    session.commit()
    t = session.get(StockTest, test_id)
    if t is None or t.user_key != user_key or is_rule_test(t) != rule:
        raise not_found("We couldn't find that test.")
    return t


def claim(session: Session, now: datetime) -> StockTest | None:
    """The engine takes the oldest waiting test, or one whose lease is over, for LEASE. Commits."""
    with accounts.account_lock("stocktests:claim"):
        _give_up(session, now)
        t = session.scalars(select(StockTest).where(or_(
            StockTest.status == "waiting", and_(StockTest.status == "running", StockTest.leased_until <= now)))
            .order_by(StockTest.created_at).limit(1)).first()
        if t is not None:
            t.status, t.tries, t.leased_until = "running", t.tries + 1, now + LEASE
        session.commit()
        return t


def finish(session: Session, test_id: str, now: datetime, result: dict[str, Any] | None = None,
           error: str | None = None) -> bool:
    """The engine's answer: a result (done) or the customer's text for why it couldn't run (failed). False, and
    nothing changes, for a test never claimed or already done. Commits."""
    t = session.get(StockTest, test_id)
    if t is None:
        raise not_found("We couldn't find that test.")
    if t.status == "done" or t.tries == 0:
        return False
    t.status = "done" if result is not None else "failed"
    t.result, t.error, t.finished_at, t.leased_until = result, error, now, None
    session.commit()
    return True


def test_json(t: StockTest) -> dict[str, Any]:
    return {"id": t.id, "status": t.status, "settings": t.settings, "createdAt": iso(t.created_at),
            "result": t.result if t.status == "done" else None, "error": t.error if t.status == "failed" else None}


def rule_test_json(t: StockTest) -> dict[str, Any]:
    """The API's StockRuleTest."""
    return {"id": t.id, "status": t.status, "rule": t.settings["rule"], "createdAt": iso(t.created_at),
            "result": t.result if t.status == "done" else None, "error": t.error if t.status == "failed" else None}


def claim_json(t: StockTest) -> dict[str, Any]:
    """What the engine runs: a mix's settings (kind "mix") or a rule's (kind "rule": {template, symbols, params,
    allocationUsd}), and the last session (`end`) to ask daily bars up to."""
    if is_rule_test(t):
        return {"id": t.id, "kind": "rule", "rule": t.settings["rule"], "end": t.as_of}
    return {"id": t.id, "kind": "mix", "settings": t.settings, "end": t.as_of}
