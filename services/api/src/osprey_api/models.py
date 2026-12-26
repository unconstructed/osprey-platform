"""Every table of the alpha. Money is integers: USD in cents (`*_cents`), coins in 1e-12 units (`*_e12`).

Other agents may append tables, never columns or indexes on existing tables: no migrations (db.py). The ledger is
append-only (see ledger.py).
"""

from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, BigInteger, ForeignKey, Index, String, Text, UniqueConstraint, select, text
from sqlalchemy.orm import Mapped, Session, mapped_column

from .db import Base, DecimalStr, Qty, UtcDateTime, new_id
from .money import qty, usd


def iso(t: datetime | None) -> str | None:
    return None if t is None else t.isoformat().replace("+00:00", "Z")


Cents = BigInteger
Id = String(36)


class User(Base):
    """A Privy user (privy:<did>) or a device (device:<uuid>), with their settings."""

    __tablename__ = "users"
    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    kind: Mapped[str] = mapped_column(String(10))  # privy | device
    email: Mapped[str | None] = mapped_column(String(320))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    # Unused since 2026-12-05; the stock level from the quiz lives in stock_profiles. Kept: tables are never migrated.
    risk_level: Mapped[str] = mapped_column(String(20), default="steady")
    max_per_trade_cents: Mapped[int | None] = mapped_column(Cents, default=None)  # None: no limit (the default)
    max_per_day_cents: Mapped[int | None] = mapped_column(Cents, default=None)
    slippage_pct: Mapped[float] = mapped_column(default=2.0)
    daily_loss_limit_pct: Mapped[float | None] = mapped_column(default=None)
    weekly_loss_limit_pct: Mapped[float | None] = mapped_column(default=None)
    paused: Mapped[bool] = mapped_column(default=False)
    pause_reason: Mapped[str | None] = mapped_column(String(30))  # user | daily_, weekly_ or monthly_loss_limit
    paused_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class Account(Base):
    """One open account per user; Reset closes it and opens a new one."""

    __tablename__ = "accounts"
    __table_args__ = (
        Index("uq_open_account", "user_key", unique=True,
              sqlite_where=text("status = 'open'"), postgresql_where=text("status = 'open'")),
    )
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(ForeignKey("users.key"), index=True)
    status: Mapped[str] = mapped_column(String(10), default="open")  # open | closed
    opened_at: Mapped[datetime] = mapped_column(UtcDateTime)
    closed_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    start_cents: Mapped[int] = mapped_column(Cents)


