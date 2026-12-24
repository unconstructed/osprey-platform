import type { Account, Fill, Side, TradeCoin } from '@osprey/shared';

import { formatPrice, formatQty, formatUsd } from '../../lib/format';

// Hand trades in the free pool: the paper account's fee preview, and what stops any order before it is sent. The server decides;
// this only explains. Same rules as the API (services/api money.py): fee 0.3% of the gross, half-up to the cent;
// the smallest order is $1.

/** The paper account's fee, standing in for a real swap's costs, as the API charges it. */
export const FEE_RATE = 0.003;
export const FEE_PCT = '0.3%';
export const MIN_ORDER_USD = 1;

/** 0.3% of `gross` dollars, rounded half-up to the cent. */
export function feeOf(gross: number): number {
  const cents = Math.round(gross * 100);
  return Math.floor((cents * 3 + 500) / 1000) / 100;
}

const cents = (usd: number) => Math.round(usd * 100) / 100;

export type OrderPreview = { gross: number; fee: number; qty: number; net: number };

/**
 * What an order would roughly do at `price`: buy `usd` (you pay it, coins worth usd - fee), sell `usd` (you get
 * usd - fee), or sell everything (`all`: the whole of `heldQty`).
 */
export function previewOrder(o: { side: Side; usd: number; price: number; all?: boolean; heldQty?: number }): OrderPreview {
  if (o.side === 'buy') {
    const fee = feeOf(o.usd);
    return { gross: o.usd, fee, qty: (o.usd - fee) / o.price, net: o.usd };
  }
  const gross = o.all ? cents((o.heldQty ?? 0) * o.price) : o.usd;
  const fee = feeOf(gross);
  return { gross, fee, qty: o.all ? (o.heldQty ?? 0) : gross / o.price, net: cents(gross - fee) };
}

/** Why an order can't be sent yet, in plain words, or null. Amount format errors are the amount field's job. */
export function orderProblem(o: {
  coin: TradeCoin;
  side: Side;
  usd: number | null;
  all?: boolean;
  price: number | undefined;
  stale: boolean;
  cash: number;
  heldQty: number;
  /** Your most per trade; null or left out: no limit. */
  maxPerTradeUsd?: number | null;
}): string | null {
  if (o.price === undefined) return `Waiting for the live price of ${o.coin}.`;
  if (o.stale) return 'Prices are out of date right now, so trading is paused until they are back.';
  const heldUsd = cents(o.heldQty * o.price);
  if (o.side === 'sell' && o.heldQty <= 0) return `You don't hold any ${o.coin} to sell.`;
  if (o.usd === null) return null;
  if (o.usd < MIN_ORDER_USD) return `The smallest order is ${formatUsd(MIN_ORDER_USD, 0)}.`;
  if (o.side === 'buy' && o.usd > o.cash) return `You have ${formatUsd(o.cash)} of free cash.`;
  if (o.side === 'sell' && !o.all && o.usd > heldUsd) return `You hold ${formatUsd(heldUsd)} of ${o.coin}. Pick Sell all to sell it all.`;
  if (typeof o.maxPerTradeUsd === 'number' && o.usd > o.maxPerTradeUsd) {
    return `That's over your limit of ${formatUsd(o.maxPerTradeUsd, 0)} a trade. You can change it in Account.`;
  }
  return null;
}

/** "Bought 0.001994 BTC at $60,000.00 for $120.00. Fee $0.36." */
export function describeFill(fill: Fill): string {
  const what = `${formatQty(fill.qty)} ${fill.coin} at ${formatPrice(fill.price)}`;
  return fill.side === 'buy'
    ? `Bought ${what} for ${formatUsd(fill.usd)}. Fee ${formatUsd(fill.fee)}.`
    : `Sold ${what}. You got ${formatUsd(cents(fill.usd - fill.fee))} after the ${formatUsd(fill.fee)} fee.`;
}

/** How much of `coin` the free pool holds (what hand trades use). */
export const freeQty = (account: Account, coin: TradeCoin): number => account.free.qty[coin] ?? 0;

/** How much of `coin` sits in strategies' sleeves. */
export const sleeveQty = (account: Account, coin: TradeCoin): number => account.sleeves.reduce((sum, s) => sum + (s.qty[coin] ?? 0), 0);
