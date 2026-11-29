import { TRADE_COINS, type TradeCoin } from '@osprey/shared';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { fetchQuote, type Quote } from '../lib/coinbase';
import type { Prices } from '../lib/paper';

// Live prices for every coin, refreshed every 20 seconds and shared by all screens.

const REFRESH_MS = 20_000;
/** Older than this, prices are too stale to trade on. */
export const STALE_MS = 90_000;

export type Quotes = Partial<Record<TradeCoin, Quote>>;
type PriceState = { quotes: Quotes; updatedAt: number | null; offline: boolean };

const PricesContext = createContext<PriceState>({ quotes: {}, updatedAt: null, offline: false });

export function PricesProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PriceState>({ quotes: {}, updatedAt: null, offline: false });

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const results = await Promise.allSettled(TRADE_COINS.map(fetchQuote));
      if (!alive) return;
      setState((prev) => {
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
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  return <PricesContext.Provider value={state}>{children}</PricesContext.Provider>;
}

export const usePrices = () => useContext(PricesContext);

export function pricesOf(quotes: Quotes): Prices {
  const out: Prices = {};
  for (const [coin, q] of Object.entries(quotes) as [TradeCoin, Quote][]) out[coin] = q.price;
  return out;
}