class Pool(Base):
    """The free pool (key "free") or a strategy sleeve (key = subscription id)."""

    __tablename__ = "pools"
    __table_args__ = (UniqueConstraint("account_id", "key"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"), index=True)
    key: Mapped[str] = mapped_column(String(36))
    kind: Mapped[str] = mapped_column(String(10))  # free | sleeve
    cash_cents: Mapped[int] = mapped_column(Cents, default=0)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    closed_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class Holding(Base):
    __tablename__ = "holdings"
    pool_id: Mapped[str] = mapped_column(ForeignKey("pools.id"), primary_key=True)
    coin: Mapped[str] = mapped_column(String(10), primary_key=True)
    qty_e12: Mapped[int] = mapped_column(Qty, default=0)


class Fill(Base):
    __tablename__ = "fills"
    __table_args__ = (Index("ix_fills_user_at", "user_key", "at"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"), index=True)
    pool_id: Mapped[str] = mapped_column(ForeignKey("pools.id"))
    pool_key: Mapped[str] = mapped_column(String(36))
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    coin: Mapped[str] = mapped_column(String(10))
    side: Mapped[str] = mapped_column(String(4))
    qty_e12: Mapped[int] = mapped_column(Qty)
    price: Mapped[Decimal] = mapped_column(DecimalStr)
    usd_cents: Mapped[int] = mapped_column(Cents)  # gross, before the fee
    fee_cents: Mapped[int] = mapped_column(Cents)
    source: Mapped[str] = mapped_column(String(12))
    source_id: Mapped[str | None] = mapped_column(String(64))
    mode: Mapped[str] = mapped_column(String(8))  # now | auto | approve
    signal_id: Mapped[str | None] = mapped_column(String(64))
    subscription_id: Mapped[str | None] = mapped_column(String(36))
    rule_id: Mapped[str | None] = mapped_column(String(36))
    approval_id: Mapped[str | None] = mapped_column(String(36))
    why: Mapped[str] = mapped_column(Text)

    def to_json(self) -> dict[str, Any]:
        return {"id": self.id, "at": iso(self.at), "coin": self.coin, "side": self.side, "qty": qty(self.qty_e12),
                "price": float(self.price), "usd": usd(self.usd_cents), "fee": usd(self.fee_cents),
                "source": self.source, "why": self.why, "subscriptionId": self.subscription_id,
                "ruleId": self.rule_id}


class StockOrder(Base):
    """A stock order sent to a broker (docs/stocks-plan.md). The broker's record wins: status and fill are copied from
    it (stocks.sync_orders). `id` is the broker's client order id, so a retry never trades twice. `owner` is whose
    broker account: "osprey" (the shared Demo paper account), "own" (the customer's connected paper account) or "real"
    (the user's real-money account, realmoney.py: the owner's by the server's key, an invited customer's own live
    account by its connection)."""

    __tablename__ = "stock_orders"
    __table_args__ = (Index("ix_stock_orders_user_at", "user_key", "at"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    owner: Mapped[str] = mapped_column(String(10))  # osprey | own | real
    broker: Mapped[str] = mapped_column(String(20))  # alpaca, or a connected broker's name (Coinbase)
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    symbol: Mapped[str] = mapped_column(String(12))
    side: Mapped[str] = mapped_column(String(4))
    usd_cents: Mapped[int] = mapped_column(Cents)  # asked for (a sell of everything: its value when sent)
    qty: Mapped[Decimal | None] = mapped_column(DecimalStr)  # a sell of everything: the shares sent
    status: Mapped[str] = mapped_column(String(20))  # the broker's, or sending | unknown | failed (never reached it)
    market_open: Mapped[bool] = mapped_column(default=True)  # when sent; else it waited for the open
    filled_qty: Mapped[Decimal | None] = mapped_column(DecimalStr)
    filled_price: Mapped[Decimal | None] = mapped_column(DecimalStr)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)

    def to_json(self) -> dict[str, Any]:
        return {"id": self.id, "at": iso(self.at), "symbol": self.symbol, "side": self.side,
                "usd": usd(self.usd_cents), "status": self.status, "waitedForOpen": not self.market_open,
                "owner": self.owner,
                "filledQty": float(self.filled_qty) if self.filled_qty is not None else None,
                "filledPrice": float(self.filled_price) if self.filled_price is not None else None}


class BrokerConnection(Base):
    """A customer's own broker account, connected with the broker's sign-in. The token is encrypted (connections.py)
    and never leaves the server. Disconnecting deletes the row."""

    __tablename__ = "broker_connections"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    broker: Mapped[str] = mapped_column(String(20))  # alpaca
    token_enc: Mapped[str] = mapped_column(Text)
    connected_at: Mapped[datetime] = mapped_column(UtcDateTime)


class BrokerSignIn(Base):
    """One sign-in in progress: Alpaca sends `state` back with the customer, which says whose it is."""

    __tablename__ = "broker_sign_ins"
    state: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_key: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)


class LiveBrokerConnection(Base):
    """An invited customer's own LIVE (real-money) Alpaca account, connected with Alpaca's sign-in set to live
    (connections.py; owner, 2026-12-20). Beside the paper connection, never instead of it. The token is encrypted and
    never leaves the server. Disconnecting deletes the row and turns real money off."""

    __tablename__ = "live_broker_connections"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    token_enc: Mapped[str] = mapped_column(Text)
    connected_at: Mapped[datetime] = mapped_column(UtcDateTime)


class SnapTradeUser(Base):
    """A person's SnapTrade user (brokerlinks.py), under a random name: its secret, encrypted, opens their connected
    brokers and never leaves the server."""

    __tablename__ = "snaptrade_users"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    snap_id: Mapped[str] = mapped_column(String(64))
    secret_enc: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)


class LinkedBroker(Base):
    """A broker a person connected through SnapTrade. `id` is SnapTrade's connection. Disconnecting
    sets `removed`; the row goes once SnapTrade, which takes a moment, has dropped it too."""

    __tablename__ = "linked_brokers"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_key: Mapped[str] = mapped_column(String(200), index=True)
    broker: Mapped[str] = mapped_column(String(80))
    connected_at: Mapped[datetime] = mapped_column(UtcDateTime)
    removed: Mapped[bool] = mapped_column(default=False)


class StockHome(Base):
    """The connected broker account a person's real-money stock orders go to (brokerlinks.py). Without a row: Alpaca."""

    __tablename__ = "stock_homes"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    link_id: Mapped[str] = mapped_column(String(64))
    account_id: Mapped[str] = mapped_column(String(64))  # SnapTrade's
    chosen_at: Mapped[datetime] = mapped_column(UtcDateTime)


class SnapTradeOrder(Base):
    """An order sent through SnapTrade (stocks; crypto at Coinbase): the broker's id for ours (snapbroker.py), empty
    until it is known."""

    __tablename__ = "snaptrade_orders"
    order_id: Mapped[str] = mapped_column(Id, primary_key=True)  # stock_orders.id, or a crypto order's own
    account_id: Mapped[str] = mapped_column(String(64), index=True)
    brokerage_order_id: Mapped[str | None] = mapped_column(String(100))
    symbol: Mapped[str] = mapped_column(String(12))
    side: Mapped[str] = mapped_column(String(4))
    notional: Mapped[Decimal | None] = mapped_column(DecimalStr)
    qty: Mapped[Decimal | None] = mapped_column(DecimalStr)
    sent_at: Mapped[datetime] = mapped_column(UtcDateTime)


class TradeIntentRecord(Base):
    """Idempotency: one row per (signal_id, pool) or (source, source_id, decision key). A repeat is a no-op."""

    __tablename__ = "trade_intents"
    key: Mapped[str] = mapped_column(String(300), primary_key=True)
    account_id: Mapped[str] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    status: Mapped[str] = mapped_column(String(10))  # filled | pending | blocked | dropped
    code: Mapped[str | None] = mapped_column(String(40))
    reason: Mapped[str | None] = mapped_column(Text)
    fill_id: Mapped[str | None] = mapped_column(String(36))
    approval_id: Mapped[str | None] = mapped_column(String(36))


class LedgerEntry(Base):
    """Activity. Append-only: no update or delete code path (guarded in ledger.py)."""

    __tablename__ = "ledger"
    __table_args__ = (Index("ix_ledger_user_seq", "user_key", "seq"),)
    seq: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    id: Mapped[str] = mapped_column(Id, unique=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    account_id: Mapped[str | None] = mapped_column(String(36))
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    kind: Mapped[str] = mapped_column(String(30))
    title: Mapped[str] = mapped_column(Text)
    detail: Mapped[str] = mapped_column(Text, default="")
    why: Mapped[str | None] = mapped_column(Text)
    fill_id: Mapped[str | None] = mapped_column(String(36))
    amount_cents: Mapped[int | None] = mapped_column(Cents)
    ref_id: Mapped[str | None] = mapped_column(String(64))  # approval, subscription, rule, transfer, ...

    def to_json(self, fill: Fill | None) -> dict[str, Any]:
        return {"id": self.id, "at": iso(self.at), "kind": self.kind, "title": self.title, "detail": self.detail,
                "why": self.why, "fill": fill.to_json() if fill else None, "amountUsd": usd(self.amount_cents)}


class InboxMessage(Base):
    __tablename__ = "inbox"
    __table_args__ = (Index("ix_inbox_user_seq", "user_key", "seq"),)
    seq: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    id: Mapped[str] = mapped_column(Id, unique=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    kind: Mapped[str] = mapped_column(String(30))
    title: Mapped[str] = mapped_column(Text)
    body: Mapped[str] = mapped_column(Text, default="")
    read: Mapped[bool] = mapped_column(default=False)
    dedupe_key: Mapped[str | None] = mapped_column(String(200), unique=True)  # e.g. one expiry reminder

    def to_json(self) -> dict[str, Any]:
        return {"id": self.id, "at": iso(self.at), "kind": self.kind, "title": self.title, "body": self.body,
                "read": self.read}


class Approval(Base):
    """A trade waiting for the user's OK (Approve mode)."""

    __tablename__ = "approvals"
    __table_args__ = (Index("ix_approvals_user_status", "user_key", "status"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"))
    pool_key: Mapped[str] = mapped_column(String(36))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    source: Mapped[str] = mapped_column(String(12))
    source_id: Mapped[str | None] = mapped_column(String(64))
    source_name: Mapped[str] = mapped_column(String(200), default="")
    coin: Mapped[str] = mapped_column(String(10))
    side: Mapped[str] = mapped_column(String(4))
    usd_cents: Mapped[int] = mapped_column(Cents)
    price_at_decision: Mapped[Decimal | None] = mapped_column(DecimalStr)
    why: Mapped[str] = mapped_column(Text)
    signal_id: Mapped[str | None] = mapped_column(String(64))
    decision_key: Mapped[str | None] = mapped_column(String(200))
    subscription_id: Mapped[str | None] = mapped_column(String(36))
    rule_id: Mapped[str | None] = mapped_column(String(36))
    status: Mapped[str] = mapped_column(String(10), default="pending")  # pending|approved|skipped|expired|failed
    decided_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    status_reason: Mapped[str | None] = mapped_column(Text)
    fill_id: Mapped[str | None] = mapped_column(String(36))

    def to_json(self) -> dict[str, Any]:
        return {"id": self.id, "createdAt": iso(self.created_at), "expiresAt": iso(self.expires_at),
                "source": self.source, "sourceName": self.source_name, "coin": self.coin, "side": self.side,
                "usd": usd(self.usd_cents),
                "priceAtDecision": None if self.price_at_decision is None else float(self.price_at_decision),
                "why": self.why, "status": self.status, "subscriptionId": self.subscription_id,
                "ruleId": self.rule_id}


class Subscription(Base):
    __tablename__ = "subscriptions"
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200), index=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"), index=True)
    strategy: Mapped[str] = mapped_column(String(40))
    mode: Mapped[str] = mapped_column(String(8))  # auto | approve
    allocation_cents: Mapped[int] = mapped_column(Cents)
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    custom_settings: Mapped[bool] = mapped_column(default=False)
    loss_limit_pct: Mapped[float]
    status: Mapped[str] = mapped_column(String(10), default="active")  # active | paused | stopped
    paused_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    stopped_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # decide() state (custom settings)
    targets: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # last targets acted on
    peak_cents: Mapped[int | None] = mapped_column(Cents)  # sleeve's own peak, for its loss limit


class FeeBudget(Base):
    """A strategy's fee budget, when the customer picked one (trading/feebudget.py; no row: the default, 1%). Its own
    table because the alpha has no migrations."""

    __tablename__ = "fee_budgets"
    subscription_id: Mapped[str] = mapped_column(ForeignKey("subscriptions.id"), primary_key=True)
    pct: Mapped[float]  # of the strategy's money, in any 30 days


class MonthlyLossLimit(Base):
    """The customer's monthly loss limit (trading/controls.py; no row: off). The daily and weekly ones are on `users`;
    this one has its own table because the alpha has no migrations."""

    __tablename__ = "monthly_loss_limits"
    user_key: Mapped[str] = mapped_column(ForeignKey("users.key"), primary_key=True)
    pct: Mapped[float]


class MixName(Base):
    """The customer's name for a mix of their own (mixnames.py; no row: "Your own mix"). Its own table because the
    alpha has no migrations."""

    __tablename__ = "mix_names"
    target_id: Mapped[str] = mapped_column(Id, primary_key=True)  # the subscription's or the stock run's id
    name: Mapped[str] = mapped_column(String(40))


class AutoTopUp(Base):
    """A strategy's auto top-up (topups.py; no row: off): moves this much free cash into a crypto subscription, a
    stock mix or a stock rule that buys every week or month. Its own table because the alpha has no migrations."""

    __tablename__ = "auto_top_ups"
    target_id: Mapped[str] = mapped_column(Id, primary_key=True)  # the subscription's or the stock run's id
    stock: Mapped[bool]
    usd_cents: Mapped[int] = mapped_column(Cents)
    every: Mapped[str] = mapped_column(String(6))  # week | month
    next_run_at: Mapped[datetime] = mapped_column(UtcDateTime)


class StockProfile(Base):
    """A customer's stock risk level from the quiz, and God mode (docs/stocks-plan.md section 4; stocks only, decision
    18). No row: quiz not taken, God mode never asked: Training wheels. Its own table: the alpha has no migrations, and
    users.risk_level's default ('steady') can't say 'not taken'. God mode's state is worked out on read
    (stocklevels.god_status)."""

    __tablename__ = "stock_profiles"
    user_key: Mapped[str] = mapped_column(ForeignKey("users.key"), primary_key=True)
    answers: Mapped[dict[str, Any] | None] = mapped_column(JSON)  # question id -> answer id
    suggested: Mapped[str | None] = mapped_column(String(20))  # the quiz's level id
    why: Mapped[str | None] = mapped_column(Text)  # the quiz's reason, as shown then
    quiz_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    level: Mapped[str | None] = mapped_column(String(20))  # chosen level id; None: no quiz yet
    level_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    god_asked_at: Mapped[datetime | None] = mapped_column(UtcDateTime)  # None: off (never asked, cancelled, turned off)


class StockSubscription(Base):
    """A running stock mix (docs/stocks-plan.md section 5): an Osprey mix (`mix` is its slug) or Your own stock mix
    ("own-stocks"), on one stock account for its whole life (`owner`: "osprey", the shared Demo paper account, "own",
    the customer's own paper account, or "real", the owner's real-money account).
    Its book (cash and shares) is never stored: it comes from the fills of its own orders (StockMixOrder) and
    `adjust`, the trims the reconcile made (stockmix.book).

    A stock rule (stockrules.py, section 7) is a run too: `mix` is "rule:<template>", `settings` {template, symbols,
    params, name, since (the New York date it was made)}, `state` stock_rules.decide()'s, `allocation_cents` its money
    (0 for Take profit and Trailing stop, which keep no book), `test_id` its Test it first. `loss_limit_pct` (100) and
    `peak_cents` are unused for rules."""

    __tablename__ = "stock_subscriptions"
    __table_args__ = (Index("ix_stock_subs_user_status", "user_key", "status"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    mix: Mapped[str] = mapped_column(String(40))  # an Osprey mix's slug, "own-stocks", or "rule:<template>"
    version: Mapped[int] = mapped_column(default=1)
    owner: Mapped[str] = mapped_column(String(10))  # osprey | own | real: pinned at start, never changes
    mode: Mapped[str] = mapped_column(String(10))  # approve | auto
    allocation_cents: Mapped[int] = mapped_column(Cents)
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # StockMixSettings, or a rule's
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # stock_mix.decide()'s or stock_rules.decide()'s
    adjust: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # symbol -> shares trimmed (decimal string)
    status: Mapped[str] = mapped_column(String(10), default="active")  # active | paused | stopped
    paused_reason: Mapped[str | None] = mapped_column(String(40))  # user | loss_limit | disconnected | real_money_off
    last_session: Mapped[str | None] = mapped_column(String(10))  # New York date of the last decision taken
    loss_limit_pct: Mapped[float]
    peak_cents: Mapped[int] = mapped_column(Cents)
    test_id: Mapped[str | None] = mapped_column(String(36))  # Test it first (own mixes and rules)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    stopped_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class StockMixOrder(Base):
    """Links a stock order to the stock mix or rule and the rebalance it was sent for (its own table: stock_orders
    gets no new column). An order with no row here is a hand order (stocklevels.hand_orders also counts a Take profit
    or Trailing stop rule's orders as yours)."""

    __tablename__ = "stock_mix_orders"
    order_id: Mapped[str] = mapped_column(Id, primary_key=True)  # = stock_orders.id
    subscription_id: Mapped[str] = mapped_column(String(36), index=True)
    rebalance_id: Mapped[str] = mapped_column(String(36))


class StockRebalance(Base):
    """One decision of a stock mix (or a stock rule) that trades: its legs (sells first, then buys), waiting for the
    customer's OK (Approve each trade) or being placed. `legs`: [{symbol, side, usdCents, qty (string or null),
    orderId, phase, status (null until sent, "refused" when a check stopped it), reason}]. A stock rule's (`targets`
    {}) legs also keep their action's `label` and `why`, and `ref` ([day, close], a buy), `lots` (the buy order ids a
    sell by a rule that buys closes) or `pct` (of your shares, a Take profit or Trailing stop sale)."""

    __tablename__ = "stock_rebalances"
    __table_args__ = (Index("ix_stock_rebalances_user_status", "user_key", "status"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    subscription_id: Mapped[str] = mapped_column(String(36), index=True)
    user_key: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)  # the end of the session's trading window
    why: Mapped[str] = mapped_column(Text)
    targets: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    legs: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    mode: Mapped[str] = mapped_column(String(10))  # approve | auto
    status: Mapped[str] = mapped_column(String(10))  # waiting | placing | done | skipped | expired | failed
    status_reason: Mapped[str | None] = mapped_column(Text)
    decided_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class StockTest(Base):
    """Test it first: one run of an own stock mix's settings, or a stock rule's ({rule: StockRuleSettings}), on real
    past prices, done by the engine (docs/stocks-plan.md section 6). `key` names the settings and the day asked, so
    the same test is reused."""

    __tablename__ = "stock_tests"
    __table_args__ = (Index("ix_stock_tests_user_key", "user_key", "key"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    key: Mapped[str] = mapped_column(String(64))  # sha256 of the settings and as_of
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    as_of: Mapped[str] = mapped_column(String(10))  # the last session's New York date
    status: Mapped[str] = mapped_column(String(10), default="waiting")  # waiting | running | done | failed
    tries: Mapped[int] = mapped_column(default=0)
    leased_until: Mapped[datetime | None] = mapped_column(UtcDateTime)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    finished_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class ModelAccount(Base):
    """The engine's sandbox model account for one strategy (latest status)."""

    __tablename__ = "model_accounts"
    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    started_at: Mapped[datetime] = mapped_column(UtcDateTime)
    start_cents: Mapped[int] = mapped_column(Cents)
    value_cents: Mapped[int] = mapped_column(Cents)
    max_drawdown_pct: Mapped[float]
    targets: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)


class ModelAccountPoint(Base):
    __tablename__ = "model_account_points"
    __table_args__ = (UniqueConstraint("slug", "t"),)
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String(40))
    t: Mapped[int] = mapped_column(BigInteger)  # unix seconds
    value_cents: Mapped[int] = mapped_column(Cents)


class SignalReceived(Base):
    """Every signal taken in (engine, the API's own custom-settings runs, dev). The id is unique."""

    __tablename__ = "signals"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    strategy: Mapped[str] = mapped_column(String(40), index=True)
    coin: Mapped[str] = mapped_column(String(10))
    direction: Mapped[str] = mapped_column(String(4))
    target_share: Mapped[float]
    reason: Mapped[str] = mapped_column(Text)
    price_at_decision: Mapped[Decimal] = mapped_column(DecimalStr)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    received_at: Mapped[datetime] = mapped_column(UtcDateTime)
    origin: Mapped[str] = mapped_column(String(10), default="engine")  # engine | api | dev
    subscription_id: Mapped[str | None] = mapped_column(String(36))  # set for per-subscription signals


class Rule(Base):
    __tablename__ = "rules"
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200), index=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"))
    template: Mapped[str] = mapped_column(String(20))  # buy_the_dip | price_drop
    name: Mapped[str] = mapped_column(String(200))
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    mode: Mapped[str] = mapped_column(String(8))
    status: Mapped[str] = mapped_column(String(10), default="active")  # active | paused | deleted
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    last_run_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class RuleLot(Base):
    __tablename__ = "rule_lots"
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    rule_id: Mapped[str] = mapped_column(ForeignKey("rules.id"), index=True)
    coin: Mapped[str] = mapped_column(String(10))
    qty_e12: Mapped[int] = mapped_column(Qty)
    buy_price: Mapped[Decimal] = mapped_column(DecimalStr)
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    fill_id: Mapped[str | None] = mapped_column(String(36))
    closed_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class CatchUp(Base):
    """A trade owed because something the system imposed stopped it (trading/catchup.py): one row per sleeve and
    coin, or per recurring buy. Deleted once it is made, replaced by a newer decision, declined or given up."""

    __tablename__ = "catch_ups"
    key: Mapped[str] = mapped_column(String(100), primary_key=True)  # "<subscription id>:<coin>" | "recurring:<id>"
    user_key: Mapped[str] = mapped_column(String(200))
    account_id: Mapped[str] = mapped_column(String(36), index=True)
    subscription_id: Mapped[str | None] = mapped_column(String(36))
    recurring_id: Mapped[str | None] = mapped_column(String(36))
    coin: Mapped[str] = mapped_column(String(10))
    target_share: Mapped[float | None]  # a sleeve: the strategy's latest target for the coin
    why: Mapped[str] = mapped_column(Text)  # the trade's own why line
    cause: Mapped[str] = mapped_column(String(40))  # the router code that stopped it last
    since: Mapped[datetime] = mapped_column(UtcDateTime)  # retry window start; a recurring buy: its run's time
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)


class RecurringBuy(Base):
    __tablename__ = "recurring_buys"
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200), index=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"))
    coin: Mapped[str] = mapped_column(String(10))
    usd_cents: Mapped[int] = mapped_column(Cents)
    every: Mapped[str] = mapped_column(String(6))  # hour | day | week | month
    weekday: Mapped[int | None]
    hour_utc: Mapped[int | None]
    mode: Mapped[str] = mapped_column(String(8))
    status: Mapped[str] = mapped_column(String(10), default="active")  # active | paused | deleted
    next_run_at: Mapped[datetime] = mapped_column(UtcDateTime)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)


class StockRecurringBuy(Base):
    """A recurring stock buy (stockrecurring.py): a stock or fund, an amount and a schedule (every trading day, a
    weekday each week, or the first trading day of each month), bought at the market open as a hand order, in its
    mode. Approve each trade: a run waits (`waiting_since`) until the market closes (`waiting_until`) for your OK."""

    __tablename__ = "stock_recurring_buys"
    __table_args__ = (Index("ix_stock_recurring_user", "user_key"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    symbol: Mapped[str] = mapped_column(String(12))
    usd_cents: Mapped[int] = mapped_column(Cents)
    every: Mapped[str] = mapped_column(String(6))  # day | week | month
    weekday: Mapped[int | None]  # week: 0 = Monday ... 4 = Friday
    mode: Mapped[str] = mapped_column(String(8))  # approve | auto
    status: Mapped[str] = mapped_column(String(10), default="active")  # active | paused | deleted
    next_run_at: Mapped[datetime] = mapped_column(UtcDateTime)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    waiting_since: Mapped[datetime | None] = mapped_column(UtcDateTime, default=None)
    waiting_until: Mapped[datetime | None] = mapped_column(UtcDateTime, default=None)
    waiting_note: Mapped[str | None] = mapped_column(Text, default=None)


class RealMoneySwitch(Base):
    """Real money for stocks (realmoney.py): a user's own switch, kept on the server. Only the owner and invited
    customers (realmoney.allowed) ever have a row. While `is_on`, their new stock orders, mixes, rules and recurring
    buys use their real-money account (owner "real")."""

    __tablename__ = "real_money_switches"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    is_on: Mapped[bool] = mapped_column(default=False)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime)


class RealMoneyCaps(Base):
    """A user's own lower caps for real money in stocks (realmoney.caps_cents): None keeps the server's. Never above
    the server's REAL_MONEY_MAX_TRADE_USD and REAL_MONEY_MAX_TOTAL_USD."""

    __tablename__ = "real_money_caps"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    max_trade_cents: Mapped[int | None] = mapped_column(Cents, default=None)
    max_total_cents: Mapped[int | None] = mapped_column(Cents, default=None)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime)


class RealMoneyRecurring(Base):
    """A recurring stock buy set up while real money was on: it buys in the real-money account for its whole life,
    and stops when real money is turned off (its own table: stock_recurring_buys gets no new column). A recurring buy
    with no row here buys in a paper account, whatever the switch says."""

    __tablename__ = "real_money_recurring"
    recurring_id: Mapped[str] = mapped_column(Id, primary_key=True)  # = stock_recurring_buys.id


class RealWallet(Base):
    """Real money for crypto (realcrypto/): a real book's wallet on Base mainnet and its switch, kept on the server.
    One row for each real book ("real:<did>") that turned it on. The address and wallet id come from Privy's
    server API, never from the app. Amounts on chain are whole token units as decimal strings (wei can pass 2^63)."""

    __tablename__ = "real_wallets"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)  # real:<did>
    privy_did: Mapped[str] = mapped_column(String(200))
    wallet_id: Mapped[str | None] = mapped_column(String(100))
    address: Mapped[str | None] = mapped_column(String(42))
    crypto_on: Mapped[bool] = mapped_column(default=False)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime)
    changed_by: Mapped[str] = mapped_column(String(10))  # owner (their own) | admin | health | start | live
    signer_ok_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    policy_hash: Mapped[str | None] = mapped_column(String(64))
    eth_wei: Mapped[str | None] = mapped_column(String(40))  # unused since swaps go through CoW (2026-12-26)
    balances: Mapped[dict[str, str] | None] = mapped_column(JSON)  # coin -> token units, at one block
    reconciled_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    reconcile_status: Mapped[str | None] = mapped_column(String(10))  # ok | drift | short
    diff: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    on_in_dry_run: Mapped[bool] = mapped_column(default=False)  # turned on during a dry run: off when it ends
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)


class CoinbaseBook(Base):
    """Real money for crypto in a person's own Coinbase, connected through SnapTrade (coinbase/): the account, the
    switch, and how the account last compared with Osprey's books."""

    __tablename__ = "coinbase_books"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)  # coinbase:<did>
    link_id: Mapped[str] = mapped_column(String(64))  # linked_brokers.id
    account_id: Mapped[str] = mapped_column(String(64))  # SnapTrade's
    crypto_on: Mapped[bool] = mapped_column(default=False)
    on_in_dry_run: Mapped[bool] = mapped_column(default=False)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    checked_at: Mapped[datetime | None] = mapped_column(UtcDateTime)  # the last look, whatever came of it
    reconciled_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    reconcile_status: Mapped[str | None] = mapped_column(String(10))  # ok | drift | short
    diff: Mapped[dict[str, Any] | None] = mapped_column(JSON)


class RealSwap(Base):
    """One real trade on Base mainnet (realcrypto/): queued when accepted, signed by the worker with Osprey's key as an
    order at CoW Protocol, booked from the receipt. Nothing moves in the books until then. A sell may go out in legs; a
    coin's first swap needs an approve step. On a Coinbase book (user_key "coinbase:<did>") it is an order there
    (coinbase/worker.py). intent_key is the trade's idempotency key: one swap per hand trade, signal
    or decision."""

    __tablename__ = "real_swaps"
    __table_args__ = (Index("ix_real_swaps_user_created", "user_key", "created_at"),)
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200))
    account_id: Mapped[str] = mapped_column(String(36))
    pool_key: Mapped[str] = mapped_column(String(36))  # "free" or a subscription id
    intent_key: Mapped[str] = mapped_column(String(300), unique=True)
    queue_no: Mapped[int] = mapped_column(BigInteger, default=0)  # the wallet's order: first accepted, first sent
    approval_id: Mapped[str | None] = mapped_column(String(36))
    signal_id: Mapped[str | None] = mapped_column(String(64))
    decision_key: Mapped[str | None] = mapped_column(String(200))
    source: Mapped[str] = mapped_column(String(12))
    source_id: Mapped[str | None] = mapped_column(String(64))
    source_name: Mapped[str] = mapped_column(Text, default="")
    mode: Mapped[str] = mapped_column(String(8))  # now | auto | approve
    coin: Mapped[str] = mapped_column(String(10))
    side: Mapped[str] = mapped_column(String(4))
    usd_cents: Mapped[int] = mapped_column(Cents)  # a buy's USDC to spend; a sell's value when accepted
    qty_e12: Mapped[int] = mapped_column(Qty, default=0)  # a sell's coins
    sell_all: Mapped[bool] = mapped_column(default=False)
    why: Mapped[str] = mapped_column(Text, default="")
    price_at_decision: Mapped[Decimal | None] = mapped_column(DecimalStr)
    deadline: Mapped[datetime] = mapped_column(UtcDateTime)
    status: Mapped[str] = mapped_column(String(10), index=True)
    # queued | working | confirmed | failed | expired | cancelled | dry_run
    step: Mapped[str | None] = mapped_column(String(8))  # approve | swap
    leg: Mapped[int] = mapped_column(default=0)
    attempt: Mapped[int] = mapped_column(default=0)
    nonce: Mapped[int | None] = mapped_column(BigInteger)  # unused since swaps go through CoW, as gas_wei
    tx_hash: Mapped[str | None] = mapped_column(String(66))
    quote: Mapped[dict[str, Any] | None] = mapped_column(JSON)  # the step in flight: the order or the coin approved
    done_e12: Mapped[int] = mapped_column(Qty, default=0)  # coins sold so far (sells) or bought (buys)
    spent_cents: Mapped[int] = mapped_column(Cents, default=0)  # USDC spent so far (buys)
    got_e12: Mapped[int] = mapped_column(Qty, default=0)  # what came in, in 1e-12 of the buy token (USDC for sells)
    gas_wei: Mapped[str] = mapped_column(String(40), default="0")
    code: Mapped[str | None] = mapped_column(String(40))
    reason: Mapped[str | None] = mapped_column(Text)
    fill_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)
    sent_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    done_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class RealSignLog(Base):
    """Every request to sign for a real wallet, before it is sent (write-ahead) and what came of it. Append-only like
    the ledger (guarded in ledger.py). Only a hash of what is signed is kept: an order's EIP-712 digest (selector
    "eip712"), or the SHA-256 of an approval's calldata."""

    __tablename__ = "real_sign_log"
    seq: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    user_key: Mapped[str] = mapped_column(String(200))
    swap_id: Mapped[str] = mapped_column(String(36), index=True)
    leg: Mapped[int] = mapped_column(default=0)
    step: Mapped[str] = mapped_column(String(8))  # approve | swap
    attempt: Mapped[int] = mapped_column(default=0)
    nonce: Mapped[int] = mapped_column(BigInteger)
    chain_id: Mapped[int] = mapped_column()
    to: Mapped[str] = mapped_column(String(42))
    selector: Mapped[str] = mapped_column(String(10))
    data_sha256: Mapped[str] = mapped_column(String(64))
    value: Mapped[str] = mapped_column(String(40), default="0")
    amount: Mapped[str | None] = mapped_column(String(80))  # an approval's amount (base units)
    idempotency_key: Mapped[str] = mapped_column(String(200))
    outcome: Mapped[str] = mapped_column(String(10))  # requested | sent | denied | error | timeout | resolved
    tx_hash: Mapped[str | None] = mapped_column(String(66))
    detail: Mapped[str | None] = mapped_column(Text)


