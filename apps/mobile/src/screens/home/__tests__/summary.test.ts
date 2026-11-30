import type { Account, HoldMix, Limits, Strategy, Subscription } from '@osprey/shared';

import accountFixture from '../../../../../../packages/shared/fixtures/api/account.json';
import holdMixFixture from '../../../../../../packages/shared/fixtures/api/hold-mix.json';
import strategiesFixture from '../../../../../../packages/shared/fixtures/api/strategies.json';
import subscriptionsFixture from '../../../../../../packages/shared/fixtures/api/subscriptions.json';
import { holdMixText, lossToday, nothingSetUp, pauseText, poolsOf, strategyName } from '../summary';

const account = accountFixture as Account;
const subscriptions = subscriptionsFixture as Subscription[];
const strategies = strategiesFixture as Strategy[];
const holdMix = holdMixFixture as HoldMix;
const limits: Limits = { maxPerTradeUsd: 2500, maxPerDayUsd: 10000, slippagePct: 2, dailyLossLimitPct: null, weeklyLossLimitPct: null };

describe('the daily loss limit on Home', () => {
  it('is off without a limit, and shows nothing lost on an up day', () => {
    expect(lossToday({ totalValueUsd: 10096.7, dayChangeUsd: 96.7, dayStartUsd: 10_000 }, limits)).toEqual({ lostUsd: 0, limitUsd: null, used: null });
  });

  it("measures today's loss against the limit's share of the day's starting value", () => {
    const loss = lossToday({ totalValueUsd: 9800, dayChangeUsd: -200, dayStartUsd: 10_000 }, { ...limits, dailyLossLimitPct: 5 });
    expect(loss).toEqual({ lostUsd: 200, limitUsd: 500, used: 0.4 });
  });

  it("leaves cash added today out of the base, as the API's loss limit does", () => {
    // Started at $10,000, $5,000 added today, $290 lost: the 2% limit is $200, already past.
    const loss = lossToday({ totalValueUsd: 14_710, dayChangeUsd: -290, dayStartUsd: 10_000 }, { ...limits, dailyLossLimitPct: 2 });
    expect(loss).toEqual({ lostUsd: 290, limitUsd: 200, used: 1 });
  });

  it('caps the meter at full and knows nothing while prices are missing', () => {
    expect(lossToday({ totalValueUsd: 9000, dayChangeUsd: -1000, dayStartUsd: 10_000 }, { ...limits, dailyLossLimitPct: 2 }).used).toBe(1);
    expect(lossToday({ totalValueUsd: null, dayChangeUsd: null, dayStartUsd: 10_000 }, limits)).toEqual({ lostUsd: null, limitUsd: null, used: null });
    expect(lossToday(undefined, limits).lostUsd).toBeNull();
  });
});

describe('where the money sits', () => {
  it('puts the free pool first: the total less every sleeve', () => {
    const withSleeve: Account = { ...account, totalValueUsd: 10_000, sleeves: [subscriptions[0].sleeve] };
    const pools = poolsOf(withSleeve, strategies);
    expect(pools.map((p) => [p.label, p.valueUsd])).toEqual([
      ['Free pool', 9001.2],
      ['Steady mix', 998.8],
    ]);
    expect(pools[1].subscriptionId).toBe(subscriptions[0].id);
  });

  it("doesn't guess the free pool when a sleeve has no value yet", () => {
    const sleeve = { ...subscriptions[0].sleeve, valueUsd: null };
    expect(poolsOf({ ...account, sleeves: [sleeve] }, undefined)[0].valueUsd).toBeNull();
    expect(poolsOf({ ...account, sleeves: [sleeve] }, undefined)[1].label).toBe('steady-mix');
  });
});

describe('Get started', () => {
  it('shows only once every list has loaded empty and the mix is off', () => {
    expect(nothingSetUp({ subscriptions: [], rules: [], recurring: [], holdMix })).toBe(true);
    expect(nothingSetUp({ subscriptions: [], rules: [], recurring: [] })).toBe(false);
    expect(nothingSetUp({ subscriptions, rules: [], recurring: [], holdMix })).toBe(false);
    expect(nothingSetUp({ subscriptions: [], rules: [], recurring: [], holdMix: { ...holdMix, enabled: true } })).toBe(false);
  });
});

describe('plain words', () => {
  it('names strategies, the mix and why trading is paused', () => {
    expect(strategyName('dip-buy-btc', strategies)).toBe('BTC dip buyer');
    expect(holdMixText({ cryptoSharePct: 40, btcSplitPct: 60 })).toBe('40% crypto: 60% BTC, 40% ETH of it');
    expect(pauseText({ paused: true, reason: 'daily_loss_limit', since: null })).toBe('Paused by your daily loss limit. Holdings stay as they are.');
    expect(pauseText({ paused: false, reason: null, since: null })).toMatch(/Nothing is sold/);
  });
});
