import type { StockAccount } from '@osprey/shared';

import { freeShares, heldValue, marketText, needsPaperAccount, needsRealMoney, noStockAccount, nyTime, orderStatus, sharesText, stockOrderProblem, stocksAreOff, stocksBlocked, whenItFills } from '../stocks';

const account: StockAccount = {
  broker: 'Alpaca',
  owner: 'real',
  ownerName: 'Your real-money account',
  cash: 900,
  freeCash: 900,
  equity: 1000,
  positions: [{ symbol: 'AAPL', name: 'Apple', qty: 0.5, inMixesQty: 0, valueUsd: 100, avgPrice: 190, price: 200, gainUsd: 5 }],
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
    expect(stockOrderProblem({ ...base, usd: 1000 })).toBe('You have $900.00 of stock cash free.');
    expect(stockOrderProblem({ ...base, maxPerTradeUsd: 20 })).toBe("That's over your limit of $20.00 per trade.");
    expect(stockOrderProblem({ ...base, side: 'sell', usd: 150 })).toContain('You hold about $100.00');
    expect(stockOrderProblem({ ...base, side: 'sell', heldUsd: 0 })).toBe("You don't hold any yet.");
  });
  it('sells only the shares outside stock mixes', () => {
    expect(stockOrderProblem({ ...base, side: 'sell', heldUsd: 0, inMixes: true })).toBe("All of it is in your stock mixes, so there's none to sell by hand.");
    expect(stockOrderProblem({ ...base, side: 'sell', usd: 150, inMixes: true })).toContain('You can sell about $100.00 by hand');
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
  it('tells stocks switched off from real money not on yet', () => {
    expect([needsRealMoney({ code: 'real_money_needed' }), stocksBlocked({ code: 'real_money_needed' }), stocksAreOff({ code: 'real_money_needed' })]).toEqual([true, true, false]);
    expect([needsRealMoney({ code: 'stocks_off' }), stocksBlocked({ code: 'stocks_off' })]).toEqual([false, true]);
    expect(stocksBlocked(undefined)).toBe(false);
    // The paper account, before an Alpaca paper account is connected.
    const paper = { code: 'paper_account_needed' };
    expect([needsPaperAccount(paper), needsRealMoney(paper), noStockAccount(paper), stocksBlocked(paper)]).toEqual([true, false, true, true]);
  });
  it('counts only the free shares, and says how many are in stock mixes', () => {
    const mixed: StockAccount = {
      ...account,
      positions: [{ symbol: 'BND', name: 'Vanguard Total Bond Market ETF', qty: 3.2, inMixesQty: 2, valueUsd: 230.4, avgPrice: 72, price: 72, gainUsd: 0 }],
    };
    expect(freeShares(mixed, 'BND')).toEqual({
      qty: expect.closeTo(1.2, 9),
      usd: 86.4,
      inMixes: 2,
      line: 'You hold 3.2 BND; 2.0 of it is in your stock mixes. You can sell up to 1.2.',
    });
    expect(freeShares({ ...mixed, owner: 'own' }, 'BND').line).toBe('You hold 3.2 BND; 2.0 of it is in your stock mixes. You can sell up to 1.2.');
    const all = { ...mixed, positions: [{ ...mixed.positions[0], inMixesQty: 3.2 }] };
    expect(freeShares(all, 'BND')).toMatchObject({ qty: 0, usd: 0, line: expect.stringContaining("There's none to sell by hand.") });
    expect(freeShares(account, 'AAPL')).toEqual({ qty: 0.5, usd: 100, inMixes: 0, line: null });
    expect(freeShares(account, 'MSFT')).toEqual({ qty: 0, usd: 0, inMixes: 0, line: null });
    expect([sharesText(3.2), sharesText(2), sharesText(0.1234567)]).toEqual(['3.2', '2.0', '0.123456']);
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