class Permission(Base):
    """The pretend auto-trading permission (Privy signer and policy). One row per user."""

    __tablename__ = "permissions"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    status: Mapped[str] = mapped_column(String(10), default="none")  # none | active | revoked | expired
    allowed_coins: Mapped[list[str]] = mapped_column(JSON, default=list)
    max_per_trade_cents: Mapped[int | None] = mapped_column(Cents, default=None)  # None: no cap
    max_per_day_cents: Mapped[int | None] = mapped_column(Cents, default=None)
    granted_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    reminded_at: Mapped[datetime | None] = mapped_column(UtcDateTime)


class BankLink(Base):
    __tablename__ = "bank_links"
    user_key: Mapped[str] = mapped_column(String(200), primary_key=True)
    name: Mapped[str] = mapped_column(String(60))
    last4: Mapped[str] = mapped_column(String(4))
    linked_at: Mapped[datetime] = mapped_column(UtcDateTime)


class Transfer(Base):
    __tablename__ = "transfers"
    id: Mapped[str] = mapped_column(Id, primary_key=True, default=new_id)
    user_key: Mapped[str] = mapped_column(String(200), index=True)
    account_id: Mapped[str] = mapped_column(ForeignKey("accounts.id"))
    kind: Mapped[str] = mapped_column(String(10))  # deposit | withdrawal | card | paper
    usd_cents: Mapped[int] = mapped_column(Cents)
    status: Mapped[str] = mapped_column(String(10))  # pending | completed
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)
    completes_at: Mapped[datetime] = mapped_column(UtcDateTime)
    completed_at: Mapped[datetime | None] = mapped_column(UtcDateTime)

    def to_json(self) -> dict[str, Any]:
        return {"id": self.id, "kind": self.kind, "usd": usd(self.usd_cents), "status": self.status,
                "createdAt": iso(self.created_at), "completesAt": iso(self.completes_at),
                "completedAt": iso(self.completed_at)}


