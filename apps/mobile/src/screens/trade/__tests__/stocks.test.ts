import type { StockAccount } from '@osprey/shared';

import { combinedTotal, heldValue, marketText, nyTime, orderStatus, stockOrderProblem, stocksAreOff, whenItFills } from '../stocks';

const account: StockAccount = {
  broker: 'Alpaca paper',
  owner: 'osprey',
  ownerName: "Osprey's Demo account",
  cash: 900,
  equity: 1000,
  positions: [{ symbol: 'AAPL', name: 'Apple', qty: 0.5, valueUsd: 100, avgPrice: 190, price: 200, gainUsd: 5 }],
  market: { isOpen: false, nextOpen: '2026-12-15T14:30:00Z', nextClose: '2026-12-15T21:00:00Z' },
};

describe('market hours', () => {
  it('says when it opens or closes, in New York time', () => {
    expect(nyTime('2026-12-15T14:30:00Z')).toBe('Tue 9:30 AM ET');
    expect(marketText(account.market)).toBe('Closed · opens Tue 9:30 AM ET');
    expect(marketText({ ...account.market, isOpen: true })).toBe('Open · closes Tue 4:00 PM ET');
    expect(whenItFills(account.market)).toContain('waits and fills when it opens');
    expect(whenItFills(undefined)).toBe('It fills at the market price.');
  });
});

describe('stockOrderProblem', () => {
  const base = { side: 'buy' as const, usd: 50, all: false, cash: 900, heldUsd: 100 };
  it('passes a good order', () => {
    expect(stockOrderProblem(base)).toBeNull();
    expect(stockOrderProblem({ ...base, side: 'sell', all: true, usd: null })).toBeNull();
  });
  it('says what is wrong', () => {
    expect(stockOrderProblem({ ...base, usd: 0.5 })).toBe('Enter an amount of at least $1.');
    expect(stockOrderProblem({ ...base, usd: 1000 })).toBe('You have $900.00 of stock cash.');
    expect(stockOrderProblem({ ...base, maxPerTradeUsd: 20 })).toBe("That's over your limit of $20.00 per trade.");
    expect(stockOrderProblem({ ...base, side: 'sell', usd: 150 })).toContain('You hold about $100.00');
    expect(stockOrderProblem({ ...base, side: 'sell', heldUsd: 0 })).toBe("You don't hold any yet.");
  });
  it('refuses a locked buy first, but never a sell', () => {
    const locked = 'Single stocks and other funds unlock at Balanced. Change your stock level or unlock God mode in Account.';
    expect(stockOrderProblem({ ...base, usd: 0.5, locked })).toBe(locked);
    expect(stockOrderProblem({ ...base, side: 'sell', locked })).toBeNull();
    expect(stockOrderProblem({ ...base, side: 'sell', all: true, usd: null, locked })).toBeNull();
    expect(stockOrderProblem({ ...base, locked: null })).toBeNull();
  });
});

describe('balances and orders', () => {
  it('adds the two Demo balances, without stocks when they are off', () => {
    expect(combinedTotal(10_000, account, false)).toBe(11_000);
    expect(combinedTotal(10_000, undefined, false)).toBeNull();
    expect(combinedTotal(10_000, undefined, true)).toBe(10_000);
    expect(combinedTotal(null, account, false)).toBeNull();
  });
  it('finds a holding', () => {
    expect(heldValue(account, 'AAPL')).toEqual({ qty: 0.5, usd: 100 });
    expect(heldValue(account, 'MSFT')).toEqual({ qty: 0, usd: 0 });
  });
  it('names statuses and spots stocks being off', () => {
    expect(orderStatus({ status: 'accepted', waitedForOpen: true })).toBe('Waiting for the market to open');
    expect(orderStatus({ status: 'filled', waitedForOpen: false })).toBe('Filled');
    expect(stocksAreOff({ code: 'stocks_off' })).toBe(true);
    expect(stocksAreOff(undefined)).toBe(false);
  });
});
