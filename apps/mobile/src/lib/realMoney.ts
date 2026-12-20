import type { AccountMode, ActivityEntry, RealCryptoStatus, RealMoney, RealMoneyStatus, RealSwap, Side, StockOwner } from '@osprey/shared';

import { formatUsd } from './format';

// Real money: for stocks, the owner's Alpaca account (owner, 2026-12-16) and invited customers' own real-money Alpaca
// accounts (owner, 2026-12-20); for crypto, the owner only (swaps on Base mainnet from the owner's own Privy wallet,
// REAL MONEY mode). The words and checks the screens share. The server decides who may use it and where each order
// goes (GET /stocks/real-money, the stock account's owner, GET /real-money); the app only shows what it says. Everyone
// else sees nothing of it. Pure, for tests.

/** What the owner types to turn real money on. The server checks the same words. */
export const REAL_MONEY_CONFIRM = 'REAL MONEY';

/** True for the owner's real-money stock account: the stock account, a run, a rebalance or an order on owner "real". */
export const isReal = (owner: StockOwner | null | undefined): boolean => owner === 'real';

/** The switch's status when this person may use real money for stocks (the owner, or an invited customer, on a
 * server set up for it), else null. */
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
export const REAL_MONEY_ABOUT = 'Trade stocks with real dollars in your own Alpaca account. Only you can see this.';

/** The card's line while there is no real-money account to trade in (a customer connects their own first). */
export const NO_ACCOUNT_TEXT =
  'First connect your own real-money Alpaca account on Stock broker. Real money stays off until then, and Osprey only trades it while this is on.';

/** The note under the caps: the most Osprey allows, whether yours are lower, and what counts. */
export function capsNote(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd' | 'limitTradeUsd' | 'limitTotalUsd'>): string {
  const lower = s.maxTradeUsd < s.limitTradeUsd || s.maxTotalUsd < s.limitTotalUsd;
  return (
    `Osprey allows at most ${capDollars(s.limitTradeUsd)} a trade and ${capDollars(s.limitTotalUsd)} in stocks` +
    `${lower ? '; you set yours lower' : ''}. In stocks: what you hold plus buys waiting to fill, also ones placed in ` +
    'Alpaca’s own app. Sells are never capped, and your own limits and Pause everything still apply.'
  );
}

/**
 * A cap typed in the caps sheet, in dollars: more than 0 and at most Osprey's (`limitUsd`), rounded to cents. Empty
 * means Osprey's own cap (null). `what`: "a trade" or "in stocks", for the message.
 */
export function readCap(typed: string, limitUsd: number, what: 'a trade' | 'in stocks'): { usd: number | null; problem: string | null } {
  const t = typed.trim().replace(/^\$/, '').replace(/,/g, '').trim();
  if (t === '') return { usd: null, problem: null };
  const n = Number(t);
  if (!/^\d*\.?\d+$/.test(t) || !Number.isFinite(n) || n <= 0) return { usd: null, problem: 'Type an amount in dollars, like 50.' };
  const usd = Math.round(n * 100) / 100;
  if (usd <= 0) return { usd: null, problem: 'Type an amount in dollars, like 50.' };
  if (usd > limitUsd + 0.005) return { usd: null, problem: `The most you can set is ${capDollars(limitUsd)} ${what}.` };
  return { usd, problem: null };
}

/** A cap as the sheet shows it to edit: "100", "612.5"; empty while it is Osprey's own. */
export function capField(usd: number, limitUsd: number): string {
  return usd >= limitUsd - 0.005 ? '' : String(Math.round(usd * 100) / 100);
}

/** How much is in stocks now (positions plus buys waiting to fill), shown only while on; null while off. */
export function usedValue(s: Pick<RealMoneyStatus, 'on' | 'usedUsd'>): string | null {
  if (!s.on) return null;
  return s.usedUsd === null ? "Can't read it now" : capDollars(s.usedUsd);
}

