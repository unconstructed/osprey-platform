import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  Account,
  AccountMove,
  ActivityEntry,
  Approval,
  ApprovalResult,
  AutoTopUpChange,
  Bank,
  BrokerLinks,
  BrokerStatus,
  Coins,
  Health,
  HistoryPoint,
  InboxMessage,
  Limits,
  Me,
  Permission,
  PriceHistory,
  PriceRange,
  Prices,
  RealCryptoStatus,
  RealMoney,
  RealMoneyCapsRequest,
  RealMoneyRequest,
  RealMoneyStatus,
  RealTradeResponse,
  RecurringBuy,
  StockRecurringBuy,
  RiskLevel,
  RiskLevelId,
  Rule,
  RuleTemplate,
  MarketHours,
  StockAccount,
  StockHistory,
  StockLevels,
  StockMix,
  StockMixSettings,
  StockOrder,
  StockOrderRequest,
  StockProfile,
  StockQuote,
  StockRebalance,
  StockRule,
  StockRuleChange,
  StockRuleRequest,
  StockRuleSettings,
  StockRuleTest,
  StockSubscription,
  StockSubscriptionChange,
  StockSubscriptionRequest,
  StockTest,
  Strategy,
  Subscription,
  TradeCoin,
  TradeRequest,
  TradeResponse,
} from '@osprey/shared';
import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';

// The Osprey API (docs/alpha-spec.md, section 12): one typed function per endpoint. Every request carries this
// device's id; on the web, when logged in with Privy, also the Privy access token; on the real or paper book
// also the book header, from one place (bookHeaders). Failures throw ApiError, whose message is written for the
// customer and can be shown as is.

/** A failed request. `status` 0 means the API was never reached. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const CANT_REACH = "Can't reach Osprey right now. Check your connection and try again.";
const NO_SERVER = "Can't reach Osprey right now: this version of the app doesn't know where the server is.";
const SERVER_TROUBLE = 'Something went wrong at Osprey. Please try again in a moment.';
const TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------------------------------------------
// Where the API is.

/**
 * The API's base URL, ending in /api. EXPO_PUBLIC_API_URL wins (a bare origin gets /api added). Else on the web the
 * page's own origin + /api, or http://localhost:8000/api when the page comes from the Expo dev server (port 8081).
 * Else (a phone build without EXPO_PUBLIC_API_URL) null: the app says it can't reach Osprey.
 */
export function resolveApiBase(envUrl: string | undefined, platform: string, page?: { origin: string; port: string }): string | null {
  const env = envUrl?.trim();
  if (env) {
    const url = env.replace(/\/+$/, '');
    return /^https?:\/\/[^/]+$/.test(url) ? `${url}/api` : url;
  }
  if (platform !== 'web' || !page) return null;
  if (page.port === '8081') return 'http://localhost:8000/api';
  return `${page.origin}/api`;
}

function pageLocation(): { origin: string; port: string } | undefined {
  const loc = (globalThis as { location?: { origin?: string; port?: string } }).location;
  return loc?.origin ? { origin: loc.origin, port: loc.port ?? '' } : undefined;
}

// Read once: Expo inlines EXPO_PUBLIC_* at build time.
export const API_BASE: string | null = resolveApiBase(process.env.EXPO_PUBLIC_API_URL, Platform.OS, pageLocation());

// ---------------------------------------------------------------------------------------------------------------
// Who is asking.

const DEVICE_KEY = 'osprey.device.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let devicePromise: Promise<string> | null = null;

/** This device's id: a UUID made once and kept on the device. The API shows nothing for it: every screen needs a login. */
export function getDeviceId(): Promise<string> {
  devicePromise ??= (async () => {
    const stored = await AsyncStorage.getItem(DEVICE_KEY).catch(() => null);
    if (stored && UUID.test(stored)) return stored;
    const id = randomUUID();
    await AsyncStorage.setItem(DEVICE_KEY, id).catch(() => undefined);
    return id;
  })();
  return devicePromise;
}

type TokenGetter = () => Promise<string | null>;
let tokenGetter: TokenGetter | null = null;

/** Set by the session: Privy's access-token getter while logged in on the web, else null. */
export function setAccessTokenGetter(getter: TokenGetter | null): void {
  tokenGetter = getter;
}

