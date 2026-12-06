"""Types and helpers shared by the placeholder strategies. Pure Python, no I/O."""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True, slots=True)
class Bar:
    """One 5-minute bar. `t` is the bar's start in unix seconds."""

    t: int
    open: float
    high: float
    low: float
    close: float


@dataclass(frozen=True, slots=True)
class Decision:
    """New targets: coin -> share of the sleeve (0 to 1), cash is the rest. `reason`: one plain-English line."""

    targets: dict[str, float]
    reason: str


@dataclass(frozen=True, slots=True)
class Setting:
    key: str
    label: str
    help: str
    unit: str  # '%', 'hours', 'coins' or ''
    options: tuple[int, ...]  # suggested values, shown as quick picks; the customer may type any whole number
    default: int  # our recommendation
    min: int  # the typed value's range
    max: int
    off: bool = False  # 0 is also accepted and turns the setting off (the dip buyer's stop-loss)


@dataclass(frozen=True, slots=True)
class StrategySpec:
    slug: str
    name: str
    level: str  # risk level id, e.g. 'steady'
    summary: str
    how_it_works: tuple[str, ...]
    risks: tuple[str, ...]
    coins: tuple[str, ...]  # coins it may hold; cash (USDC) is the rest
    settings: tuple[Setting, ...]
    history_hours: int  # how much 5-minute history decide() needs
    placeholder: bool = True
    own: bool = False  # the customer's own mix: no track record, its level comes from the settings

    def to_json(self) -> dict[str, Any]:
        """The static part of the API's `Strategy` (camelCase)."""
        return {
            "slug": self.slug,
            "name": self.name,
            "level": self.level,
            "summary": self.summary,
            "howItWorks": list(self.how_it_works),
            "risks": list(self.risks),
            "coins": list(self.coins),
            "placeholder": self.placeholder,
            "own": self.own,
            "settings": [
                {"key": s.key, "label": s.label, "help": s.help, "unit": s.unit, "options": list(s.options),
                 "default": s.default, "min": s.min, "max": s.max, "off": s.off}
                for s in self.settings
            ],
        }


DecideFn = Callable[[Mapping[str, Sequence[Bar]], Mapping[str, Any], dict[str, Any], datetime], Decision | None]


@dataclass(frozen=True, slots=True)
class Level:
    min_cash_pct: int
    max_coin_pct: int


# The levels' limits from docs/alpha-spec.md section 4, kept here as constants so this package stays free of I/O.
# Keep in step with packages/shared/risk-levels.json. Owner-approved: Steady 20/60. Placeholders: Cash-first 70/20,
# Balanced 10/70, Bold and Explorer 0/70 (owner, 2026-12-04: no level is stricter on one coin than a lower one).
LEVELS: dict[str, Level] = {
    "cash-first": Level(min_cash_pct=70, max_coin_pct=20),
    "steady": Level(min_cash_pct=20, max_coin_pct=60),
    "balanced": Level(min_cash_pct=10, max_coin_pct=70),
    "bold": Level(min_cash_pct=0, max_coin_pct=70),
    "explorer": Level(min_cash_pct=0, max_coin_pct=70),
}


def apply_guardrails(targets: Mapping[str, float], level: str) -> dict[str, float]:
    """Cap each coin at the level's maxCoinPct and keep at least its minCashPct in cash. Shares have 4 decimals."""
    lv = LEVELS[level]
    cap = lv.max_coin_pct / 100
    room = 1 - lv.min_cash_pct / 100
    out = {c: min(max(s, 0.0), cap) for c, s in targets.items()}
    total = sum(out.values())
    if total > room:
        out = {c: s * room / total for c, s in out.items()}
    # Round down (the epsilon only absorbs float noise), so the limits hold after rounding.
    return {c: math.floor(s * 10_000 + 1e-6) / 10_000 for c, s in out.items()}


def _option_text(value: int, unit: str) -> str:
    return f"{value}%" if unit == "%" else f"{value} {unit}".strip()


def validate_settings(spec: StrategySpec, settings: Mapping[str, Any] | None) -> dict[str, int]:
    """Return every setting, with defaults filled in. A value is any whole number in the setting's range (the
    options are only suggestions). Raises ValueError with a message for the customer."""
    by_key = {s.key: s for s in spec.settings}
    out = {s.key: s.default for s in spec.settings}
    for key, value in (settings or {}).items():
        s = by_key.get(key)
        if s is None:
            raise ValueError(f'{spec.name} has no setting called "{key}".')
        whole = isinstance(value, int) or (isinstance(value, float) and math.isfinite(value) and value == int(value))
        if isinstance(value, bool) or not whole or not (s.min <= value <= s.max or (s.off and value == 0)):
            raise ValueError(f"{s.label} must be a whole number from {_option_text(s.min, s.unit)} to "
                             f"{_option_text(s.max, s.unit)}{', or 0 for off' if s.off else ''}.")
        out[key] = int(value)
    return out


def pct_text(share: float) -> str:
    """0.24 -> '24%', 0.0333 -> '3.3%'."""
    return f"{round(share * 100, 1):g}%"


def mix_text(targets: Mapping[str, float]) -> str:
    """'24% BTC, 16% ETH, 60% cash'."""
    parts = [f"{pct_text(s)} {c}" for c, s in targets.items() if s > 0]
    cash = 1 - sum(targets.values())
    if cash > 0.00005:
        parts.append(f"{pct_text(cash)} cash")
    return ", ".join(parts)
