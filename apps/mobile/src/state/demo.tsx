import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TradeCoin } from '@osprey/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { newPaperAccount, placeOrder, type OrderResult, type PaperAccount, type Side } from '../lib/paper';
import { STALE_MS, usePrices } from './prices';

// The Demo account: pretend money, kept on this device only.

const KEY = 'osprey.demo.v1';

type DemoState = {
  /** Null while it loads from the device (or if reading it failed). */
  account: PaperAccount | null;
  trade: (order: { coin: TradeCoin; side: Side; usd: number }) => OrderResult;
  reset: () => void;
  /**
   * The device couldn't be read. The stored account is kept; nothing new is made over it.
   * Cleared once an account is in hand (read back, or a new one started with reset).
   */
  loadFailed: boolean;
  retryLoad: () => void;
  /** The last change couldn't be saved on the device. Cleared by the next save that works. */
  saveFailed: boolean;
  retrySave: () => void;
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
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  // The latest account, so two quick trades never both start from the same one.
  const latest = useRef<PaperAccount | null>(null);

  const persist = useCallback((next: PaperAccount) => {
    AsyncStorage.setItem(KEY, JSON.stringify(next)).then(
      () => {
        if (latest.current === next) setSaveFailed(false);
      },
      () => {
        if (latest.current === next) setSaveFailed(true);
      },
    );
  }, []);

  const save = useCallback(
    (next: PaperAccount) => {
      latest.current = next;
      setAccount(next);
      setLoadFailed(false);
      persist(next);
    },
    [persist],
  );

  const load = useCallback(() => {
    AsyncStorage.getItem(KEY).then(
      (raw) => {
        setLoadFailed(false);
        if (latest.current) return;
        // Nothing stored (or unreadable): first use, so open a new account.
        const stored = parse(raw);
        if (stored) {
          latest.current = stored;
          setAccount(stored);
        } else save(newPaperAccount(new Date()));
      },
      // The device didn't answer. Never make a new account over one that may be there.
      () => {
        if (!latest.current) setLoadFailed(true);
      },
    );
  }, [save]);

  useEffect(() => {
    load();
  }, [load]);

  const retrySave = useCallback(() => {
    if (latest.current) persist(latest.current);
  }, [persist]);

  const trade = useCallback<DemoState['trade']>(
    (order) => {
      const current = latest.current;
      if (!current && loadFailed) {
        // Ask the device again, so trying again soon can work.
        load();
        return { ok: false, reason: "Nothing was traded: this device's storage isn't answering. Try again soon." };
      }
      if (!current) return { ok: false, reason: 'Your Demo account is opening. Try again in a second.' };
      if (updatedAt === null || Date.now() - updatedAt > STALE_MS) {
        return { ok: false, reason: 'Nothing was traded: prices are offline. Try again soon.' };
      }
      const result = placeOrder(current, order, quotes[order.coin]?.price ?? NaN, new Date(), newId());
      if (result.ok) save(result.account);
      return result;
    },
    [quotes, updatedAt, save, loadFailed, load],
  );

  const reset = useCallback(() => save(newPaperAccount(new Date())), [save]);

  const value = useMemo(
    () => ({ account, trade, reset, loadFailed, retryLoad: load, saveFailed, retrySave }),
    [account, trade, reset, loadFailed, load, saveFailed, retrySave],
  );
  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo(): DemoState {
  const state = useContext(DemoContext);
  if (!state) throw new Error('useDemo needs a DemoProvider');
  return state;
}
