"""What a trade is (TradeIntent) and what became of it (SubmitResult). Spec section 6."""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from ..models import Approval, Fill

Source = Literal["manual", "strategy", "rule", "recurring", "hold_mix", "dev"]
Mode = Literal["now", "auto", "approve"]
Side = Literal["buy", "sell"]
Status = Literal["filled", "pending", "blocked", "dropped"]


@dataclass(frozen=True)
class TradeIntent:
    account_id: str
    pool: str  # "free" or a subscription id
    coin: str
    side: Side
    usd_cents: int
    source: Source
    why: str  # one plain-English line, shown with the trade
    mode: Mode = "now"  # now (manual) | auto | approve
    source_id: str | None = None  # subscription, rule, recurring buy id, or "hold_mix"
    source_name: str = ""  # shown on approvals, e.g. "Dip buy BTC (placeholder)"
    signal_id: str | None = None
    decision_key: str | None = None  # with source and source_id: one trade per decision
    price_at_decision: Decimal | None = None
    expires_at: datetime | None = None  # approvals; default 30 minutes
    sell_all: bool = False  # a sell of all the pool holds of the coin: usd_cents is set at the price when it fills
    quiet_code: str | None = None  # a retry: stopped again for this same reason, it writes no Activity or inbox

    @property
    def subscription_id(self) -> str | None:
        return None if self.pool == "free" else self.pool

    @property
    def rule_id(self) -> str | None:
        return self.source_id if self.source == "rule" else None

    def idempotency_key(self) -> str | None:
        if self.signal_id:
            return f"signal:{self.signal_id}:{self.pool}"
        if self.decision_key:
            return f"decision:{self.source}:{self.source_id}:{self.decision_key}"
        return None


@dataclass
class SubmitResult:
    status: Status
    fill: Fill | None = None
    approval: Approval | None = None
    reason: str | None = None  # plain English, for blocked and dropped
    code: str | None = None  # snake_case, for blocked and dropped
    duplicate: bool = False  # a repeat of an earlier intent: nothing new happened

    def to_json(self) -> dict[str, Any]:
        return {"status": self.status, "fill": self.fill.to_json() if self.fill else None,
                "approval": self.approval.to_json() if self.approval else None, "reason": self.reason,
                "duplicate": self.duplicate}
