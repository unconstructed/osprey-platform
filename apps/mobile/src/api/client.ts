import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  Account,
  ActivityEntry,
  Approval,
  ApprovalResult,
  Bank,
  Health,
  HistoryPoint,
  HoldMix,
  HoldMixPreview,
  InboxMessage,
  Limits,
  Me,
  Permission,
  Prices,
  RecurringBuy,
  RiskLevel,
  RiskLevelId,
  Rule,
  RuleTemplate,
  Strategy,
  SubmitResult,
  Subscription,
  TradeCoin,
  TradeRequest,
  TradeResponse,
} from '@osprey/shared';
import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';

// The Osprey API (docs/alpha-spec.md, section 12): one typed function per endpoint. Every request carries this
// device's id; on the web, when logged in with Privy, also the Privy access token. Failures throw ApiError, whose
// message is written for the customer and can be shown as is.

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

/** This device's id: a UUID made once and kept on the device. Pretend money only, so this is enough for Demo. */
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

async function send(method: Method, path: string, body?: unknown): Promise<Response> {
  if (!API_BASE) throw new ApiError(0, 'no_server', NO_SERVER);
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Device-Id': await getDeviceId() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = tokenGetter ? await tokenGetter().catch(() => null) : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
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

/** One JSON request. Throws ApiError. */
export async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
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
  /** Needed to subscribe to a strategy above your risk level. */
  confirmAboveLevel?: boolean;
};
export type SubscriptionPatch = Partial<Pick<Subscription, 'mode' | 'settings' | 'allocationUsd' | 'lossLimitPct' | 'status'>>;

export type RuleRequest = { template: Rule['template']; name?: string; params: Rule['params']; mode: Mode };
export type RulePatch = Partial<RuleRequest> & { status?: Rule['status'] };

export type RecurringRequest = Pick<RecurringBuy, 'coin' | 'usd' | 'every' | 'mode'> & { weekday?: number | null; hourUtc?: number | null };
export type RecurringPatch = Partial<RecurringRequest> & { status?: RecurringBuy['status'] };

export type HoldMixPatch = Partial<Pick<HoldMix, 'enabled' | 'cryptoSharePct' | 'btcSplitPct' | 'bandPct' | 'capPer30d' | 'resetDays' | 'mode'>>;
export type HoldMixPreviewRequest = { cryptoSharePct: number; btcSplitPct: number; bandPct?: 30 | 50 };

/** A cap left out or null is no cap (your own limits, if any, still apply). `strategy`: also cover the coins of the
 * strategy you are subscribing to now, so its starting position fills at once. */
export type PermissionGrant = { maxPerTradeUsd?: number | null; maxPerDayUsd?: number | null; strategy?: string };
export type BankLinkRequest = { name: string; last4: string };
export type TestSignalRequest = { strategy: string; coin: TradeCoin; targetShare: number; reason?: string };

// ---------------------------------------------------------------------------------------------------------------
// Endpoints (all under /api).

export const getHealth = () => request<Health>('GET', '/health');

export const getMe = () => request<Me>('GET', '/me');
/** Raising your level needs `confirmAbove: true` (the API says so with code confirm_needed). */
export const setRiskLevel = (level: RiskLevelId, confirmAbove = false) => request<Me>('PUT', '/me/risk-level', { level, confirmAbove });
export const setLimits = (limits: Partial<Limits>) => request<Me>('PUT', '/me/limits', limits);
export const pauseEverything = () => request<Me>('POST', '/me/pause');
export const resumeTrading = () => request<Me>('POST', '/me/resume');

export const getRiskLevels = () => request<RiskLevel[]>('GET', '/risk-levels');
export const getPrices = () => request<Prices>('GET', '/prices');

export const getAccount = () => request<Account>('GET', '/account');
export const resetAccount = () => request<Account>('POST', '/account/reset');
export const getAccountHistory = (range: HistoryRange) => request<HistoryPoint[]>('GET', `/account/history${q({ range })}`);

/** A hand trade in the free pool. `all: true` on a sell sells everything held. */
export const trade = (order: TradeRequest) => request<TradeResponse>('POST', '/trades', order);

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

export const getHoldMix = () => request<HoldMix>('GET', '/hold-mix');
export const saveHoldMix = (patch: HoldMixPatch) => request<HoldMix>('PUT', '/hold-mix', patch);
export const previewHoldMix = (body: HoldMixPreviewRequest) => request<HoldMixPreview>('POST', '/hold-mix/preview', body);
/** One rebalance now, in the mix's mode. */
export const rebalanceHoldMix = () => request<{ results: SubmitResult[] }>('POST', '/hold-mix/rebalance');

export const getPermission = () => request<Permission>('GET', '/permission');
export const grantPermission = (caps: PermissionGrant = {}) => request<Permission>('POST', '/permission/grant', caps);
export const revokePermission = () => request<Permission>('POST', '/permission/revoke');

export const getBank = () => request<Bank>('GET', '/bank');
export const linkBank = (body: BankLinkRequest) => request<Bank>('POST', '/bank/link', body);
export const unlinkBank = () => request<Bank>('DELETE', '/bank/link');
/** Pretend ACH: pending for a short while, then the cash arrives. */
export const deposit = (usd: number) => request<Bank>('POST', '/bank/deposit', { usd });
/** Pretend ACH: the cash leaves the account at once and the transfer completes later. */
export const withdraw = (usd: number) => request<Bank>('POST', '/bank/withdraw', { usd });
/** "Add cash with a card (pretend)": instant. */
export const addCashByCard = (usd: number) => request<Bank>('POST', '/bank/card', { usd });

export const getInbox = (page: Paging = {}) => request<InboxMessage[]>('GET', `/inbox${q(page)}`);
export const markRead = (id: string) => request<InboxMessage[]>('POST', `/inbox/${seg(id)}/read`);
export const markAllRead = () => request<InboxMessage[]>('POST', '/inbox/read-all');

/** Every fill as CSV text (the first line says it's pretend money). */
export async function getTaxExportCsv(): Promise<string> {
  const res = await send('GET', '/tax-export.csv');
  return res.text();
}
export const TAX_EXPORT_FILENAME = 'osprey-pretend-trades.csv';

// Developer tools: only when Me.devTools is true (the API has DEV_TOOLS=1).
/** A fake engine signal, sent to every default-settings subscriber of the strategy. */
export const devTestSignal = (body: TestSignalRequest) => request<{ accepted: number }>('POST', '/dev/test-signal', body);
/** Completes every pending pretend bank transfer now. */
export const devFinishTransfers = () => request<Bank>('POST', '/dev/finish-transfers');

