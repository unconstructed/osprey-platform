import { useCallback, useEffect, useState } from 'react';

import { fetchBalances, type WalletBalances } from '../lib/chain';

const REFRESH_MS = 30_000;

/** The wallet's test ETH and USDC, refreshed every 30 seconds. Null until first read. */
export function useWalletBalances(address: string | null): {
  balances: WalletBalances | null;
  failed: boolean;
  refresh: () => void;
} {
  const [state, setState] = useState<{ address: string; balances: WalletBalances | null; failed: boolean } | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!address) return;
    let alive = true;
    const load = () =>
      fetchBalances(address)
        .then((balances) => alive && setState({ address, balances, failed: false }))
        .catch(() => alive && setState((prev) => ({ address, balances: prev?.address === address ? prev.balances : null, failed: true })));
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [address, tick]);

  // Never show one wallet's balances under another address.
  const mine = state && state.address === address ? state : null;
  return { balances: mine?.balances ?? null, failed: mine?.failed ?? false, refresh };
}
