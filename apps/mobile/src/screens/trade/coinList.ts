import type { TradeCoin } from '@osprey/shared';

import { coinName } from '../../lib/coinNames';

// Which coins a list shows when Demo trades hundreds (every coin Coinbase prices in dollars): a search by name or
// symbol, the featured coins first, and never more than a screenful at once.

/** How many coins the Trade list shows before "Show N more". */
export const FIRST_COINS = 6;
/** The most coins a list shows at once; the rest are found by searching. */
export const MAX_COINS = 50;
/** The most coins a form's coin picker shows as chips (besides those already picked). */
export const PICKER_COINS = 12;

/** The coins whose name or symbol contains `query` (any case, spaces at the ends ignored): an exact symbol first,
 * then symbols that start with it, then the rest, each in list order (featured first). */
export function findCoins(coins: readonly TradeCoin[], query: string): TradeCoin[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...coins];
  const rank = (c: TradeCoin) => {
    const s = c.toLowerCase();
    if (s === q) return 0;
    if (s.startsWith(q)) return 1;
    if (s.includes(q) || coinName(c).toLowerCase().includes(q)) return 2;
    return -1;
  };
  const ranked = coins.map((c) => [c, rank(c)] as const).filter(([, r]) => r >= 0);
  return [0, 1, 2].flatMap((r) => ranked.filter(([, x]) => x === r).map(([c]) => c));
}

/** What the list shows and how many more there are. Folded: the first few until you ask for the rest (a search
 * always shows its matches); at most MAX_COINS either way, the rest found by searching. */
export function visibleCoins(coins: readonly TradeCoin[], query: string, expanded: boolean): { shown: TradeCoin[]; hidden: number } {
  const found = findCoins(coins, query);
  const fold = !query.trim() && !expanded && found.length > FIRST_COINS + 1;
  const shown = found.slice(0, fold ? FIRST_COINS : MAX_COINS);
  return { shown, hidden: found.length - shown.length };
}

/** A form's coin chips: every coin when there are few; else the coins picked, then the search's first matches
 * (featured first when nothing is typed). */
export function pickerCoins(coins: readonly TradeCoin[], picked: readonly TradeCoin[], query: string): TradeCoin[] {
  if (coins.length <= PICKER_COINS) return [...coins];
  const found = findCoins(coins, query).filter((c) => !picked.includes(c)).slice(0, PICKER_COINS);
  return [...picked, ...found];
}
