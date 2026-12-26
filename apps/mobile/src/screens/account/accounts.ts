import type { Account, AccountMove, ActivityEntry, BrokerLink, Coin, LinkedAccount, TradeCoin, Trades } from '@osprey/shared';

import { coinName } from '../../lib/coinNames';
import { formatQty, formatUsd } from '../../lib/format';
import { amountText, dayLabel, filterOf, sourceLabel } from '../activity/entries';

// What the account pages (Osprey, its Stocks and Crypto, a connected broker) say about an account: its history in words, where its
// deposits happen, and the total of all of them. Pure, for tests.

/** One line of an account's history. */
export type HistoryLine = { id: string; title: string; detail: string; value?: string };

const MOVES: Record<AccountMove['kind'], { title: string; sign: string }> = {
  deposit: { title: 'Deposit', sign: '+' },
  withdrawal: { title: 'Withdrawal', sign: '−' },
  dividend: { title: 'Dividend', sign: '+' },
  buy: { title: 'Bought', sign: '' },
  sell: { title: 'Sold', sign: '' },
};

/** A broker's history: "Deposit, 21 Dec, +$500.00", "Bought SPY, 23 Dec · 0.62 SPY, $398.10". */
export function moveLines(moves: readonly AccountMove[], now = new Date()): HistoryLine[] {
  return moves.map((m) => {
    const { title, sign } = MOVES[m.kind];
    // Noon, so the day is the same in every time zone the phone may be in.
    const day = dayLabel(`${m.day}T12:00:00`, now);
    return {
      id: m.id,
      title: m.symbol ? `${title} ${m.symbol}` : title,
      detail: m.qty === null ? day : `${day} · ${m.qty.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${m.symbol ?? ''}`.trim(),
      value: m.usd === null ? undefined : `${sign}${formatUsd(m.usd)}`,
    };
  });
}

/** Crypto's history, from its own activity: the trades that happened and the money that came and went. */
export function activityLines(entries: readonly ActivityEntry[], now = new Date()): HistoryLine[] {
  return entries.flatMap((e): HistoryLine[] => {
    const day = dayLabel(e.at, now);
    if (e.kind === 'trade' && e.fill) {
      return [{ id: e.id, title: `${e.fill.side === 'buy' ? 'Bought' : 'Sold'} ${e.fill.coin}`, detail: `${day} · ${sourceLabel(e.fill.source)}`, value: formatUsd(e.fill.usd) }];
    }
    if (filterOf(e.kind) !== 'cash') return [];
    const into = e.kind === 'cash_in' || e.kind === 'chain_in';
    return [{ id: e.id, title: into ? 'Deposit' : 'Withdrawal', detail: e.kind === 'chain_in' || e.kind === 'chain_out' ? `${day} · ${e.title}` : day, value: amountText(e) ?? undefined }];
  });
}

/** The coins of a crypto account, biggest first, with how much of each it holds in all (its strategies' too). */
export function coinLines(a: Pick<Account, 'holdings' | 'free' | 'sleeves'>): { coin: Coin; name: string; qty: string; usd: number }[] {
  return a.holdings.flatMap((h) => {
    if (h.coin === 'USDC') return [];
    const coin: TradeCoin = h.coin;
    const qty = [a.free, ...a.sleeves].reduce((sum, p) => sum + (p.qty[coin] ?? 0), 0);
    return [{ coin, name: coinName(coin), qty: `${formatQty(qty)} ${coin}`, usd: h.valueUsd }];
  });
}

/** A crypto account's cash: USDC, its strategies' too. */
export const cashIn = (a: Pick<Account, 'holdings'>) => a.holdings.find((h) => h.coin === 'USDC')?.valueUsd ?? 0;

/** What is in one part of the Osprey account. */
export type Pot = { total: number; cash: number };

/** The Osprey account as one: your Osprey wallet (crypto) and your own stock account. A part is null when you have
 * none, undefined while it can't be read: then what is in it all isn't known. */
export function ospreyMoney(parts: readonly (Pot | null | undefined)[]): Pot | undefined {
  if (parts.includes(undefined)) return undefined;
  return parts.reduce<Pot>((sum, p) => ({ total: sum.total + (p?.total ?? 0), cash: sum.cash + (p?.cash ?? 0) }), { total: 0, cash: 0 });
}

/** What Osprey trades in a connected account now, for its tags. */
export function linkedTrades(a: Pick<LinkedAccount, 'tradesStocks'>, on: { crypto?: boolean; stocks?: boolean }): Trades[] {
  return [...(on.crypto ? (['crypto'] as const) : []), ...(a.tradesStocks && on.stocks ? (['stocks'] as const) : [])];
}

/** Your accounts together, or null while any of them isn't known. */
export function accountsTotal(parts: readonly (number | null)[]): number | null {
  return parts.length === 0 || parts.includes(null) ? null : parts.reduce<number>((sum, p) => sum + (p ?? 0), 0);
}

/** Where a broker's own site is, by the name we show it under: its deposits and withdrawals happen there. */
const SITES: Record<string, string> = {
  Alpaca: 'https://app.alpaca.markets',
  Coinbase: 'https://www.coinbase.com',
  Kraken: 'https://www.kraken.com',
  Webull: 'https://www.webull.com',
  Public: 'https://public.com',
  'E*TRADE': 'https://us.etrade.com',
  tastytrade: 'https://tastytrade.com',
  Moomoo: 'https://www.moomoo.com',
};
export const brokerSite = (name: string): string | undefined => SITES[name];

/** What moving money at a broker takes: a sheet's title, and its one or two sentences. The Osprey account's stocks are
 * held at Alpaca, so this is one of the few places that name it. */
export function transferTitle(name: string, out: boolean): string {
  if (name === 'Alpaca') return out ? 'Withdraw from stocks' : 'Deposit to stocks';
  return `${out ? 'Withdraw from' : 'Deposit to'} ${name}`;
}
export function transferText(name: string, out: boolean): string {
  const held = name === 'Alpaca' ? 'Your stocks are held at Alpaca, a US broker. ' : '';
  const how = name === 'Alpaca' ? ' Log in, then Banking, then Transfer Money. A transfer takes 1 to 3 business days.' : '';
  return `${held}Your bank is linked at ${name}, so money ${out ? 'goes out' : 'comes in'} there.${how}`;
}

/** The connected account your stocks trade in, if any. */
export function stocksHome(links: readonly BrokerLink[]): { link: BrokerLink; account: LinkedAccount } | undefined {
  for (const link of links) {
    const account = link.accounts.find((a) => a.tradesStocks);
    if (account) return { link, account };
  }
  return undefined;
}

/** A square mark's letters: "S", "CB", "E*". */
export const markOf = (name: string) => (name === 'Coinbase' ? 'CB' : name.slice(0, 1).toUpperCase());
