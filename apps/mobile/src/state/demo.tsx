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
  /**
   * The device couldn't be read, so this account lives in memory only and isn't saved
   * (the stored one is never written over). Cleared once a read works or reset starts over.
   */
  loadFailed: boolean;
  /**
   * Reads the device again. If it answers with a stored account, that account comes back
   * (in place of the in-memory one); if nothing is stored, the in-memory one is saved.
   */
  retryLoad: () => void;
  /** The last change couldn't be saved on the device. Cleared by the next save that works. */
  saveFailed: boolean;
  retrySave: () => void;
  /** Saves and reads that failed this session. Each one goes up by one, so the UI can say so every time, retries included. */
  saveFailures: number;
  loadFailures: number;
  /**
   * Goes up by one each time a retry opens the stored account in place of the one in
   * memory, so the UI can treat its trades as old ones and say the in-memory ones went.
   */
  reopened: number;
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
  const [saveFailures, setSaveFailures] = useState(0);
  const [loadFailures, setLoadFailures] = useState(0);
  const [reopened, setReopened] = useState(0);
  // The latest account, so two quick trades never both start from the same one.
  const latest = useRef<PaperAccount | null>(null);
  // False until the device has been read (or the person starts over): until then a save
  // could write over an account that is stored but couldn't be read.
  const canSave = useRef(false);

  const persist = useCallback((next: PaperAccount) => {
    AsyncStorage.setItem(KEY, JSON.stringify(next)).then(
      () => {
        if (latest.current === next) setSaveFailed(false);
      },
      () => {
        if (latest.current !== next) return;
        setSaveFailed(true);
        setSaveFailures((n) => n + 1);
      },
    );
  }, []);

  const save = useCallback(
    (next: PaperAccount) => {
      latest.current = next;
      setAccount(next);
      if (canSave.current) persist(next);
    },
    [persist],
  );

  const load = useCallback(() => {
    AsyncStorage.getItem(KEY).then(
      (raw) => {
        // Already reading and saving normally: nothing to do.
        if (canSave.current) return;
        canSave.current = true;
        setLoadFailed(false);
        const stored = parse(raw);
        if (stored) {
          if (latest.current) setReopened((n) => n + 1);
          latest.current = stored;
          setAccount(stored);
        } else {
          // Nothing stored (or unreadable): first use, or keep the in-memory account.
          const next = latest.current ?? newPaperAccount(new Date());
          latest.current = next;
          setAccount(next);
          persist(next);
        }
      },
      // The device didn't answer. Open an account in memory so Demo still works, but
      // don't save it: a stored account may be there and must not be written over.
      () => {
        if (canSave.current) return;
        setLoadFailed(true);
        setLoadFailures((n) => n + 1);
        if (!latest.current) {
          const next = newPaperAccount(new Date());
          latest.current = next;
          setAccount(next);
        }
      },
    );
  }, [persist]);

  useEffect(() => {
    load();
  }, [load]);

  const retrySave = useCallback(() => {
    if (latest.current && canSave.current) persist(latest.current);
  }, [persist]);

  const trade = useCallback<DemoState['trade']>(
    (order) => {
      const current = latest.current;
      if (!current) return { ok: false, reason: 'Your Demo account is opening. Try again in a second.' };
      if (updatedAt === null || Date.now() - updatedAt > STALE_MS) {
        return { ok: false, reason: 'Nothing was traded: prices are offline. Try again soon.' };
      }
      const result = placeOrder(current, order, quotes[order.coin]?.price ?? NaN, new Date(), newId());
      if (result.ok) save(result.account);
      return result;
    },
    [quotes, updatedAt, save],
  );

  // Starting over is the person's choice, so it may write over whatever is stored.
  const reset = useCallback(() => {
    canSave.current = true;
    setLoadFailed(false);
    save(newPaperAccount(new Date()));
  }, [save]);

  const value = useMemo(
    () => ({ account, trade, reset, loadFailed, retryLoad: load, saveFailed, retrySave, saveFailures, loadFailures, reopened }),
    [account, trade, reset, loadFailed, load, saveFailed, retrySave, saveFailures, loadFailures, reopened],
  );
  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo(): DemoState {
  const state = useContext(DemoContext);
  if (!state) throw new Error('useDemo needs a DemoProvider');
  return state;
}
