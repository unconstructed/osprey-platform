"""Stock mixes: index funds (or, in your own mix, any funds and stocks) in set shares, on daily closes.

Five ready-made Osprey mixes, one per risk level, sized by the lab (unconstructed/osprey research/stock-mixes), and
Your own stock mix. Pure Python, no I/O. Kept apart from the crypto strategies: STOCK_MIXES is never in `ALL`.

Once a session (the API asks after the market opens) decide() looks at the mix's book as it stood at the last close
and the S&P 500 fund's daily closes, and returns new targets or None. It reads the book's real weights, so a skipped,
expired or part-filled rebalance shows up next session as drift; the API never edits the state. plan_legs() turns
targets into orders (sells first, then buys); the API and the history test share it.

Settings (JSON, camelCase): {"holdings": [{"symbol": "SPY", "pct": 35}, ...], "protectPct": 75, "dropGuardPct": 0,
"bandPct": 25, "bandPoints": 0}. Holdings are whole percents of the money; the rest is cash. bandPoints 0 is the
monthly rebalance plus the bandPct drift band; above 0 (Osprey's mixes, the lab's rule) the mix is checked once a
month and trades back only when a holding is more than that many points off its share.
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal

from .base import mix_text, pct_text

Part = Literal["stocks", "bonds", "tbills"]

BENCHMARK = "SPY"  # the S&P 500 fund: the trend signal and the benchmark
TBILL = "BIL"  # where gain protection moves the stocks part
# Bond and T-bill funds (placeholder, from the API's list of funds). Any other symbol counts as stocks.
BONDS = frozenset(("BND", "AGG", "BNDX", "SCHZ", "TLT", "IEF", "SHY", "TIP", "VTIP", "VGIT", "VGSH"))
TBILLS = frozenset(("BIL", "SGOV"))

OWN_SLUG = "own-stocks"  # Your own stock mix (and "Make it mine" copies of an Osprey mix)
MAX_HOLDINGS = 30
PROTECT_CHOICES = (0, 25, 50, 75, 100)  # gain protection: none, a quarter, half, most, all of the stocks part
GUARD_RANGE = (5, 50)  # drop guard, or 0 for off
DEFAULT_GUARD_PCT = 15  # the builder's pick when the customer turns the drop guard on
BAND_RANGE = (5, 50)
POINTS_RANGE = (1, 50)  # bandPoints, or 0 for the monthly rebalance and the drift band
DEFAULT_BAND_PCT = 25
LOSS_LIMIT_RANGE = (5, 95)
OWN_LOSS_LIMIT_PCT = 20  # your own stock mix's default loss limit
TREND_SESSIONS = 200  # the S&P 500's 200-day average
RELEASE_SESSIONS = 20  # the drop guard lets go after this many sessions on, all closing above the average
MIN_LEG_USD = 1.0  # smaller legs are skipped
LISTED_PARTS = 10  # a reason names at most this many parts of the mix ("… and 23 more"), so it stays short

_SYMBOL = re.compile(r"[A-Z][A-Z0-9.]{0,9}")


def part_of(symbol: str) -> Part:
    """Bonds, T-bills, or (anything else) stocks."""
    return "bonds" if symbol in BONDS else "tbills" if symbol in TBILLS else "stocks"


# The lab's S&P 500 stand-in (all US stocks) over the same years: its fall in each listed drop, and its yearly return.
SP500_FALLS = {"2000-02": 49.2, "2008-09": 54.6, "2020": 34.2, "2022": 25.5}
SP500_RETURN_PCT = 11.0
HISTORY_YEARS = ("1990", "2026")


@dataclass(frozen=True, slots=True)
class MixHistory:
    """A mix's past, from the lab's runs on stand-in funds (1990-07 to 2026-10, costs on): falls from a high, in %,
    in each drop of SP500_FALLS; its worst real fall; the bad stretch (the worst fall in 1 of 20 simulated
    histories); its yearly return after costs; and how often it traded."""

    falls: tuple[float, float, float, float]  # 2000-02, 2008-09, 2020, 2022
    worst_fall_pct: float
    bad_stretch_pct: float
    return_pct: float
    trades_per_year: float

    def to_json(self) -> dict[str, Any]:
        return {
            "from": HISTORY_YEARS[0], "to": HISTORY_YEARS[1],
            "falls": [{"name": n, "pct": p, "sp500Pct": sp} for (n, sp), p in zip(SP500_FALLS.items(), self.falls,
                                                                                  strict=True)],
            "worstFallPct": self.worst_fall_pct, "badStretchPct": self.bad_stretch_pct, "returnPct": self.return_pct,
            "sp500ReturnPct": SP500_RETURN_PCT, "tradesPerYear": self.trades_per_year,
        }


@dataclass(frozen=True, slots=True)
class StockMixSpec:
    slug: str
    name: str
    level: str  # risk level id, e.g. 'steady'
    summary: str
    how_it_works: tuple[str, ...]
    risks: tuple[str, ...]
    holdings: tuple[tuple[str, int], ...]  # (symbol, whole percent); cash is the rest
    protect_pct: int  # share of the stocks part that moves to T-bills while gain protection is on
    loss_limit_pct: int  # pauses the mix when it falls this far from its high; nothing is sold
    drop_guard_pct: int = 0
    band_pct: int = DEFAULT_BAND_PCT
    band_points: int = 0
    # 3 (2026-12-16): the lab's shares and rebalance rule. 2 (2026-12-15): gain protection off, placeholder shares.
    # 1: placeholder shares with the trend switch on.
    version: int = 3
    benchmark: str = BENCHMARK
    placeholder: bool = False
    history: MixHistory | None = None

    @property
    def settings(self) -> dict[str, Any]:
        return {"holdings": [{"symbol": s, "pct": p} for s, p in self.holdings], "protectPct": self.protect_pct,
                "dropGuardPct": self.drop_guard_pct, "bandPct": self.band_pct, "bandPoints": self.band_points}

    def to_json(self) -> dict[str, Any]:
        """The API's `StockMix` (camelCase), but each holding's `name`, which comes from the broker."""
        return {
            "slug": self.slug,
            "name": self.name,
            "level": self.level,
            "version": self.version,
            "summary": self.summary,
            "howItWorks": list(self.how_it_works),
            "risks": list(self.risks),
            "benchmark": self.benchmark,
            "holdings": [{"symbol": s, "pct": p, "part": part_of(s)} for s, p in self.holdings],
            "settings": self.settings,
            "lossLimitPct": self.loss_limit_pct,
            "placeholder": self.placeholder,
            "history": self.history.to_json() if self.history else None,
        }


def _how(band_pct: int = DEFAULT_BAND_PCT) -> tuple[str, ...]:
    return (
        "Index funds for US and world stocks, bonds and T-bills.",
        f"Once a month, or when a fund drifts more than {band_pct}% from its share, it trades back to its mix, about "
        "30 minutes after the market opens.",
    )


LAB_POINTS = 5  # the lab's rule: checked once a month, traded back only when a fund is more than 5 points off


def _how_lab(points: int = LAB_POINTS) -> tuple[str, ...]:
    return (
        "Index funds for US and world stocks, bonds and T-bills, in fixed shares.",
        f"Checked once a month: when a fund is more than {points} points off its share, every fund trades back to its "
        "share, about 30 minutes after the market opens. In the past that was under once a year.",
    )


FALLS = "Stock funds can fall a lot, and the stocks part falls with them."
BOND_FALLS = "Bond funds can fall too, mostly when interest rates rise."
BOTH_FELL = "In 2022 stocks and bonds fell together, so bonds didn't soften the fall."
PLAIN = ("Nothing moves to T-bills in a fall: a calmer level, with more bonds and T-bills, is what makes a mix fall "
         "less.")
PAST = "Its past figures come from stand-in funds, not these exact funds, and promise nothing about the future."

# The lab's plain mixes (research/stock-mixes, lab commit 776b5ca; exports/stock-mixes/mixes_intl.yaml and
# RESULTS.md table A), owner 2026-12-16: for each level, the highest yearly return whose bad stretch fits the
# level's loss budget (10/20/30/40/50%, placeholders, kept as the loss limits). US stocks : world stocks is 70 : 30.
STOCK_MIXES: tuple[StockMixSpec, ...] = (
    StockMixSpec(
        slug="stocks-cash-first", name="Cash-first mix", level="cash-first",
        summary="Mostly T-bills and bonds, with a small part in US and world stock funds.",
        how_it_works=_how_lab(),
        risks=("The small stocks part can still fall a lot. Most of the money is in T-bills and bonds, which fall "
               "less.", BOND_FALLS, "With so little in stocks, it also gains little when stocks rise.", PLAIN, PAST),
        holdings=(("SPY", 7), ("VXUS", 3), ("BND", 30), ("BIL", 60)), protect_pct=0, loss_limit_pct=10,
        band_points=LAB_POINTS,
        history=MixHistory(falls=(2.3, 4.5, 4.0, 8.2), worst_fall_pct=8.5, bad_stretch_pct=8.9, return_pct=4.3,
                           trades_per_year=0.2),
    ),
    StockMixSpec(
        slug="stocks-steady", name="Steady mix", level="steady",
        summary="A calm mix: under a third in stock funds, the rest in bonds and T-bills.",
        how_it_works=_how_lab(),
        risks=(FALLS, BOND_FALLS, BOTH_FELL, PLAIN, PAST),
        holdings=(("SPY", 21), ("VXUS", 9), ("BND", 40), ("BIL", 30)), protect_pct=0, loss_limit_pct=20,
        band_points=LAB_POINTS,
        history=MixHistory(falls=(6.0, 14.3, 8.6, 15.3), worst_fall_pct=15.7, bad_stretch_pct=19.5, return_pct=6.2,
                           trades_per_year=0.4),
    ),
    StockMixSpec(
        slug="stocks-balanced", name="Balanced mix", level="balanced",
        summary="Four parts in US and world stock funds to six in bonds.",
        how_it_works=_how_lab(),
        risks=(FALLS, "With most of it in bonds, it falls hard when bonds and stocks fall together.", BOTH_FELL, PLAIN,
               PAST),
        holdings=(("SPY", 28), ("VXUS", 12), ("BND", 60)), protect_pct=0, loss_limit_pct=30,
        band_points=LAB_POINTS,
        history=MixHistory(falls=(9.2, 18.4, 10.2, 21.3), worst_fall_pct=21.9, bad_stretch_pct=26.9, return_pct=7.4,
                           trades_per_year=0.7),
    ),
    StockMixSpec(
        slug="stocks-bold", name="Bold mix", level="bold",
        summary="Six parts in US and world stock funds to four in bonds.",
        how_it_works=_how_lab(),
        risks=(FALLS, "With most of it in stocks, a big fall hits most of the mix.", BOTH_FELL, PLAIN, PAST),
        holdings=(("SPY", 42), ("VXUS", 18), ("BND", 40)), protect_pct=0, loss_limit_pct=40,
        band_points=LAB_POINTS,
        history=MixHistory(falls=(22.1, 31.6, 17.2, 22.5), worst_fall_pct=31.6, bad_stretch_pct=37.9, return_pct=8.3,
                           trades_per_year=0.7),
    ),
    StockMixSpec(
        slug="stocks-explorer", name="Explorer mix", level="explorer",
        summary="Seven parts in US and world stock funds to three in bonds, for the most growth.",
        how_it_works=_how_lab(),
        risks=(FALLS, "With 70% in stocks, a big fall hits most of the mix.", BOTH_FELL, PLAIN, PAST),
        holdings=(("SPY", 49), ("VXUS", 21), ("BND", 30)), protect_pct=0, loss_limit_pct=50,
        band_points=LAB_POINTS,
        history=MixHistory(falls=(29.8, 38.4, 21.3, 23.5), worst_fall_pct=38.4, bad_stretch_pct=44.8, return_pct=8.8,
                           trades_per_year=0.6),
    ),
)

_BY_SLUG = {m.slug: m for m in STOCK_MIXES}


def stock_mix_by_slug(slug: str) -> StockMixSpec:
    """The Osprey stock mix with this slug. Raises KeyError for an unknown slug (own-stocks included)."""
    return _BY_SLUG[slug]


def _whole(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and value == int(value):
        return int(value)
    return None


SETTING_KEYS = ("holdings", "protectPct", "dropGuardPct", "bandPct", "bandPoints")


def validate_stock_settings(settings: Mapping[str, Any] | None,
                            can_trade: Callable[[str], bool] | None = None) -> dict[str, Any]:
    """Every setting, checked and with defaults filled in (no gain protection, no drop guard, a 25% band, no points
    band: the monthly rebalance). Symbols
    are upper-cased. `can_trade`, when given, says whether the broker offers a symbol. Raises ValueError with a
    message for the customer."""
    settings = settings or {}
    for key in settings:
        if key not in SETTING_KEYS:
            raise ValueError(f'A stock mix has no setting called "{key}".')
    holdings = settings.get("holdings")
    if not isinstance(holdings, list | tuple) or not holdings:
        raise ValueError("Pick at least one holding.")
    if len(holdings) > MAX_HOLDINGS:
        raise ValueError(f"A mix can hold at most {MAX_HOLDINGS} holdings.")
    out: list[dict[str, Any]] = []
    for h in holdings:
        pct = _whole(h.get("pct")) if isinstance(h, Mapping) else None
        if pct is None or not 1 <= pct <= 100:
            raise ValueError("Each holding is a whole percent from 1 to 100.")
        raw = h.get("symbol")
        symbol = raw.strip().upper() if isinstance(raw, str) else ""
        if not symbol:
            raise ValueError("Pick a fund or stock for each holding.")
        if not _SYMBOL.fullmatch(symbol) or (can_trade is not None and not can_trade(symbol)):
            raise ValueError(f"{symbol} can't be traded here.")
        if any(o["symbol"] == symbol for o in out):
            raise ValueError(f"{symbol} is in the mix twice.")
        out.append({"symbol": symbol, "pct": pct})
    total = sum(h["pct"] for h in out)
    if total > 100:
        raise ValueError(f"Your holdings add up to {total}%. Make them 100% or less; the rest stays in cash.")
    protect = _whole(settings.get("protectPct", 0))
    if protect not in PROTECT_CHOICES:
        raise ValueError("Gain protection moves none, a quarter, half, most or all of the stocks part.")
    guard = _whole(settings.get("dropGuardPct", 0))
    if guard is None or not (guard == 0 or GUARD_RANGE[0] <= guard <= GUARD_RANGE[1]):
        raise ValueError(f"The drop guard is off or a whole percent from {GUARD_RANGE[0]} to {GUARD_RANGE[1]}.")
    band = _whole(settings.get("bandPct", DEFAULT_BAND_PCT))
    if band is None or not BAND_RANGE[0] <= band <= BAND_RANGE[1]:
        raise ValueError(f"The drift band is a whole percent from {BAND_RANGE[0]} to {BAND_RANGE[1]}.")
    points = _whole(settings.get("bandPoints", 0))
    if points is None or not (points == 0 or POINTS_RANGE[0] <= points <= POINTS_RANGE[1]):
        raise ValueError(f"The points band is off or a whole number from {POINTS_RANGE[0]} to {POINTS_RANGE[1]}.")
    if guard and not protect:
        raise ValueError("Pick how much gain protection moves first.")
    return {"holdings": out, "protectPct": protect, "dropGuardPct": guard, "bandPct": band, "bandPoints": points}


def validate_loss_limit(value: Any) -> int:
    """A mix's loss limit, a whole percent. Raises ValueError with a message for the customer."""
    pct = _whole(value)
    if pct is None or not LOSS_LIMIT_RANGE[0] <= pct <= LOSS_LIMIT_RANGE[1]:
        raise ValueError(f"The loss limit is a whole percent from {LOSS_LIMIT_RANGE[0]} to {LOSS_LIMIT_RANGE[1]}.")
    return pct


