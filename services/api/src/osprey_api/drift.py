"""The live vs backtest check: once a day, each crypto model account against the band its strategy's backtest expects
for the same number of days since start (spec: "Live vs backtest check", 2026-12-20).

The engine makes the band per strategy version (`python -m osprey_engine.band`, POST /internal/bands/{slug}) and
reports the model account's value, worst fall, trades, fees and fill costs every 5 minutes. Four checks, each grey,
green, amber or red; the account takes the worst. Nothing is judged in the first 14 days, or without a band for the
version the model account runs (grey). Amber or red sends the owner a notice when it gets worse; nothing is paused
(the admin halt stays the owner's switch). Thresholds are placeholders for the owner to set."""

from __future__ import annotations

import logging
import math
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from osprey_strategies import by_slug
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import ledger, realmoney, scheduler
from .models import DriftCheck, ModelAccount, ModelAccountFills, ModelAccountPoint, StrategyBand, iso
from .money import usd
from .risklevels import get_level

EARLY_DAYS = 14  # judged from day 1; before this the summary says the colour is early (owner, 2026-12-20)
HORIZON_DAYS = 365
RED_BELOW_P1_DAYS = 7  # red: below the 1st percentile this many daily checks in a row
TRADES_AMBER, TRADES_RED = 2.0, 4.0  # live trades a month against expected
COST_AMBER, COST_RED = 1.5, 2.0  # live cost per trade against the modelled cost
CHECK_EVERY_S = 3600  # the job looks every hour; each model account is judged once a UTC day
RANK = {"grey": 0, "green": 1, "amber": 2, "red": 3}
BAND_KEYS = ("p1", "p5", "p50", "p95", "fallP95")
log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Live:
    """A model account as the check sees it."""

    days: float  # since start
    return_pct: float
    fall_pct: float  # worst fall since start, positive
    trades: int
    traded_usd: float
    fees_usd: float
    slippage_usd: float
    budget_pct: float | None  # the strategy's risk level's drawdown budget


def _check(key: str, colour: str, text: str, **numbers: Any) -> dict[str, Any]:
    return {"key": key, "colour": colour, "text": text, **numbers}


def judge(band: Mapping[str, Any], live: Live, below_p1_before: int = 0) -> dict[str, Any]:
    """The four checks and the account's colour. `below_p1_before`: the daily checks in a row, before this one, that
    were below the 1st percentile. Returns {colour, day, checks, betterThanExpected, belowP1Days, summary}."""
    day = math.floor(live.days)
    i = min(max(day, 1), HORIZON_DAYS) - 1
    p1, p5, p50, p95, fall95 = (float(band[k][i]) for k in BAND_KEYS)
    ret = live.return_pct
    below_p1 = below_p1_before + 1 if ret < p1 else 0
    better = ret > p95

    if below_p1 >= RED_BELOW_P1_DAYS:
        c = _check("return", "red", f"Below the 1st percentile ({p1:.1f}%) for {below_p1} days in a row")
    elif ret < p5:
        c = _check("return", "amber", f"Below the 5th percentile ({p5:.1f}%)")
    elif better:
        c = _check("return", "green", f"Better than expected: above the 95th percentile ({p95:.1f}%)")
    else:
        c = _check("return", "green", f"Inside the expected range ({p5:.1f}% to {p95:.1f}%)")
    checks = [c | {"live": round(ret, 2), "p1": p1, "p5": p5, "p50": p50, "p95": p95}]

    budget = live.budget_pct
    if budget is not None and live.fall_pct > budget:
        c = _check("fall", "red", f"Past the risk level's {budget:g}% budget")
    elif live.fall_pct > fall95:
        c = _check("fall", "amber", f"Past the backtest's 95th-percentile fall ({fall95:.1f}%)")
    else:
        c = _check("fall", "green", f"Within the backtest's 95th-percentile fall ({fall95:.1f}%)")
    checks.append(c | {"live": round(live.fall_pct, 2), "expected": fall95, "budget": budget})

    per30 = float(band["tradesPer30d"])
    start_trades = int(band.get("startTrades", 0))  # the first day's buys of the start position
    expected = start_trades + per30 * max(live.days - 1, 0.0) / 30
    live30 = max(live.trades - start_trades, 0) * 30 / live.days if live.days > 0 else 0.0
    # At least one trade is always allowed for: in the first days a single trade is not twice too many.
    ratio = live.trades / max(expected, 1.0) if expected > 0 else (math.inf if live.trades else 1.0)
    if ratio > TRADES_RED:
        c = _check("trades", "red", f"More than {TRADES_RED:g}x the expected {per30:.1f} a month")
    elif ratio > TRADES_AMBER:
        c = _check("trades", "amber", f"More than {TRADES_AMBER:g}x the expected {per30:.1f} a month")
    elif live.trades == 0 and expected >= 1:
        c = _check("trades", "amber", f"No trades, where the backtest expected {expected:.1f} by now")
    else:
        c = _check("trades", "green", f"Within {TRADES_AMBER:g}x of the expected {per30:.1f} a month")
    checks.append(c | {"live": round(live30, 2), "expected": per30})

    modelled = float(band["costPerTradePct"])
    if live.traded_usd <= 0:
        c = _check("cost", "grey", "No trades yet")
        cost = None
    else:
        cost = (live.fees_usd + live.slippage_usd) / live.traded_usd * 100
        if cost >= modelled * COST_RED:
            c = _check("cost", "red", f"Double the modelled {modelled:.2f}% a trade or more")
        elif cost >= modelled * COST_AMBER:
            c = _check("cost", "amber", f"50% or more above the modelled {modelled:.2f}% a trade")
        else:
            c = _check("cost", "green", f"Within the modelled {modelled:.2f}% a trade")
    checks.append(c | {"live": None if cost is None else round(cost, 4), "expected": modelled})

    colour = max((c["colour"] for c in checks), key=RANK.__getitem__)
    summary = {"grey": "Not enough to judge yet", "green": "Running as expected",
               "amber": "Doing worse than its test suggested: worth a look",
               "red": "Far from its test: check it"}[colour]
    if day < EARLY_DAYS:
        summary += f" (early: day {day}, so less certain)"
    return {"colour": colour, "day": day, "checks": checks, "betterThanExpected": better,
            "belowP1Days": below_p1, "summary": summary}


