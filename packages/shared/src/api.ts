// The API's request and response types (docs/alpha-spec.md, section 12). JSON is camelCase.
import type { Coin, Holding, TradeCoin } from './index';

/** A number of US dollars (2 decimals). */
export type Usd = number;
/** An ISO 8601 time, UTC. */
export type Iso = string;

export type RiskLevelId = 'cash-first' | 'steady' | 'balanced' | 'bold' | 'explorer';
export type Source = 'manual' | 'strategy' | 'rule' | 'recurring' | 'hold_mix' | 'dev';
export type Side = 'buy' | 'sell';

/** Every error: HTTP 4xx with this body; `message` is written for the customer. */
export type ApiError = { error: { code: string; message: string } };

export type Me = {
  userKey: string;
  kind: 'privy' | 'device';
  email: string | null;
  accountId: string;
  riskLevel: RiskLevelId;
  limits: Limits;
  pause: PauseState;
  devTools: boolean;
};
/** null is no limit: the default (owner decision, 2026-11-30). The customer may set either or both, and remove them. */
export type Limits = {
  maxPerTradeUsd: Usd | null;
  maxPerDayUsd: Usd | null;
  slippagePct: number;
  dailyLossLimitPct: number | null;
  weeklyLossLimitPct: number | null;
};
export type PauseState = {
  paused: boolean;
  reason: 'user' | 'daily_loss_limit' | 'weekly_loss_limit' | null;
  since: Iso | null;
};

export type Pool = { cash: Usd; qty: Partial<Record<TradeCoin, number>> };
export type Sleeve = Pool & { subscriptionId: string; strategy: string; allocationUsd: Usd; valueUsd: Usd | null };
export type Account = {
  id: string;
  startedAt: Iso;
  startUsd: Usd;
  free: Pool;
  sleeves: Sleeve[];
  totalValueUsd: Usd | null;
  dayChangeUsd: Usd | null;
  /** The value at the start of the UTC day (or at opening, if opened today): the base of today's change and of the
   * daily loss limit. Cash added or taken out today is left out of both. */
  dayStartUsd: Usd | null;
  pnlUsd: Usd | null;
  pendingCashOutUsd: Usd;
  /** Gross USD traded today (UTC), every source: what counts toward the most per day. */
  tradedTodayUsd: Usd;
  /** Every pool combined, biggest first. */
  holdings: Holding[];
};
export type HistoryPoint = { t: number; v: Usd };

export type Fill = {
  id: string;
  at: Iso;
  coin: TradeCoin;
  side: Side;
  qty: number;
  price: number;
  usd: Usd;
  fee: Usd;
  source: Source;
  why: string;
  subscriptionId: string | null;
  ruleId: string | null;
};
/** POST /trades. `all: true` (sells only) sells everything held, valued at the server's price. */
export type TradeRequest = { coin: TradeCoin; side: Side; usd: Usd; all?: boolean };
export type TradeResponse = { fill: Fill; account: Account };

export type ActivityKind =
  | 'trade' | 'blocked' | 'dropped'
  | 'approval_created' | 'approval_approved' | 'approval_skipped' | 'approval_expired'
  | 'cash_in' | 'cash_out'
  | 'subscription_started' | 'subscription_changed' | 'subscription_stopped'
  | 'rule_changed' | 'hold_mix_changed'
  | 'permission_granted' | 'permission_revoked' | 'permission_expired'
  | 'paused' | 'resumed' | 'limits_changed' | 'level_changed' | 'account_reset';
export type ActivityEntry = {
  id: string;
  at: Iso;
  kind: ActivityKind;
  title: string;
  detail: string;
  why: string | null;
  fill: Fill | null;
  amountUsd: Usd | null;
};

export type Strategy = {
  slug: string;
  name: string;
  level: RiskLevelId;
  summary: string;
  howItWorks: string[];
  risks: string[];
  coins: TradeCoin[];
  placeholder: true;
  halted: boolean;
  settings: StrategySetting[];
  lossLimitOptions: number[];
  modelAccount: ModelAccount | null;
};
export type StrategySetting = {
  key: string;
  label: string;
  help: string;
  unit: '%' | 'hours' | 'coins' | '';
  options: number[];
  default: number;
};
export type ModelAccount = {
  startedAt: Iso;
  startUsd: Usd;
  valueUsd: Usd;
  returnPct: number;
  maxDrawdownPct: number;
  targets: Partial<Record<TradeCoin, number>>;
  updatedAt: Iso;
  series: HistoryPoint[];
};
export type Subscription = {
  id: string;
  strategy: string;
  mode: 'auto' | 'approve';
  allocationUsd: Usd;
  settings: Record<string, number>;
  customSettings: boolean;
  lossLimitPct: number;
  status: 'active' | 'paused';
  pausedReason: string | null;
  createdAt: Iso;
  sleeve: Sleeve;
};