def sma(closes: Sequence[float], n: int) -> float | None:
    """The simple average of the last `n` closes; None with fewer."""
    if n <= 0 or len(closes) < n:
        return None
    return sum(closes[-n:]) / n


def targets_for(settings: Mapping[str, Any], protect: bool = False) -> dict[str, float]:
    """Each holding's share (0 to 1), in the holdings' order. With protection on, protectPct% of the stocks part
    moves to T-bills (BIL, added last if the mix doesn't hold it). A mix with gain protection always lists BIL, at 0
    when it isn't held, so the protected part is sold when protection ends. Exact to the millionth."""
    s = validate_stock_settings(settings)
    pct = s["protectPct"] if protect else 0
    micro = {h["symbol"]: h["pct"] * 10_000 for h in s["holdings"]}
    moved = 0
    for sym in micro:
        if part_of(sym) == "stocks":
            cut = micro[sym] * pct // 100
            micro[sym] -= cut
            moved += cut
    if s["protectPct"]:
        micro[TBILL] = micro.get(TBILL, 0) + moved
    return {sym: u / 1_000_000 for sym, u in micro.items()}


def _same(a: Mapping[str, float], b: Mapping[str, float]) -> bool:
    return all(abs(a.get(k, 0.0) - b.get(k, 0.0)) < 1e-9 for k in {*a, *b})


