import { canStartOver, cashMoved, clockTime, feeNote, freshFillIds, resetFacts, tradeCount, tradeTime, unsoldBuyIds } from '../activity';
import type { Fill } from '../paper';

const fill = (over: Partial<Fill> & Pick<Fill, 'id'>): Fill => ({
  at: '2026-11-29T12:00:00Z',
  coin: 'BTC',
  side: 'buy',
  qty: 0.001932,
  price: 51_613.36,
  usd: 100,
  fee: 0.3,
  ...over,
});

/** A local time as ISO, so the tests pass in any time zone. */
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).toISOString();

describe('cashMoved', () => {
  it('spends a buy’s whole amount and brings in a sell’s value less the fee', () => {
    expect(cashMoved(fill({ id: 'A' }))).toBe(-100);
    expect(cashMoved(fill({ id: 'B', side: 'sell', usd: 100, fee: 0.3 }))).toBe(99.7);
    // To the cent, with no float crumbs.
    expect(cashMoved(fill({ id: 'C', side: 'sell', usd: 0.3, fee: 0.1 }))).toBe(0.2);
  });
});

describe('times', () => {
  const now = new Date(2026, 10, 29, 14, 30);

  it('gives the clock time with leading zeros', () => {
    expect(clockTime(at(2026, 10, 29, 9, 5))).toBe('09:05');
    expect(clockTime(at(2026, 10, 29, 23, 59))).toBe('23:59');
  });

  it('puts the day in front for the details sheet', () => {
    expect(tradeTime(at(2026, 10, 29, 14, 5), now)).toBe('Today 14:05');
    expect(tradeTime(at(2026, 10, 28, 9, 7), now)).toBe('Yesterday 09:07');
    expect(tradeTime(at(2026, 10, 20, 18, 0), now)).toBe('20 Nov 18:00');
  });
});

describe('tradeCount', () => {
  it('says trade for one, trades for the rest', () => {
    expect(tradeCount(0)).toBe('0 trades');
    expect(tradeCount(1)).toBe('1 trade');
    expect(tradeCount(12)).toBe('12 trades');
  });
});

describe('resetFacts', () => {
  it('states what starting over loses, and what you start again with', () => {
    expect(resetFacts(3, 10_240.18)).toBe('Resets 3 Demo trades and your $10,240.18 balance. You start again with $10,000.');
    expect(resetFacts(1, 9_999.7)).toBe('Resets 1 Demo trade and your $9,999.70 balance. You start again with $10,000.');
  });

  it('leaves out the trades when there are none, and the figure while prices load', () => {
    expect(resetFacts(0, 10_000)).toBe('Resets your $10,000.00 balance. You start again with $10,000.');
    expect(resetFacts(2, null)).toBe('Resets 2 Demo trades and your balance. You start again with $10,000.');
  });

  it('says the saved account is what goes when it couldn’t be read', () => {
    expect(resetFacts(0, 10_000, { unread: true })).toBe(
      "Your saved Demo account didn't open. Starting over replaces it with a new $10,000 account.",
    );
    expect(resetFacts(2, 9_990, { unread: true })).toBe(
      "Your saved Demo account didn't open. Starting over replaces it, and 2 unsaved Demo trades, with a new $10,000 account.",
    );
  });
});

describe('canStartOver', () => {
  const fresh = { fills: [], cash: 10_000, startUsd: 10_000 };

  it('is off while the account opens and on a fresh one with nothing to reset', () => {
    expect(canStartOver(null, false)).toBe(false);
    expect(canStartOver(fresh, false)).toBe(false);
  });

  it('is on once there are trades, and always while the saved account couldn’t be read', () => {
    expect(canStartOver({ ...fresh, fills: [fill({ id: 'A' })], cash: 9_900 }, false)).toBe(true);
    expect(canStartOver(fresh, true)).toBe(true);
    expect(canStartOver(null, true)).toBe(false);
  });
});

describe('unsoldBuyIds', () => {
  it('keeps the buys with no later sell of that coin', () => {
    // Newest first: bought BTC (D) after selling it (C), so only D's coins are surely held.
    const fills = [
      fill({ id: 'D' }),
      fill({ id: 'C', side: 'sell' }),
      fill({ id: 'B', coin: 'ETH' }),
      fill({ id: 'A' }),
    ];
    expect([...unsoldBuyIds(fills)].sort()).toEqual(['B', 'D']);
  });

  it('is empty with no buys, or when every buy was sold after', () => {
    expect(unsoldBuyIds([]).size).toBe(0);
    expect(unsoldBuyIds([fill({ id: 'B', side: 'sell' }), fill({ id: 'A' })]).size).toBe(0);
  });
});

describe('freshFillIds', () => {
  // Newest first, as the Demo account keeps them.
  const fills = [fill({ id: 'C' }), fill({ id: 'B' }), fill({ id: 'A' })];

  it('picks the newest trades since the last count', () => {
    expect(freshFillIds(fills, 1)).toEqual(['C', 'B']);
    expect(freshFillIds(fills, 0)).toEqual(['C', 'B', 'A']);
  });

  it('is empty with nothing new, no count yet, or a count from before a reset', () => {
    expect(freshFillIds(fills, 3)).toEqual([]);
    expect(freshFillIds(fills, null)).toEqual([]);
    expect(freshFillIds(fills, 7)).toEqual([]);
    expect(freshFillIds([], 0)).toEqual([]);
  });
});

describe('feeNote', () => {
  it('says where the fee came from and what was left', () => {
    expect(feeNote(fill({ id: 'A' }))).toBe('The $0.30 fee came out of the $100.00, so $99.70 bought BTC.');
    expect(feeNote(fill({ id: 'B', side: 'sell', coin: 'ETH', usd: 50, fee: 0.15 }))).toBe(
      'The $0.15 fee came out of the $50.00, so $49.85 reached your cash.',
    );
  });

  it('says so when a trade was too small for a fee', () => {
    expect(feeNote(fill({ id: 'C', usd: 1, fee: 0 }))).toBe('Too small for a fee: all $1.00 bought BTC.');
  });
});
