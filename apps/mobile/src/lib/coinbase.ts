import type { TradeCoin } from '@osprey/shared';

import type { Candle } from './paper';

// Live prices from Coinbase's public exchange feed: free, no key, and it allows
// browsers. Public limit: about 10 requests a second per device.

const API = 'https://api.exchange.coinbase.com';
/** Coinbase returns at most 300 bars per request. */
const MAX_BARS = 300;

export type Quote = { price: number; open24h: number };

export const change24hPct = (q: Quote) => (q.price / q.open24h - 1) * 100;

/** `/products/{id}/stats`: `last` is the latest trade, `open` the price 24 hours ago. */
export function parseStats(json: unknown): Quote | null {
  const o = json as { last?: unknown; open?: unknown } | null;
  const price = Number(o?.last);
  const open24h = Number(o?.open);
  return price > 0 && open24h > 0 ? { price, open24h } : null;
}

/** `/products/{id}/candles` rows are [time, low, high, open, close, volume], newest first. */
export function parseCandles(json: unknown): Candle[] {
  if (!Array.isArray(json)) return [];
  const bars: Candle[] = [];
  for (const row of json) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const t = Number(row[0]);
    const close = Number(row[4]);
    if (Number.isFinite(t) && close > 0) bars.push({ t, close });
  }
  return bars.sort((a, b) => a.t - b.t);
}

/** A request that hasn't answered in this long is given up, so one stalled call can't freeze prices. */
export const TIMEOUT_MS = 10_000;

/**
 * GET `path` as JSON. Rejects after `timeoutMs` even if the request never answers:
 * the request is aborted, and the race covers any fetch that ignores the abort.
 */
export async function getJson(path: string, timeoutMs = TIMEOUT_MS): Promise<unknown> {
  const abort = typeof AbortController === 'undefined' ? null : new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort?.abort();
      reject(new Error('Coinbase took too long to answer'));
    }, timeoutMs);
  });
  const request = (async () => {
    const res = await fetch(`${API}${path}`, abort ? { signal: abort.signal } : undefined);
    if (!res.ok) throw new Error(`Coinbase answered ${res.status}`);
    return res.json() as Promise<unknown>;
  })();
  // The loser of the race may reject later; nobody is listening by then.
  request.catch(() => undefined);
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchQuote(coin: TradeCoin): Promise<Quote> {
  const quote = parseStats(await getJson(`/products/${coin}-USD/stats`));
  if (!quote) throw new Error(`No price for ${coin}`);
  return quote;
}

const iso = (sec: number) => new Date(sec * 1000).toISOString();

/** Bars of `granularity` seconds from `start` to `end` (unix seconds), oldest first. */
export async function fetchCandles(coin: TradeCoin, granularity: number, start: number, end: number): Promise<Candle[]> {
  const byTime = new Map<number, Candle>();
  for (let from = start; from < end; from += MAX_BARS * granularity) {
    const to = Math.min(end, from + MAX_BARS * granularity);
    const path = `/products/${coin}-USD/candles?granularity=${granularity}&start=${iso(from)}&end=${iso(to)}`;
    for (const bar of parseCandles(await getJson(path))) byTime.set(bar.t, bar);
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}
