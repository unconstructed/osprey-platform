import type { Quote, TradeCoin } from '@osprey/shared';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { getPrices, type ApiError } from '../api/client';
import { POLL, useApi } from '../api/hooks';

// Live prices for every coin, from the API (GET /prices: Coinbase's feed, as the server trades on it), refreshed
// every 15 seconds and shared by all screens.

/** Older than this, prices are too stale to trade on (the server refuses). */
export const STALE_MS = 90_000;

export type Quotes = Partial<Record<TradeCoin, Quote>>;
type PriceState = {
  quotes: Quotes;
  /** When the server last got prices (ms since 1970), or null if never. */
  updatedAt: number | null;
  /** The last request failed, or the server has no prices at all. */
  offline: boolean;
  /** Too old to trade on (the server says so, or they couldn't be fetched): trades will be refused. */
  stale: boolean;
  error: ApiError | undefined;
};

const NONE: PriceState = { quotes: {}, updatedAt: null, offline: false, stale: true, error: undefined };
const PricesContext = createContext<PriceState>(NONE);

export function PricesProvider({ children }: { children: ReactNode }) {
  const { data, error } = useApi('prices', getPrices, { pollMs: POLL.prices });
  const value = useMemo<PriceState>(() => {
    const quotes = data?.quotes ?? {};
    const updatedAt = data?.updatedAt ? Date.parse(data.updatedAt) : null;
    const offline = !!error || Object.keys(quotes).length === 0;
    return { quotes, updatedAt, offline, stale: !data || data.stale || offline, error };
  }, [data, error]);
  return <PricesContext.Provider value={value}>{children}</PricesContext.Provider>;
}

export const usePrices = () => useContext(PricesContext);

/** Just the price of each coin. */
export type PriceMap = Partial<Record<TradeCoin, number>>;

export function pricesOf(quotes: Quotes): PriceMap {
  const out: PriceMap = {};
  for (const [coin, q] of Object.entries(quotes) as [TradeCoin, Quote][]) out[coin] = q.price;
  return out;
}
