import type { TradeCoin } from '@osprey/shared';

import { formatPrice, formatQty, formatUsd } from './format';
import { FEE_RATE, MIN_ORDER_USD, type Fill, type Side } from './paper';

// The Trade screen's order form, as plain functions: what may be typed, what is
// wrong with an amount, what an order would give, and what to say once it fills.
// Display rules only; placeOrder in paper.ts stays the one that decides.

const cents = (x: number) => Math.round(x * 100) / 100;
const floorCents = (x: number) => Math.floor(x * 100 + 1e-6) / 100;
const MIN = formatUsd(MIN_ORDER_USD, 0);

/** "0.3%". */
export const FEE_PCT = `${(FEE_RATE * 100).toFixed(1)}%`;

/** The decimal mark this device's number keypad shows: "," in much of Europe and South America. */
function localeDecimalMark(): '.' | ',' {
  try {
    return new Intl.NumberFormat().format(1.5).includes(',') ? ',' : '.';
  } catch {
    return '.';
  }
}
const DECIMAL_MARK = localeDecimalMark();

/**
 * What an amount field keeps of typed text: digits and one decimal point, at most 2
 * decimals, no leading zeros. "1.2.3" becomes "1.23", ".5" becomes "0.5", "$1,000" "1000".
 * With no dot, a comma followed by 1 or 2 digits is the decimal point ("12,5" is 12.5),
 * as is a comma just typed on a keypad whose decimal mark is a comma; any other comma
 * separates thousands and is dropped.
 */
export function sanitizeAmount(input: string, decimalMark: '.' | ',' = DECIMAL_MARK): string {
  let s = input.replace(/[^0-9.,]/g, '');
  const comma = s.lastIndexOf(',');
  if (comma !== -1 && !s.includes('.')) {
    const after = s.length - comma - 1;
    if ((after >= 1 && after <= 2) || (after === 0 && decimalMark === ',')) {
      s = `${s.slice(0, comma)}.${s.slice(comma + 1)}`;
    }
  }
  const kept = s.replace(/,/g, '');
  const dot = kept.indexOf('.');
  let whole = dot === -1 ? kept : kept.slice(0, dot);
  const decimals = dot === -1 ? null : kept.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  whole = whole.replace(/^0+(?=\d)/, '');
  if (decimals !== null && whole === '') whole = '0';
  return decimals === null ? whole : `${whole}.${decimals}`;
}

/** The dollars in an amount field, or null when there aren't any yet ("" or "."). */
export function parseAmount(text: string): number | null {
  if (!/\d/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export type OrderCheck = {
  coin: TradeCoin;
  side: Side;
  /** From parseAmount: null when nothing is typed. */
  usd: number | null;
  cash: number;
  heldQty: number;
  /** Null while the price loads. */
  price: number | null;
};

/** The most this order can be, floored to the cent: all the cash, or all of the coin held. */
export function maxAmount({ side, cash, heldQty, price }: Pick<OrderCheck, 'side' | 'cash' | 'heldQty' | 'price'>): number {
  if (side === 'buy') return Math.max(0, floorCents(cash));
  return price && heldQty > 0 ? Math.max(0, floorCents(heldQty * price)) : 0;
}

/**
 * The amount to keep when Buy turns to Sell (or back): what was typed, or the most the
 * new side allows when that is less, so the default $100 never turns into a sell of more
 * than you hold. Left alone when even the most is under the minimum; the form says why.
 */
export function amountForSide(amount: string, max: number): string {
  const usd = parseAmount(amount);
  return usd !== null && max >= MIN_ORDER_USD && usd > max ? max.toFixed(2) : amount;
}

/**
 * What is wrong with an order, in under 12 words, or null when it can be placed.
 * Mirrors placeOrder's limits, so a valid form is never turned down for its amount.
 */
export function validateOrder({ coin, side, usd, cash, heldQty, price }: OrderCheck): string | null {
  if (side === 'sell' && !(heldQty > 0)) return `Buy ${coin} first to sell it`;
  if (usd === null || !(usd >= MIN_ORDER_USD)) return `Enter ${MIN} or more`;
  if (side === 'buy') {
    if (cash < MIN_ORDER_USD) return `Your cash is under the ${MIN} minimum`;
    if (usd > cents(cash)) return `Enter up to ${formatUsd(cents(cash))}, your cash`;
    return null;
  }
  // Without a price the held value is unknown; the button waits for one anyway.
  if (!price) return null;
  const held = cents(heldQty * price);
  if (held < MIN_ORDER_USD) return `Your ${coin} is worth under the ${MIN} minimum`;
  if (usd > held) return `You can sell up to ${formatUsd(held)}`;
  return null;
}

/** What an order would give, the way placeOrder works it out: the fee comes off the dollars. */
export function previewOrder(side: Side, usd: number, price: number): { qty: number; fee: number; getUsd: number } {
  const fee = cents(usd * FEE_RATE);
  return side === 'buy' ? { qty: (usd - fee) / price, fee, getUsd: 0 } : { qty: usd / price, fee, getUsd: cents(usd - fee) };
}

/** The receipt's two lines. */
export function receiptLines(coin: TradeCoin, side: Side, usd: number, price: number): [string, string] {
  const p = previewOrder(side, usd, price);
  if (side === 'buy') return [`You get ≈ ${formatQty(p.qty)} ${coin}`, `Fee ${formatUsd(p.fee)} · ${FEE_PCT}`];
  return [`You get ${formatUsd(p.getUsd)}`, `Sells ≈ ${formatQty(p.qty)} ${coin} · fee ${formatUsd(p.fee)}`];
}

/** The order button: a verb and the coin, "Buy BTC". The amount sits in the field just above it. */
export function orderLabel(coin: TradeCoin, side: Side): string {
  return `${side === 'buy' ? 'Buy' : 'Sell'} ${coin}`;
}

/** What a filled order says: what changed, and where the account stands now. */
export function filledCopy(fill: Fill, after: { cash: number; heldQty: number }): { title: string; insight: string; meta: string } {
  const { coin } = fill;
  const held = after.heldQty * fill.price;
  const title = `${fill.side === 'buy' ? 'Bought' : 'Sold'} ${formatQty(fill.qty)} ${coin}`;
  const meta = `At ${formatPrice(fill.price)} · fee ${formatUsd(fill.fee)}`;
  if (fill.side === 'buy') return { title, meta, insight: `You now hold ${formatUsd(held)} of ${coin} · cash left ${formatUsd(after.cash)}` };
  const rest = after.heldQty > 0 && held >= 0.005 ? `you still hold ${formatUsd(held)} of ${coin}` : `you hold no ${coin} now`;
  return { title, meta, insight: `Cash now ${formatUsd(after.cash)} · ${rest}` };
}

/** The market in one line of fact: "9 of 12 coins down today". Null with no prices. */
export function pulseText({ up, down, total }: { up: number; down: number; total: number }): string | null {
  if (total === 0) return null;
  if (down > up) return `${down} of ${total} coins down today`;
  if (up > down) return `${up} of ${total} coins up today`;
  return up === 0 ? `${total} coins flat today` : `${up} up, ${down} down today`;
}