/** The confirm sheet that turns it on. */
export function turnOnText(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd'>): string {
  return `New stock orders, mixes, rules and recurring buys will use real dollars in your Alpaca account, up to ${capDollars(s.maxTradeUsd)} a trade and ${capDollars(s.maxTotalUsd)} in stocks. You can lose money. Your stocks then show under Real money, at the top.`;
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

/** The Stock broker screen's words about your own real-money (live) Alpaca account, for invited customers. */
export const LIVE_ACCOUNT_WORDS = {
  connect:
    'Trade stocks with real dollars in your own Alpaca account. Alpaca’s own page opens over the app: sign in there and pick your real-money (live) account, not a paper one.',
  connected:
    'Your real-money Alpaca account is connected. Osprey only trades it while Real money is on in Account, within your caps.',
  fine: 'Osprey never sees your Alpaca password, and the app never holds the access. Connecting another account, or disconnecting this one, turns real money off first.',
  disconnected: 'Disconnected. Real money is off. Nothing was sold.',
  disconnectBody:
    'Real money turns off first: your real-money stock mixes, rules and recurring buys stop. Nothing is sold: your shares stay in your Alpaca account, and orders already sent still go through there. To remove Osprey at Alpaca too, do it in Alpaca’s dashboard.',
};

/** Reset Demo's line about stocks, which Reset never touches. */
export function resetStocksText(owner: StockOwner | null | undefined): string {
  return isReal(owner) ? 'Stocks stay as they are, in your Alpaca accounts.' : "Stocks stay as they are: they're in the Alpaca paper account.";
}

// ---------------------------------------------------------------------------------------------------------------
// REAL MONEY mode (the owner only, on the web): the top switch reads Real money instead of Live, and every screen
// then shows the owner's real book (crypto on Base mainnet) under a red REAL MONEY bar. Stocks show where their
// money is: real-money stocks under Real money, paper stocks under Demo.

export type ModeOption = { value: AccountMode; label: string };
/** The mode choices: the owner's are Real money and Demo (the Base Sepolia test wallet stays under Account > Login
 * and wallet); everyone else's are Live and Demo, as before. `short`: the top switch's narrow words (Real | Demo),
 * with the red Real money bar under it. */
export function modeOptions(owner: boolean, short = false): ModeOption[] {
  return owner
    ? [
        { value: 'real', label: short ? 'Real' : 'Real money' },
        { value: 'demo', label: 'Demo' },
      ]
    : [
        { value: 'live', label: 'Live' },
        { value: 'demo', label: 'Demo' },
      ];
}

/** What waits for you on the real book while Demo shows, or null when nothing does: "2 unread, 1 to approve". */
export function realWaitingText(w: { unread: number; approvals: number } | undefined): string | null {
  if (!w || w.unread + w.approvals === 0) return null;
  const parts = [w.unread > 0 ? `${w.unread} unread` : null, w.approvals > 0 ? `${w.approvals} to approve` : null];
  return parts.filter((p): p is string => p !== null).join(', ');
}

/** Where the stock screens are: 'here', or under the other mode ('real' or 'demo'), or 'checking' while the owner's
 * stock switch hasn't loaded. Everyone but the owner: always here, as before. `stocks`: GET /stocks/real-money. */
export type StocksPlace = 'here' | 'real' | 'demo' | 'checking';
export function stocksPlace(o: { mode: AccountMode; owner: boolean; stocks: RealMoney | undefined }): StocksPlace {
  const realOn = o.stocks?.available === true && o.stocks.on;
  if (o.mode === 'real') return o.stocks === undefined ? 'checking' : realOn ? 'here' : 'demo';
  if (!o.owner) return 'here';
  return o.stocks === undefined ? 'checking' : realOn ? 'real' : 'here';
}

/** What a stock screen shows instead when the stocks are under the other mode. */
export function stocksElsewhereText(place: Exclude<StocksPlace, 'here'>, failed: boolean): { title: string; body: string; go: AccountMode | null } {
  if (place === 'real') {
    return { title: 'Your stocks are under Real money', body: 'Real money is on for stocks, so they show with the rest of your real money.', go: 'real' };
  }
  if (place === 'demo') {
    return {
      title: 'Your stocks are under Demo',
      body: 'Real money for stocks is off, so your stock account is a paper one. To trade stocks with real money, turn it on below in Account.',
      go: 'demo',
    };
  }
  return failed
    ? { title: "Can't check where your stocks are", body: 'Try again in a moment.', go: null }
    : { title: 'Checking where your stocks are', body: 'One moment.', go: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Real money for crypto (GET /real-money on the real book).

export type RealCrypto = NonNullable<RealCryptoStatus['crypto']>;

/** The red bar's words. */
export const REAL_BAR = 'Real money';
export const REAL_BAR_DETAIL = 'Your wallet on Base';

export const CRYPTO_ABOUT =
  "Swaps on Base from your own Privy wallet. Osprey never holds your money: its key can only make swaps through 0x, within its policy's limits, never a send.";

/** "ETH (held as WETH) and BTC (as cbBTC)": the coins offered, not the cash. */
export function coinsText(c: Pick<RealCrypto, 'coins'>): string {
  const parts = c.coins.filter((x) => x.coin !== 'USDC').map((x, i) => `${x.coin} (${i === 0 ? 'held as ' : 'as '}${x.token})`);
  return parts.length <= 1 ? (parts[0] ?? 'no coins') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The crypto switch's state, in a title and a line. */
export function cryptoState(c: Pick<RealCrypto, 'on' | 'ready' | 'reasons' | 'dryRun'>): { title: string; detail: string; on: boolean } {
  if (!c.ready) {
    return { title: 'Not set up on the server', detail: c.reasons.map((r) => r.message).join(' ') || 'The server is missing its settings.', on: false };
  }
  if (!c.on) return { title: 'Off', detail: 'No swap is made. Your wallet and its coins stay as they are.', on: false };
  if (c.dryRun) return { title: 'On, dry run', detail: 'Swaps are quoted only: nothing is signed or sent.', on: true };
  return { title: 'On', detail: 'Swaps use real money from your wallet on Base.', on: true };
}

/** The caps, as the server set them (the app can't change them), and how much of each is used. */
export function cryptoCapLines(c: Pick<RealCrypto, 'caps' | 'usedTotalUsd' | 'usedTodayUsd'>): { label: string; value: string; strong?: boolean }[] {
  return [
    { label: 'Most a swap', value: capDollars(c.caps.maxTradeUsd) },
    { label: 'Put into coins', value: `${capDollars(c.usedTotalUsd)} of ${capDollars(c.caps.maxTotalUsd)}`, strong: true },
    { label: 'Traded today', value: `${capDollars(c.usedTodayUsd)} of ${capDollars(c.caps.maxDayUsd)}` },
  ];
}

/** The promise every swap keeps, in one sentence. */
export function priceGuard(c: Pick<RealCrypto, 'caps'>): string {
  return `A swap is refused if its price is more than ${c.caps.maxGapPct}% worse than Coinbase's, or it would slip more than ${c.caps.slippagePct}%.`;
}

/** The sheet that turns crypto on. */
export function cryptoTurnOnText(c: Pick<RealCrypto, 'caps' | 'coins'>): string {
  return `Osprey's key is added to your wallet, so new swaps, mixes, rules and recurring buys here use real money on Base: up to ${capDollars(c.caps.maxTradeUsd)} a swap, ${capDollars(c.caps.maxTotalUsd)} in coins and ${capDollars(c.caps.maxDayUsd)} traded a day, in ${coinsText(c)}. Privy asks you to allow the key. You can lose money.`;
}

export const CRYPTO_TURN_OFF_TEXT =
  "Queued swaps are cancelled, and their trades catch up when you turn it back on. Swaps already sent to Base finish. Nothing is sold, and Osprey's key is removed from your wallet.";

/** Why the switch can't be turned on yet, or null. */
export function cryptoOnProblem(c: Pick<RealCrypto, 'ready' | 'signer'>, walletAddress: string | null): string | null {
  if (!c.ready) return 'The server is not set up for it yet.';
  if (!c.signer) return "The server doesn't name Osprey's key yet.";
  if (!walletAddress) return 'Your wallet is still loading.';
  return null;
}

/** A hand buy over a cap, in the server's words, or null (the server checks again). Sells are never capped; any trade
 * needs crypto on. */
export function cryptoTradeProblem(o: { side: Side; usd: number | null; crypto: RealCrypto | null }): string | null {
  const c = o.crypto;
  if (!c) return 'Checking real money…';
  if (!c.on) return 'Real money for crypto is off. Turn it on in Account.';
  if (o.side !== 'buy' || o.usd === null) return null;
  if (o.usd > c.caps.maxTradeUsd + 0.005) return `Real money is capped at ${capDollars(c.caps.maxTradeUsd)} a swap.`;
  if (c.usedTotalUsd + o.usd > c.caps.maxTotalUsd + 0.005) {
    return `Real money is capped at ${capDollars(c.caps.maxTotalUsd)} in coins: this buy would take it to ${capDollars(c.usedTotalUsd + o.usd)}.`;
  }
  if (c.usedTodayUsd + o.usd > c.caps.maxDayUsd + 0.005) {
    return `Real money is capped at ${capDollars(c.caps.maxDayUsd)} traded a day: this buy would take today to ${capDollars(c.usedTodayUsd + o.usd)}.`;
  }
  return null;
}

/** How a sell goes out: in swaps of at most the trade cap, one after another. */
export function sellLegsText(usd: number, maxTradeUsd: number): string | null {
  const legs = Math.ceil(usd / maxTradeUsd - 1e-9);
  return legs > 1 ? `It goes out as ${legs} swaps of at most ${capDollars(maxTradeUsd)}, one after another.` : null;
}

export const BASESCAN = 'https://basescan.org';
export const txUrl = (hash: string) => `${BASESCAN}/tx/${hash}`;
export const addressUrl = (address: string) => `${BASESCAN}/address/${address}`;

/** The swap with this id in the latest status (on its way or ended in the last day), else `fallback`. */
export function latestSwap(id: string, c: Pick<RealCrypto, 'activeSwaps' | 'recentSwaps'> | null | undefined, fallback: RealSwap): RealSwap {
  return c?.activeSwaps.find((w) => w.id === id) ?? c?.recentSwaps.find((w) => w.id === id) ?? fallback;
}

export type SwapView = { title: string; body: string; done: boolean; ok: boolean };
/** A swap's state in plain words: Waiting, Sending, then Done or why not. "Nothing was swapped" whenever nothing was. */
export function swapView(w: Pick<RealSwap, 'status' | 'reason' | 'fillIds'>): SwapView {
  const nothing = w.fillIds.length === 0;
  const partly = nothing ? 'Nothing was swapped.' : `${w.fillIds.length === 1 ? 'One swap' : `${w.fillIds.length} swaps`} went through before it stopped; they're in Activity.`;
  switch (w.status) {
    case 'queued':
      return { title: 'Waiting its turn', body: 'Swaps go out one at a time from your wallet.', done: false, ok: false };
    case 'working':
      return { title: 'Sending', body: 'Getting a price, signing and waiting for Base.', done: false, ok: false };
    case 'confirmed':
      return { title: 'Done', body: 'Recorded on Base.', done: true, ok: true };
    case 'expired':
      return { title: 'Not sent', body: `It waited too long, so it wasn't sent. ${partly}`, done: true, ok: false };
    case 'cancelled':
      return { title: 'Cancelled', body: `Real money was turned off before it was sent. ${partly}`, done: true, ok: false };
    case 'dry_run':
      return { title: 'Dry run', body: 'Quoted only: nothing was signed or sent.', done: true, ok: false };
    default:
      return { title: 'Failed', body: [w.reason, partly].filter(Boolean).join(' '), done: true, ok: false };
  }
}

/** What a confirmed swap got, from its fills in Activity: the coins, the dollars, the network fee and the price paid. */
export function swapReceipt(w: Pick<RealSwap, 'fillIds'>, entries: readonly ActivityEntry[] | undefined): { qty: number; usd: number; fee: number; price: number } | null {
  const fills = (entries ?? []).flatMap((e) => (e.fill && w.fillIds.includes(e.fill.id) ? [e.fill] : []));
  if (fills.length === 0 || fills.length < w.fillIds.length) return null;
  const qty = fills.reduce((n, f) => n + f.qty, 0);
  const usd = fills.reduce((n, f) => n + f.usd, 0);
  const fee = fills.reduce((n, f) => n + f.fee, 0);
  return { qty, usd, fee, price: qty > 0 ? usd / qty : 0 };
}

/** An answer that says nothing for sure (lost, or a server error): what was asked may still happen on the server, so
 * read the state again before acting on it. */
export const unclearAnswer = (status: number) => status === 0 || status >= 500;

/** A Review whose Confirm got no clear answer (lost, or a server error): its swap may be on its way. */
export type UnclearReview = { key: string; coin: string; side: Side; usd: number; all: boolean };

/** The idempotency key for a new Review: the unclear one's when it is the same trade (coin, side, amount, or sell
 * all), so confirming again can never make a second swap; otherwise a fresh key. */
export function reviewKey(unclear: UnclearReview | null, next: Omit<UnclearReview, 'key'>, fresh: () => string): string {
  const same =
    unclear !== null && unclear.coin === next.coin && unclear.side === next.side && unclear.all === next.all && (next.all || unclear.usd === next.usd);
  return same ? unclear.key : fresh();
}

/** One line of the coin's swaps on their way: "Buy $100.00 of BTC, sending". */
export function onTheWayText(swaps: readonly Pick<RealSwap, 'coin' | 'side' | 'usd' | 'status'>[], coin: string): string | null {
  const mine = swaps.filter((s) => s.coin === coin);
  if (mine.length === 0) return null;
  return `On its way: ${mine.map((s) => `${s.side === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(s.usd)} of ${s.coin}, ${s.status === 'queued' ? 'waiting its turn' : 'sending'}`).join('; ')}.`;
}

/** A fill's fee line, its cash line (what was spent, or the cash it brought) and the note under them. Demo: the 0.3%
 * fee is inside what was spent or comes out of the sale. Real money: the network fee was paid in ETH apart from the
 * swap, so the cash moved by exactly the fill's amount. */
export function fillCash(f: { side: Side; usd: number; fee: number }, real: boolean): { feeLabel: string; label: string; usd: number; note: string } {
  const buy = f.side === 'buy';
  return {
    feeLabel: real ? 'Network fee (paid in ETH)' : 'Fee',
    label: buy ? 'Spent' : 'Cash received',
    usd: buy || real ? f.usd : f.usd - f.fee,
    note: real
      ? 'The network fee was paid in ETH from your wallet, apart from this amount. No Osprey fee.'
      : `${buy ? 'The fee is included in what you spent.' : 'The fee comes out of what it sold for.'} It is 0.3%, a placeholder for swap costs.`,
  };
}

/** The auto-trading permission on real money: what it may do, in the design's words. */
export const REAL_PERMISSION_WARNING =
  "Osprey's key can only make swaps, never send money out. If our server were broken into, swaps up to the policy's daily limits could be misdirected, so keep only what you're willing to trade in this wallet.";

/** The permission's caps on real money: the server's caps, or less if you set your own. */
export function realPermissionCaps(c: Pick<RealCrypto, 'caps'>): string {
  return `At most ${capDollars(c.caps.maxTradeUsd)} a swap and ${capDollars(c.caps.maxDayUsd)} a day (the server's caps), or less if you set caps below.`;
}
