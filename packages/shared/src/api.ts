// The API's request and response types (docs/alpha-spec.md, section 12). JSON is camelCase.
import type { Coin, Holding, TradeCoin } from './index';

/** A number of US dollars (2 decimals). */
export type Usd = number;
/** An ISO 8601 time, UTC. */
export type Iso = string;

export type RiskLevelId = 'cash-first' | 'steady' | 'balanced' | 'bold' | 'explorer';
export type Source = 'manual' | 'strategy' | 'rule' | 'recurring' | 'dev';
export type Side = 'buy' | 'sell';

/** Every error: HTTP 4xx with this body; `message` is written for the customer. */
export type ApiError = { error: { code: string; message: string } };

export type Me = {
  userKey: string;
  /** 'real': this person's real book for crypto (the X-Osprey-Book: real header). */
  kind: 'privy' | 'device' | 'real' | 'coinbase';
  email: string | null;
  accountId: string;
  limits: Limits;
  pause: PauseState;
  devTools: boolean;
  /** allowed: this person may use real money for crypto (the owner, and invited customers). started: they have connected a real-money
   * account or turned real money on, so the app opens on real money; until then it opens on their paper account.
   * cryptoStarted: they have turned crypto on at least once, so it opens on that side. coinbase: they may trade crypto in
   * their own connected Coinbase, a book of its own (X-Osprey-Book: coinbase). */
  realMoney: { allowed: boolean; started: boolean; cryptoStarted: boolean; coinbase?: boolean };
};
/** null is no limit: the default (owner decision, 2026-11-30). The customer may set either or both, and remove them. */
export type Limits = {
  maxPerTradeUsd: Usd | null;
  maxPerDayUsd: Usd | null;
  slippagePct: number;
  dailyLossLimitPct: number | null;
  weeklyLossLimitPct: number | null;
  monthlyLossLimitPct: number | null;
};
export type PauseState = {
  paused: boolean;
  /** wallet_short: the wallet or Coinbase holds less than the books. order_lost: an order at Coinbase that can't be found. */
  reason: 'user' | 'daily_loss_limit' | 'weekly_loss_limit' | 'monthly_loss_limit' | 'wallet_short' | 'order_lost' | null;
  since: Iso | null;
};

export type Pool = { cash: Usd; qty: Partial<Record<TradeCoin, number>> };
export type Sleeve = Pool & { subscriptionId: string; strategy: string; name: string; allocationUsd: Usd; valueUsd: Usd | null };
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
/** POST /trades. `all: true` (sells only) sells everything held, valued at the server's price. On the real book
 * (X-Osprey-Book: real) idempotencyKey is required: a new UUID per trade, the same one on a retry (else 400
 * no_idempotency_key). */
export type TradeRequest = { coin: TradeCoin; side: Side; usd: Usd; all?: boolean; idempotencyKey?: string };
export type TradeResponse = { fill: Fill; account: Account };
/** POST /trades on the real book: the trade is a swap on its way to Base ('sending'), booked once Base confirms it
 * (poll GET /real-money's activeSwaps and recentSwaps). A retry with the same idempotencyKey answers the same swap. */
export type RealTradeResponse = { status: 'sending'; swap: RealSwap; account: Account };