def _above_for(closes: Sequence[float], sessions: int) -> bool:
    """SPY closed above its 200-session average on each of the last `sessions` sessions."""
    for i in range(sessions):
        upto = closes[:len(closes) - i]
        avg = sma(upto, TREND_SESSIONS)
        if avg is None or upto[-1] <= avg:
            return False
    return True


def _drift(targets: Mapping[str, float], held: Mapping[str, float], value: float,
           band_pct: int) -> tuple[str, float, float] | None:
    """The holding furthest past its band, as (symbol, now, target). A holding with a target of 0 is past it when
    it's worth at least a dollar."""
    band = band_pct / 100
    worst: tuple[float, str] | None = None
    for sym in {*targets, *held} - {"cash"}:
        t, w = targets.get(sym, 0.0), held.get(sym, 0.0)
        if t > 0 and abs(w - t) > band * t:
            score = abs(w - t) / t
        elif t <= 0 and w * value >= MIN_LEG_USD:
            score = math.inf
        else:
            continue
        if worst is None or (score, sym) > worst:
            worst = (score, sym)
    if worst is None:
        return None
    sym = worst[1]
    return sym, held.get(sym, 0.0), targets.get(sym, 0.0)


def _off_by_points(targets: Mapping[str, float], held: Mapping[str, float],
                   points: int) -> tuple[str, float, float] | None:
    """The holding furthest off its share, as (symbol, now, target), when it is more than `points` points off."""
    worst: tuple[float, str] | None = None
    for sym in {*targets, *held} - {"cash"}:
        off = abs(held.get(sym, 0.0) - targets.get(sym, 0.0))
        if off > points / 100 and (worst is None or (off, sym) > worst):
            worst = (off, sym)
    if worst is None:
        return None
    sym = worst[1]
    return sym, held.get(sym, 0.0), targets.get(sym, 0.0)


