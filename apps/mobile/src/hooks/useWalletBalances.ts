import { useCallback, useEffect, useState } from 'react';

import { fetchBalances, type WalletBalances } from '../lib/chain';

const REFRESH_MS = 30_000;

type Read = { address: string; balances: WalletBalances | null; failed: boolean; updatedAt: number | null };

/** The wallet's test ETH and USDC, refreshed every 30 seconds. Null until first read. */
export function useWalletBalances(address: string | null): {
  balances: WalletBalances | null;
  failed: boolean;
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
          if (alive) setState({ address, balances, failed: false, updatedAt: Date.now() });
        })
        .catch(() => {
          if (!alive) return;
          setState((prev) =>
            prev?.address === address ? { ...prev, failed: true } : { address, balances: null, failed: true, updatedAt: null },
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
    loading: !!address && !mine,
    refreshing: refreshing && !!address,
    updatedAt: mine?.updatedAt ?? null,
    refresh,
  };
}