// ---------------------------------------------------------------------------------------------------------------
// Which book: 'own' is the person's own login, whose stocks live in their own Alpaca account; 'real' is their real
// money for crypto (the Crypto side; the owner and invited customers), which the server keeps as its own book (realcrypto/gate.py)
// behind the X-Osprey-Book: real header. The header goes only to the routes the server allows on it
// (main.REAL_ROUTES). Stocks never get it. Anything else is refused here, before it is sent. 'paper' is the person's
// paper account (pretend.py), a separate account on the server for crypto and stocks alike: every request carries it.
// 'coinbase' is crypto in their own connected Coinbase, one more book like 'real' (coinbase/gate.py).

export type Book = 'own' | 'real' | 'coinbase' | 'paper';
/** The two books with real crypto. */
export type CryptoBook = 'real' | 'coinbase';
export const BOOK_HEADER = 'X-Osprey-Book';
/** The first path segment of every route the real book may use (services/api main.REAL_ROUTES). */
export const REAL_PATHS: ReadonlySet<string> = new Set([
  'health', 'me', 'risk-levels', 'prices', 'account', 'trades', 'activity', 'inbox', 'tax-export.csv', 'strategies',
  'subscriptions', 'approvals', 'permission', 'rules', 'recurring', 'real-money',
]);
/** Routes with their own account in both modes: stocks (the owner's real-money stocks are on the Privy login). */
export const OWN_ACCOUNT_PATHS: ReadonlySet<string> = new Set(['stocks', 'brokers']);
export const NOT_ON_REAL_MONEY = "That isn't part of crypto.";

/** The book's headers for `path` (as passed to request, '/account?x=1'). Throws for a route the real book can't use. */
export function bookHeaders(book: Book, path: string): Record<string, string> {
  if (book === 'own') return {};
  if (book === 'paper') return { [BOOK_HEADER]: 'paper' };
  const first = path.replace(/^\/+/, '').split(/[/?]/, 1)[0];
  if (REAL_PATHS.has(first)) return { [BOOK_HEADER]: book };
  if (OWN_ACCOUNT_PATHS.has(first)) return {};
  throw new ApiError(403, 'not_on_real_money', NOT_ON_REAL_MONEY);
}

let book: Book = 'own';

/** Set by the session (through hooks.switchBook) when the mode changes. */
export function setBook(next: Book): void {
  book = next;
}
export function currentBook(): Book {
  return book;
}
/** Runs `fn` with `b` as the book of every request it starts at once (a request reads the book before it waits). */
export function inBook<T>(b: Book, fn: () => T): T {
  const before = book;
  book = b;
  try {
    return fn();
  } finally {
    book = before;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Requests.

/** The ApiError for a failed response: the API's {"error": {code, message}}, or a plain message if it has none. */
export function parseApiError(status: number, body: unknown): ApiError {
  const err = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  if (err && typeof err.message === 'string' && err.message) {
    return new ApiError(status, typeof err.code === 'string' ? err.code : 'error', err.message);
  }
  if (status === 401) return new ApiError(status, 'signed_out', 'Please sign in again.');
  if (status === 404) return new ApiError(status, 'not_found', "We couldn't find that.");
  return new ApiError(status, status >= 500 ? 'server_error' : 'error', SERVER_TROUBLE);
}

/** Anything thrown, as an ApiError with a customer-safe message. */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  return new ApiError(0, 'network', CANT_REACH);
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function send(method: Method, path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<Response> {
  // Read before the first wait, so the request keeps the book it was started in.
  const forBook = bookHeaders(book, path);
  if (!API_BASE) throw new ApiError(0, 'no_server', NO_SERVER);
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Device-Id': await getDeviceId(), ...forBook };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = tokenGetter ? await tokenGetter().catch(() => null) : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort.signal,
    });
  } catch {
    throw new ApiError(0, 'network', CANT_REACH);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const json = await res.json().catch(() => null);
    throw parseApiError(res.status, json);
  }
  return res;
}

/** One JSON request. Throws ApiError. `timeoutMs`: longer for a request the server takes long to answer. */
export async function request<T>(method: Method, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  const res = await send(method, path, body, timeoutMs);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, 'bad_response', SERVER_TROUBLE);
  }
}

const q = (params: Record<string, string | number | undefined>) => {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};
const seg = encodeURIComponent;

// ---------------------------------------------------------------------------------------------------------------
// Request bodies the shared types don't name.

export type Paging = { limit?: number; before?: string };
export type HistoryRange = '1d' | '1w' | '1m' | 'all';
export type Mode = 'auto' | 'approve';

