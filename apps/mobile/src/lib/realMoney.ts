import type { RealMoney, RealMoneyStatus, Side, StockOwner } from '@osprey/shared';

import { formatUsd } from './format';

// Real money for stocks, the owner only (owner, 2026-12-16): the words and checks the screens share. The server
// decides who may use it and where each order goes (GET /stocks/real-money, the stock account's owner); the app only
// shows what it says. Everyone else gets { available: false } and sees nothing of it. Pure, for tests.

/** What the owner types to turn real money on. The server checks the same words. */
export const REAL_MONEY_CONFIRM = 'REAL MONEY';

/** True for the owner's real-money stock account: the stock account, a run, a rebalance or an order on owner "real". */
export const isReal = (owner: StockOwner | null | undefined): boolean => owner === 'real';

/** The switch's status when this person may use real money (the owner, on a server set up for it), else null. */
export function realMoneyFor(q: RealMoney | undefined): RealMoneyStatus | null {
  return q && q.available ? q : null;
}

/** Typed exactly REAL MONEY: capitals count, spaces around it don't. */
export function typedRealMoney(s: string): boolean {
  return s.trim() === REAL_MONEY_CONFIRM;
}

/** Dollars as the server writes the caps: "$100", "$612.50". */
export function capDollars(usd: number): string {
  return Math.round(usd * 100) % 100 === 0 ? formatUsd(usd, 0) : formatUsd(usd);
}

/** "Up to $100 a trade and $500 in stocks." */
export function capsText(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd'>): string {
  return `Up to ${capDollars(s.maxTradeUsd)} a trade and ${capDollars(s.maxTotalUsd)} in stocks.`;
}

/** What the card says it is, in two sentences. */
export const REAL_MONEY_ABOUT =
  'Trade stocks with real dollars in your own Alpaca account. Only you can see this, and crypto stays pretend.';

/** How much is in stocks now (positions plus buys waiting to fill), shown only while on; null while off. */
export function usedValue(s: Pick<RealMoneyStatus, 'on' | 'usedUsd'>): string | null {
  if (!s.on) return null;
  return s.usedUsd === null ? "Can't read it now" : capDollars(s.usedUsd);
}

/** The confirm sheet that turns it on. */
export function turnOnText(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd'>): string {
  return `New stock orders, mixes, rules and recurring buys will use real dollars in your Alpaca account, up to ${capDollars(s.maxTradeUsd)} a trade and ${capDollars(s.maxTotalUsd)} in stocks. You can lose money. Crypto stays pretend.`;
}

/** The confirm sheet that turns it off. */
export const TURN_OFF_TEXT =
  'Your real-money stock mixes, rules and recurring buys stop, and trades waiting for your OK are skipped. Nothing is sold: your shares stay in your Alpaca account. New stock orders go back to your paper account.';

/** The order sheet's line for a real-money order: "This uses real money: $50.00." */
export function realOrderLine(usd: number): string {
  return `This uses real money: ${formatUsd(usd)}.`;
}

/**
 * Why a hand buy is over a real-money cap, in the server's words, or null. The server checks again (with the latest
 * account); sells are never capped. `status` null: not the owner, or real money is off.
 */
export function realCapProblem(o: { side: Side; usd: number | null; status: RealMoneyStatus | null }): string | null {
  const s = o.status;
  if (!s || !s.on || o.side !== 'buy' || o.usd === null) return null;
  if (o.usd > s.maxTradeUsd + 0.005) return `Real money is capped at ${capDollars(s.maxTradeUsd)} a trade.`;
  if (s.usedUsd !== null && s.usedUsd + o.usd > s.maxTotalUsd + 0.005) {
    return `Real money is capped at ${capDollars(s.maxTotalUsd)} in stocks: this buy would take it to ${capDollars(s.usedUsd + o.usd)}.`;
  }
  return null;
}

/** The money a stock account trades with, in a few words: "Real money, real prices." or "Pretend money, real prices." */
export function moneyWords(owner: StockOwner | null | undefined): string {
  return isReal(owner) ? 'Real money, real prices.' : 'Pretend money, real prices.';
}

/** Where a stock run's shares stay: "your real-money account" or "your paper account". */
export function accountWords(owner: StockOwner | null | undefined): string {
  return isReal(owner) ? 'your real-money account' : 'your paper account';
}

/**
 * A stock form's account words before the stock account has loaded (or when it can't be read). The owner, who may be
 * on real money, gets neutral words until it says which account it is; everyone else gets their paper account, as
 * before. `mayUseReal`: realMoneyFor(...) isn't null.
 */
export function formWords(o: { owner: StockOwner | undefined; ownerName: string | undefined; mayUseReal: boolean; failed: boolean }): {
  name: string;
  money: string;
  account: string;
} {
  if (o.owner !== undefined || !o.mayUseReal) {
    return { name: o.ownerName ?? 'Your paper account', money: moneyWords(o.owner), account: accountWords(o.owner) };
  }
  return { name: o.failed ? "Can't check where it runs right now." : 'Checking where it runs…', money: '', account: 'your stock account' };
}

/** The Stock broker screen's words about your own paper account: while real money is on, orders don't go there. */
export function ownPaperWords(owner: StockOwner | null | undefined): { connected: string; disconnected: string; disconnectBody: string } {
  return isReal(owner)
    ? {
        connected: 'Used for your stock orders when real money is off. Osprey never sees your Alpaca password, and the app never holds the access.',
        disconnected: 'Disconnected. Nothing was sold.',
        disconnectBody:
          'Osprey forgets its access to your paper account. Nothing there is sold or moved. Real money stays on. To remove Osprey at Alpaca too, do it in Alpaca’s dashboard.',
      }
    : {
        connected: 'Your stock orders go to your own Alpaca paper account. Osprey never sees your Alpaca password, and the app never holds the access.',
        disconnected: 'Disconnected. Demo stocks use Osprey’s paper account again.',
        disconnectBody:
          "Osprey forgets its access to your paper account. Nothing there is sold or moved. Demo stocks use Osprey's shared paper account again. To remove Osprey at Alpaca too, do it in Alpaca's dashboard.",
      };
}

/** Reset Demo's line about stocks, which Reset never touches. */
export function resetStocksText(owner: StockOwner | null | undefined): string {
  return isReal(owner) ? 'Stocks stay as they are, in your Alpaca accounts.' : "Stocks stay as they are: they're in the Alpaca paper account.";
}
