import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchBalances, type WalletBalances } from '../lib/chain';

const REFRESH_MS = 30_000;

type Read = { address: string; balances: WalletBalances | null; failed: boolean; failures: number; updatedAt: number | null };

/**
 * The wallet's test ETH and USDC, refreshed every 30 seconds. Null until first read. A
 * read that fails while the device is `offline` isn't a failure: Base Sepolia was never
 * asked, so nothing blames it once the connection is back.
 */
export function useWalletBalances(
  address: string | null,
  offline = false,
): {
  balances: WalletBalances | null;
  failed: boolean;
  /** Failed reads in a row since the last one that came back (0 when the last one did). */
  failures: number;
  /** An address is set and nothing has come back for it yet: show skeletons. */
  loading: boolean;
  /** True from refresh() until that read has finished. */
  refreshing: boolean;
  /** When the balances were last read (ms), or null. */
  updatedAt: number | null;
  refresh: () => void;
} {
  const [state, setState] = useState<Read | null>(null);
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // Read when a read fails, so a timer's read sees it too.
  const away = useRef(offline);
  useEffect(() => {
    away.current = offline;
  }, [offline]);
  const refresh = useCallback(() => {
    setRefreshing(true);
    setTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!address) return;
    let alive = true;
    const load = () =>
      fetchBalances(address)
        .then((balances) => {
          if (alive) setState({ address, balances, failed: false, failures: 0, updatedAt: Date.now() });
        })
        .catch(() => {
          if (!alive) return;
          if (away.current) {
            // Keep what was read; with nothing yet, stop the skeletons (the screen says it's offline).
            setState((prev) => (prev?.address === address ? prev : { address, balances: null, failed: false, failures: 0, updatedAt: null }));
            return;
          }
          setState((prev) =>
            prev?.address === address
              ? { ...prev, failed: true, failures: prev.failures + 1 }
              : { address, balances: null, failed: true, failures: 1, updatedAt: null },
          );
        })
        .finally(() => {
          if (alive) setRefreshing(false);
        });
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [address, tick]);

  // Never show one wallet's balances under another address.
  const mine = state && state.address === address ? state : null;
  return {
    balances: mine?.balances ?? null,
    failed: mine?.failed ?? false,
    failures: mine?.failures ?? 0,
    loading: !!address && !mine,
    refreshing: refreshing && !!address,
    updatedAt: mine?.updatedAt ?? null,
    refresh,
  };
}