export type SubscribeRequest = {
  strategy: string;
  allocationUsd: number;
  mode: Mode;
  settings?: Record<string, number>;
  lossLimitPct?: number;
  feeBudgetPct?: number;
  /** Your own mix only. */
  name?: string;
};
/** name: your own mix only ('' takes it off). */
export type SubscriptionPatch = Partial<Pick<Subscription, 'mode' | 'settings' | 'allocationUsd' | 'lossLimitPct' | 'feeBudgetPct' | 'status' | 'name'>> & { autoTopUp?: AutoTopUpChange };

export type RuleRequest = { template: Rule['template']; name?: string; coins: TradeCoin[]; params: Rule['params']; mode: Mode };
/** Params are merged into the rule's; null turns an optional setting off. */
export type RulePatch = Partial<Omit<RuleRequest, 'params'>> & { params?: Record<string, number | null>; status?: Rule['status'] };

export type RecurringRequest = Pick<RecurringBuy, 'coin' | 'usd' | 'every' | 'mode'> & { weekday?: number | null; hourUtc?: number | null };
export type RecurringPatch = Partial<RecurringRequest> & { status?: RecurringBuy['status'] };

/** A cap left out or null is no cap (your own limits, if any, still apply). A grant covers every coin we trade. */
export type PermissionGrant = { maxPerTradeUsd?: number | null; maxPerDayUsd?: number | null };

// ---------------------------------------------------------------------------------------------------------------
// Endpoints (all under /api).

export const getHealth = () => request<Health>('GET', '/health');

export const getMe = () => request<Me>('GET', '/me');
export const setLimits = (limits: Partial<Limits>) => request<Me>('PUT', '/me/limits', limits);
export const pauseEverything = () => request<Me>('POST', '/me/pause');
export const resumeTrading = () => request<Me>('POST', '/me/resume');

export const getRiskLevels = () => request<RiskLevel[]>('GET', '/risk-levels');
export const getPrices = () => request<Prices>('GET', '/prices');

/** The coins the paper account trades: every coin Coinbase prices in US dollars, featured first, with names. */
export const getCoins = () => request<Coins>('GET', '/coins');
/** Starts the paper account again: 10,000 USD of paper cash, nothing held or running. */
export const resetAccount = () => request<Account>('POST', '/account/reset');
/** Money added to the paper account: the week's and month's change leaves it out. Real money has none here. */
export const getTransfers = () => request<Bank>('GET', '/bank').then((b) => b.transfers);
/** More paper cash, there at once. */
export const addPaperCash = (usd: number) => request<Account>('POST', '/account/cash', { usd });
export const getAccount = () => request<Account>('GET', '/account');
export const getAccountHistory = (range: HistoryRange) => request<HistoryPoint[]>('GET', `/account/history${q({ range })}`);
/** A coin's closing prices over a day, week, month or year (Coinbase's, kept by the server a while). */
export const getPriceHistory = (coin: TradeCoin, range: PriceRange) => request<PriceHistory>('GET', `/prices/${coin}/history${q({ range })}`);

/** A hand trade in the free pool. `all: true` on a sell sells everything held. */
export const trade = (order: TradeRequest) => request<TradeResponse>('POST', '/trades', order);
/** A hand swap on the real book: queued, then sent to Base by the server (follow it in GET /real-money). Needs a new
 * UUID `idempotencyKey` per Review; the same key again answers the same swap. */
export const realTrade = (order: TradeRequest & { idempotencyKey: string }) => request<RealTradeResponse>('POST', '/trades', order);

