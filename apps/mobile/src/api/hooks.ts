import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { useToast } from '../state/toast';
import { ApiError, currentBook, getAccount, getApprovals, getInbox, getRealCrypto, getRealMoney, getStockAccount, getStockLevels, getStockMixes, getStockProfile, getStockRebalances, getStockRules, getStockRuleTemplates, getStockSubscriptions, inBook, setBook, toApiError, type Book } from './client';
import { CRYPTO_AT } from '../lib/realMoney';

// Reading the API from screens: useApi(key, fn) keeps one shared copy of each answer (by key), so two screens
// asking for 'account' share one request and one result. invalidate('account') refetches it wherever it is shown.
// After a change, call run(fn, { invalidates }) from useRun(): it shows a failure as a toast.
// Each answer belongs to a book (client.ts): each book's are kept under their own keys, each fetched in its own book
// whenever it runs, and switching books (switchBook) forgets them all. So real money and paper money never mix.

/** What can be invalidated. A cache key is one of these, or one plus ':' and its parameters ('strategy:dip-buy-btc'). */
export type ApiKey =
  | 'me'
  | 'account'
  | 'history'
  | 'activity'
  | 'coins'
  | 'approvals'
  | 'strategies'
  | 'strategy'
  | 'subscriptions'
  | 'rules'
  | 'ruleTemplates'
  | 'recurring'
  | 'permission'
  | 'inbox'
  | 'prices'
  | 'priceHistory'
  | 'riskLevels'
  | 'health'
  | 'stocks'
  | 'stockOrders'
  | 'stockSearch'
  | 'stockQuotes'
  | 'stockHistory'
  | 'stockLevels'
  | 'stockProfile'
  | 'stockMixes'
  | 'stockSubscriptions'
  | 'stockRebalances'
  | 'stockRecurring'
  | 'stockTest'
  | 'stockRules'
  | 'stockRuleTemplates'
  | 'stockRuleTest'
  | 'broker'
  | 'brokerLinks'
  | 'accountHistory'
  | 'realMoney'
  | 'transfers'
  | 'realCrypto';
export type CacheKey = ApiKey | `${ApiKey}:${string}`;

export const POLL = { coins: 600_000, prices: 15_000, approvals: 20_000, stockRebalances: 20_000, inbox: 20_000, account: 30_000, me: 30_000, swaps: 4_000 } as const;

export type Snapshot = { data: unknown; error: ApiError | undefined; fetching: boolean };
type Entry = {
  book: Book;
  key: CacheKey;
  snap: Snapshot;
  fn: () => Promise<unknown>;
  subs: Set<() => void>;
  /** How many of them asked for this book by name (Account shows both sides): a switch keeps its answer. */
  named: number;
  inflight: Promise<void> | null;
  again: boolean;
  gen: number;
};

const NOTHING: Snapshot = { data: undefined, error: undefined, fetching: false };
const entries = new Map<string, Entry>();

const baseOf = (key: string) => key.split(':', 1)[0];
/** Where a book's answer is kept: the person's own under its key, another book's under 'real|' or 'paper|' + key. */
const slotOf = (book: Book, key: CacheKey) => (book === 'own' ? key : `${book}|${key}`);

function entryFor(key: CacheKey, book: Book): Entry {
  const slot = slotOf(book, key);
  let e = entries.get(slot);
  if (!e) {
    e = { book, key, snap: NOTHING, fn: () => Promise.resolve(undefined), subs: new Set(), named: 0, inflight: null, again: false, gen: 0 };
    entries.set(slot, e);
  }
  return e;
}

function update(e: Entry, patch: Partial<Snapshot>) {
  e.snap = { ...e.snap, ...patch };
  e.subs.forEach((notify) => notify());
}

/**
 * Fetch `key` now. A fetch already running is reused; with `fresh` (after a change) it then runs once more, since
 * it may have started before the change.
 */
function load(slot: string, fresh = true): Promise<void> {
  const e = entries.get(slot);
  if (!e) return Promise.resolve();
  if (e.inflight) {
    if (!fresh) return e.inflight;
    e.again = true;
    return e.inflight.then(() => entries.get(slot)?.inflight ?? undefined);
  }
  const gen = e.gen;
  update(e, { fetching: true });
  // Always in the entry's own book, whichever book is shown when it runs (a poll may fire mid-switch).
  let started: Promise<unknown>;
  try {
    started = inBook(e.book, e.fn);
  } catch (err) {
    started = Promise.reject(err);
  }
  e.inflight = started
    .then(
      (data) => {
        if (gen === e.gen) update(e, { data, error: undefined, fetching: false });
      },
      (err: unknown) => {
        if (gen === e.gen) update(e, { error: toApiError(err), fetching: false });
      },
    )
    .finally(() => {
      e.inflight = null;
      if (gen !== e.gen) update(e, { fetching: false });
      if (e.again) {
        e.again = false;
        if (e.subs.size > 0) void load(slot);
      }
    });
  return e.inflight;
}

