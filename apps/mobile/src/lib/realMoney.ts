import type { ActivityEntry, Me, RealCryptoStatus, RealMoney, RealMoneyStatus, RealSwap, Side, StockOwner } from '@osprey/shared';

import type { Book, CryptoBook } from '../api/client';
import { formatUsd } from './format';

// Real money: for stocks, the owner's Alpaca account (owner, 2026-12-16) and invited customers' own real-money Alpaca
// accounts (owner, 2026-12-20); for crypto, the owner's and invited customers' own Privy wallets (swaps on Base
// mainnet). The words and checks the screens share. The server decides who may use it and where each order
// goes (GET /stocks/real-money, the stock account's owner, GET /real-money); the app only shows what it says. Everyone
// else sees nothing of it. Pure, for tests.

/** What you type to turn real money on. The server checks the same words. */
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

/** The card's line while there is no real-money account to trade in (a customer connects their own first). */
export const NO_ACCOUNT_TEXT =
  'Connect your own real-money stock account first.';

/** The note under the caps: the most Osprey allows, whether yours are lower, and what counts. */
export function capsNote(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd' | 'limitTradeUsd' | 'limitTotalUsd'>): string {
  const lower = s.maxTradeUsd < s.limitTradeUsd || s.maxTotalUsd < s.limitTotalUsd;
  return (
    `Osprey allows at most ${capDollars(s.limitTradeUsd)} a trade and ${capDollars(s.limitTotalUsd)} in stocks` +
    `${lower ? '; you set yours lower' : ''}. In stocks: what you hold plus buys waiting to fill, also ones placed in ` +
    'your broker’s own app. Sells are never capped, and your own limits and Pause everything still apply.'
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

/** Your caps in one line: "$100 a trade, $500 in stocks. $450 in stocks now". */
export function capsLine(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd' | 'on' | 'usedUsd'>): string {
  const line = `${capDollars(s.maxTradeUsd)} a trade, ${capDollars(s.maxTotalUsd)} in stocks`;
  const used = usedValue(s);
  return used === null ? line : s.usedUsd === null ? `${line}. ${used}` : `${line}. ${used} in stocks now`;
}

/** The confirm sheet that turns it on. */
export function turnOnText(s: Pick<RealMoneyStatus, 'maxTradeUsd' | 'maxTotalUsd'>, at = 'your stock account'): string {
  return `New stock orders, mixes, rules and recurring buys will use real dollars in ${at}, up to ${capDollars(s.maxTradeUsd)} a trade and ${capDollars(s.maxTotalUsd)} in stocks. You can lose money.`;
}

/** The confirm sheet that turns it off. */
export const TURN_OFF_TEXT =
  'Your real-money stock mixes, rules and recurring buys stop, and trades waiting for your OK are skipped. Nothing is sold: your shares stay in your stock account. You can turn it on again any time.';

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

/** Where a stock run's shares stay. */
export const accountWords = (owner: StockOwner | null | undefined): string => (isReal(owner) ? 'your real-money account' : 'your paper account');

/** A stock form's account words before the stock account has loaded (or when it can't be read). */
export function formWords(o: { owner: StockOwner | undefined; ownerName: string | undefined; failed: boolean }): { name: string; money: string; account: string } {
  if (o.owner !== undefined) return { name: o.ownerName ?? 'Your stock account', money: isReal(o.owner) ? 'Real money, real prices.' : 'Paper money, real prices.', account: accountWords(o.owner) };
  return { name: o.failed ? "Can't check where it runs right now." : 'Checking where it runs…', money: '', account: 'your stock account' };
}

/** The Stocks page's words about your own Alpaca paper account, in the paper account. */
export const PAPER_ACCOUNT_WORDS = {
  connect:
    'Practice stocks at real prices, with no real dollars. Your free paper account is held at Alpaca, a US broker, and its page opens over the app: sign in there and pick your paper account.',
  disconnected: 'Disconnected. Nothing was sold.',
  disconnectBody:
    'Your paper stock mixes and rules stop, and Osprey forgets its access. Nothing is sold or moved. To remove Osprey at Alpaca too, do it in Alpaca’s dashboard.',
};

/** The Stocks page's words about your own real-money (live) Alpaca account, for invited customers. */
export const LIVE_ACCOUNT_WORDS = {
  connect:
    'Trade stocks with real dollars. Your account is held at Alpaca, a US broker, and its page opens over the app: sign in there and pick your real-money (live) account, not a paper one.',
  fine: 'Osprey never sees your Alpaca password, and the app never holds the access. Connecting another account, or disconnecting this one, turns real money off first.',
  disconnected: 'Disconnected. Real money is off. Nothing was sold.',
  disconnectBody:
    'Real money turns off first: your real-money stock mixes, rules and recurring buys stop. Nothing is sold: your shares stay in your account at Alpaca, and orders already sent still go through there. To remove Osprey at Alpaca too, do it in Alpaca’s dashboard.',
};

// ---------------------------------------------------------------------------------------------------------------
// The two sides of the app: Crypto (your Osprey wallet, on Base) and Stocks (your own stock account, at Alpaca). The paper account
// has both sides for everyone.

export const SIDES = [
  { value: 'crypto', label: 'Crypto' },
  { value: 'stocks', label: 'Stocks' },
] as const;

/** Where the money on a side is, in the bar at the top. */
export const realBarDetail = (side: 'crypto' | 'stocks', at: CryptoBook = 'real') => (side === 'stocks' ? 'Your stock account' : at === 'coinbase' ? 'Your Coinbase' : 'Your Osprey wallet');

/** What Coinbase takes from a trade at its first level; the server measures each trade's (coinbase/worker.py FEE). */
const COINBASE_FEE = 0.009;
export const coinbaseFee = (usd: number) => usd * COINBASE_FEE;
/** What a trade in your own Coinbase costs, said before it is made. CoW's words (SWAP_FEES) are for its own swaps only. */
export const COINBASE_FEES = "Coinbase charges its own fee, about 0.9% of the trade (less if you trade a lot there). It's taken from what you spend or get. No Osprey fee.";

/** The words that depend on where crypto trades: the wallet on Base, or their own Coinbase. */
export const CRYPTO_AT = {
  real: {
    coinbase: false,
    money: 'Your Osprey wallet',
    from: 'your own wallet',
    cash: 'USDC, in your Osprey wallet',
    strategyMoney: 'Real money, in your Osprey wallet.',
    rule: 'Real money, swapped on Base.',
    did: 'Swapped on Base',
    record: 'Recorded on Base.',
    trades: 'Swaps on Base, each recorded there.',
    hand: 'A swap on Base from your own wallet',
    prices: 'Trades come from your own wallet, with fees inside the price. No Osprey fee.',
    entry: 'A swap on Base from your own wallet, at the price it got. Its BaseScan link is in the entry above.',
    export: 'Your swaps on Base',
    listed: ' on Base',
    safe: 'Money can never leave your wallet.',
  },
  coinbase: {
    coinbase: true,
    money: 'Your money in Coinbase',
    from: 'your own Coinbase',
    cash: 'Dollars and USDC, in your Coinbase',
    strategyMoney: 'Real money, in your Coinbase.',
    rule: 'Real money, traded in your Coinbase.',
    did: 'Traded in your Coinbase',
    record: 'In your Coinbase.',
    trades: 'Trades in your Coinbase, each listed there too.',
    hand: 'A trade in your own Coinbase',
    prices: `Trades happen in your own Coinbase. ${COINBASE_FEES}`,
    entry: 'A trade in your own Coinbase, at the price it got. The fee is what Coinbase said it would be; Coinbase lists the exact one.',
    export: 'Your trades in Coinbase',
    listed: ' in your Coinbase',
    safe: 'Osprey can’t send money out of your Coinbase.',
  },
} as const;

/** The book a login opens on: paper until there is a real-money account, then real money, always: the Crypto side for
 * whoever has turned crypto on, else Stocks. `last`: where they traded crypto last on this device. */
export function openOn({ realMoney: r }: Pick<Me, 'realMoney'>, last: CryptoBook = 'real'): Book {
  if (!r.started) return 'paper';
  if (r.coinbase && last === 'coinbase') return 'coinbase';
  return r.allowed && r.cryptoStarted ? 'real' : 'own';
}

/** The paper account's bar. */
export const PAPER_BAR = 'Paper money';
export const paperBarDetail = (side: 'crypto' | 'stocks') => (side === 'crypto' ? 'practice crypto at live prices' : 'practice stocks at live prices');

/** What waits for you on the crypto side while Stocks shows, or null when nothing does: "2 unread, 1 to approve". */
export function realWaitingText(w: { unread: number; approvals: number } | undefined): string | null {
  if (!w || w.unread + w.approvals === 0) return null;
  const parts = [w.unread > 0 ? `${w.unread} unread` : null, w.approvals > 0 ? `${w.approvals} to approve` : null];
  return parts.filter((p): p is string => p !== null).join(', ');
}

// ---------------------------------------------------------------------------------------------------------------
// Real money for crypto (GET /real-money on the real book).

export type RealCrypto = NonNullable<RealCryptoStatus['crypto']>;

/** The red bar's words. */
export const REAL_BAR = 'Real money';

export const CRYPTO_ABOUT =
  'Buy and sell coins from a wallet only you own. Osprey can trade for you, but it can never send your money to anyone else.';

/** Who finds the price and makes the swap, and what its terms ask every app to say before a trade. */
export const SWAP_BY = 'Powered by CoW Protocol';
export const SWAP_TERMS = { label: 'CoW Swap terms', url: 'https://cow.fi/legal/cowswap-terms' };

const COINS_NAMED = 4;
/** The coins offered, not the cash: "BTC and ETH", or the first few and how many more. */
export function coinsText(c: Pick<RealCrypto, 'coins'>): string {
  const all: string[] = c.coins.filter((x) => x.coin !== 'USDC').map((x) => x.coin);
  if (all.length === 0) return 'no coins';
  if (all.length === 1) return all[0];
  if (all.length <= COINS_NAMED) return `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
  return `${all.slice(0, COINS_NAMED - 1).join(', ')} and ${all.length - COINS_NAMED + 1} more`;
}

/** The crypto switch's state, in a title and a line. */
export function cryptoState(c: Pick<RealCrypto, 'on' | 'ready' | 'reasons' | 'dryRun' | 'venue'>): { title: string; detail: string; on: boolean } {
  if (!c.ready) return { title: 'Not ready yet', detail: c.reasons.map((r) => r.message).join(' ') || "Osprey isn't set up for it yet.", on: false };
  if (!c.on) return { title: 'Off', detail: `Nothing trades. Your ${c.venue ? 'Coinbase' : 'wallet'} and its coins stay as they are.`, on: false };
  if (c.dryRun) return { title: 'On, practice run', detail: 'Osprey only checks prices: nothing is bought or sold.', on: true };
  return { title: 'On', detail: `Trades use real money ${c.venue ? 'in your Coinbase' : 'from your wallet'}.`, on: true };
}

/** The caps, as the server set them (the app can't change them), and how much of each is used. */
export function cryptoCapLines(c: Pick<RealCrypto, 'caps' | 'usedTotalUsd' | 'usedTodayUsd'>): { label: string; value: string; strong?: boolean }[] {
  return [
    { label: 'Most a trade', value: capDollars(c.caps.maxTradeUsd) },
    { label: 'Put into coins', value: `${capDollars(c.usedTotalUsd)} of ${capDollars(c.caps.maxTotalUsd)}`, strong: true },
    { label: 'Traded today', value: `${capDollars(c.usedTodayUsd)} of ${capDollars(c.caps.maxDayUsd)}` },
  ];
}

/** The promise every swap keeps, in one sentence. */
export function priceGuard(c: Pick<RealCrypto, 'caps' | 'venue'>): string {
  if (c.venue) return `Osprey sends nothing while Coinbase's quote is more than ${c.caps.maxGapPct}% worse than its last price. It's a market order, so the price you get can differ a little from the quote.`;
  return `Osprey never takes a price more than ${c.caps.maxGapPct}% worse than Coinbase's, fees included.`;
}

/** What a swap costs, said before it is made. */
export const SWAP_FEES =
  "Fees are inside the price: the exchange's 0.02% (it also keeps up to half of any better price it finds) and Base's network fee, usually a few cents. The first trade with a coin has a one-time setup fee of a few cents too. No Osprey fee.";

/** The sheet that turns crypto on. */
export function cryptoTurnOnText(c: Pick<RealCrypto, 'caps' | 'coins'>): string {
  return `Osprey gets a key that can trade for you in ${coinsText(c)}: up to ${capDollars(c.caps.maxTradeUsd)} a trade, ${capDollars(c.caps.maxTotalUsd)} in coins and ${capDollars(c.caps.maxDayUsd)} traded a day. Everything it buys or sells comes back to your own wallet. It's real money, and you can lose it. Privy asks you to allow the key next.`;
}

export const CRYPTO_TURN_OFF_TEXT =
  "Trades still waiting are cancelled, and catch up when you turn it back on. One already on its way finishes. Nothing is sold, and Osprey's key comes off your wallet.";

/** The sheets that turn crypto in your own Coinbase on and off. */
export function coinbaseTurnOnText(c: Pick<RealCrypto, 'caps'>): string {
  return `Osprey can then trade coins in your own Coinbase: up to ${capDollars(c.caps.maxTradeUsd)} a trade, ${capDollars(c.caps.maxTotalUsd)} in coins and ${capDollars(c.caps.maxDayUsd)} traded a day. Coins you already hold there count too. It's real money, and you can lose it.`;
}
export const COINBASE_TURN_OFF_TEXT =
  'Trades still waiting are cancelled, and catch up when you turn it back on. One already sent finishes. Nothing is sold: everything stays in your Coinbase.';

/** Why the switch can't be turned on yet, or null. */
export function cryptoOnProblem(c: Pick<RealCrypto, 'ready' | 'signer'>, walletAddress: string | null): string | null {
  if (!c.ready || !c.signer) return "Osprey isn't set up for real crypto yet.";
  if (!walletAddress) return 'Your wallet is still loading.';
  return null;
}

/** A hand buy over a cap, in the server's words, or null (the server checks again). Sells are never capped; any trade
 * needs crypto on. */
export function cryptoTradeProblem(o: { side: Side; usd: number | null; crypto: RealCrypto | null }): string | null {
  const c = o.crypto;
  if (!c) return 'Checking real money…';
  if (!c.on) return 'Crypto is off. Turn it on in Account.';
  if (o.side !== 'buy' || o.usd === null) return null;
  if (o.usd > c.caps.maxTradeUsd + 0.005) return `Real money is capped at ${capDollars(c.caps.maxTradeUsd)} a trade.`;
  if (c.usedTotalUsd + o.usd > c.caps.maxTotalUsd + 0.005) {
    return `Real money is capped at ${capDollars(c.caps.maxTotalUsd)} in coins: this buy would take it to ${capDollars(c.usedTotalUsd + o.usd)}.`;
  }
  if (c.usedTodayUsd + o.usd > c.caps.maxDayUsd + 0.005) {
    return `Real money is capped at ${capDollars(c.caps.maxDayUsd)} traded a day: this buy would take today to ${capDollars(c.usedTodayUsd + o.usd)}.`;
  }
  return null;
}

/** How a sell goes out: in trades of at most the trade cap, one after another. */
export function sellLegsText(usd: number, maxTradeUsd: number): string | null {
  const legs = Math.ceil(usd / maxTradeUsd - 1e-9);
  return legs > 1 ? `It sells in ${legs} parts of at most ${capDollars(maxTradeUsd)}, one after another.` : null;
}

export const BASESCAN = 'https://basescan.org';
export const txUrl = (hash: string) => `${BASESCAN}/tx/${hash}`;
export const addressUrl = (address: string) => `${BASESCAN}/address/${address}`;

/** The swap with this id in the latest status (on its way or ended in the last day), else `fallback`. */
export function latestSwap(id: string, c: Pick<RealCrypto, 'activeSwaps' | 'recentSwaps'> | null | undefined, fallback: RealSwap): RealSwap {
  return c?.activeSwaps.find((w) => w.id === id) ?? c?.recentSwaps.find((w) => w.id === id) ?? fallback;
}

export type SwapView = { title: string; body: string; done: boolean; ok: boolean };
/** A swap's state in plain words: waiting, setting up or finding a price, then Done or why not. "Nothing was swapped"
 * whenever nothing was. */
export function swapView(w: Pick<RealSwap, 'coin' | 'status' | 'step' | 'reason' | 'fillIds'>, at: CryptoBook = 'real'): SwapView {
  if (at === 'coinbase') return coinbaseView(w);
  const nothing = w.fillIds.length === 0;
  const partly = nothing ? 'Nothing was swapped.' : `${w.fillIds.length === 1 ? 'One swap' : `${w.fillIds.length} swaps`} went through before it stopped; they're in Activity.`;
  switch (w.status) {
    case 'queued':
      return { title: 'Waiting its turn', body: 'Trades go out one at a time from your wallet.', done: false, ok: false };
    case 'working':
      return w.step === 'approve'
        ? { title: 'Setting up', body: `A one-time step before your wallet can trade ${w.coin}. It takes about a minute.`, done: false, ok: false }
        : { title: 'Finding the best price', body: 'This usually takes a minute or two. You can leave this screen.', done: false, ok: false };
    case 'confirmed':
      return { title: 'Done', body: 'It went through.', done: true, ok: true };
    case 'expired':
      return { title: 'Not sent', body: `It waited too long, so it wasn't sent. ${partly}`, done: true, ok: false };
    case 'cancelled':
      return { title: 'Cancelled', body: `Real money was turned off before it was sent. ${partly}`, done: true, ok: false };
    case 'dry_run':
      return { title: 'Practice run', body: 'Osprey only checked the price: nothing was bought or sold.', done: true, ok: false };
    default:
      return { title: 'Failed', body: [w.reason, partly].filter(Boolean).join(' '), done: true, ok: false };
  }
}

/** The same for an order in your own Coinbase. The server's reason says what happened, and that nothing was traded. */
function coinbaseView(w: Pick<RealSwap, 'status' | 'reason' | 'fillIds'>): SwapView {
  const partly = w.fillIds.length ? 'Part of it went through before it stopped; it’s in Activity.' : null;
  const why = [w.reason, partly].filter(Boolean).join(' ') || 'Nothing was traded.';
  switch (w.status) {
    case 'queued':
      return { title: 'Waiting its turn', body: 'Trades go out one at a time to your Coinbase.', done: false, ok: false };
    case 'working':
      return { title: 'Sent to Coinbase', body: w.reason ?? 'This usually takes a few seconds. You can leave this screen.', done: false, ok: false };
    case 'confirmed':
      return { title: 'Done', body: 'It went through.', done: true, ok: true };
    case 'expired':
      return { title: 'Not sent', body: why, done: true, ok: false };
    case 'cancelled':
      return { title: 'Cancelled', body: why, done: true, ok: false };
    case 'dry_run':
      return { title: 'Practice run', body: 'Osprey only checked the price: nothing was bought or sold.', done: true, ok: false };
    default:
      return { title: 'Failed', body: why, done: true, ok: false };
  }
}

/** What a confirmed swap got, from its fills in Activity: the coins, the dollars (a buy's include the fees, a sell's are
 * before them), the fees, and the price without them. */
export function swapReceipt(w: Pick<RealSwap, 'side' | 'fillIds'>, entries: readonly ActivityEntry[] | undefined): { qty: number; usd: number; fee: number; price: number } | null {
  const fills = (entries ?? []).flatMap((e) => (e.fill && w.fillIds.includes(e.fill.id) ? [e.fill] : []));
  if (fills.length === 0 || fills.length < w.fillIds.length) return null;
  const qty = fills.reduce((n, f) => n + f.qty, 0);
  const usd = fills.reduce((n, f) => n + f.usd, 0);
  const fee = fills.reduce((n, f) => n + f.fee, 0);
  return { qty, usd, fee, price: qty > 0 ? (w.side === 'buy' ? usd - fee : usd) / qty : 0 };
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

/** One line of the coin's swaps on their way: "Buy $100.00 of BTC, trading now". */
export function onTheWayText(swaps: readonly Pick<RealSwap, 'coin' | 'side' | 'usd' | 'status'>[], coin: string): string | null {
  const mine = swaps.filter((s) => s.coin === coin);
  if (mine.length === 0) return null;
  return `On its way: ${mine.map((s) => `${s.side === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(s.usd)} of ${s.coin}, ${s.status === 'queued' ? 'waiting its turn' : 'trading now'}`).join('; ')}.`;
}

/** What to ask before the same trade again while one is on its way: a second Review is a second trade, not a retry.
 * null when none is. */
export function againText(swaps: readonly Pick<RealSwap, 'coin' | 'side' | 'usd' | 'status'>[], coin: string, side: Side): string | null {
  const same = swaps.filter((s) => s.coin === coin && s.side === side);
  if (same.length === 0) return null;
  const which = same.length === 1 ? `A ${formatUsd(same[0]!.usd)} ${side} of ${coin} is already on its way` : `${same.length} ${side}s of ${coin} are already on their way`;
  return `${which}. This would be another one.`;
}

/** A fill's fee line, its cash line (what was spent, or the cash it brought) and the note under them. The fees are inside
 * what a buy spent, and come out of what a sell sold for: 0.3% on paper; the exchange's and the network's for real. */
export function fillCash(f: { side: Side; usd: number; fee: number }, paper = false, at: CryptoBook = 'real'): { feeLabel: string; label: string; usd: number; note: string } {
  const buy = f.side === 'buy';
  return {
    feeLabel: paper ? 'Fee' : 'Fees',
    label: buy ? 'Spent' : 'Cash received',
    usd: buy ? f.usd : f.usd - f.fee,
    note: paper
      ? `${buy ? 'The fee is included in what you spent.' : 'The fee comes out of what it sold for.'} It is 0.3%, standing in for a real swap's costs.`
      : at === 'coinbase'
        ? `Coinbase's fee ${buy ? 'is included in what you spent' : 'comes out of what it sold for'}. No Osprey fee.`
      : `The exchange's and the network's fees ${buy ? 'are included in what you spent' : 'come out of what it sold for'}. No Osprey fee.`,
  };
}

/** The auto-trading permission on real money: what it may do, in plain words. */
export const REAL_PERMISSION_WARNING =
  "Osprey's key can only trade, and what it buys or sells always comes back to your own wallet. If our server were broken into, someone could still make bad trades within the daily limits, so keep only what you're willing to trade in this wallet.";

export const COINBASE_PERMISSION_WARNING =
  "Osprey can only trade in your Coinbase; it can't send money out. If our server were broken into, someone could still make bad trades within the daily limits, so keep only what you're willing to trade there.";

/** The permission's caps on real money: Osprey's, or less if you set your own. */
export function realPermissionCaps(c: Pick<RealCrypto, 'caps'>): string {
  return `At most ${capDollars(c.caps.maxTradeUsd)} a trade and ${capDollars(c.caps.maxDayUsd)} a day, or less if you set caps below.`;
}