// Stocks: your own Alpaca account.
export const getMarketHours = () => request<MarketHours>('GET', '/stocks/market');
/** Up to 20 stocks and funds by symbol or name, with prices; an empty search gives popular ones, funds first. */
export const searchStocks = (query: string) => request<StockQuote[]>('GET', `/stocks/search${q({ q: query })}`);
export const getStockQuotes = (symbols: string[]) => request<StockQuote[]>('GET', `/stocks/quotes${q({ symbols: symbols.join(',') })}`);
export const getStockHistory = (symbol: string, range: PriceRange) => request<StockHistory>('GET', `/stocks/${seg(symbol)}/history${q({ range })}`);
/** The paper account's cash, holdings and the market's hours, as the broker reports them. */
export const getStockAccount = () => request<StockAccount>('GET', '/stocks/account');
/** Money in and out of that account and its trades, as the broker has them. */
export const getStockAccountHistory = () => request<AccountMove[]>('GET', '/stocks/account-history');
/** A market order in dollars. Placed while the market is closed, it waits for the open. */
export const placeStockOrder = (order: StockOrderRequest) => request<StockOrder>('POST', '/stocks/orders', order);
export const getStockOrders = () => request<StockOrder[]>('GET', '/stocks/orders');
/** Your own Alpaca paper account: connected or not. */
export const getBrokerStatus = () => request<BrokerStatus>('GET', '/brokers/alpaca');
/** Where to send you: Alpaca's own sign-in page (paper accounts). Alpaca brings you back to the server. */
export const startAlpacaConnect = () => request<{ url: string }>('POST', '/brokers/alpaca/connect');
export const disconnectAlpaca = () => request<BrokerStatus>('DELETE', '/brokers/alpaca');
/** Invited customers: where to send you to connect your own real-money (live) Alpaca account. 404 if not invited. */
export const startAlpacaLiveConnect = () => request<{ url: string }>('POST', '/brokers/alpaca/live/connect');
/** Forgets your real-money Alpaca account, and turns real money off first. */
export const disconnectAlpacaLive = () => request<BrokerStatus>('DELETE', '/brokers/alpaca/live');
/** Your own broker, through SnapTrade: the ones to pick from, and those connected with their cash and holdings. */
export const getBrokerLinks = () => request<BrokerLinks>('GET', '/brokers/linked');
/** Money in and out of one of its accounts and its trades. SnapTrade reads them about once a day. */
export const getLinkedHistory = (link: string, account: string) => request<AccountMove[]>('GET', `/brokers/linked/${seg(link)}/accounts/${seg(account)}/history`);
/** Where to send you: the connect page for that broker. `reconnect`: a connection that stopped working. */
export const connectBroker = (broker: string, reconnect?: string) => request<{ url: string }>('POST', '/brokers/linked/connect', { broker, reconnect });
/** Your real-money stock orders go to this account, or no longer do. Real money for stocks turns off first. */
export const tradeStocksAt = (link: string, account: string, on: boolean) => request<{ ok: boolean }>('POST', `/brokers/linked/${seg(link)}/stocks`, { account, on });
export const disconnectBroker = (id: string) => request<{ ok: boolean }>('DELETE', `/brokers/linked/${seg(id)}`);
/** Real money for stocks: the owner and invited customers (anyone else gets { available: false } and nothing more). */
export const getRealMoney = () => request<RealMoney>('GET', '/stocks/real-money');
/** Turns it on (confirm must be exactly "REAL MONEY") or off. Off stops the real-money mixes, rules and recurring buys. */
export const setRealMoney = (body: RealMoneyRequest) => request<RealMoneyStatus>('POST', '/stocks/real-money', body);
/** Your own caps, at most the server's; a cap left out or null goes back to the server's. */
export const setRealMoneyCaps = (body: RealMoneyCapsRequest) =>
  request<RealMoneyStatus>('POST', '/stocks/real-money/caps', body);
/** Real money for crypto: on the real book its switch, caps, wallet and swaps; elsewhere { allowed, crypto: null }. */
export const getRealCrypto = () => request<RealCryptoStatus>('GET', '/real-money');
/** Turns real money for crypto on (confirm exactly "REAL MONEY"; the server checks the wallet and Osprey's key) or off. */
/** Turning on checks the wallet and Osprey's key on Base and at Privy first, which can take a while: up to 90 s. */
export const REAL_CRYPTO_TIMEOUT_MS = 90_000;
export const setRealCrypto = (body: RealMoneyRequest) =>
  request<RealCryptoStatus>('POST', '/real-money/crypto', body, body.on ? REAL_CRYPTO_TIMEOUT_MS : undefined);

// Your stock level and access (docs/stocks-plan.md section 4). Stocks only; these work without the Alpaca key.
/** The quiz, the five levels for stocks and the three access tiers: the same for everyone. */
export const getStockLevels = () => request<StockLevels>('GET', '/stocks/levels');
/** Your stock level (null until the quiz is taken), your access and God mode. */
export const getStockProfile = () => request<StockProfile>('GET', '/stocks/profile');
/** Every question's answer id, by question id. Sets your stock level to what the quiz suggests (a retake too). */
export const takeStockQuiz = (answers: Record<string, string>) => request<StockProfile>('POST', '/stocks/quiz', { answers });
/** Any of the five levels, once the quiz is taken. */
export const setStockLevel = (level: RiskLevelId) => request<StockProfile>('PUT', '/stocks/profile/level', { level });
/** `typed` must read "I understand". God mode turns on at once. */
export const askForGodMode = (typed: string) => request<StockProfile>('POST', '/stocks/profile/god-mode', { typed });
/** Turns God mode off at once. */
export const cancelGodMode = () => request<StockProfile>('DELETE', '/stocks/profile/god-mode');