class ValueSnapshot(Base):
    __tablename__ = "value_snapshots"
    __table_args__ = (Index("ix_snapshots_account_at", "account_id", "at"),)
    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    account_id: Mapped[str] = mapped_column(String(36))
    at: Mapped[datetime] = mapped_column(UtcDateTime)
    value_cents: Mapped[int] = mapped_column(Cents)


class PlatformSetting(Base):
    """Platform switches: "kill_switch" (bool), "halted:<slug>" (bool)."""

    __tablename__ = "platform_settings"
    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)


def get_setting(session: Session, key: str, default: Any = None) -> Any:
    row = session.get(PlatformSetting, key)
    return default if row is None else row.value


def set_setting(session: Session, key: str, value: Any, now: datetime) -> None:
    row = session.get(PlatformSetting, key)
    if row is None:
        session.add(PlatformSetting(key=key, value=value, updated_at=now))
    else:
        row.value, row.updated_at = value, now


def kill_switch_on(session: Session) -> bool:
    return bool(get_setting(session, "kill_switch", False))


def strategy_halted(session: Session, slug: str) -> bool:
    return bool(get_setting(session, f"halted:{slug}", False))


def halted_strategies(session: Session) -> set[str]:
    rows = session.scalars(select(PlatformSetting).where(PlatformSetting.key.like("halted:%"))).all()
    return {r.key.removeprefix("halted:") for r in rows if r.value}


