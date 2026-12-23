import { orderProblem } from '../tradeMath';

describe('hand trades', () => {
  it('say why an order cannot be sent', () => {
    const base = { coin: 'BTC' as const, side: 'buy' as const, usd: 100, price: 50_000, stale: false, cash: 1_000, heldQty: 0 };
    expect(orderProblem(base)).toBeNull();
    expect(orderProblem({ ...base, price: undefined })).toBe('Waiting for the live price of BTC.');
    expect(orderProblem({ ...base, stale: true })).toMatch(/out of date/);
    expect(orderProblem({ ...base, usd: 5_000 })).toBe('You have $1,000.00 of free cash.');
    expect(orderProblem({ ...base, usd: 0.5 })).toBe('The smallest order is $1.');
    expect(orderProblem({ ...base, usd: 600, maxPerTradeUsd: 500 })).toMatch(/limit of \$500 a trade/);
    expect(orderProblem({ ...base, usd: 600, cash: 10_000, maxPerTradeUsd: null })).toBeNull();
    expect(orderProblem({ ...base, side: 'sell' })).toBe("You don't hold any BTC to sell.");
    expect(orderProblem({ ...base, side: 'sell', heldQty: 0.001 })).toMatch(/You hold \$50\.00 of BTC/);
    expect(orderProblem({ ...base, side: 'sell', heldQty: 0.001, usd: 50, all: true })).toBeNull();
  });
});
