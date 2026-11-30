import type { HoldMix } from '@osprey/shared';

import { cryptoOptions, draftOfMix, fitSplit, mixChanged, outsideBandText, rebalanceNowCapText, splitOptions, targetsOf, waitDays } from '../mix';

const STEADY = { minCashPct: 20, maxCoinPct: 60 };

describe('hold this mix', () => {
  it('offers only mixes within Steady limits', () => {
    expect(cryptoOptions(STEADY)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80]);
    expect(splitOptions(40, STEADY)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect(splitOptions(80, STEADY)).toEqual([30, 40, 50, 60, 70]); // each coin at most 60%
    expect(fitSplit(80, 100, STEADY)).toBe(70);
    expect(fitSplit(80, 0, STEADY)).toBe(30);
    expect(fitSplit(40, 60, STEADY)).toBe(60);
  });

  it('works out the target shares', () => {
    expect(targetsOf(40, 60)).toEqual({ BTC: 24, ETH: 16, USDC: 60 });
    expect(targetsOf(75, 30)).toEqual({ BTC: 22.5, ETH: 52.5, USDC: 25 });
  });

  it('knows when the draft has unsaved changes', () => {
    const saved: HoldMix = {
      enabled: false, cryptoSharePct: 40, btcSplitPct: 60, bandPct: 30, capPer30d: 2, resetDays: null, mode: 'approve',
      lastRebalanceAt: null, nextAllowedAt: null, label: 'steady', labelPlaceholder: true,
    };
    expect(mixChanged(draftOfMix(saved), saved)).toBe(false);
    expect(mixChanged({ ...draftOfMix(saved), capPer30d: null }, saved)).toBe(true);
  });
});

describe('rebalancing and its cap', () => {
  const now = new Date(2026, 10, 30, 12).getTime();
  it('waits ceil(30 / cap) days between rebalances', () => {
    expect([1, 2, 4, 8, null].map(waitDays)).toEqual([30, 15, 8, 4, null]);
  });

  it('says that Rebalance now holds off the automatic ones', () => {
    expect(rebalanceNowCapText(1, now)).toMatch(/Automatic rebalancing then waits until 30 Dec\.$/);
    expect(rebalanceNowCapText(null, now)).toMatch(/no limit/);
  });

  it('says when the next check rebalances a mix outside its band', () => {
    expect(outsideBandText(null, 2, now)).toBe('When on, the next check (every 5 minutes) rebalances.');
    expect(outsideBandText(new Date(now - 1000).toISOString(), 2, now)).toBe('When on, the next check (every 5 minutes) rebalances.');
    expect(outsideBandText(new Date(2026, 11, 30, 12).toISOString(), 1, now)).toMatch(/^When on, it rebalances at the first check after 30 Dec: you allow 1 per 30 days/);
  });
});
