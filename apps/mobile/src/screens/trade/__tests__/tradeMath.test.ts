import type { Fill } from '@osprey/shared';

import { describeFill, feeOf, orderProblem, previewOrder } from '../tradeMath';

describe('hand trades', () => {
  it('charge 0.3% of the gross, half-up to the cent, like the API', () => {
    expect(feeOf(100)).toBe(0.3);
    expect(feeOf(120)).toBe(0.36);
    expect(feeOf(1)).toBe(0); // 0.3 cents rounds down
    expect(feeOf(5)).toBe(0.02); // 1.5 cents rounds up
  });

  it('preview a buy, a sell and a sell of everything', () => {
    expect(previewOrder({ side: 'buy', usd: 100, price: 50_000 })).toEqual({ gross: 100, fee: 0.3, qty: 99.7 / 50_000, net: 100 });
    expect(previewOrder({ side: 'sell', usd: 100, price: 50_000 })).toEqual({ gross: 100, fee: 0.3, qty: 0.002, net: 99.7 });
    const all = previewOrder({ side: 'sell', usd: 0, price: 2_000, all: true, heldQty: 0.25 });
    expect(all).toEqual({ gross: 500, fee: 1.5, qty: 0.25, net: 498.5 });
  });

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

  it('describe a fill in plain words', () => {
    const fill: Fill = {
      id: 'f', at: '2026-11-30T12:00:00Z', coin: 'BTC', side: 'sell', qty: 0.002, price: 60_000, usd: 120, fee: 0.36,
      source: 'manual', why: 'Sold by hand.', subscriptionId: null, ruleId: null,
    };
    expect(describeFill(fill)).toBe('Sold 0.002 BTC at $60,000.00. You got $119.64 after the $0.36 fee.');
    expect(describeFill({ ...fill, side: 'buy', usd: 100, fee: 0.3 })).toBe('Bought 0.002 BTC at $60,000.00 for $100.00. Fee $0.30.');
  });
});
