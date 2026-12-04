import { costBasis, feesPaid, fillNow, groupByDay, marketPulse, sinceBought, sinceStart } from '../insights';
import type { Fill } from '../paper';

const fill = (over: Partial<Fill> & Pick<Fill, 'id' | 'at'>): Fill => ({
  coin: 'BTC',
  side: 'buy',
  qty: 0.01,
  price: 50_000,
  usd: 500,
  fee: 1.5,
  ...over,
});

// Newest first, as the Demo account keeps them.
const fills: Fill[] = [
  fill({ id: 'C', at: '2026-11-29T12:00:00Z', side: 'sell', qty: 0.01, price: 60_000, usd: 600, fee: 1.8 }),
  fill({ id: 'B', at: '2026-11-29T11:00:00Z', qty: 0.01, price: 40_000, usd: 400, fee: 1.2 }),
  fill({ id: 'A', at: '2026-11-29T10:00:00Z', qty: 0.01, price: 50_000, usd: 500, fee: 1.5 }),
  fill({ id: 'E', at: '2026-11-29T09:00:00Z', coin: 'ETH', qty: 1, price: 2_000, usd: 2_000, fee: 6 }),
];

describe('costBasis', () => {
  it('averages what was paid and takes a proportional share off on a partial sell', () => {
    // Bought 0.02 BTC for $900, sold half: $450 of cost remains on 0.01 BTC.
    const basis = costBasis(fills, 'BTC');
    expect(basis?.qty).toBeCloseTo(0.01, 12);
    expect(basis?.cost).toBeCloseTo(450, 9);
  });

  it('is null when nothing is held, or after selling it all', () => {
    expect(costBasis([], 'BTC')).toBeNull();
    expect(costBasis(fills, 'SOL')).toBeNull();
    const soldOut = [fill({ id: 'S', at: '2026-11-29T13:00:00Z', side: 'sell', qty: 0.01, usd: 700 }), ...fills];
    expect(costBasis(soldOut, 'BTC')).toBeNull();
  });
});

describe('sinceBought', () => {
  it('compares today’s value with the average cost of the coins still held', () => {
    const r = sinceBought(fills, 'BTC', 0.01, 55_000);
    expect(r?.changeUsd).toBeCloseTo(550 - 450, 9);
    expect(r?.changePct).toBeCloseTo((100 / 450) * 100, 9);
  });

  it('is null with nothing to compare', () => {
    expect(sinceBought([], 'BTC', 0.01, 55_000)).toBeNull();
    expect(sinceBought(fills, 'BTC', 0, 55_000)).toBeNull();
  });
});

describe('sinceStart, feesPaid and fillNow', () => {
  it('measures the account against its start', () => {
    expect(sinceStart(10_240, 10_000)).toEqual({ changeUsd: 240, changePct: 2.4 });
    expect(sinceStart(9_900, 10_000)).toEqual({ changeUsd: -100, changePct: -1 });
    expect(sinceStart(0, 0)).toEqual({ changeUsd: 0, changePct: 0 });
  });

  it('adds up fees to the cent', () => {
    expect(feesPaid(fills)).toBe(10.5);
    expect(feesPaid([])).toBe(0);
  });

  it('values one trade at today’s price', () => {
    const r = fillNow(fills[2], 55_000);
    expect(r.valueUsd).toBeCloseTo(550, 9);
    expect(r.changeUsd).toBeCloseTo(50, 9);
    expect(r.changePct).toBeCloseTo(10, 9);
  });
});

describe('marketPulse', () => {
  it('counts coins up and down on the day', () => {
    expect(
      marketPulse({
        BTC: { price: 110, open24h: 100 },
        ETH: { price: 90, open24h: 100 },
        SOL: { price: 100, open24h: 100 },
        XRP: { price: 2, open24h: 1 },
      }),
    ).toEqual({ up: 2, down: 1, total: 4 });
    expect(marketPulse({})).toEqual({ up: 0, down: 0, total: 0 });
  });
});

describe('groupByDay', () => {
  it('puts trades under day headings, newest first', () => {
    const now = new Date(2026, 10, 29, 18, 0);
    const iso = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
    const list = [
      fill({ id: '1', at: iso(27, 9) }),
      fill({ id: '2', at: iso(29, 8) }),
      fill({ id: '3', at: iso(28, 20) }),
      fill({ id: '4', at: iso(29, 16) }),
    ];
    const groups = groupByDay(list, now);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday', '27 Nov']);
    expect(groups[0].fills.map((f) => f.id)).toEqual(['4', '2']);
    expect(groupByDay([], now)).toEqual([]);
  });
});
