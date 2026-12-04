import { accountValue, FEE_RATE, holdingsOf, newPaperAccount, placeOrder, valueSeries, type PaperAccount } from '../paper';

const T0 = new Date('2026-11-29T10:00:00Z');
const later = (min: number) => new Date(T0.getTime() + min * 60_000);

function mustFill(result: ReturnType<typeof placeOrder>): PaperAccount {
  if (!result.ok) throw new Error(result.reason);
  return result.account;
}

describe('placeOrder', () => {
  it('buys at the live price and takes the fee from the dollars spent', () => {
    const r = placeOrder(newPaperAccount(T0), { coin: 'BTC', side: 'buy', usd: 100 }, 50_000, later(1), 'A');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.account.cash).toBe(9_900);
    expect(r.fill.fee).toBe(0.3);
    expect(r.account.qty.BTC).toBeCloseTo((100 - 0.3) / 50_000, 12);
    expect(r.account.fills[0].id).toBe('A');
  });

  it('sells part of a holding and pays out less the fee', () => {
    const a = mustFill(placeOrder(newPaperAccount(T0), { coin: 'ETH', side: 'buy', usd: 1_000 }, 2_000, later(1), 'A'));
    const r = placeOrder(a, { coin: 'ETH', side: 'sell', usd: 500 }, 2_000, later(2), 'B');
    if (!r.ok) throw new Error(r.reason);
    expect(r.account.cash).toBeCloseTo(9_000 + 500 - 500 * FEE_RATE, 2);
    expect(r.account.qty.ETH).toBeCloseTo(0.4985 - 0.25, 12);
  });

  it('selling (almost) everything sells it all, leaving no dust', () => {
    const a = mustFill(placeOrder(newPaperAccount(T0), { coin: 'SOL', side: 'buy', usd: 100 }, 70, later(1), 'A'));
    const heldUsd = (a.qty.SOL ?? 0) * 70;
    const r = placeOrder(a, { coin: 'SOL', side: 'sell', usd: Math.floor(heldUsd * 100) / 100 }, 70, later(2), 'B');
    if (!r.ok) throw new Error(r.reason);
    expect(r.account.qty.SOL).toBeUndefined();
    expect(r.fill.qty).toBe(a.qty.SOL);
  });

  it('refuses orders it cannot fill', () => {
    const a = newPaperAccount(T0);
    // Each refusal says what to do instead.
    expect(placeOrder(a, { coin: 'BTC', side: 'buy', usd: 10_001 }, 50_000, T0, 'A')).toEqual({
      ok: false,
      reason: 'You have $10,000.00 to spend. Enter less.',
    });
    expect(placeOrder(a, { coin: 'BTC', side: 'buy', usd: 0.5 }, 50_000, T0, 'A')).toEqual({ ok: false, reason: 'Enter an amount of $1 or more.' });
    expect(placeOrder(a, { coin: 'BTC', side: 'sell', usd: 10 }, 50_000, T0, 'A')).toEqual({ ok: false, reason: 'You have no BTC to sell yet.' });
    const held = mustFill(placeOrder(a, { coin: 'BTC', side: 'buy', usd: 100 }, 50_000, T0, 'A'));
    expect(placeOrder(held, { coin: 'BTC', side: 'sell', usd: 500 }, 50_000, T0, 'B')).toEqual({
      ok: false,
      reason: 'You can sell up to $99.70 of BTC.',
    });
    expect(placeOrder(a, { coin: 'BTC', side: 'buy', usd: 10 }, NaN, T0, 'A')).toEqual({
      ok: false,
      reason: "BTC's price is loading. Try again in a moment.",
    });
  });
});

describe('accountValue and holdingsOf', () => {
  const qty = { BTC: 0.1, ETH: 2 };
  it('adds cash and coins at their prices', () => {
    expect(accountValue(1_000, qty, { BTC: 50_000, ETH: 2_000 })).toBe(10_000);
    expect(accountValue(1_000, qty, { BTC: 50_000 })).toBeNull();
  });
  it('lists holdings biggest first, with cash as USDC', () => {
    expect(holdingsOf(1_000, qty, { BTC: 50_000, ETH: 2_000 })).toEqual([
      { coin: 'BTC', valueUsd: 5_000 },
      { coin: 'ETH', valueUsd: 4_000 },
      { coin: 'USDC', valueUsd: 1_000 },
    ]);
  });
});

describe('valueSeries', () => {
  it('replays trades over price history', () => {
    const t0 = T0.getTime() / 1000;
    const a = mustFill(placeOrder(newPaperAccount(T0), { coin: 'BTC', side: 'buy', usd: 1_000 }, 100, later(10), 'A'));
    const bars = [
      { t: t0, close: 100 },
      { t: t0 + 600, close: 100 },
      { t: t0 + 1200, close: 110 },
    ];
    const values = valueSeries({ cash: a.startUsd, qty: {} }, a.fills, { BTC: bars }, [t0, t0 + 600, t0 + 1200]);
    const coins = (1_000 - 3) / 100;
    expect(values[0]).toBe(10_000);
    expect(values[1]).toBeCloseTo(9_000 + coins * 100, 6);
    expect(values[2]).toBeCloseTo(9_000 + coins * 110, 6);
  });

  it('values steady holdings with no trades', () => {
    expect(valueSeries({ cash: 5, qty: { ETH: 1 } }, [], { ETH: [{ t: 0, close: 2 }, { t: 10, close: 3 }] }, [0, 10])).toEqual([7, 8]);
  });
});
