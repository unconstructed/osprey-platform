import type { PriceRange } from '@osprey/shared';

import { formatUsd, formatWhen } from '../../lib/format';

// A coin's price chart on its page: the ranges, and what the display says about the line. Pure.

/** The chart's ranges, as their keys show them. */
export const COIN_RANGES = ['1D', '1W', '1M', '1Y'] as const;
export type CoinRange = (typeof COIN_RANGES)[number];

export const RANGE_PARAM: Record<CoinRange, PriceRange> = { '1D': '1d', '1W': '1w', '1M': '1m', '1Y': '1y' };
export const RANGE_WHEN: Record<CoinRange, string> = { '1D': 'Past day', '1W': 'Past week', '1M': 'Past month', '1Y': 'Past year' };

export type ChartStats = { price: number; changeUsd: number; changePct: number; high: number; low: number };

/** The price at value `at` (the last when null), its change since the range opened, and the range's high and low. */
export function chartStats(values: readonly number[], at: number | null = null): ChartStats {
  const price = values[at ?? values.length - 1];
  const open = values[0];
  return { price, changeUsd: price - open, changePct: open ? (price / open - 1) * 100 : 0, high: Math.max(...values), low: Math.min(...values) };
}

/** Decimals for a coin's price: cents from $1 up, four places under it ("$0.2134"). */
export const priceDecimals = (price: number): number => (Math.abs(price) >= 1 ? 2 : 4);

/** A price change with the coin's decimals: "+$1,204.50", "−$0.0034"; one that rounds to zero has no sign. */
export function formatSignedPrice(change: number, price: number): string {
  const decimals = priceDecimals(price);
  const shown = formatUsd(Math.abs(change), decimals);
  if (shown === formatUsd(0, decimals)) return shown;
  return `${change > 0 ? '+' : '−'}${shown}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** When a point on the line was: "Today 09:30", "4 Dec 18:00", or for the year "4 Dec 2025". `t` in unix seconds. */
export function pointWhen(t: number, range: CoinRange, now = new Date()): string {
  const d = new Date(t * 1000);
  if (range === '1Y') return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  return formatWhen(d.toISOString(), now, true);
}