/** Refetch every shown hook whose key is one of `keys` ('strategy' also refetches 'strategy:<slug>'). */
export function invalidate(...keys: ApiKey[]): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const [slot, e] of entries) if (keys.includes(baseOf(e.key) as ApiKey) && e.subs.size > 0) jobs.push(load(slot));
  return Promise.all(jobs).then(() => undefined);
}

/** Refetch everything shown (after Pause everything, say). */
export function invalidateAll(): Promise<void> {
  const jobs: Promise<void>[] = [];
  for (const [slot, e] of entries) if (e.subs.size > 0) jobs.push(load(slot));
  return Promise.all(jobs).then(() => undefined);
}

/** Forget every answer (the user changed: logged in or out) and refetch what is shown. `keep` keeps showing those
 * keys' old answers until the new ones arrive. */
export function resetApiCache(keep: CacheKey[] = []): void {
  for (const [slot, e] of entries) {
    e.gen++;
    e.again = false;
    if (!keep.includes(e.key)) update(e, { data: undefined, error: undefined });
    if (e.subs.size > 0) {
      // A request for the old user may still be running: start over once it is done.
      if (e.inflight) e.again = true;
      else void load(slot);
    }
  }
}

// The book shown (client.ts keeps it for the requests): screens follow it through useBook.
const bookSubs = new Set<() => void>();
const subscribeBook = (notify: () => void) => {
  bookSubs.add(notify);
  return () => {
    bookSubs.delete(notify);
  };
};

/** The book the screens show now. */
export function useBook(): Book {
  return useSyncExternalStore(subscribeBook, currentBook);
}

/** True in the paper account. */
export const usePaper = (): boolean => useBook() === 'paper';
/** Where the crypto shown trades, in words: the wallet on Base, or their own Coinbase. */
export const useCryptoAt = () => CRYPTO_AT[useBook() === 'coinbase' ? 'coinbase' : 'real'];

/**
 * Show another book: every answer is forgotten (a request still running is dropped when it ends) and the screens
 * fetch the new book's, except those shown for a book asked for by name. `primed`: answers already fetched in the new
 * book (the session's /me), shown at once.
 */
export function switchBook(next: Book, primed: Partial<Record<CacheKey, unknown>> = {}): void {
  if (next === currentBook()) return;
  setBook(next);
  for (const e of entries.values()) {
    if (e.named > 0) continue;
    e.gen++;
    // A request still running is dropped when it ends; then, if still shown, it is fetched again.
    e.again = e.inflight !== null;
    update(e, { data: undefined, error: undefined, fetching: false });
  }
  for (const [key, data] of Object.entries(primed)) update(entryFor(key as CacheKey, next), { data });
  bookSubs.forEach((notify) => notify());
}

/** Show `key` somewhere: fetches it now, and `notify` hears every change until the returned stop is called. `named`:
 * this book was asked for by name, so it stays when the app shows another one. */
export function watch(key: CacheKey, fn: () => Promise<unknown>, notify: () => void, book: Book = currentBook(), named = false): () => void {
  const e = entryFor(key, book);
  e.subs.add(notify);
  if (named) e.named++;
  e.fn = fn;
  void load(slotOf(book, key), false);
  return () => {
    e.subs.delete(notify);
    if (named) e.named--;
  };
}

/** The current answer for `key` in `book` (the same object until it changes). */
export function snapshotOf(key: CacheKey, book: Book = currentBook()): Snapshot {
  return entries.get(slotOf(book, key))?.snap ?? NOTHING;
}

export type ApiQuery<T> = {
  data: T | undefined;
  /** The last request's failure (data, if any, is from before it). Show error.message. */
  error: ApiError | undefined;
  /** No data yet and it's being fetched: show Loading. */
  loading: boolean;
  /** Any request running, also a background refresh. */
  refreshing: boolean;
  refresh: () => Promise<void>;
};