export type ActivityKind =
  | 'trade' | 'blocked' | 'dropped'
  | 'approval_created' | 'approval_approved' | 'approval_skipped' | 'approval_expired'
  | 'cash_in' | 'cash_out'
  | 'subscription_started' | 'subscription_changed' | 'subscription_stopped'
  | 'rule_changed'
  | 'permission_granted' | 'permission_revoked' | 'permission_expired'
  | 'paused' | 'resumed' | 'limits_changed' | 'level_changed' | 'account_reset'
  | 'stock_order' | 'stock_buy' | 'stock_sell'
  | 'broker_connected' | 'broker_disconnected' | 'god_mode' | 'real_money'
  | 'chain_in' | 'chain_out';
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
  /** False only for Your own mix. */
  placeholder: boolean;
  /** Your own mix: the user's own shares, no track record. Its real level comes from the settings (mixLevel). */
  own: boolean;
  halted: boolean;
  settings: StrategySetting[];
  /** Suggested loss limits for `level`, the last one our recommendation; any value from 1 to 95 may be typed.
   * Your own mix's changed mix uses its own level's. */
  lossLimitOptions: number[];
  modelAccount: ModelAccount | null;
};
export type StrategySetting = {
  key: string;
  label: string;
  help: string;
  unit: '%' | 'hours' | 'coins' | '';
  /** Suggested values, shown as quick picks. */
  options: number[];
  /** Our recommendation. */
  default: number;
  /** Any whole number from `min` to `max` may be typed. */
  min: number;
  max: number;
  /** 0 is also accepted and turns the setting off (the dip buyer's stop-loss). */
  off?: boolean;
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
/** Auto top-up: this much free cash goes into a strategy every week (Monday) or month (the 1st). */
export type AutoTopUp = { usd: Usd; every: 'week' | 'month'; nextAt: Iso };
export type AutoTopUpChange = { usd: Usd; every: 'week' | 'month' } | null;

export type Subscription = {
  id: string;
  strategy: string;
  /** The strategy's name, or yours for a mix of your own. */
  name: string;
  mode: 'auto' | 'approve';
  allocationUsd: Usd;
  settings: Record<string, number>;
  customSettings: boolean;
  lossLimitPct: number;
  status: 'active' | 'paused';
  pausedReason: string | null;
  createdAt: Iso;
  /** What its trades paid in fees over the last 30 days, shown beside its gain (owner, 2026-12-06). */
  fees30dUsd: Usd;
  /**
   * Its fee budget (step B of the fee guards): the most its trades should pay in fees in any 30 days, as a percent of
   * its money (default 1). Once used up it buys at most once a week; sells always go through.
   */
  feeBudgetPct: number;
  feeBudgetUsd: Usd;
  /** While the budget is used up and this week's buy is made: when it may buy again. */
  nextBuyAt: Iso | null;
  /** null: off. */
  autoTopUp: AutoTopUp | null;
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
  /** sending: approved on the real book, its swap on its way to Base (then approved, or failed). */
  status: 'pending' | 'sending' | 'approved' | 'skipped' | 'expired' | 'failed';
  subscriptionId: string | null;
  ruleId: string | null;
};
/** Approve and skip. An approve that fails or is late is a 400 ApiError instead (the approval is saved as failed or
 * expired, so fetch the list again). On the real book an approve answers 'sending' with its swap and no fill yet. */
export type ApprovalResult = { approval: Approval; fill: Fill | null; swap?: RealSwap };
/** What one trade through the router became (sending: a swap on its way to Base, the real book only). */
export type SubmitResult = {
  status: 'filled' | 'pending' | 'sending' | 'blocked' | 'dropped';
  fill: Fill | null;
  approval: Approval | null;
  reason: string | null;
  duplicate: boolean;
  swap?: RealSwap;
};

export type Rule = {
  id: string;
  template: 'buy_the_dip' | 'price_drop' | 'buy_at_price' | 'take_profit' | 'trailing_stop';
  name: string;
  /** One or more, in the order of TRADE_COINS. Each is watched on its own with the same settings. */
  coins: TradeCoin[];
  /** The template's settings by key (RuleTemplate['params']); an optional one turned off is left out. */
  params: Record<string, number>;
  mode: 'auto' | 'approve';
  status: 'active' | 'paused';
  createdAt: Iso;
  lots: { coin: TradeCoin; qty: number; buyPrice: number; at: Iso }[];
  lastRunAt: Iso | null;
};
/** GET /rules/templates: the rule builder's templates. Every range is a placeholder. `buys`: the rule buys (it opens lots
 * with a stop-loss and needs its coins in the auto-trading permission); a rule that only sells needs no coin there.
 * `oneCoin`: the rule takes exactly one coin. */
export type RuleTemplate = {
  template: Rule['template'];
  name: string;
  summary: string;
  placeholder: true;
  buys: boolean;
  oneCoin: boolean;
  note: string;
  /** unit 'price': a coin's price in USD (any decimals). */
  params: { key: string; label: string; min: number; max: number; unit: '%' | 'days' | 'hours' | 'usd' | 'price' | '';
    default: number | null; whole: boolean; optional: boolean }[];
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
/** A recurring stock buy: bought at the market open (9:35 New York) every trading day, on a weekday each week
 * (0 = Monday ... 4 = Friday), or on the first trading day of each month. Approve each trade: a run waits for your OK
 * until the market closes. */
export type StockRecurringBuy = {
  id: string;
  symbol: string;
  usd: Usd;
  every: 'day' | 'week' | 'month';
  weekday: number | null;
  mode: 'auto' | 'approve';
  status: 'active' | 'paused';
  nextRunAt: Iso;
  /** A run waiting for your OK: since, until the close, and why when Auto-trade couldn't send it. */
  waiting: { since: Iso; until: Iso; note: string | null } | null;
  /** Set up while real money was on: it buys with real money for its whole life (and stops when real money is
   * turned off). false: it buys in a paper account, whatever the switch says. */
  realMoney: boolean;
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
  /** 'paper': cash added to a paper account, there at once. */
  kind: 'deposit' | 'withdrawal' | 'card' | 'paper';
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
};

export type Quote = { price: number; at: Iso };
/** GET /coins: the coins Demo trades, every coin Coinbase prices in US dollars (the featured ones first), with
 * Coinbase's names. Refreshed by the server from Coinbase now and then. */
export type CoinInfo = { coin: TradeCoin; name: string; featured: boolean };
export type Coins = { cash: Coin; coins: CoinInfo[] };
export type Prices = { quotes: Partial<Record<TradeCoin, Quote>>; updatedAt: Iso | null; stale: boolean };
/** A chart's range: a day, a week, a month or a year. */
export type PriceRange = '1d' | '1w' | '1m' | '1y';
/** One closing price; `t` in unix seconds. */
export type PricePoint = { t: number; price: number };
/** GET /prices/{coin}/history: closing prices over the range, oldest first; the last point is the live price. */
export type PriceHistory = { coin: TradeCoin; range: PriceRange; points: PricePoint[] };
export type Health = { ok: boolean; pricesUpdatedAt: Iso | null };

// Stocks (docs/stocks-plan.md). Demo stocks run on an Alpaca paper account, which is the record: its cash and
// holdings are separate from crypto Demo's (no conversion between them). /stocks/* answers 503 stocks_off while the
// server has no Alpaca key.

/** Whether a holding is a coin (crypto) or a stock or fund (at a broker). */
export type AssetType = 'coin' | 'stock';
export type Asset = { type: AssetType; symbol: string; name: string };

/** The US stock market's hours (Alpaca's clock). An order placed while closed waits for the open. */
export type MarketHours = { isOpen: boolean; nextOpen: Iso; nextClose: Iso };
/** price, prevClose and at are null when the feed has no trade for it yet. `kind` decides which access tier can buy it. */
export type StockQuote = { symbol: string; name: string; kind: StockKind; price: number | null; prevClose: number | null; at: Iso | null };
/** inMixesQty: the shares of it that belong to your stock mixes' books; only the rest can be sold by hand. */
export type StockPosition = { symbol: string; name: string; qty: number; inMixesQty: number; valueUsd: Usd; avgPrice: number; price: number; gainUsd: Usd };
/** Whose stock account: Osprey's shared Demo paper account ("osprey"), your own connected paper account ("own"), or
 * the owner's real-money account ("real": real money, never pretend; only for the owner, with real money on). */
export type StockOwner = 'osprey' | 'own' | 'real';
/** The stock account new stock orders go to (owner "real": real money, ownerName "Your real-money account").
 * freeCash: the cash a hand buy may spend, after what your stock mixes keep and buys still waiting to fill. */
export type StockAccount = {
  broker: string;
  owner: StockOwner;
  ownerName: string;
  cash: Usd;
  freeCash: Usd;
  equity: Usd;
  positions: StockPosition[];
  market: MarketHours;
};
/** status is the broker's (new, accepted, partially_filled, filled, canceled, expired, rejected), or sending,
 * unknown (the answer was lost: it is matched back) or failed (it never reached the broker). */
export type StockOrder = {
  id: string;
  at: Iso;
  symbol: string;
  side: Side;
  usd: Usd;
  status: string;
  waitedForOpen: boolean;
  /** "real": sent with real money. */
  owner: StockOwner;
  filledQty: number | null;
  filledPrice: number | null;
};
/** POST /stocks/orders: a market order in dollars (fractions of a share allowed). `all: true` sells every share.
 * realMoney: true when the screen showed REAL MONEY for it; if that isn't where it would go now, nothing is sent
 * (409 real_money_changed). The same field is on POST /stocks/subscriptions, /stocks/rules and /stocks/recurring. */
export type StockOrderRequest = { symbol: string; side: Side; usd: Usd; all?: boolean; realMoney?: boolean };
export type StockHistory = { symbol: string; range: PriceRange; points: PricePoint[] };
/** Your own Alpaca accounts, connected with Alpaca's sign-in: the paper one (`available` is false while the server
 * isn't set up for it), and `live`, your real-money one, for invited customers only (owner, 2026-12-20; anyone else
 * sees { available: false }). POST /brokers/alpaca/live/connect gives Alpaca's sign-in page for a live account; DELETE
 * /brokers/alpaca/live disconnects it and turns real money off. The tokens stay on the server. */
/** byKey: the owner's paper account, connected by the owner's paper key on the server (no sign-in; it can't be disconnected in the app). */
export type BrokerStatus = { available: boolean; connected: boolean; connectedAt: Iso | null; byKey: boolean; live: LiveBroker };
export type LiveBroker = { available: false } | { available: true; connected: boolean; connectedAt: Iso | null };
/** GET /brokers/linked: your own brokers, connected through SnapTrade (owner, 2026-12-26). `available` is false until it
 * is opened for you. `brokers`: the ones to connect, and what Osprey could trade for you there (nothing: only see it).
 * A link that isn't `working` needs a new sign-in. */
export type BrokerLinks = { available: false } | { available: true; brokers: { id: string; name: string; trades: Trades[] }[]; links: BrokerLink[] };
/** What Osprey trades in an account. */
export type Trades = 'crypto' | 'stocks';
export type BrokerLink = {
  id: string;
  /** The id in `brokers`. */
  broker: string;
  name: string;
  connectedAt: Iso;
  working: boolean;
  canTrade: boolean;
  /** Osprey can send stock orders there: the broker was tried, and the server allows it for you. */
  canTradeStocks: boolean;
  accounts: LinkedAccount[];
};
/** `loaded` false: its money isn't in yet (cash and total are 0). USDC counts as cash (dollars only).
 * `total` null: some of it has no price in dollars. */
export type LinkedAccount = {
  id: string;
  name: string;
  number: string | null;
  loaded: boolean;
  cash: Usd;
  total: Usd | null;
  holdings: LinkedHolding[];
  /** Your real-money stock orders go here (instead of Alpaca). */
  tradesStocks: boolean;
};
/** One line of an account's history at its broker, whoever made it, newest first: GET /stocks/account-history (the
 * account of GET /stocks/account) and GET /brokers/linked/{link}/accounts/{account}/history (read about once a day).
 * `usd`: its size, never negative; null when it isn't in dollars or the broker doesn't say. `qty`: trades only. */
export type AccountMove = {
  id: string;
  /** The day in New York: "2026-12-23". */
  day: string;
  kind: 'deposit' | 'withdrawal' | 'buy' | 'sell' | 'dividend';
  symbol: string | null;
  qty: number | null;
  usd: Usd | null;
};
export type LinkedHolding = { symbol: string; name: string; units: number; value: Usd | null };
/** GET /stocks/real-money for anyone who can't use real money, or while the server isn't set up for it. */
export type RealMoneyUnavailable = { available: false };
/** Real money for stocks, the owner (owner, 2026-12-16) and invited customers (owner, 2026-12-20): GET
 * /stocks/real-money, and POST /stocks/real-money (RealMoneyRequest) and /stocks/real-money/caps (RealMoneyCapsRequest)
 * answer it too. While on, new stock orders, mixes, rules and recurring buys use your own real-money Alpaca account.
 * `account`: it is there to trade in (a customer connects it first, on Stock broker; turning on without it is 409
 * real_money_no_account). maxTradeUsd and maxTotalUsd are your caps; limitTradeUsd and limitTotalUsd the server's, the
 * most you can set. usedUsd: the account's positions plus its open buys, null when off or it can't be read. */
export type RealMoneyStatus = {
  available: true;
  on: boolean;
  account: boolean;
  maxTradeUsd: Usd;
  maxTotalUsd: Usd;
  limitTradeUsd: Usd;
  limitTotalUsd: Usd;
  usedUsd: Usd | null;
};
export type RealMoney = RealMoneyUnavailable | RealMoneyStatus;
/** POST /stocks/real-money. Turning on needs confirm exactly "REAL MONEY" (400 real_money_confirm); anyone who can't
 * use real money gets 404. Turning off stops the real-money mixes, rules and recurring buys (nothing is sold). */
export type RealMoneyRequest = { on: boolean; confirm?: string };
/** POST /stocks/real-money/caps: your own caps, null or left out for the server's. Above the server's is 400
 * real_money_cap_limit. A lower cap only stops new buys; nothing is sold. */
export type RealMoneyCapsRequest = { maxTradeUsd?: Usd | null; maxTotalUsd?: Usd | null };

/** Why real money for crypto can't be on: names what is missing, never a secret. */
export type RealCryptoReason = { code: string; message: string };
/** One trade on the real book: a swap on Base through CoW Protocol, signed by Osprey's key, in legs of at most the
 * trade cap (sells). queued: waits its turn (one at a time per wallet); working: under way (step: approve, a coin's
 * one-time setup, or swap, its order is out); then confirmed, failed, expired, cancelled, or dry_run (nothing signed).
 * usd: what was asked; qty: a sell's coins (null for a buy). txHash: the last transaction on Base (on basescan.org);
 * fillIds: one per leg booked. code and reason: why it ended without (all of) it. */
export type RealSwap = {
  id: string;
  coin: TradeCoin;
  side: Side;
  usd: Usd;
  qty: number | null;
  status: 'queued' | 'working' | 'confirmed' | 'failed' | 'expired' | 'cancelled' | 'dry_run';
  step: 'approve' | 'swap' | null;
  leg: number;
  code: string | null;
  reason: string | null;
  txHash: string | null;
  fillIds: string[];
  createdAt: Iso;
  doneAt: Iso | null;
};
/** The person's own wallet as the last reconciliation read it (every 5 minutes, nothing asked of the chain here). id:
 * its id at Privy, which their own sends name; balances: in coins (USDC, ETH held as WETH, BTC as cbBTC), null before
 * the first one; matchesBooks: the wallet and Osprey's books agree (null before the first one); status: ok, drift (a
 * difference shown, nothing booked yet) or short (it holds less than the books: automatic trading is paused and no
 * real swap is made); diff: what still differs per coin, in dollars (chain less books; null where it has no price
 * now); received: the last USDC that came in from outside Osprey, newest first; depositTest: a deposit by bank or card is
 * a test, with no real money (the owner alone, REAL_MONEY_CRYPTO_DEPOSIT_TEST=1). */
export type RealWallet = {
  address: string;
  id: string | null;
  balances: Partial<Record<Coin, number>> | null;
  matchesBooks: boolean | null;
  status: 'ok' | 'drift' | 'short' | null;
  diff: Partial<Record<Coin, Usd | null>>;
  reconciledAt: Iso | null;
  received: { at: Iso; usd: Usd }[];
  depositTest: boolean;
};
/** Real money for crypto, for the owner and the invited customers: GET /real-money. crypto is null off the real book
 * (the X-Osprey-Book: real header). Swaps on Base mainnet (chainId 8453) from the person's own Privy wallet, signed by
 * Osprey's key within the caps (the server's; the app can't change them) and a Privy policy. ready: the server's
 * config is complete. POST /real-money/crypto (RealMoneyRequest) answers it too: turning on needs confirm exactly
 * "REAL MONEY" (400 real_money_confirm), the config (503 real_money_off) and the server's check of the wallet and
 * Osprey's key (409 real_money_not_ready). */
export type RealCryptoStatus = {
  allowed: boolean;
  crypto: {
    /** Set on the book of their own Coinbase: no wallet, no signer, and matchesBooks says whether it agrees. */
    venue?: 'coinbase';
    matchesBooks?: boolean | null;
    on: boolean;
    ready: boolean;
    reasons: RealCryptoReason[];
    /** maxGapPct: the most a swap's price, fees included, may be worse than Coinbase's. */
    caps: { maxTradeUsd: Usd; maxTotalUsd: Usd; maxDayUsd: Usd; maxGapPct: number };
    /** USDC (the cash), then the coins traded (REAL_MONEY_CRYPTO_COINS; BTC and ETH when unset): ETH held as WETH,
     * BTC as cbBTC, XRP as cbXRP and so on. */
    coins: { coin: Coin; token: string; address: string }[];
    chainId: number;
    dryRun: boolean;
    wallet: RealWallet | null;
    /** Osprey's key (the app adds it to the wallet with addSigners: signer id `id`, policy ids [policyId]); ok: on,
     * and passed the last hourly check (checkedAt). null while the server isn't set up. */
    signer: { id: string; policyId: string; ok: boolean; checkedAt: Iso | null } | null;
    changedAt: Iso | null;
    /** Of maxTotalUsd: coins at today's prices plus buys on their way. Of maxDayUsd: traded today plus swaps on their
     * way. */
    usedTotalUsd: Usd;
    usedTodayUsd: Usd;
    /** Swaps on their way, in the order they are sent; recentSwaps: those that ended in the last day, newest first. */
    activeSwaps: RealSwap[];
    recentSwaps: RealSwap[];
  } | null;
  /** Off the real book, for whoever may use it: what waits there (unread messages, trades to approve) and whether
   * crypto is on, so the app can show it while you look at Stocks. */
  realBook?: { unread: number; approvals: number; cryptoOn: boolean };
};

// The stocks risk quiz, your stock level and the access tiers (docs/stocks-plan.md section 4). Stocks only: crypto
// has no customer level (decision 18). These work without the Alpaca key.

/** What a stock or fund is, for the access tiers: an index fund or ETF, a single stock (or any other fund), or a leveraged or inverse fund. */
export type StockKind = 'fund' | 'stock' | 'leveraged';
/** Access for stocks: Training wheels or Standard from your level, or God mode. */
export type StockAccess = 'training' | 'standard' | 'god';
/** One quiz question and its three answers, least risky first. */
export type QuizQuestion = { id: string; text: string; answers: { id: string; text: string }[] };
/** One of the five levels as it applies to stocks: the same names as RiskLevel, with a stocks "for who" line. */
export type StockLevel = { id: RiskLevelId; name: string; forWho: string; access: 'training' | 'standard' };
/** An access tier. null: no cap on a holding, or no daily count. `placeholderFields` wait for the owner's OK. */
export type StockTier = { id: StockAccess; name: string; summary: string; kinds: StockKind[]; holdingCapPct: number | null; tradesPerDayPerHolding: number | null; placeholderFields: string[] };
/** GET /stocks/levels: the quiz, the five levels for stocks and the three tiers. `placeholder`: the quiz and these numbers wait for the owner's OK. */
export type StockLevels = { placeholder: boolean; quiz: QuizQuestion[]; levels: StockLevel[]; tiers: StockTier[] };
/** God mode: off, or on (from askedAt; onAt is the same time). */
export type GodMode = { status: 'off' | 'on'; askedAt: Iso | null; onAt: Iso | null };
/** GET /stocks/profile. level null: the quiz isn't taken yet (Training wheels). Stocks only: crypto has no customer level. */
export type StockProfile = { level: RiskLevelId | null; suggested: RiskLevelId | null; why: string | null; quizAt: Iso | null; levelAt: Iso | null; access: StockAccess; godMode: GodMode };

// Stock mixes (docs/stocks-plan.md section 5): Osprey's five mixes and Your own stock mix. A run keeps its own book
// (cash and shares, from its fills) on the paper account it started on; hand orders only use the free cash and shares.

/** Which part of a mix a holding is in: gain protection moves part of the stocks part to T-bills. */
export type StockPart = 'stocks' | 'bonds' | 'tbills';
/** One holding of a mix: a symbol and its whole-percent share. */
export type StockHolding = { symbol: string; pct: number };
/** A mix's settings. protectPct: how much of the stocks part moves to T-bills when the S&P 500 is below its 200-day
 * average (0, 25, 50, 75 or 100). dropGuardPct: 0 (off) or a fall from the high that also turns protection on.
 * bandPct: how far a holding may drift from its target, as a percent of the target, before the mix rebalances.
 * bandPoints: 0 for the monthly rebalance with bandPct; above 0 (Osprey's mixes, the lab's rule), checked once a month
 * and traded back only when a holding is more than that many points off its share. */
export type StockMixSettings = { holdings: StockHolding[]; protectPct: number; dropGuardPct: number; bandPct: number; bandPoints: number };
/** One past drop: how far the mix fell from its high, and the S&P 500 (the lab's stand-in) over the same drop, in %. */
export type StockMixFall = { name: string; pct: number; sp500Pct: number };
/** An Osprey mix's past, from the lab's runs on stand-in funds (`from` to `to`, costs on): falls in each listed drop,
 * its worst real fall, its bad stretch (worst fall in 1 of 20 simulated histories), its return a year after costs
 * next to the S&P 500's, and how often it traded. Past results: they promise nothing. */
export type StockMixHistory = {
  from: string;
  to: string;
  falls: StockMixFall[];
  worstFallPct: number;
  badStretchPct: number;
  returnPct: number;
  sp500ReturnPct: number;
  tradesPerYear: number;
};
/** One of Osprey's stock mixes (GET /stocks/mixes). `placeholder`: its shares wait for the lab. `history`: its past
 * figures, null when the lab has none. */
export type StockMix = {
  slug: string;
  name: string;
  level: RiskLevelId;
  version: number;
  summary: string;
  howItWorks: string[];
  risks: string[];
  benchmark: string;
  holdings: (StockHolding & { name: string; part: StockPart })[];
  settings: StockMixSettings;
  lossLimitPct: number;
  placeholder: boolean;
  history: StockMixHistory | null;
};
/** A holding in a run's book. valueUsd and nowPct are null when there's no price (or the run is stopped). */
export type StockMixHolding = { symbol: string; name: string; qty: number; valueUsd: Usd | null; nowPct: number | null; targetPct: number };
/** A stock mix you run (GET /stocks/subscriptions). mix is a slug from /stocks/mixes, or "own-stocks" (own: true).
 * owner "real": it runs with real money. pausedReason: user, loss_limit, disconnected or real_money_off. A stopped run shows no book: its shares and cash became yours. */
export type StockSubscription = {
  id: string;
  mix: string;
  name: string;
  own: boolean;
  version: number;
  owner: StockOwner;
  ownerName: string;
  mode: 'approve' | 'auto';
  allocationUsd: Usd;
  valueUsd: Usd | null;
  cashUsd: Usd;
  holdings: StockMixHolding[];
  settings: StockMixSettings;
  status: 'active' | 'paused' | 'stopped';
  pausedReason: string | null;
  lossLimitPct: number;
  createdAt: Iso;
  lastRebalanceAt: Iso | null;
  lastRebalanceWhy: string | null;
  waitingRebalanceId: string | null;
  nextCheckAt: Iso | null;
  /** null: off. */
  autoTopUp: AutoTopUp | null;
};
/** POST /stocks/subscriptions. settings and testId are for Your own stock mix only (a finished test of the same
 * settings). lossLimitPct: 5 to 95; the mix's own by default. */
export type StockSubscriptionRequest = {
  mix: string;
  allocationUsd: Usd;
  mode?: 'approve' | 'auto';
  settings?: StockMixSettings;
  testId?: string;
  lossLimitPct?: number;
  realMoney?: boolean;
  /** Your own stock mix only. */
  name?: string;
};
/** PATCH /stocks/subscriptions/{id}. Resuming starts the loss limit from the value then. name: your own stock mix
 * only ('' takes it off). */
/** autoTopUp null turns it off. */
export type StockSubscriptionChange = { paused?: boolean; mode?: 'approve' | 'auto'; lossLimitPct?: number; allocationUsd?: Usd; autoTopUp?: AutoTopUpChange; name?: string };
/** One trade of a rebalance. Sells are by qty (usd is an estimate), buys by usd (qty null). status is its order's
 * (as StockOrder.status), or refused or skipped (never sent), or null (not sent yet). */
export type StockLeg = { symbol: string; side: Side; usd: Usd; qty: number | null; status: string | null };
/** A rebalance a mix wants (GET /stocks/rebalances), or a stock rule's trades (kind 'rule': subscriptionId is the
 * rule's id and mixName its name). It waits for your OK until expiresAt (15 minutes before the close), unless the mix
 * or rule trades on its own. statusReason says why it ended as it did. */
export type StockRebalance = {
  id: string;
  subscriptionId: string;
  kind: 'mix' | 'rule';
  mixName: string;
  /** The run's stock account: "real" means its trades use real money. */
  owner: StockOwner;
  createdAt: Iso;
  expiresAt: Iso;
  why: string;
  mode: 'approve' | 'auto';
  status: 'waiting' | 'placing' | 'done' | 'skipped' | 'expired' | 'failed';
  statusReason: string | null;
  legs: StockLeg[];
};
/** One line of a Test it first result: where it ended, its yearly return, and its worst drop (a positive percent,
 * from the high on worstDropFrom to the low on worstDropTo). */
export type StockTestMeasures = { endUsd: Usd; yearlyPct: number; worstDropPct: number; worstDropFrom: Iso; worstDropTo: Iso };
/** How a mix would have done on real past prices (hypothetical), against the S&P 500 (SPY, bought and held). Dates
 * are New York session dates (YYYY-MM-DD). points: weekly values of each, starting at startUsd. shortHistory: the
 * holdings whose prices start late, which shorten the test. costBps: the trading cost assumed per trade. */
export type StockTestResult = {
  from: Iso;
  to: Iso;
  years: number;
  startUsd: Usd;
  mix: StockTestMeasures;
  sp500: StockTestMeasures;
  points: { at: Iso; mix: number; sp500: number }[];
  shortHistory: { symbol: string; since: Iso }[];
  trades: number;
  costBps: number;
};
/** Test it first (POST /stocks/tests {settings}, GET /stocks/tests/{id}): Your own stock mix's settings run on real
 * past prices, in about a minute. The same settings asked again within a day give the same test back. result is set
 * when done; error (the reason, to show as it is) when failed. A finished test (done or failed) lets the mix start. */
export type StockTest = {
  id: string;
  status: 'waiting' | 'running' | 'done' | 'failed';
  settings: StockMixSettings;
  createdAt: Iso;
  result: StockTestResult | null;
  error: string | null;
};
/** A stock rule's settings (StockRuleRequest without its name, mode and test). symbols: 1 to 10 (one for
 * buy_at_price), upper case. params: by RuleTemplate['params'] key (GET /stocks/rules/templates); an optional one
 * turned off is left out. allocationUsd: the money for a rule that buys (at least 100); 0 for take_profit and
 * trailing_stop, which sell only your own shares. */
export type StockRuleSettings = { template: Rule['template']; symbols: string[]; params: Record<string, number>; allocationUsd: Usd };
/** One open buy of a stock rule: buyPrice is its real fill price, boughtOn its New York date. stopPrice and
 * takeProfitPrice (null when off) are the closes that sell it, in today's prices (splits applied). */
export type StockRuleLot = { symbol: string; qty: number; buyPrice: number; boughtOn: Iso; stopPrice: number; takeProfitPrice: number | null };
/** A stock rule you made (GET /stocks/rules), checked once a day on closing prices. A rule that buys keeps its own
 * book: valueUsd (null when a price is missing, or stopped), cashUsd, holdings and its open buys (lots). Take profit
 * and Trailing stop keep none (allocationUsd 0): yourShares are your own free shares they watch. pausedReason: user
 * or disconnected. A stopped rule shows no book and no shares: its shares and cash became yours. */
export type StockRule = {
  id: string;
  template: Rule['template'];
  name: string;
  symbols: string[];
  params: Record<string, number>;
  mode: 'approve' | 'auto';
  status: 'active' | 'paused' | 'stopped';
  pausedReason: string | null;
  owner: StockOwner;
  ownerName: string;
  allocationUsd: Usd;
  valueUsd: Usd | null;
  cashUsd: Usd;
  holdings: { symbol: string; qty: number; valueUsd: Usd | null }[];
  lots: StockRuleLot[];
  yourShares: { symbol: string; qty: number }[];
  createdAt: Iso;
  lastTradeAt: Iso | null;
  waitingRebalanceId: string | null;
  autoTopUp: AutoTopUp | null;
  nextCheckAt: Iso | null;
};
/** POST /stocks/rules: testId is a finished Test it first (done or failed) of exactly these settings. name: the
 * default name when left out. */
export type StockRuleRequest = StockRuleSettings & { name?: string; mode?: 'approve' | 'auto'; testId: string; realMoney?: boolean };
/** PATCH /stocks/rules/{id}: pause (a trade waiting for your OK is skipped), resume, switch mode, or change the money
 * of a rule that buys (autoTopUp null turns it off). Settings never change: DELETE /stocks/rules/{id} stops the rule
 * (nothing is sold) and a new one can be made. */
export type StockRuleChange = { mode?: 'approve' | 'auto'; paused?: boolean; allocationUsd?: Usd; autoTopUp?: AutoTopUpChange };
/** Test it first for a stock rule (POST /stocks/rules/tests {rule}, GET /stocks/rules/tests/{id}), as StockTest. The
 * result's "mix" line is the rule's; it starts with allocationUsd, or 10,000 USD of the watched shares for a rule that
 * only sells. */
export type StockRuleTest = {
  id: string;
  status: 'waiting' | 'running' | 'done' | 'failed';
  rule: StockRuleSettings;
  createdAt: Iso;
  result: StockTestResult | null;
  error: string | null;
};
