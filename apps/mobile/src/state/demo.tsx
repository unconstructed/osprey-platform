import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TradeCoin } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { newPaperAccount, placeOrder, type OrderResult, type PaperAccount, type Side } from '../lib/paper';
import { STALE_MS, usePrices } from './prices';

// The Demo account: pretend money, kept on this device only.

const KEY = 'osprey.demo.v1';

type DemoState = {
  /** Null while it loads from the device. */
  account: PaperAccount | null;
  trade: (order: { coin: TradeCoin; side: Side; usd: number }) => OrderResult;
  reset: () => void;
};

const DemoContext = createContext<DemoState | null>(null);

function parse(raw: string | null): PaperAccount | null {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as PaperAccount;
    return typeof a.cash === 'number' && typeof a.startUsd === 'number' && Array.isArray(a.fills) && a.qty ? a : null;
  } catch {
    return null;
  }
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();

export function DemoProvider({ children }: { children: ReactNode }) {
  const { quotes, updatedAt } = usePrices();
  const [account, setAccount] = useState<PaperAccount | null>(null);
  // The latest account, so two quick trades never both start from the same one.
  const latest = useRef<PaperAccount | null>(null);

  const save = useCallback((next: PaperAccount) => {
    latest.current = next;
    setAccount(next);
    AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((raw) => parse(raw))
      .catch(() => null)
      .then((stored) => {
        if (latest.current) return;
        if (stored) {
          latest.current = stored;
          setAccount(stored);
        } else save(newPaperAccount(new Date()));
      });
  }, [save]);

  const trade = useCallback<DemoState['trade']>(
    (order) => {
      const current = latest.current;
      if (!current) return { ok: false, reason: 'Your demo account is still loading.' };
      if (updatedAt === null || Date.now() - updatedAt > STALE_MS) {
        return { ok: false, reason: 'Live prices are offline, so nothing was traded.' };
      }
      const result = placeOrder(current, order, quotes[order.coin]?.price ?? NaN, new Date(), newId());
      if (result.ok) save(result.account);
      return result;
    },
    [quotes, updatedAt, save],
  );

  const reset = useCallback(() => save(newPaperAccount(new Date())), [save]);

  const value = useMemo(() => ({ account, trade, reset }), [account, trade, reset]);
  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo(): DemoState {
  const state = useContext(DemoContext);
  if (!state) throw new Error('useDemo needs a DemoProvider');
  return state;
}