// Stock mixes (docs/stocks-plan.md section 5): Osprey's five mixes and Your own stock mix, each run keeping its own
// book on the paper account it started on. The catalog works without the Alpaca key; starting needs it.
/** Osprey's five stock mixes, in level order. */
export const getStockMixes = () => request<{ mixes: StockMix[] }>('GET', '/stocks/mixes').then((r) => r.mixes);
/** Your stock mixes: running and paused ones, then the last few stopped. */
export const getStockSubscriptions = () => request<{ subscriptions: StockSubscription[] }>('GET', '/stocks/subscriptions').then((r) => r.subscriptions);
/** Starts a mix with stock cash kept for it. Your own stock mix needs its settings and a finished Test it first. */
export const startStockMix = (body: StockSubscriptionRequest) => request<StockSubscription>('POST', '/stocks/subscriptions', body);
/** Pause (a waiting rebalance is skipped), resume, switch how it trades or change its loss limit. */
export const updateStockMix = (id: string, change: StockSubscriptionChange) => request<StockSubscription>('PATCH', `/stocks/subscriptions/${seg(id)}`, change);
/** Stops it. Nothing is sold: its shares and cash become yours. */
export const stopStockMix = (id: string) => request<StockSubscription>('DELETE', `/stocks/subscriptions/${seg(id)}`);
/** Your stock mixes' rebalances, newest first; 'waiting' for the ones waiting for your OK. */
export const getStockRebalances = (status?: StockRebalance['status']) =>
  request<{ rebalances: StockRebalance[] }>('GET', `/stocks/rebalances${q({ status })}`).then((r) => r.rebalances);
/** Sends the rebalance's sells now; its buys follow when they fill. A late or refused approve throws ApiError. */
export const approveRebalance = (id: string) => request<StockRebalance>('POST', `/stocks/rebalances/${seg(id)}/approve`);
export const skipRebalance = (id: string) => request<StockRebalance>('POST', `/stocks/rebalances/${seg(id)}/skip`);
/** Test it first: these settings on real past prices, in about a minute. Ask again for the result with getStockTest. */
export const requestStockTest = (settings: StockMixSettings) => request<StockTest>('POST', '/stocks/tests', { settings });
export const getStockTest = (id: string) => request<StockTest>('GET', `/stocks/tests/${seg(id)}`);

// Stock rules (docs/stocks-plan.md section 7): five templates checked once a day on closing prices. A rule that buys
// keeps its own money and book; Take profit and Trailing stop sell only your own shares. Settings never change.
/** The five templates (every range a placeholder), in the RuleTemplate shape. Units: '%', 'days' (trading days),
 * 'usd', 'price' (a share's price) and ''. */
export const getStockRuleTemplates = () => request<RuleTemplate[]>('GET', '/stocks/rules/templates');
/** Your stock rules: active and paused ones, newest first, then the last few deleted. */
export const getStockRules = () => request<{ rules: StockRule[] }>('GET', '/stocks/rules').then((r) => r.rules);
/** Makes a rule after a finished Test it first (done or failed) of exactly these settings and money. */
export const createStockRule = (body: StockRuleRequest) => request<StockRule>('POST', '/stocks/rules', body);
/** Pause (a trade waiting for your OK is skipped), resume, or switch how it trades. */
export const updateStockRule = (id: string, change: StockRuleChange) => request<StockRule>('PATCH', `/stocks/rules/${seg(id)}`, change);
/** Deletes it for good. Nothing is sold: a rule's book becomes yours. */
export const deleteStockRule = (id: string) => request<StockRule>('DELETE', `/stocks/rules/${seg(id)}`);
/** Test it first for a rule: its settings and money on real past prices, in about a minute. */
export const requestStockRuleTest = (rule: StockRuleSettings) => request<StockRuleTest>('POST', '/stocks/rules/tests', { rule });
export const getStockRuleTest = (id: string) => request<StockRuleTest>('GET', `/stocks/rules/tests/${seg(id)}`);

export const getActivity = (page: Paging = {}) => request<ActivityEntry[]>('GET', `/activity${q(page)}`);

