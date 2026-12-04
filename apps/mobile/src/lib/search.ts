import { COIN_NAMES, type TradeCoin } from '@osprey/shared';

// Finding a coin on Trade by its name or its symbol, in any case.

/** What was typed, ready to compare: no outer spaces, lower case. */
export const normaliseQuery = (query: string) => query.trim().toLowerCase();

/** A coin matches when its name or symbol contains what was typed. Nothing typed matches every coin. */
export function coinMatches(coin: TradeCoin, query: string): boolean {
  const q = normaliseQuery(query);
  if (!q) return true;
  return coin.toLowerCase().includes(q) || COIN_NAMES[coin].toLowerCase().includes(q);
}

/** The query as a heading shows it: trimmed, and cut to `max` characters with an ellipsis. */
export function shownQuery(query: string, max = 24): string {
  const q = query.trim();
  return q.length > max ? `${q.slice(0, max - 1)}…` : q;
}

/** "3 coins match", "1 coin matches", "No coins match": what a screen reader hears as the list narrows. */
export function matchesText(n: number): string {
  if (n === 0) return 'No coins match';
  return n === 1 ? '1 coin matches' : `${n} coins match`;
}
