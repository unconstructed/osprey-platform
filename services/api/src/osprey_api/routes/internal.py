"""The engine's endpoints (Bearer ENGINE_TOKEN, checked in main.py): signals in, model-account status, and the
subscriptions it decides for with their own settings (the list out, its decisions in). The stock mixes' engine
(engine-stocks) uses the same two: its work list is "stock-mix" (stockmix.work), and its decisions are told apart by
their ids. engine-stocks also reads daily bars through the API (it never holds a broker key) and runs Test it first
(stocktests.py), a stock mix's or a stock rule's: it claims a test, then posts its result or the reason it couldn't
run."""

import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from osprey_strategies import by_slug
from osprey_strategies import stock_rules as sr
from pydantic import BaseModel, ConfigDict, Field

from .. import drift, stockmix, stocktests
from ..auth import Db
from ..broker import BrokerError
from ..clock import get_clock
from ..errors import ApiError, bad_request, not_found
from ..models import StrategyBand
from ..prices import tradable
from ..stocks import DAILY_MAX_SESSIONS, NEW_YORK, get_stocks
from ..trading import decisions, signals

router = APIRouter()


class SignalBody(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    strategy: str
    coin: str
    direction: Literal["buy", "sell"]
    targetShare: float = Field(ge=0, le=1)
    reason: str = Field(min_length=1, max_length=500)
    priceAtDecision: float = Field(gt=0)
    createdAt: datetime
    expiresAt: datetime


class SignalsBody(BaseModel):
    signals: list[SignalBody] = Field(max_length=500)


class ModelAccountBody(BaseModel):
    startedAt: datetime
    startUsd: float = Field(gt=0)
    valueUsd: float = Field(ge=0)
    maxDrawdownPct: float = Field(ge=0, le=100)
    targets: dict[str, float]
    at: datetime
    # The model account's trades since start and its strategy version (the live vs backtest check, drift.py).
    # Optional: an engine from before the check sends none.
    version: str | None = Field(default=None, min_length=1, max_length=20)
    trades: int | None = Field(default=None, ge=0)
    tradedUsd: float | None = Field(default=None, ge=0)
    feesUsd: float | None = Field(default=None, ge=0)
    slippageUsd: float | None = None


BandSeries = Annotated[list[float], Field(min_length=drift.HORIZON_DAYS, max_length=drift.HORIZON_DAYS)]


class BandBody(BaseModel):
    """A strategy version's expected band (osprey_engine.band). Other keys the engine adds are kept."""

    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    slug: str
    version: str = Field(min_length=1, max_length=20)
    testFrom: str
    testTo: str
    testDays: int = Field(gt=0)
    testReturnPct: float
    tradesPer30d: float = Field(ge=0)
    feesPer30dPct: float = Field(ge=0)
    costPerTradePct: float = Field(ge=0)
    p1: BandSeries
    p5: BandSeries
    p50: BandSeries
    p95: BandSeries
    fallP95: BandSeries


class ActionBody(BaseModel):
    """A stock rule's trade (osprey_strategies.stock_rules.RuleAction.to_json(); unused keys are null): a buy {usd,
    ref}, a sell by a rule that buys {qty, lots}, or a sell by Take profit or Trailing stop {pct}."""

    model_config = ConfigDict(allow_inf_nan=False)
    symbol: str = Field(min_length=1, max_length=12)
    side: Literal["buy", "sell"]
    usd: float | None = Field(default=None, ge=1, le=sr.MAX_USD)
    qty: float | None = Field(default=None, gt=0)
    lots: list[Annotated[str, Field(min_length=1, max_length=64)]] | None = Field(default=None, max_length=sr.MAX_LOTS)
    pct: float | None = Field(default=None, ge=1, le=100)
    label: str = Field(min_length=1, max_length=40)
    why: str = Field(min_length=1, max_length=300)
    ref: tuple[date, Annotated[float, Field(gt=0)]] | None = None  # the session and close a buy was decided on

    def problem(self) -> str | None:
        if self.side == "buy":
            dollars = self.usd is not None and self.ref is not None
            return None if dollars and self.qty is None and not self.lots and self.pct is None else (
                "A buy has usd and ref only.")
        if self.usd is not None or self.ref is not None or (self.pct is None) == (self.qty is None):
            return "A sell has qty and lots, or pct."
        if (self.qty is None) != (not self.lots):
            return "A sell by shares names its lots."
        return None


class DecisionBody(BaseModel):
    subscriptionId: str = Field(min_length=1, max_length=64)
    rev: str = Field(min_length=1, max_length=64)  # from the work list: the settings and state it was decided from
    state: dict[str, Any]
    targets: dict[str, float] | None = None  # none: only the state moved on
    reason: str | None = Field(default=None, max_length=500)
    actions: list[ActionBody] | None = Field(default=None, max_length=sr.MAX_SYMBOLS)  # a stock rule's; [] or none:
    # only the state moved on
    at: datetime


class DecisionsBody(BaseModel):
    decisions: list[DecisionBody] = Field(max_length=500)


def utc(t: datetime) -> datetime:
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def known(slug: str) -> None:
    """A crypto strategy that sends signals and has a model account."""
    try:
        if by_slug(slug).spec.own:  # your own mix has neither: the engine decides it per subscription (decisions.py)
            raise KeyError(slug)
    except KeyError:
        raise not_found(f"No strategy called {slug!r}.") from None


@router.post("/internal/signals")
def post_signals(body: SignalsBody, db: Db) -> dict[str, int]:
    for s in body.signals:
        known(s.strategy)
        if not tradable(s.coin):
            raise bad_request("unknown_coin", f"{s.coin} can't be traded.")
    accepted, duplicates = signals.take(db, [signals.SignalIn(
        id=s.id, strategy=s.strategy, coin=s.coin, direction=s.direction, target_share=s.targetShare,
        reason=s.reason, price_at_decision=Decimal(str(s.priceAtDecision)), created_at=utc(s.createdAt),
        expires_at=utc(s.expiresAt)) for s in body.signals], get_clock().now())
    return {"accepted": accepted, "duplicates": duplicates}


@router.post("/internal/model-accounts/{slug}")
def post_model_account(slug: str, body: ModelAccountBody, db: Db) -> dict[str, bool]:
    known(slug)
    signals.record_model_account(db, slug, started_at=utc(body.startedAt), start_usd=body.startUsd,
                                 value_usd=body.valueUsd, max_drawdown_pct=body.maxDrawdownPct,
                                 targets={c: t for c, t in body.targets.items() if tradable(c)},
                                 at=utc(body.at))
    if body.version is not None and body.trades is not None:
        drift.record_fills(db, slug, {"version": body.version, "trades": body.trades,
                                      "tradedUsd": body.tradedUsd or 0.0, "feesUsd": body.feesUsd or 0.0,
                                      "slippageUsd": body.slippageUsd or 0.0}, utc(body.at))
    db.commit()
    return {"ok": True}


@router.post("/internal/bands/{slug}")
def post_band(slug: str, body: BandBody, db: Db) -> dict[str, bool]:
    """A strategy version's expected band for the live vs backtest check, made by `python -m osprey_engine.band`."""
    known(slug)
    if body.slug != slug:
        raise bad_request("wrong_strategy", "The band is for another strategy.")
    drift.store_band(db, slug, body.model_dump(), get_clock().now())
    db.commit()
    return {"ok": True}


@router.get("/internal/bands/{slug}/{version}")
def has_band(slug: str, version: str, db: Db) -> dict[str, bool]:
    """Whether this strategy version has its band: the engine's band command skips one that has (--if-missing)."""
    known(slug)
    return {"exists": db.get(StrategyBand, (slug, version)) is not None}


@router.get("/internal/strategies/{slug}/work")
def get_work(slug: str, db: Db) -> dict[str, list[dict[str, Any]]]:
    """Every running subscription of this strategy on its own settings (Your own mix: all of them), with the
    decide() state kept for it. The engine decides for each and posts what changed to /internal/decisions.
    "stock-mix": the stock mixes and rules to decide for this session (stockmix.work), each with asOf, and its book
    (a mix) or kind "rule", the rule and its facts (a stock rule)."""
    if slug == stockmix.ENGINE_SLUG:
        return {"subscriptions": stockmix.work(db, get_clock().now())}
    try:
        by_slug(slug)
    except KeyError:
        raise not_found(f"No strategy called {slug!r}.") from None
    return {"subscriptions": decisions.work(db, slug)}


@router.post("/internal/decisions")
def post_decisions(body: DecisionsBody, db: Db) -> dict[str, int]:
    for d in body.decisions:
        shares = (d.targets or {}).values()
        if any(not 0 <= s <= 1 for s in shares) or sum(shares) > 1 + 1e-9:
            raise bad_request("bad_targets", "Target shares must be from 0 to 1 and add up to at most 1.")
        if d.targets is not None and not d.reason:
            raise bad_request("no_reason", "A decision with targets needs its reason.")
        if d.actions is not None and d.targets is not None:
            raise bad_request("bad_actions", "A decision has targets (a stock mix's) or actions (a stock rule's), not "
                                             "both.")
        for a in d.actions or ():
            if (said := a.problem()) is not None:
                raise bad_request("bad_actions", said)
    now = get_clock().now()
    taken = [decisions.DecisionIn(subscription_id=d.subscriptionId, rev=d.rev, state=d.state, targets=d.targets,
                                  reason=d.reason, at=utc(d.at),
                                  actions=[a.model_dump(mode="json") for a in d.actions] if d.actions is not None
                                  else None) for d in body.decisions]
    stock = stockmix.run_ids(db, [d.subscription_id for d in taken])
    crypto = [d for d in taken if d.subscription_id not in stock]
    applied, dropped = decisions.take(db, [d for d in crypto if not d.actions], now)
    dropped += sum(1 for d in crypto if d.actions)  # actions are a stock rule's only
    if stock:
        more = stockmix.take(db, [d for d in taken if d.subscription_id in stock], now)
        applied, dropped = applied + more[0], dropped + more[1]
    return {"applied": applied, "dropped": dropped}


# --- engine-stocks: daily bars and Test it first ---

SYMBOL = re.compile(r"[A-Z][A-Z0-9.]{0,9}")
DAILY_MAX_SYMBOLS = 40  # a test's 30 holdings, SPY and BIL, with room


@router.get("/internal/stocks/daily")
def get_daily(symbols: str = Query(min_length=1, max_length=500), end: date = Query(),
              sessions: int = Query(ge=1, le=DAILY_MAX_SESSIONS)) -> dict[str, Any]:
    """Each symbol's last `sessions` closed sessions up to `end` (asOf: `end`, or yesterday in New York if that is
    earlier), adjusted for splits and dividends: {asOf, bars: {SYM: [[date, open, high, low, close], ...]},
    missing: [SYM]}."""
    wanted = list(dict.fromkeys(s.strip().upper() for s in symbols.split(",") if s.strip()))
    if not wanted or len(wanted) > DAILY_MAX_SYMBOLS or not all(SYMBOL.fullmatch(s) for s in wanted):
        raise bad_request("bad_symbols", f"Ask for 1 to {DAILY_MAX_SYMBOLS} symbols, separated by commas.")
    now = get_clock().now()
    last = min(end, now.astimezone(NEW_YORK).date() - timedelta(days=1))
    try:
        got = get_stocks().daily(wanted, last, sessions, now)
    except BrokerError as e:
        raise ApiError(503, "broker_unavailable", e.message) from None
    return {"asOf": last.isoformat(),
            "bars": {s: [[b.day.isoformat(), b.open, b.high, b.low, b.close] for b in bars] for s, bars in got.items()},
            "missing": [s for s in wanted if s not in got]}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class StockTestMeasures(_Strict):
    endUsd: float = Field(ge=0)
    yearlyPct: float
    worstDropPct: float = Field(ge=0, le=100)  # the fall from the high, as a positive percent
    worstDropFrom: date  # the high's session
    worstDropTo: date  # the low's session


class StockTestPoint(_Strict):
    at: date
    mix: float = Field(ge=0)
    sp500: float = Field(ge=0)


class StockTestShort(_Strict):
    symbol: str = Field(min_length=1, max_length=12)
    since: date


class StockTestResultBody(_Strict):
    """StockTestResult in packages/shared/src/api.ts. Dates are New York session dates (YYYY-MM-DD)."""

    from_: date = Field(alias="from")
    to: date
    years: float = Field(gt=0, le=50)
    startUsd: float = Field(gt=0)
    mix: StockTestMeasures
    sp500: StockTestMeasures
    points: list[StockTestPoint] = Field(max_length=2000)
    shortHistory: list[StockTestShort] = Field(max_length=40)
    trades: int = Field(ge=0)
    costBps: float = Field(ge=0)


class StockTestAnswer(_Strict):
    result: StockTestResultBody | None = None
    error: str | None = Field(default=None, min_length=1, max_length=500)  # shown to the customer as it is


@router.post("/internal/stocks/tests/claim")
def claim_test(db: Db) -> dict[str, Any]:
    """The next Test it first to run, held for 3 minutes: {test: {id, kind: "mix", settings, end} | {id, kind: "rule",
    rule: {template, symbols, params, allocationUsd}, end} | null}."""
    t = stocktests.claim(db, get_clock().now())
    return {"test": stocktests.claim_json(t) if t is not None else None}


@router.post("/internal/stocks/tests/{test_id}")
def post_test(test_id: str, body: StockTestAnswer, db: Db) -> dict[str, bool]:
    """A claimed test's result, or its error. ok false: the test was never claimed or is already done."""
    if (body.result is None) == (body.error is None):
        raise bad_request("bad_answer", "Send the test's result or its error, not both.")
    result = body.result.model_dump(mode="json", by_alias=True) if body.result is not None else None
    return {"ok": stocktests.finish(db, test_id, get_clock().now(), result=result, error=body.error)}