def _grey(reason: str, day: int) -> dict[str, Any]:
    return {"colour": "grey", "day": day, "checks": [], "betterThanExpected": False, "belowP1Days": 0,
            "summary": reason}


def live_of(session: Session, ma: ModelAccount, fills: ModelAccountFills | None, now: datetime) -> Live:
    spec = by_slug(ma.slug).spec
    budget = get_level(spec.level).get("drawdownBudgetPct")
    days = max((now - ma.started_at).total_seconds() / 86_400, 0.0)
    ret = (ma.value_cents - ma.start_cents) / ma.start_cents * 100 if ma.start_cents else 0.0
    # The band's worst fall is measured on daily closes, so the live one is too (a dip and recovery inside a day
    # is in neither).
    return Live(days=days, return_pct=ret, fall_pct=daily_fall_pct(live_series(session, ma)),
                trades=fills.trades if fills else 0, traded_usd=fills.traded_usd if fills else 0.0,
                fees_usd=fills.fees_usd if fills else 0.0, slippage_usd=fills.slippage_usd if fills else 0.0,
                budget_pct=float(budget) if isinstance(budget, int | float) else None)


def check_one(session: Session, ma: ModelAccount, now: datetime) -> DriftCheck:
    """Judges one model account for today (UTC), once; returns its row."""
    fills = session.get(ModelAccountFills, ma.slug)
    # The fills belong to this run of the model account only if they were reported since it started.
    if fills is not None and fills.updated_at < ma.started_at:
        fills = None
    version = fills.version if fills else None
    row = session.get(DriftCheck, ma.slug)
    today = now.date().isoformat()
    fresh = row is None or row.started_at != ma.started_at or row.version != version
    if row is not None and not fresh and row.checked_on == today:
        return row
    before = "grey" if fresh or row is None else row.colour
    streak = 0 if fresh or row is None else row.below_p1_days
    band = session.get(StrategyBand, (ma.slug, version)) if version else None
    day = math.floor(max((now - ma.started_at).total_seconds(), 0) / 86_400)
    if version is None:
        result = _grey("The engine hasn't reported its strategy version yet", day)
    elif band is None:
        result = _grey(f"No backtest band for version {version} yet: run python -m osprey_engine.band", day)
    else:
        result = judge(band.band, live_of(session, ma, fills, now), streak)
    if row is None:
        row = DriftCheck(slug=ma.slug)
        session.add(row)
    row.version, row.started_at, row.checked_on = version, ma.started_at, today
    row.colour, row.result, row.below_p1_days, row.updated_at = result["colour"], result, result["belowP1Days"], now
    if result["colour"] in ("amber", "red") and RANK[result["colour"]] > RANK[before]:
        notify_owner(session, ma.slug, result, now)
    return row