/**
 * One API read, shared by key. `key` must name everything `fn` depends on ('strategy:' + slug); null skips it.
 * Fetches when first shown, on refresh(), on invalidate(<its base key>) and every `pollMs`. `book` reads that one
 * whichever the app shows.
 */
export function useApi<T>(key: CacheKey | null, fn: () => Promise<T>, opts: { pollMs?: number; book?: Book } = {}): ApiQuery<T> {
  const { pollMs } = opts;
  const named = opts.book !== undefined;
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  const shown = useBook();
  const book = opts.book ?? shown;
  const subscribe = useCallback((notify: () => void) => (key ? watch(key, () => fnRef.current(), notify, book, named) : () => undefined), [key, book, named]);
  const snap = useSyncExternalStore(subscribe, () => (key ? snapshotOf(key, book) : NOTHING));

  useEffect(() => {
    if (!key || !pollMs) return;
    const id = setInterval(() => void load(slotOf(book, key), false), pollMs);
    return () => clearInterval(id);
  }, [key, pollMs, book]);

  const refresh = useCallback(() => (key ? load(slotOf(book, key)) : Promise.resolve()), [key, book]);
  const data = snap.data as T | undefined;
  return {
    data,
    error: snap.error,
    loading: key !== null && data === undefined && (snap.fetching || snap.error === undefined),
    refreshing: snap.fetching,
    refresh,
  };
}

/** The crypto account: your wallet on Base as Osprey's books have it (or your paper cash and coins), refreshed every
 * 30 seconds. */
export const useAccount = () => useApi('account', getAccount, { pollMs: POLL.account });
/** Your Alpaca account (cash, holdings, market hours), refreshed every 30 seconds. Its error is 503 stocks_off while
 * the server has no Alpaca key, 403 real_money_needed until real money for stocks is on, and in the paper account 403
 * paper_account_needed until an Alpaca paper account is connected (trade/stocks.ts). */
export const useStockAccount = () => useApi('stocks', getStockAccount, { pollMs: POLL.account });
/** The stocks quiz, the five levels for stocks and the three access tiers. Fetched once: they don't change. */
export const useStockLevels = () => useApi('stockLevels', getStockLevels);
/** Your stock level, your access and God mode. Not polled. */
export const useStockProfile = () => useApi('stockProfile', getStockProfile);
/** Osprey's five stock mixes. Fetched once: the catalog doesn't change while the app is open. */
export const useStockMixes = () => useApi('stockMixes', getStockMixes);
/** Your stock mixes (running, paused, the last few stopped), refreshed every 30 seconds while shown. */
export const useStockSubscriptions = () => useApi('stockSubscriptions', getStockSubscriptions, { pollMs: POLL.account });
/** The five stock rule templates. Fetched once: they don't change while the app is open. */
export const useStockRuleTemplates = () => useApi('stockRuleTemplates', getStockRuleTemplates);
/** Your stock rules (active, paused, the last few deleted), refreshed every 30 seconds while shown. */
export const useStockRules = () => useApi('stockRules', getStockRules, { pollMs: POLL.account });
/** Your stock mixes' and rules' rebalances, newest first (waiting, placing and the last few over), refreshed every 20 seconds:
 * a run is "Trading now" while one of its rebalances is placing. */
export const useStockRebalances = () => useApi('stockRebalances', () => getStockRebalances(), { pollMs: POLL.stockRebalances });
/** Stock mix and rule trades waiting for your OK, refreshed every 20 seconds. */
export const useWaitingRebalances = () => useApi('stockRebalances:waiting', () => getStockRebalances('waiting'), { pollMs: POLL.stockRebalances });
/** Real money for stocks: your switch, caps and use ({ available: false } for anyone who can't use it). Refreshed
 * every 30 seconds, like the stock account it decides. */
export const useRealMoney = () => useApi('realMoney', getRealMoney, { pollMs: POLL.account });
/** Real money for crypto (`on`: the Crypto side): the switch, the caps, the wallet and the swaps, refreshed every 30
 * seconds, and every 4 while a swap is on its way. */
export function useRealCrypto(on = true) {
  const key = on ? 'realCrypto' : null;
  const active = (useApi(key, getRealCrypto).data?.crypto?.activeSwaps.length ?? 0) > 0;
  return useApi(key, getRealCrypto, { pollMs: active ? POLL.swaps : POLL.account });
}
/** For whoever may use real crypto, while Stocks shows (`on`): what waits on the real book (unread messages, trades to approve) and
 * whether crypto is on, from GET /real-money, refreshed every 20 seconds. undefined otherwise. */
