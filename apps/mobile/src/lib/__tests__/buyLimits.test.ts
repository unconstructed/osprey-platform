import { levelCutNote, overTradeLimit } from '../buyLimits';

describe('limits an automatic buy runs into', () => {
  it('warns only when the amount is over the most per trade', () => {
    expect(overTradeLimit(2500, { maxPerTradeUsd: 2500 })).toBeNull();
    expect(overTradeLimit(null, { maxPerTradeUsd: 2500 })).toBeNull();
    expect(overTradeLimit(1_000_000, { maxPerTradeUsd: null })).toBeNull(); // no limit set: nothing to say
    expect(overTradeLimit(5000, { maxPerTradeUsd: 2500 })).toBe(
      "That's more than your limit of $2,500 a trade, so a buy this big would be blocked. Lower it, or change your limits in Account.",
    );
  });

  it("says the level's cash and one-coin limits can cut a buy down", () => {
    expect(levelCutNote({ name: 'Steady', minCashPct: 20, maxCoinPct: 60 })).toBe(
      'Each buy keeps your free money at at least 20% in cash and at most 60% in one coin (your Steady level), so a buy may be cut down to fit. The trade then says by how much.',
    );
    expect(levelCutNote({ name: 'Bold', minCashPct: 0, maxCoinPct: 50 })).toMatch(/^Each buy keeps your free money at at most 50% in one coin \(your Bold level\)/);
    expect(levelCutNote(undefined)).toBeNull();
  });
});
