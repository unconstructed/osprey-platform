import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { priceHealth, type PriceHealth } from '../lib/priceHealth';
import { STALE_MS, usePrices } from '../state/prices';

export { pricesDown, type PriceHealth } from '../lib/priceHealth';

/** Web: true while the browser says it has no network. Always false on phones, which can't tell cheaply. */
export function useBrowserOffline(): boolean {
  const web = Platform.OS === 'web' && typeof window !== 'undefined' && typeof navigator !== 'undefined';
  const [offline, setOffline] = useState(() => (web ? navigator.onLine === false : false));
  useEffect(() => {
    if (!web) return;
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [web]);
  return offline;
}

/**
 * The shared prices' health (lib/priceHealth.ts). Age arrives with no new data, so it
 * looks again every 5 seconds and the moment the app comes back to the front.
 */
export function usePriceHealth(): PriceHealth {
  const { error, updatedAt, stale } = usePrices();
  const browserOffline = useBrowserOffline();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, 5_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') tick();
    });
    return () => {
      clearInterval(id);
      sub.remove();
    };
  }, []);
  // A new updatedAt means prices just came in: fresh until the next look.
  const at = updatedAt === null ? now : Math.max(now, updatedAt);
  return priceHealth({ browserOffline, error, updatedAt, stale: updatedAt !== null && stale, now: at, staleMs: STALE_MS });
}