export function useRealBookWaiting(on: boolean) {
  return useApi(on ? 'realCrypto' : null, getRealCrypto, { pollMs: POLL.inbox }).data?.realBook;
}
/** Approvals waiting for a yes or no, refreshed every 20 seconds. */
export const usePendingApprovals = () => useApi('approvals:pending', () => getApprovals('pending'), { pollMs: POLL.approvals });
/** The inbox (newest 50), refreshed every 20 seconds. */
export const useInbox = () => useApi('inbox', () => getInbox(), { pollMs: POLL.inbox });

/** What a message in the inbox may mean changed on the server while the app looked elsewhere: an Auto fill, a
 * loss-limit pause, an expired approval, a finished transfer. */
export const AFTER_INBOX_NEWS: ApiKey[] = [
  'me', 'account', 'history', 'activity', 'approvals', 'subscriptions', 'rules', 'recurring', 'permission',
  'stocks', 'stockOrders', 'stockRebalances', 'stockSubscriptions', 'stockRules', 'stockRecurring', 'realMoney',
  'realCrypto',
];

/** What connecting or disconnecting your own paper account changes: the stock account shown, and every stock mix and
 * rule in it (disconnecting stops them and skips their waiting trades). */
export const AFTER_BROKER_CHANGE: ApiKey[] = [
  'broker', 'stocks', 'accountHistory', 'activity', 'inbox', 'stockOrders', 'stockRebalances', 'stockSubscriptions', 'stockRules',
];

/** What turning real money on or off changes: where new stock orders go (the stock account shown), and the
 * real-money mixes, rules and recurring buys it stops and the trades it skips. */
export const AFTER_REAL_MONEY_CHANGE: ApiKey[] = [
  'realMoney', 'stocks', 'accountHistory', 'activity', 'inbox', 'stockOrders', 'stockRebalances', 'stockSubscriptions', 'stockRules',
  'stockRecurring',
];

/** What turning real money for crypto on or off changes: the switch, queued swaps cancelled, a catch-up after
 * turning on, the loss limits preset the first time, and Activity. */
export const AFTER_REAL_CRYPTO_CHANGE: ApiKey[] = [
  'realCrypto', 'me', 'account', 'activity', 'inbox', 'approvals', 'subscriptions', 'rules', 'recurring', 'permission',
];

/** True when the newest inbox message is one not seen before (not on the first load). */
export function isInboxNews(seenNewestId: string | null | undefined, newestId: string | null | undefined): boolean {
  return seenNewestId !== undefined && newestId !== undefined && newestId !== seenNewestId;
}

/**
 * Keeps the screens in step with what happens on the server on its own (Auto fills, loss-limit pauses, expiries,
 * transfers): each one writes an inbox message, and the inbox is polled, so a new message refetches what is shown.
 */
export function useServerNews(): void {
  const inbox = useInbox();
  const newest = inbox.data ? (inbox.data[0]?.id ?? null) : undefined;
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (newest === undefined) return;
    if (isInboxNews(seen.current, newest)) void invalidate(...AFTER_INBOX_NEWS);
    seen.current = newest;
  }, [newest]);
}

export type RunOptions = {
  /** Refetched after the call, whether it worked or not (a failed approve still changes the list). */
  invalidates?: ApiKey[];
  /** A toast to show when it worked. */
  success?: string;
};

/**
 * Changes through the API. `const { run, busy } = useRun();` then
 * `const result = await run(() => api.trade(order), { invalidates: ['account', 'activity'] })`:
 * the result, or undefined after showing the error as a toast.
 */
export function useRun() {
  const toast = useToast();
  const [pending, setPending] = useState(0);
  const run = useCallback(
    async <T>(fn: () => Promise<T>, opts: RunOptions = {}): Promise<T | undefined> => {
      setPending((n) => n + 1);
      try {
        const result = await fn();
        if (opts.success) toast.show(opts.success, 'success');
        return result;
      } catch (e) {
        toast.show(toApiError(e).message, 'error');
        return undefined;
      } finally {
        setPending((n) => n - 1);
        if (opts.invalidates?.length) void invalidate(...opts.invalidates);
      }
    },
    [toast],
  );
  return { run, busy: pending > 0 };
}

/** For tests: forget every key. */
export function clearApiCacheForTests(): void {
  entries.clear();
  setBook('own');
}
