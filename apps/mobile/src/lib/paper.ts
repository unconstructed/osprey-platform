import { CASH, type Holding, type TradeCoin } from '@osprey/shared';

// Pretend trading: a paper account that fills market orders at the live price.
// Pure functions only, so the same rules can move to the engine later.

export const DEMO_START_USD = 10_000;
/** Placeholder for Base swap fees and slippage, until the lab measures them. */
export const FEE_RATE = 0.003;
export const MIN_ORDER_USD = 1;
/** Less than a cent of a coin counts as none. */
const DUST_USD = 0.01;

export type Side = 'buy' | 'sell';
export type Amounts = Partial<Record<TradeCoin, number>>;
export type Prices = Partial<Record<TradeCoin, number>>;

export type Fill = {
  id: string;
  /** ISO 8601. */
  at: string;
  coin: TradeCoin;
  side: Side;
  /** Coins bought or sold. */
  qty: number;
  price: number;
  /** Dollars paid (buy) or the coins' value (sell), before the fee. */
  usd: number;
  fee: number;
};

export type PaperAccount = {
  startedAt: string;
  startUsd: number;
  cash: number;
  qty: Amounts;
  /** Newest first. */
  fills: Fill[];
};

export type OrderResult = { ok: true; account: PaperAccount; fill: Fill } | { ok: false; reason: string };

const cents = (x: number) => Math.round(x * 100) / 100;
/** FEE_RATE of `gross` dollars, rounded half-up to the cent in whole numbers, as the API does (in floats,
 * 345 * 0.003 = 1.0349999... would round down). */
const feeOf = (gross: number) =>
  Math.floor((Math.round(gross * 100) * Math.round(FEE_RATE * 100_000) + 50_000) / 100_000) / 100;

export function newPaperAccount(now: Date, startUsd = DEMO_START_USD): PaperAccount {
  return { startedAt: now.toISOString(), startUsd, cash: startUsd, qty: {}, fills: [] };
}

/** Fills a market order for `usd` dollars of `coin` at `price`, taking the fee from the cash side. */
export function placeOrder(
  account: PaperAccount,
  order: { coin: TradeCoin; side: Side; usd: number },
  price: number,
  now: Date,
  id: string,
): OrderResult {
  const { coin, side } = order;
  if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: `No live price for ${coin} yet.` };
  const usd = cents(order.usd);
  if (!(usd >= MIN_ORDER_USD)) return { ok: false, reason: `The smallest order is $${MIN_ORDER_USD}.` };

  const held = account.qty[coin] ?? 0;
  let qty: number;
  let gross: number;
  let cash: number;
  let fee: number;
  if (side === 'buy') {
    if (usd > account.cash) return { ok: false, reason: 'Not enough cash.' };
    gross = usd;
    fee = feeOf(gross);
    qty = (gross - fee) / price;
    cash = cents(account.cash - gross);
  } else {
    const heldUsd = held * price;
    if (usd > cents(heldUsd)) return { ok: false, reason: `You hold $${cents(heldUsd).toFixed(2)} of ${coin}.` };
    // Selling (almost) everything sells it all, so no dust is left behind.
    const all = heldUsd - usd < DUST_USD;
    qty = all ? held : usd / price;
    gross = all ? cents(heldUsd) : usd;
    fee = feeOf(gross);
    cash = cents(account.cash + gross - fee);
  }

  const left = side === 'buy' ? held + qty : held - qty;
  const nextQty = { ...account.qty };
  if (left * price < DUST_USD) delete nextQty[coin];
  else nextQty[coin] = left;

  const fill: Fill = { id, at: now.toISOString(), coin, side, qty, price, usd: gross, fee };
  return { ok: true, fill, account: { ...account, cash, qty: nextQty, fills: [fill, ...account.fills] } };
}

/** Cash plus every coin at its price; null while a held coin has no price yet. */
export function accountValue(cash: number, qty: Amounts, prices: Prices): number | null {
  let total = cash;
  for (const [coin, n] of Object.entries(qty) as [TradeCoin, number][]) {
    const p = prices[coin];
    if (p === undefined) return null;
    total += n * p;
  }
  return total;
}

/** What is held, in dollars, biggest first. Coins without a price yet are left out. */
export function holdingsOf(cash: number, qty: Amounts, prices: Prices): Holding[] {
  const out: Holding[] = [];
  if (cash >= 0.005) out.push({ coin: CASH, valueUsd: cash });
  for (const [coin, n] of Object.entries(qty) as [TradeCoin, number][]) {
    const p = prices[coin];
    if (p !== undefined && n * p >= 0.005) out.push({ coin, valueUsd: n * p });
  }
  return out.sort((a, b) => b.valueUsd - a.valueUsd);
}

/** One price bar: its start in unix seconds and its closing price. */
export type Candle = { t: number; close: number };

/**
 * The account's value at each of `times` (unix seconds, ascending): starting from
 * `start`, replaying `fills` (any order) as they happened, and valuing each coin at
 * its latest close at or before that time. Before a coin's first bar, its first close.
 */
export function valueSeries(
  start: { cash: number; qty: Amounts },
  fills: Fill[],
  candles: Partial<Record<TradeCoin, Candle[]>>,
  times: number[],
): number[] {
  const ordered = [...fills].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const qty: Amounts = { ...start.qty };
  let cash = start.cash;
  let next = 0;
  const cursor: Partial<Record<TradeCoin, number>> = {};

  return times.map((t) => {
    while (next < ordered.length && Date.parse(ordered[next].at) / 1000 <= t) {
      const f = ordered[next++];
      if (f.side === 'buy') {
        cash = cents(cash - f.usd);
        qty[f.coin] = (qty[f.coin] ?? 0) + f.qty;
      } else {
        cash = cents(cash + f.usd - f.fee);
        qty[f.coin] = (qty[f.coin] ?? 0) - f.qty;
      }
    }
    let total = cash;
    for (const [coin, n] of Object.entries(qty) as [TradeCoin, number][]) {
      const bars = candles[coin];
      if (!n || !bars?.length) continue;
      let i = cursor[coin] ?? 0;
      while (i + 1 < bars.length && bars[i + 1].t <= t) i++;
      cursor[coin] = i;
      total += n * bars[i].close;
    }
    return total;
  });
}
