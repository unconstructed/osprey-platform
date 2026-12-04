import type { TradeCoin } from '@osprey/shared';

import { change24hPct, type Quote } from './coinbase';
import { formatDay } from './format';
import type { Fill } from './paper';

// Small sums for the screens: what a coin cost you, how it has moved since, what the
// market is doing. Display arithmetic only; the money rules stay in paper.ts.

export type Change = { changeUsd: number; changePct: number };

const pct = (change: number, base: number) => (base > 0 ? (change / base) * 100 : 0);
const oldestFirst = (fills: readonly Fill[]) => [...fills].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

/**
 * What the coins you still hold cost (average cost, fees included). Buys add their
 * coins and dollars; a sell takes away its share of both. Null when none are held.
 */
export function costBasis(fills: readonly Fill[], coin: TradeCoin): { qty: number; cost: number } | null {
  let qty = 0;
  let cost = 0;
  for (const f of oldestFirst(fills)) {
    if (f.coin !== coin) continue;
    if (f.side === 'buy') {
      qty += f.qty;
      cost += f.usd;
    } else if (qty > 0) {
      const share = f.qty / qty;
      // Selling (almost) all of it clears the slate, with no rounding crumbs left.
      if (share >= 1 - 1e-9) {
        qty = 0;
        cost = 0;
      } else {
        cost -= cost * share;
        qty -= f.qty;
      }
    }
  }
  return qty > 0 ? { qty, cost } : null;
}

/** How the coins you hold have moved since you bought them. Null without a cost to compare. */
export function sinceBought(fills: readonly Fill[], coin: TradeCoin, qtyHeld: number, price: number): Change | null {
  const basis = costBasis(fills, coin);
  if (!basis || !(qtyHeld > 0) || !(price > 0) || basis.cost <= 0) return null;
  const paid = (basis.cost / basis.qty) * qtyHeld;
  const changeUsd = qtyHeld * price - paid;
  return { changeUsd, changePct: pct(changeUsd, paid) };
}

/** The account against what it started with. */
export function sinceStart(total: number, startUsd: number): Change {
  const changeUsd = total - startUsd;
  return { changeUsd, changePct: pct(changeUsd, startUsd) };
}

/** Every fee paid, to the cent. */
export function feesPaid(fills: readonly Fill[]): number {
  return Math.round(fills.reduce((sum, f) => sum + f.fee, 0) * 100) / 100;
}

/** How many coins are up and down on the day. */
export function marketPulse(quotes: Partial<Record<TradeCoin, Quote>>): { up: number; down: number; total: number } {
  let up = 0;
  let down = 0;
  let total = 0;
  for (const q of Object.values(quotes)) {
    if (!q) continue;
    total++;
    const c = change24hPct(q);
    if (c > 0) up++;
    else if (c < 0) down++;
  }
  return { up, down, total };
}

/** Trades under day headings ("Today", "Yesterday", "28 Nov"), newest first. */
export function groupByDay(fills: readonly Fill[], now = new Date()): { label: string; fills: Fill[] }[] {
  const groups: { label: string; fills: Fill[] }[] = [];
  const newestFirst = [...fills].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const f of newestFirst) {
    const label = formatDay(f.at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.fills.push(f);
    else groups.push({ label, fills: [f] });
  }
  return groups;
}

/** What one trade's coins are worth now, against the dollars it moved. */
export function fillNow(fill: Fill, price: number): { valueUsd: number } & Change {
  const valueUsd = fill.qty * price;
  const changeUsd = valueUsd - fill.usd;
  return { valueUsd, changeUsd, changePct: pct(changeUsd, fill.usd) };
}
