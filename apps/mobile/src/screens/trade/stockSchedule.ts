import type { StockRecurringBuy } from '@osprey/shared';

import { checkAmount, formatUsd } from '../../lib/format';

// Recurring stock buys in words, and the set-up form's draft. They buy at the market open (9:35 New York): every
// trading day, on a weekday each week (0 = Monday ... 4 = Friday), or on the first trading day of each month.

export type StockEvery = StockRecurringBuy['every'];
export const STOCK_EVERY: readonly StockEvery[] = ['day', 'week', 'month'];
export const STOCK_EVERY_LABEL: Record<StockEvery, string> = { day: 'Trading day', week: 'Week', month: 'Month' };
export const MARKET_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;
export const MARKET_DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] as const;

/** "Every Monday at the market open". */
export function describeStockSchedule(s: { every: StockEvery; weekday: number | null }): string {
  if (s.every === 'day') return 'Every trading day at the market open';
  if (s.every === 'week') return `Every ${MARKET_DAYS[s.weekday ?? 0]} at the market open`;
  return 'The first trading day of each month, at the open';
}

/** "$50 of SPY". */
export const describeStockBuy = (rb: { usd: number; symbol: string }) => `${formatUsd(rb.usd, Number.isInteger(rb.usd) ? 0 : 2)} of ${rb.symbol}`;

export type StockRecurringDraft = { symbol: string; amount: string; every: StockEvery; weekday: number; mode: StockRecurringBuy['mode'] };

export const newStockDraft = (): StockRecurringDraft => ({ symbol: 'SPY', amount: '50', every: 'week', weekday: 0, mode: 'approve' });

export const stockDraftOf = (rb: StockRecurringBuy): StockRecurringDraft => ({
  symbol: rb.symbol,
  amount: String(rb.usd),
  every: rb.every,
  weekday: rb.weekday ?? 0,
  mode: rb.mode,
});

/** The request for a valid draft, or null while the amount or symbol isn't one. */
export function toStockRequest(d: StockRecurringDraft) {
  const usd = checkAmount(d.amount, { min: 1 }).usd;
  const symbol = d.symbol.trim().toUpperCase();
  if (usd === null || !symbol) return null;
  return { symbol, usd, every: d.every, weekday: d.every === 'week' ? d.weekday : null, mode: d.mode };
}

/** The Recurring buys row's line: what waits for your OK first. */
export function recurringDetail(list: readonly StockRecurringBuy[] | undefined): string {
  if (!list) return 'Buy a stock or fund on a schedule';
  const waiting = list.filter((rb) => rb.waiting).length;
  if (waiting > 0) return `${waiting} waiting for your OK`;
  if (list.length === 0) return 'Buy a stock or fund on a schedule';
  const on = list.filter((rb) => rb.status === 'active').length;
  return `${list.length} set up${on < list.length ? `, ${list.length - on} paused` : ''}`;
}
