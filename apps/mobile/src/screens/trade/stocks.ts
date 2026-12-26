import type { MarketHours, Side, StockAccount, StockOrder } from '@osprey/shared';

import { formatUsd } from '../../lib/format';

// The words for the market's hours, and an order's problem and status. Pure.

/** The smallest stock order, in dollars (Alpaca's smallest order in dollars). */
export const MIN_STOCK_ORDER_USD = 1;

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
 * stock access doesn't let you buy this one (access.ts lockedReason); selling is never locked. `cash` is the free
 * stock cash and `heldUsd` the free shares' worth: what stock mixes keep can't be used by hand. */
export function stockOrderProblem(o: {
  side: Side;
  usd: number | null;
  all: boolean;
  cash: number;
  heldUsd: number;
  maxPerTradeUsd?: number | null;
  locked?: string | null;
  /** Some of the shares are in stock mixes: `heldUsd` is then only the free part. */
  inMixes?: boolean;
}): string | null {
  if (o.side === 'buy' && o.locked) return o.locked;
  if (o.side === 'sell' && o.heldUsd <= 0) return o.inMixes ? "All of it is in your stock mixes, so there's none to sell by hand." : "You don't hold any yet.";
  if (o.all) return null;
  if (o.usd === null || o.usd < MIN_STOCK_ORDER_USD) return `Enter an amount of at least ${formatUsd(MIN_STOCK_ORDER_USD, 0)}.`;
  if (o.maxPerTradeUsd != null && o.usd > o.maxPerTradeUsd) return `That's over your limit of ${formatUsd(o.maxPerTradeUsd)} per trade.`;
  if (o.side === 'buy' && o.usd > o.cash) return `You have ${formatUsd(o.cash)} of stock cash free.`;
  if (o.side === 'sell' && o.usd > o.heldUsd) {
    return o.inMixes
      ? `You can sell about ${formatUsd(o.heldUsd)} by hand; the rest is in stock mixes. Sell that much or less, or use Sell all.`
      : `You hold about ${formatUsd(o.heldUsd)}. Sell that much or less, or use Sell all.`;
  }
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

/** What a holding of a stock is worth in the stock account (0 if none). */
export function heldValue(account: StockAccount | undefined, symbol: string): { qty: number; usd: number } {
  const p = account?.positions.find((x) => x.symbol === symbol);
  return p ? { qty: p.qty, usd: p.valueUsd } : { qty: 0, usd: 0 };
}

/** Shares as the API writes them: at most six decimals (rounded down), at least one ("3.2", "2.0"). */
export function sharesText(q: number): string {
  const t = (Math.floor(q * 1e6 + 1e-6) / 1e6).toFixed(6).replace(/0+$/, '');
  return t.endsWith('.') ? `${t}0` : t;
}

/**
 * A holding's shares you may sell by hand: what you hold less what's in your stock mixes' books, and what that is
 * worth. `line` says so when some are in mixes ("You hold 3.2 BND; 2.0 of it is in your stock mixes. You can sell up
 * to 1.2."), or is null.
 */
export function freeShares(account: StockAccount | undefined, symbol: string): { qty: number; usd: number; inMixes: number; line: string | null } {
  const p = account?.positions.find((x) => x.symbol === symbol);
  if (!p || !account) return { qty: 0, usd: 0, inMixes: 0, line: null };
  const inMixes = Math.min(Math.max(p.inMixesQty, 0), p.qty);
  const qty = Math.max(0, p.qty - inMixes);
  const usd = p.qty > 0 ? Math.floor((p.valueUsd * qty) / p.qty * 100) / 100 : 0;
  if (inMixes <= 0) return { qty, usd, inMixes, line: null };
  const head = `You hold ${sharesText(p.qty)} ${symbol}; ${sharesText(inMixes)} of it is in your stock mixes.`;
  return { qty, usd, inMixes, line: qty > 0 ? `${head} You can sell up to ${sharesText(qty)}.` : `${head} There's none to sell by hand.` };
}

/** Which account it is: "Your real-money account", with the broker's name when it is one you brought yourself (Osprey's
 * own is at Alpaca, which only Account names). */
export const placeOf = (a: Pick<StockAccount, 'broker' | 'ownerName'>): string => (a.broker === 'Alpaca' ? a.ownerName : `${a.ownerName} in ${a.broker}`);

/** True when the server has no Alpaca key: stocks are simply not offered. */
export const stocksAreOff = (error: { code: string } | undefined): boolean => error?.code === 'stocks_off';

/** True until real money is on for stocks: there is no account to trade in yet, though prices and mixes still show. */
export const needsRealMoney = (error: { code: string } | undefined): boolean => error?.code === 'real_money_needed';

/** In the paper account, true until an Alpaca paper account is connected. */
export const needsPaperAccount = (error: { code: string } | undefined): boolean => error?.code === 'paper_account_needed';

/** There is no stock account to trade in yet: StocksOff says the next step. */
export const noStockAccount = (error: { code: string } | undefined): boolean => needsRealMoney(error) || needsPaperAccount(error);

/** Nothing can be started or traded: stocks are off on this server, or there is no account to trade in yet. */
export const stocksBlocked = (error: { code: string } | undefined): boolean => stocksAreOff(error) || noStockAccount(error);