export type Approval = {
  id: string;
  createdAt: Iso;
  expiresAt: Iso;
  source: Source;
  sourceName: string;
  coin: TradeCoin;
  side: Side;
  usd: Usd;
  priceAtDecision: number | null;
  why: string;
  status: 'pending' | 'approved' | 'skipped' | 'expired' | 'failed';
  subscriptionId: string | null;
  ruleId: string | null;
};
/** Approve and skip. An approve that fails or is late is a 400 ApiError instead (the approval is saved as failed or
 * expired, so fetch the list again). */
export type ApprovalResult = { approval: Approval; fill: Fill | null };
/** What one trade through the router became. */
export type SubmitResult = {
  status: 'filled' | 'pending' | 'blocked' | 'dropped';
  fill: Fill | null;
  approval: Approval | null;
  reason: string | null;
  duplicate: boolean;
};

export type Rule = {
  id: string;
  template: 'buy_the_dip' | 'price_drop';
  name: string;
  params: Record<string, number | string>;
  mode: 'auto' | 'approve';
  status: 'active' | 'paused';
  createdAt: Iso;
  lots: { coin: TradeCoin; qty: number; buyPrice: number; at: Iso }[];
  lastRunAt: Iso | null;
};
/** GET /rules/templates: the rule builder's two templates. Every range is a placeholder. */
export type RuleTemplate = {
  template: Rule['template'];
  name: string;
  summary: string;
  placeholder: true;
  note: string;
  params: { key: string; label: string; min: number; max: number; unit: '%' | 'days' | 'hours' | 'usd' | '';
    default: number | null; optional: boolean }[];
};
/** weekday: 0 = Monday ... 6 = Sunday (week only); hourUtc for day, week and month (month: on the 1st). */
export type RecurringBuy = {
  id: string;
  coin: TradeCoin;
  usd: Usd;
  every: 'hour' | 'day' | 'week' | 'month';
  weekday: number | null;
  hourUtc: number | null;
  mode: 'auto' | 'approve';
  status: 'active' | 'paused';
  nextRunAt: Iso;
};
export type HoldMix = {
  enabled: boolean;
  cryptoSharePct: number;
  btcSplitPct: number;
  bandPct: 30 | 50;
  capPer30d: 1 | 2 | 4 | 8 | null;
  resetDays: 90 | 180 | 365 | null;
  mode: 'auto' | 'approve';
  lastRebalanceAt: Iso | null;
  nextAllowedAt: Iso | null;
  label: RiskLevelId;
  labelPlaceholder: true;
};
type MixCoin = 'BTC' | 'ETH' | 'USDC';
export type HoldMixPreview = {
  current: Record<MixCoin, number>;
  target: Record<MixCoin, number>;
  outsideBand: boolean;
  trades: { coin: 'BTC' | 'ETH'; side: Side; usd: Usd; feeUsd: Usd }[];
  totalFeeUsd: Usd;
  defaults: { bandPct: 30 | 50; capPer30d: number };
  label: RiskLevelId;
  labelPlaceholder: true;
  worstFallPct: null;
};

export type Permission = {
  status: 'none' | 'active' | 'revoked' | 'expired';
  allowedCoins: Coin[];
  /** null is no cap (the default). Never above your own limits, if you set any. */
  maxPerTradeUsd: Usd | null;
  maxPerDayUsd: Usd | null;
  grantedAt: Iso | null;
  expiresAt: Iso | null;
  usedTodayUsd: Usd;
};

export type Bank = { linked: { name: string; last4: string; linkedAt: Iso } | null; transfers: Transfer[] };
export type Transfer = {
  id: string;
  kind: 'deposit' | 'withdrawal' | 'card';
  usd: Usd;
  status: 'pending' | 'completed';
  createdAt: Iso;
  completesAt: Iso;
  completedAt: Iso | null;
};

export type InboxMessage = { id: string; at: Iso; kind: string; title: string; body: string; read: boolean };

export type RiskLevel = {
  id: RiskLevelId;
  name: string;
  forWho: string;
  coins: Coin[];
  minCashPct: number;
  maxCoinPct: number;
  drawdownBudgetPct: number;
  stopLossRequired: boolean;
  /** Fields whose values are placeholders, not yet set by the lab. */
  placeholderFields: string[];
  /** Steady only (owner-approved). */
  holdMixMaxRebalancesPer30d?: number;
  holdMixCapChoices?: (number | null)[];
};

export type Quote = { price: number; at: Iso };
export type Prices = { quotes: Partial<Record<TradeCoin, Quote>>; updatedAt: Iso | null; stale: boolean };
export type Health = { ok: boolean; pricesUpdatedAt: Iso | null };