export const getStrategies = () => request<Strategy[]>('GET', '/strategies');
export const getStrategy = (slug: string) => request<Strategy>('GET', `/strategies/${seg(slug)}`);

export const getSubscriptions = () => request<Subscription[]>('GET', '/subscriptions');
export const subscribe = (body: SubscribeRequest) => request<Subscription>('POST', '/subscriptions', body);
export const updateSubscription = (id: string, patch: SubscriptionPatch) => request<Subscription>('PATCH', `/subscriptions/${seg(id)}`, patch);
/** Stops it; the sleeve goes back to the free pool. */
export const stopSubscription = (id: string) => request<{ ok: boolean }>('DELETE', `/subscriptions/${seg(id)}`);

export const getApprovals = (status?: Approval['status']) => request<Approval[]>('GET', `/approvals${q({ status })}`);
/** A failed or late approve throws ApiError (the approval is saved as failed or expired: fetch the list again). */
export const approve = (id: string) => request<ApprovalResult>('POST', `/approvals/${seg(id)}/approve`);
export const skip = (id: string) => request<ApprovalResult>('POST', `/approvals/${seg(id)}/skip`);

export const getRuleTemplates = () => request<RuleTemplate[]>('GET', '/rules/templates');
export const getRules = () => request<Rule[]>('GET', '/rules');
export const createRule = (body: RuleRequest) => request<Rule>('POST', '/rules', body);
export const updateRule = (id: string, patch: RulePatch) => request<Rule>('PATCH', `/rules/${seg(id)}`, patch);
export const deleteRule = (id: string) => request<{ ok: boolean }>('DELETE', `/rules/${seg(id)}`);

export const getRecurring = () => request<RecurringBuy[]>('GET', '/recurring');
export const createRecurring = (body: RecurringRequest) => request<RecurringBuy>('POST', '/recurring', body);
export const updateRecurring = (id: string, patch: RecurringPatch) => request<RecurringBuy>('PATCH', `/recurring/${seg(id)}`, patch);
export const deleteRecurring = (id: string) => request<{ ok: boolean }>('DELETE', `/recurring/${seg(id)}`);

/** realMoney: true when the screen showed REAL MONEY for it (new ones only; a recurring buy keeps its account). */
export type StockRecurringRequest = Pick<StockRecurringBuy, 'symbol' | 'usd' | 'every' | 'mode'> & { weekday?: number | null; realMoney?: boolean };
export type StockRecurringPatch = Partial<Omit<StockRecurringRequest, 'realMoney'>> & { status?: StockRecurringBuy['status'] };
export const getStockRecurring = () => request<StockRecurringBuy[]>('GET', '/stocks/recurring');
export const createStockRecurring = (body: StockRecurringRequest) => request<StockRecurringBuy>('POST', '/stocks/recurring', body);
export const updateStockRecurring = (id: string, patch: StockRecurringPatch) =>
  request<StockRecurringBuy>('PATCH', `/stocks/recurring/${seg(id)}`, patch);
export const deleteStockRecurring = (id: string) => request<{ ok: boolean }>('DELETE', `/stocks/recurring/${seg(id)}`);
/** Sends the run waiting for your OK as a market order. */
export const approveStockRecurring = (id: string) =>
  request<{ orderId: string; recurring: StockRecurringBuy }>('POST', `/stocks/recurring/${seg(id)}/approve`);
export const skipStockRecurring = (id: string) => request<StockRecurringBuy>('POST', `/stocks/recurring/${seg(id)}/skip`);

export const getPermission = () => request<Permission>('GET', '/permission');
export const grantPermission = (caps: PermissionGrant = {}) => request<Permission>('POST', '/permission/grant', caps);
export const revokePermission = () => request<Permission>('POST', '/permission/revoke');

export const getInbox = (page: Paging = {}) => request<InboxMessage[]>('GET', `/inbox${q(page)}`);
export const markRead = (id: string) => request<InboxMessage[]>('POST', `/inbox/${seg(id)}/read`);
export const markAllRead = () => request<InboxMessage[]>('POST', '/inbox/read-all');

/** Every fill as CSV text (the first line says what it covers). */
export async function getTaxExportCsv(): Promise<string> {
  const res = await send('GET', '/tax-export.csv');
  return res.text();
}
/** The real book's file (headed "Real money on Base mainnet"). */
export const PAPER_TAX_EXPORT_FILENAME = 'osprey-paper-trades.csv';
export const REAL_TAX_EXPORT_FILENAME = 'osprey-real-trades.csv';