def notify_owner(session: Session, slug: str, result: Mapping[str, Any], now: datetime) -> None:
    """A notice in the owner's inbox (when REAL_MONEY_PRIVY_DID names the owner), and always a warning in the log."""
    name = by_slug(slug).spec.name
    failing = "; ".join(f"{c['key']}: {c['text']}" for c in result["checks"] if c["colour"] in ("amber", "red"))
    log.warning("Live vs backtest: %s is %s on day %s (%s)", slug, result["colour"], result["day"], failing)
    did = realmoney.owner_did()
    if did is None:
        return
    ledger.add_inbox(session, user_key="privy:" + did, kind="drift_alert", now=now,
                     title=f"{name} is {result['colour']} against its backtest",
                     body=f"Day {result['day']}. {result['summary']}. {failing}. Nothing was paused: the strategy's "
                          "halt switch is yours.")


def run(session: Session, now: datetime) -> None:
    for ma in session.scalars(select(ModelAccount).order_by(ModelAccount.slug)):
        try:
            by_slug(ma.slug)
        except KeyError:
            continue
        check_one(session, ma, now)


scheduler.register("drift", CHECK_EVERY_S, run)


# --- storing and showing ---

def store_band(session: Session, slug: str, band: dict[str, Any], now: datetime) -> None:
    row = session.get(StrategyBand, (slug, band["version"]))
    if row is None:
        session.add(StrategyBand(slug=slug, version=band["version"], band=band, created_at=now))
    else:
        row.band, row.created_at = band, now


def record_fills(session: Session, slug: str, fills: Mapping[str, Any], at: datetime) -> None:
    row = session.get(ModelAccountFills, slug)
    if row is None:
        row = ModelAccountFills(slug=slug)
        session.add(row)
    row.version, row.trades = str(fills["version"]), int(fills["trades"])
    row.traded_usd, row.fees_usd = float(fills["tradedUsd"]), float(fills["feesUsd"])
    row.slippage_usd, row.updated_at = float(fills["slippageUsd"]), at


def daily_fall_pct(series: list[dict[str, float]]) -> float:
    """The worst fall, in %, from a peak to a later daily close, counting the start (0%) as the first close."""
    peak, worst = 1.0, 0.0
    for p in series:
        v = 1 + p["returnPct"] / 100
        peak = max(peak, v)
        worst = max(worst, (peak - v) / peak * 100)
    return worst


def live_series(session: Session, ma: ModelAccount) -> list[dict[str, float]]:
    """The return since start at the end of each day since start: {day (since start), returnPct}."""
    start = int(ma.started_at.timestamp())
    pts = session.scalars(select(ModelAccountPoint).where(ModelAccountPoint.slug == ma.slug,
                                                          ModelAccountPoint.t >= start).order_by(ModelAccountPoint.t))
    by_day: dict[int, float] = {}
    for p in pts:
        by_day[(p.t - start) // 86_400 + 1] = (p.value_cents - ma.start_cents) / ma.start_cents * 100
    return [{"day": d, "returnPct": round(r, 3)} for d, r in sorted(by_day.items())]


def status(session: Session, now: datetime) -> list[dict[str, Any]]:
    """GET /admin/drift: every crypto model account, its newest check, its live line and its band."""
    out = []
    for ma in session.scalars(select(ModelAccount).order_by(ModelAccount.slug)):
        try:
            spec = by_slug(ma.slug).spec
        except KeyError:
            continue
        row = session.get(DriftCheck, ma.slug)
        fills = session.get(ModelAccountFills, ma.slug)
        version = fills.version if fills and fills.updated_at >= ma.started_at else None
        band = session.get(StrategyBand, (ma.slug, version)) if version else None
        series = live_series(session, ma)
        shown = min(max(series[-1]["day"] if series else 0, 30) + 30, HORIZON_DAYS)
        out.append({
            "slug": ma.slug, "name": spec.name, "level": spec.level, "version": version,
            "startedAt": iso(ma.started_at), "valueUsd": usd(ma.value_cents),
            "check": None if row is None else {"colour": row.colour, "checkedOn": row.checked_on, **row.result},
            "band": None if band is None else {
                "version": band.version, "createdAt": iso(band.created_at),
                **{k: band.band[k] for k in ("testFrom", "testTo", "testDays", "testReturnPct", "tradesPer30d",
                                             "feesPer30dPct", "costPerTradePct")},
                **{k: band.band[k][:shown] for k in BAND_KEYS}},
            "live": series,
            "bands": sorted(r.version for r in session.scalars(select(StrategyBand).where(
                StrategyBand.slug == ma.slug))),
        })
    return out