@dataclass(frozen=True, slots=True)
class StockDecision:
    """New targets (symbol -> share, 0 to 1; cash is the rest) with one plain-English line, or both None: no trade
    this session. `state` is always the new state to keep (JSON)."""

    targets: dict[str, float] | None
    reason: str | None
    state: dict[str, Any]


def decide(spy_closes: Sequence[float], settings: Mapping[str, Any], state: Mapping[str, Any],
           held: Mapping[str, float], value: float, as_of: date) -> StockDecision:
    """One session's decision, from the book at the last close.

    `spy_closes`: SPY's daily closes up to and including `as_of`, oldest first (about 240 is plenty). `held`: the
    book's weights at that close (symbol -> share of `value`; a "cash" key is ignored). `value`: the book's worth in
    USD. `state`: what the last decision returned ({} at the start); it is not changed.

    Trades when: the mix starts (or its book still holds nothing); gain protection turns on or off (SPY's close
    against its 200-session average, or the drop guard); and then, with bandPoints 0, a new month starts or a holding
    drifts more than bandPct% of its share from it; with bandPoints above 0, only at the first decision of a month,
    when a holding is more than bandPoints points off its share (the lab's month-end check, a session later).
    """
    s = validate_stock_settings(settings)
    protect_pct, guard_pct = s["protectPct"], s["dropGuardPct"]
    avg = sma(spy_closes, TREND_SESSIONS)
    trend_down = protect_pct > 0 and avg is not None and spy_closes[-1] < avg
    month = as_of.strftime("%Y-%m")
    new: dict[str, Any] = {"month": month}

    guard = engaged = released = False
    peak = 0.0
    if guard_pct > 0:
        guard, days = bool(state.get("guard")), int(state.get("guardDays", 0))
        peak = max(float(state.get("peak", 0.0)), value)
        if guard:
            days += 1
            if days >= RELEASE_SESSIONS and _above_for(spy_closes, RELEASE_SESSIONS):
                guard, released, days, peak = False, True, 0, value
        elif peak > 0 and value <= peak * (1 - guard_pct / 100):
            guard, engaged, days = True, True, 0
        new.update(peak=peak, guard=guard, guardDays=days)

    on = trend_down or guard
    targets = targets_for(s, on)
    new.update(targets=targets, protect=on)
    mix = _short_mix_text(targets)
    before = state.get("targets")

    # A book that holds nothing yet (its starting rebalance was skipped or expired) starts, rather than drifts.
    if not state or before is None or not any(w > 0 for sym, w in held.items() if sym != "cash"):
        reason = f"Starting position: {mix}."
    elif not _same(before, targets):
        was_on = bool(state.get("protect"))
        if on and not was_on and engaged:
            reason = (f"Your mix fell {pct_text(1 - value / peak)} from its high, so {protect_pct}% of its stocks part "
                      f"moves to T-bills: {mix}.")
        elif on and not was_on:
            reason = (f"The S&P 500 closed below its 200-day average, so {protect_pct}% of the stocks part moves to "
                      f"T-bills: {mix}.")
        elif was_on and not on and released:
            reason = (f"The S&P 500 closed above its 200-day average for {RELEASE_SESSIONS} sessions, so the drop "
                      f"guard lets go: back to {mix}.")
        elif was_on and not on:
            reason = f"The S&P 500 closed above its 200-day average, so the stocks part moves back: {mix}."
        else:
            reason = f"The mix moves to {mix}."
    elif state.get("added"):  # money was put in since the last decision (the API's stockmix._reallocate)
        reason = f"You added money: back to {mix}."
    elif s["bandPoints"] > 0:
        out = _off_by_points(targets, held, s["bandPoints"]) if state.get("month") != month else None
        if out is None:
            return StockDecision(None, None, new)
        sym, now, target = out
        reason = (f"Monthly check: {sym} is at {pct_text(now)} against its {pct_text(target)}, more than "
                  f"{s['bandPoints']} points off, so the mix trades back to {mix}.")
    elif state.get("month") != month:
        reason = f"Monthly rebalance: back to {mix}."
    else:
        out = _drift(targets, held, value, s["bandPct"])
        if out is None:
            return StockDecision(None, None, new)
        sym, now, target = out
        reason = f"{sym} drifted to {pct_text(now)} against its {pct_text(target)}, so the mix rebalances."
    return StockDecision(targets, reason, new)


