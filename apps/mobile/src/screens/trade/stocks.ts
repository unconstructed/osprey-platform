import type { MarketHours, Side, StockAccount, StockOrder } from '@osprey/shared';

import { formatUsd } from '../../lib/format';

// Stocks in Demo: the words for the market's hours, an order's problem and status, and the two balances. Pure.

/** The smallest stock order, in dollars (Alpaca's smallest order in dollars). */
export const MIN_STOCK_ORDER_USD = 1;

/** Which money a Crypto / Stocks switch shows. */
export type Market = 'crypto' | 'stocks';
export const MARKETS = [
  { value: 'crypto', label: 'Crypto' },
  { value: 'stocks', label: 'Stocks' },
] as const;

/** A time in New York, where the market keeps its hours: "Mon 9:30 AM ET". */
export function nyTime(iso: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(d);
  return `${parts} ET`;
}

/** "Open · closes Mon 4:00 PM ET" or "Closed · opens Tue 9:30 AM ET". */
export function marketText(m: MarketHours): string {
  return m.isOpen ? `Open · closes ${nyTime(m.nextClose)}` : `Closed · opens ${nyTime(m.nextOpen)}`;
}

/** What an order does now: fills at the market price, or waits for the open. */
export function whenItFills(m: MarketHours | undefined): string {
  if (!m) return 'It fills at the market price.';
  return m.isOpen ? 'It fills at the market price, in a moment.' : `The market is closed, so it waits and fills when it opens (${nyTime(m.nextOpen)}).`;
}

/** Why an order can't be sent yet, or null. The server checks again (and the broker last). `locked`: why your
 * stock access doesn't let you buy this one (access.ts lockedReason); selling is never locked. */
export function stockOrderProblem(o: {
  side: Side;
  usd: number | null;
  all: boolean;
  cash: number;
  heldUsd: number;
  maxPerTradeUsd?: number | null;
  locked?: string | null;
}): string | null {
  if (o.side === 'buy' && o.locked) return o.locked;
  if (o.side === 'sell' && o.heldUsd <= 0) return "You don't hold any yet.";
  if (o.all) return null;
  if (o.usd === null || o.usd < MIN_STOCK_ORDER_USD) return `Enter an amount of at least ${formatUsd(MIN_STOCK_ORDER_USD, 0)}.`;
  if (o.maxPerTradeUsd != null && o.usd > o.maxPerTradeUsd) return `That's over your limit of ${formatUsd(o.maxPerTradeUsd)} per trade.`;
  if (o.side === 'buy' && o.usd > o.cash) return `You have ${formatUsd(o.cash)} of stock cash.`;
  if (o.side === 'sell' && o.usd > o.heldUsd) return `You hold about ${formatUsd(o.heldUsd)}. Sell that much or less, or use Sell all.`;
  return null;
}

/** An order's status in plain words. */
export function orderStatus(o: Pick<StockOrder, 'status' | 'waitedForOpen'>): string {
  switch (o.status) {
    case 'filled':
      return 'Filled';
    case 'partially_filled':
      return 'Partly filled';
    case 'canceled':
    case 'expired':
      return 'Cancelled';
    case 'rejected':
      return 'Refused by the broker';
    case 'failed':
      return "Didn't reach the broker";
    case 'sending':
    case 'unknown':
      return 'Checking with the broker';
    default:
      return 'Waiting for the market to open';
  }
}

/** The total of both Demo balances: crypto (Osprey's books) and stocks (the paper account). Null while loading. */
export function combinedTotal(cryptoUsd: number | null | undefined, stocks: StockAccount | undefined, stocksOff: boolean): number | null {
  if (cryptoUsd == null) return null;
  if (stocksOff) return cryptoUsd;
  return stocks ? Math.round((cryptoUsd + stocks.equity) * 100) / 100 : null;
}

/** What a holding of a stock is worth in the paper account (0 if none). */
export function heldValue(account: StockAccount | undefined, symbol: string): { qty: number; usd: number } {
  const p = account?.positions.find((x) => x.symbol === symbol);
  return p ? { qty: p.qty, usd: p.valueUsd } : { qty: 0, usd: 0 };
}

/** True when the server has no Alpaca key: stocks are simply not offered. */
export const stocksAreOff = (error: { code: string } | undefined): boolean => error?.code === 'stocks_off';
