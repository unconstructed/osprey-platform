import type { AccountMove, ActivityEntry, BrokerLinks } from '@osprey/shared';

import history from '../../../../../../packages/shared/fixtures/api/account-history.json';
import links from '../../../../../../packages/shared/fixtures/api/broker-links.json';
import { accountsTotal, activityLines, brokerSite, coinLines, cashIn, linkedTrades, markOf, moveLines, ospreyMoney, stocksHome, transferText, transferTitle } from '../accounts';

const NOW = new Date(2026, 11, 26, 12);
const d = links as Extract<BrokerLinks, { available: true }>;

it("reads a broker's history out, with the way the money went", () => {
  const lines = moveLines(history as AccountMove[], NOW);
  expect(lines.map((l) => [l.title, l.detail, l.value])).toEqual([
    ['Bought AAPL', '23 Dec · 1 AAPL', '$195.00'],
    ['Withdrawal', '23 Dec', '−$80.00'],
    ['Dividend SPY', '22 Dec', '+$1.02'],
    ['Deposit', '21 Dec', '+$500.00'],
  ]);
  const euros: AccountMove = { id: 'e', day: '2026-12-26', kind: 'deposit', symbol: null, qty: null, usd: null };
  expect(moveLines([euros], NOW)).toEqual([{ id: 'e', title: 'Deposit', detail: 'Today', value: undefined }]);
});

it("makes crypto's history from its trades and money moves only", () => {
  const e = (id: string, kind: ActivityEntry['kind'], amountUsd: number | null, title = ''): ActivityEntry => ({ id, at: new Date(2026, 11, 25, 9).toISOString(), kind, title, detail: '', why: null, fill: null, amountUsd });
  const fill = { id: 'f', at: '', coin: 'BTC', side: 'buy', qty: 0.001, price: 95000, usd: 95, fee: 0, source: 'strategy', subscriptionId: 's' } as unknown as ActivityEntry['fill'];
  const entries = [{ ...e('1', 'trade', 95), fill }, e('2', 'blocked', 5), e('3', 'chain_in', 150, 'Received on Base'), e('4', 'cash_out', 20, 'Took out'), e('5', 'paused', null)];
  expect(activityLines(entries, NOW)).toEqual([
    { id: '1', title: 'Bought BTC', detail: 'Yesterday · Strategy', value: '$95.00' },
    { id: '3', title: 'Deposit', detail: 'Yesterday · Received on Base', value: '+$150.00' },
    { id: '4', title: 'Withdrawal', detail: 'Yesterday', value: '−$20.00' },
  ]);
});

it('adds up a coin across the free pool and the strategies', () => {
  const a = {
    holdings: [{ coin: 'BTC' as const, valueUsd: 120 }, { coin: 'USDC' as const, valueUsd: 75 }],
    free: { cash: 50, qty: { BTC: 0.001 } },
    sleeves: [{ cash: 25, qty: { BTC: 0.0005 }, subscriptionId: 's', strategy: 'x', name: 'X', allocationUsd: 50, valueUsd: 50 }],
  };
  expect(coinLines(a)).toEqual([{ coin: 'BTC', name: 'Bitcoin', qty: '0.0015 BTC', usd: 120 }]);
  expect(cashIn(a)).toBe(75);
  expect(cashIn({ holdings: [] })).toBe(0);
});

it('gives one total only when every account is known', () => {
  expect(accountsTotal([1000, 250, 114.72])).toBeCloseTo(1364.72);
  expect(accountsTotal([1000, null])).toBeNull();
  expect(accountsTotal([0, 0])).toBe(0);
});

it('finds where stocks trade, and where a broker is', () => {
  expect(stocksHome(d.links)).toBeUndefined();
  const [link] = d.links;
  const here = { ...link, accounts: [{ ...link.accounts[0], tradesStocks: true }] };
  expect(stocksHome([here])?.link.name).toBe('Coinbase');
  expect(brokerSite('Alpaca')).toBe('https://app.alpaca.markets');
  expect(brokerSite('Nowhere')).toBeUndefined();
  expect(transferText('Alpaca', false)).toMatch(/^Your stocks are held at Alpaca, a US broker\. Your bank is linked at Alpaca, so money comes in there\. Log in/);
  expect(transferText('Coinbase', true)).toBe('Your bank is linked at Coinbase, so money goes out there.');
  expect([transferTitle('Alpaca', false), transferTitle('Alpaca', true), transferTitle('Coinbase', true)]).toEqual(['Deposit to stocks', 'Withdraw from stocks', 'Withdraw from Coinbase']);
  expect([markOf('Coinbase'), markOf('Kraken'), markOf('tastytrade')]).toEqual(['CB', 'K', 'T']);
});

it('adds the Osprey wallet and stock account up as one account', () => {
  const [crypto, stocks] = [{ total: 250, cash: 75 }, { total: 1000, cash: 412.6 }];
  expect(ospreyMoney([crypto, stocks])).toEqual({ total: 1250, cash: 487.6 });
  // No stock account, or your stocks are at your own broker: only the wallet counts.
  expect(ospreyMoney([crypto, null])).toEqual(crypto);
  expect(ospreyMoney([null, null])).toEqual({ total: 0, cash: 0 });
  // One of them can't be read: no total, rather than a wrong one.
  expect(ospreyMoney([crypto, undefined])).toBeUndefined();
});

it('tags a connected account with what Osprey trades there now', () => {
  const a = d.links[0].accounts[0];
  expect(linkedTrades(a, { crypto: true, stocks: true })).toEqual(['crypto']);
  expect(linkedTrades({ ...a, tradesStocks: true }, { crypto: true, stocks: true })).toEqual(['crypto', 'stocks']);
  // Chosen for stocks, but real money is off: nothing trades.
  expect(linkedTrades({ ...a, tradesStocks: true }, { crypto: false, stocks: false })).toEqual([]);
  expect(linkedTrades(a, {})).toEqual([]);
});
