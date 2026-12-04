// Whether the prices on screen can be trusted, in one word every screen shares. Kept
// apart from React so it can be tested.

/** 'loading' (none yet), 'live', 'late' (old or refused) or 'offline' (Osprey or the network can't be reached). */
export type PriceHealth = 'loading' | 'live' | 'late' | 'offline';

export type PriceFacts = {
  /** The browser says it has no network (web only; false elsewhere). */
  browserOffline: boolean;
  /** The last prices request's failure: status 0 means Osprey was never reached. */
  error: { status: number } | undefined;
  /** When the server last got prices (ms since 1970), or null if never. */
  updatedAt: number | null;
  /** The server says the prices are too old to trade on (or there are none). */
  stale: boolean;
  now: number;
  /** Older than this (ms) counts as late, whatever the server said. */
  staleMs: number;
};

export function priceHealth(f: PriceFacts): PriceHealth {
  if (f.browserOffline || f.error?.status === 0) return 'offline';
  if (f.error) return 'late';
  if (f.updatedAt === null) return 'loading';
  if (f.stale || f.now - f.updatedAt > f.staleMs) return 'late';
  return 'live';
}

/** True when prices are too old or missing to trade on, and the reason is worth showing. */
export const pricesDown = (h: PriceHealth) => h === 'late' || h === 'offline';
