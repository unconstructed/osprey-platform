import { COIN_NAMES, type TradeCoin } from '@osprey/shared';

// Which coins the Trade list shows: a search by name or symbol, and the first few until you ask for the rest.

/** How many coins show before "Show N more". */
export const FIRST_COINS = 6;

/** The coins whose name or symbol contains `query` (any case, spaces at the ends ignored), in list order. */
export function findCoins(coins: readonly TradeCoin[], query: string): TradeCoin[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...coins];
  return coins.filter((c) => c.toLowerCase().includes(q) || COIN_NAMES[c].toLowerCase().includes(q));
}

/** What the list shows and how many wait behind "Show N more". A search always shows every match. */
export function visibleCoins(coins: readonly TradeCoin[], query: string, expanded: boolean): { shown: TradeCoin[]; hidden: number } {
  const found = findCoins(coins, query);
  if (query.trim() || expanded || found.length <= FIRST_COINS + 1) return { shown: found, hidden: 0 };
  return { shown: found.slice(0, FIRST_COINS), hidden: found.length - FIRST_COINS };
}
