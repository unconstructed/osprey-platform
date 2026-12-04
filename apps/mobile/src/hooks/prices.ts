import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { STALE_MS, usePrices } from '../state/prices';

/**
 * Whether prices can be traded on right now, in one word that every screen shares:
 * 'loading' (none yet), 'live', 'late' (every fetch failed, or the last prices are
 * over 90 seconds old) or 'offline' (the browser has no network). Staleness arrives
 * with no new data, so it looks again every 5 seconds and the moment the app comes
 * back to the front (a phone woken, a browser tab shown again).
 */
export type PriceHealth = 'loading' | 'live' | 'late' | 'offline';

const isStale = (updatedAt: number | null) => updatedAt !== null && Date.now() - updatedAt > STALE_MS;

export function usePriceHealth(): PriceHealth {
  const { loading, offline, browserOffline, updatedAt } = usePrices();
  const [checked, setChecked] = useState(() => ({ at: updatedAt, stale: isStale(updatedAt) }));

  useEffect(() => {
    const check = () => {
      const stale = isStale(updatedAt);
      setChecked((c) => (c.at === updatedAt && c.stale === stale ? c : { at: updatedAt, stale }));
    };
    const id = setInterval(check, 5_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') check();
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, [updatedAt]);

  // A new updatedAt means prices just came in, so they are fresh until the next check.
  const stale = checked.at === updatedAt && checked.stale;
  if (browserOffline) return 'offline';
  if (offline || stale) return 'late';
  if (loading || updatedAt === null) return 'loading';
  return 'live';
}

/** True when prices are too old or missing to trade on, and the reason is worth showing. */
export const pricesDown = (h: PriceHealth) => h === 'late' || h === 'offline';