# --- the live vs backtest check (drift.py) ---

class StrategyBand(Base):
    """A strategy version's expected band, made by the engine from a backtest (osprey_engine.band): per day 1 to 365
    since start, percentiles of the return and of the worst fall, plus expected trades and costs."""

    __tablename__ = "strategy_bands"
    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    version: Mapped[str] = mapped_column(String(20), primary_key=True)
    band: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime)


class ModelAccountFills(Base):
    """A model account's trades since it started, from the engine's status: the strategy version it runs, orders
    filled, their value, the fees, and the fill prices' cost against the price at the decision."""

    __tablename__ = "model_account_fills"
    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    version: Mapped[str] = mapped_column(String(20))
    trades: Mapped[int]
    traded_usd: Mapped[float]
    fees_usd: Mapped[float]
    slippage_usd: Mapped[float]
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)


class DriftCheck(Base):
    """The newest live vs backtest check of one model account (drift.py), once a day. Starts again with a new run of
    the model account (started_at) or a new strategy version."""

    __tablename__ = "drift_checks"
    slug: Mapped[str] = mapped_column(String(40), primary_key=True)
    version: Mapped[str | None] = mapped_column(String(20))
    started_at: Mapped[datetime] = mapped_column(UtcDateTime)
    checked_on: Mapped[str] = mapped_column(String(10))  # the UTC day of the check
    colour: Mapped[str] = mapped_column(String(8))  # grey | green | amber | red
    result: Mapped[dict[str, Any]] = mapped_column(JSON)
    below_p1_days: Mapped[int] = mapped_column(default=0)  # days in a row below the band's 1st percentile
    updated_at: Mapped[datetime] = mapped_column(UtcDateTime)
