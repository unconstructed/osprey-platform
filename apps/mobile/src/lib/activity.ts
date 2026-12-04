import { formatDay, formatUsd } from './format';
import { DEMO_START_USD, type Fill, type PaperAccount } from './paper';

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
 * names the balance without a figure. When the saved account couldn't be read
 * (`unread`), the trades and balance on screen aren't what gets replaced, so it says that
 * instead, and counts any unsaved trades made since.
 */
export function resetFacts(
  trades: number,
  balance: number | null,
  { unread = false, startUsd = DEMO_START_USD }: { unread?: boolean; startUsd?: number } = {},
): string {
  const start = formatUsd(startUsd, 0);
  const plural = (n: number) => (n === 1 ? 'trade' : 'trades');
  if (unread) {
    const since = trades > 0 ? `, and ${trades} unsaved Demo ${plural(trades)},` : '';
    return `Your saved Demo account didn't open. Starting over replaces it${since} with a new ${start} account.`;
  }
  const bal = balance === null ? 'your balance' : `your ${formatUsd(balance)} balance`;
  const what = trades > 0 ? `${trades} Demo ${plural(trades)} and ${bal}` : bal;
  return `Resets ${what}. You start again with ${start}.`;
}

/**
 * Whether starting over would change anything: not while the account opens, nor on a
 * fresh one with nothing traded. Always while the saved account couldn't be read, so
 * there is a way out if it never opens (the confirmation says what that replaces).
 */
export function canStartOver(account: Pick<PaperAccount, 'fills' | 'cash' | 'startUsd'> | null, loadFailed: boolean): boolean {
  if (!account) return false;
  if (loadFailed) return true;
  return account.fills.length > 0 || account.cash !== account.startUsd;
}

/**
 * The buys whose coins are all still held: no sell of that coin came after them. Only
 * these show what they are worth now, so a figure never values coins already sold.
 * Fills are newest first, as the Demo account keeps them.
 */
export function unsoldBuyIds(fills: readonly Fill[]): Set<string> {
  const sold = new Set<string>();
  const ids = new Set<string>();
  for (const f of fills) {
    if (f.side === 'sell') sold.add(f.coin);
    else if (!sold.has(f.coin)) ids.add(f.id);
  }
  return ids;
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