def _short_mix_text(targets: Mapping[str, float]) -> str:
    """mix_text, naming at most LISTED_PARTS parts: "3% AAA, 3% BBB, … 3% HHH and 23 more"."""
    parts = mix_text(targets).split(", ")
    if len(parts) <= LISTED_PARTS:
        return ", ".join(parts)
    shown = LISTED_PARTS - 2
    return f"{', '.join(parts[:shown])} and {len(parts) - shown} more"


@dataclass(frozen=True, slots=True)
class Leg:
    """One order. A sell is by `qty` (shares); a buy by `usd` (notional) with `qty` None. A sell's `usd` is about
    what it brings in at the price used."""

    symbol: str
    side: Literal["buy", "sell"]
    usd: float
    qty: float | None


def plan_legs(targets: Mapping[str, float], shares: Mapping[str, float], prices: Mapping[str, float], cash: float,
              value: float | None = None) -> list[Leg]:
    """The orders that take a book to `targets`: sells first (a target of 0, or a symbol not in `targets`, sells
    every share), then buys, scaled down to the cash there will be after the sells. Legs under $1 are skipped.

    `shares`: the book's shares; `prices`: a price for every symbol held or with a target above 0; `cash`: the book's
    cash; `value`: what the targets are shares of (default: cash plus the shares at `prices`)."""
    if value is None:
        value = cash + sum(q * prices[sym] for sym, q in shares.items() if q > 0)
    sells: list[Leg] = []
    buys: list[tuple[str, float]] = []
    for sym in [*targets, *(s for s in shares if s not in targets)]:
        qty, target = max(shares.get(sym, 0.0), 0.0), targets.get(sym, 0.0)
        if qty <= 0 and target <= 0:
            continue
        price = prices[sym]
        now, want = qty * price, target * value
        if target <= 0 and qty > 0:
            sell = qty
        elif now - want >= MIN_LEG_USD:
            sell = math.floor((now - want) / price * 1e9 + 1e-6) / 1e9  # whole billionths, never more than held
        else:
            if want - now >= MIN_LEG_USD:
                buys.append((sym, want - now))
            continue
        if sell * price >= MIN_LEG_USD:
            sells.append(Leg(sym, "sell", round(sell * price, 2), sell))
    room = max(cash, 0.0) + sum((leg.qty or 0.0) * prices[leg.symbol] for leg in sells)  # not the rounded usd
    total = sum(usd for _, usd in buys)
    scale = min(1.0, room / total) if total > 0 else 1.0
    out = sells
    for sym, usd in buys:
        cents = math.floor(usd * scale * 100 + 1e-6) / 100
        if cents >= MIN_LEG_USD:
            out.append(Leg(sym, "buy", cents, None))
    return out
