import { TRADE_COINS, type TradeCoin } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

import { fetchQuote, type Quote } from '../lib/coinbase';
import type { Prices } from '../lib/paper';

// Live prices for every coin, refreshed every 20 seconds and shared by all screens.

const REFRESH_MS = 20_000;
/** Older than this, prices are too stale to trade on. */
export const STALE_MS = 90_000;

export type Quotes = Partial<Record<TradeCoin, Quote>>;
type PriceData = { quotes: Quotes; updatedAt: number | null; offline: boolean };
type PriceState = PriceData & {
  /** No prices yet, and none have failed: show skeletons. */
  loading: boolean;
  /** The browser says there is no network (web only; always false on phones). */
  browserOffline: boolean;
  /** A fetch is running now (at most about 10 seconds: each request times out). */
  fetching: boolean;
  /** Fetch prices now. Does nothing while a fetch is already running (see `fetching`). */
  retry: () => void;
};

const PricesContext = createContext<PriceState>({
  quotes: {},
  updatedAt: null,
  offline: false,
  loading: true,
  browserOffline: false,
  fetching: false,
  retry: () => undefined,
});

const WEB = Platform.OS === 'web';
const browserIsOffline = () => WEB && typeof navigator !== 'undefined' && navigator.onLine === false;

export function PricesProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<PriceData>({ quotes: {}, updatedAt: null, offline: false });
  const [browserOffline, setBrowserOffline] = useState(browserIsOffline);
  const [fetching, setFetching] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setFetching(true);
    try {
      const results = await Promise.allSettled(TRADE_COINS.map(fetchQuote));
      if (!alive.current) return;
      setData((prev) => {
        const quotes = { ...prev.quotes };
        let got = 0;
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            quotes[TRADE_COINS[i]] = r.value;
            got++;
          }
        });
        return { quotes, updatedAt: got > 0 ? Date.now() : prev.updatedAt, offline: got === 0 };
      });
    } finally {
      running.current = false;
      if (alive.current) setFetching(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive.current = false;
      clearInterval(id);
    };
  }, [load]);

  // On the web, follow the browser's online state and fetch the moment it's back.
  useEffect(() => {
    if (!WEB || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const online = () => {
      setBrowserOffline(false);
      load();
    };
    const offline = () => setBrowserOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  }, [load]);

  const retry = useCallback(() => {
    load();
  }, [load]);

  const value = useMemo<PriceState>(
    () => ({ ...data, loading: data.updatedAt === null && !data.offline, browserOffline, fetching, retry }),
    [data, browserOffline, fetching, retry],
  );
  return <PricesContext.Provider value={value}>{children}</PricesContext.Provider>;
}

export const usePrices = () => useContext(PricesContext);

export function pricesOf(quotes: Quotes): Prices {
  const out: Prices = {};
  for (const [coin, q] of Object.entries(quotes) as [TradeCoin, Quote][]) out[coin] = q.price;
  return out;
}
