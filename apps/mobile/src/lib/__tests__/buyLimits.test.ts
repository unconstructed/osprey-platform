import { overTradeLimit } from '../buyLimits';

describe('limits an automatic buy runs into', () => {
  it('warns only when the amount is over the most per trade', () => {
    expect(overTradeLimit(2500, { maxPerTradeUsd: 2500 })).toBeNull();
    expect(overTradeLimit(null, { maxPerTradeUsd: 2500 })).toBeNull();
    expect(overTradeLimit(1_000_000, { maxPerTradeUsd: null })).toBeNull(); // no limit set: nothing to say
    expect(overTradeLimit(5000, { maxPerTradeUsd: 2500 })).toBe(
      "That's more than your limit of $2,500 a trade, so a buy this big would be blocked. Lower it, or change your limits in Account.",
    );
  });
});
