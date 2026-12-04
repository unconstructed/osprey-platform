import { formatDay, formatUsd } from './format';
import { DEMO_START_USD, type Fill } from './paper';

// Words and sums for the Activity screen: what each trade did to your cash, when it
// happened, and what starting over would lose. Display only; the money rules stay in paper.ts.

const cents = (x: number) => Math.round(x * 100) / 100;

/** The cash a trade moved: a buy spends its whole amount (fee included); a sell brings in its value less the fee. */
export function cashMoved(fill: Fill): number {
  return fill.side === 'buy' ? -fill.usd : cents(fill.usd - fill.fee);
}

/** "14:05", for a trade already under its day heading. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "Today 14:05", "Yesterday 09:30" or "28 Nov 14:05". */
export function tradeTime(iso: string, now = new Date()): string {
  return `${formatDay(iso, now)} ${clockTime(iso)}`;
}

/** "1 trade", "3 trades". */
export function tradeCount(n: number): string {
  return `${n} ${n === 1 ? 'trade' : 'trades'}`;
}

/**
 * What starting over loses, as plain facts: "Resets 3 Demo trades and your $10,240.18
 * balance. You start again with $10,000." Without a balance yet (prices loading) it
 * names the balance without a figure.
 */
export function resetFacts(trades: number, balance: number | null, startUsd = DEMO_START_USD): string {
  const bal = balance === null ? 'your balance' : `your ${formatUsd(balance)} balance`;
  const what = trades > 0 ? `${trades} Demo ${trades === 1 ? 'trade' : 'trades'} and ${bal}` : bal;
  return `Resets ${what}. You start again with ${formatUsd(startUsd, 0)}.`;
}

/**
 * The ids of the newest trades since Activity last counted them (`seen`), so they can
 * be lit up once. Fills are newest first, as the Demo account keeps them. None until
 * there is a count to compare with, or after the count went down (a reset).
 */
export function freshFillIds(fills: readonly Fill[], seen: number | null): string[] {
  if (seen === null || seen >= fills.length) return [];
  return fills.slice(0, fills.length - Math.max(0, seen)).map((f) => f.id);
}

/** Where the fee went, in one sentence: "The $0.30 fee came out of the $100.00, so $99.70 bought BTC." */
export function feeNote(fill: Fill): string {
  const net = formatUsd(cents(fill.usd - fill.fee));
  const where = fill.side === 'buy' ? `bought ${fill.coin}` : 'reached your cash';
  if (fill.fee < 0.005) return `Too small for a fee: all ${formatUsd(fill.usd)} ${where}.`;
  return `The ${formatUsd(fill.fee)} fee came out of the ${formatUsd(fill.usd)}, so ${net} ${where}.`;
}
