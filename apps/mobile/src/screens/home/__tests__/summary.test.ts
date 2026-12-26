import type { Account, Limits, Subscription } from '@osprey/shared';

import accountFixture from '../../../../../../packages/shared/fixtures/api/account.json';
import subscriptionsFixture from '../../../../../../packages/shared/fixtures/api/subscriptions.json';
import { cashByPool, cryptoAndCash, justSetUp, lossToday, nothingSetUp, pauseText, poolsOf, setUpState, startSteps } from '../summary';

const account = accountFixture as Account;
const subscriptions = subscriptionsFixture as Subscription[];
const limits: Limits = { maxPerTradeUsd: 2500, maxPerDayUsd: 10000, slippagePct: 2, dailyLossLimitPct: null, weeklyLossLimitPct: null, monthlyLossLimitPct: null };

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
    const pools = poolsOf(withSleeve);
    expect(pools.map((p) => [p.label, p.valueUsd])).toEqual([
      ['Free pool', 9001.2],
      ['Steady mix', 998.8],
    ]);
    expect(pools[1].subscriptionId).toBe(subscriptions[0].id);
  });

  it("doesn't guess the free pool when a sleeve has no value yet", () => {
    const sleeve = { ...subscriptions[0].sleeve, valueUsd: null };
    expect(poolsOf({ ...account, sleeves: [sleeve] })[0].valueUsd).toBeNull();
  });

  it('calls a mix of your own what you named it', () => {
    const mine = { ...account, sleeves: [{ ...subscriptions[0].sleeve, name: 'Rainy day' }] };
    expect(poolsOf(mine)[1].label).toBe('Rainy day');
    expect(cashByPool(mine)[1].label).toBe('Rainy day');
  });
});

describe("Home's Crypto / Cash switch", () => {
  const sleeve = { ...subscriptions[0].sleeve, cash: 250.1 };
  const withSleeve: Account = {
    ...account,
    sleeves: [sleeve],
    holdings: [
      { coin: 'USDC', valueUsd: 9250.1 },
      { coin: 'SOL', valueUsd: 1096.7 },
      { coin: 'BTC', valueUsd: 748.75 },
    ],
  };

  it('lists the cash in each pool: free cash first, then each strategy', () => {
    expect(cashByPool(withSleeve).map((p) => [p.label, p.valueUsd, p.subscriptionId])).toEqual([
      ['Free cash', 9000, null],
      ['Steady mix', 250.1, subscriptions[0].id],
    ]);
  });

  it('adds up the coins and the cash of every pool, to the cent', () => {
    expect(cryptoAndCash(withSleeve)).toEqual({ cryptoUsd: 1845.45, cashUsd: 9250.1 });
    expect(cryptoAndCash(account)).toEqual({ cryptoUsd: 1096.7, cashUsd: 9000 });
  });

  it("doesn't give a crypto total while a coin has no price", () => {
    expect(cryptoAndCash({ ...withSleeve, totalValueUsd: null })).toEqual({ cryptoUsd: null, cashUsd: 9250.1 });
  });
});

describe('Get started', () => {
  it('shows only once every list has loaded empty and the mix is off', () => {
    expect(nothingSetUp({ subscriptions: [], rules: [], recurring: [] })).toBe(true);
    expect(nothingSetUp({ subscriptions: [], rules: [] })).toBe(false);
    expect(nothingSetUp({ subscriptions, rules: [], recurring: [] })).toBe(false);
  });
});

describe('plain words', () => {
  it('says why trading is paused', () => {
    expect(pauseText({ paused: true, reason: 'daily_loss_limit', since: null })).toBe('Paused by your daily loss limit. Nothing was sold: you keep what you hold, and it still moves with prices.');
    expect(pauseText({ paused: false, reason: null, since: null })).toMatch(/sells nothing: you keep what you hold/);
  });
});

describe('getting started on Home', () => {
  it('waits for every list before saying whether anything is set up', () => {
    expect(setUpState({ subscriptions: [], rules: [] })).toBe('loading');
    expect(setUpState({ subscriptions: [], rules: [], recurring: [] })).toBe('fresh');
    expect(setUpState({ subscriptions, rules: [], recurring: [] })).toBe('set');
  });

  it('celebrates only a set-up seen happening, never one found after a reload', () => {
    expect(justSetUp('fresh', 'set')).toBe(true);
    expect(justSetUp('loading', 'set')).toBe(false);
    expect(justSetUp(null, 'set')).toBe(false);
    expect(justSetUp('set', 'set')).toBe(false);
    expect(justSetUp('fresh', 'loading')).toBe(false);
  });

  it('starts at 1 of 3 on paper: the account is already open', () => {
    const steps = startSteps(10_000, null, true);
    expect(steps.map((s) => s.key)).toEqual(['account', 'limit', 'choose']);
    expect(steps.map((s) => s.done)).toEqual([true, false, false]);
    expect(steps[0]).toMatchObject({ title: 'Your paper account', detail: '$10,000.00 of paper money, at live prices' });
    expect(startSteps(null, null, true)[0].detail).toBe('Paper money, at live prices');
  });

  it('asks for crypto and money first with real money, and ticks each once it is true', () => {
    const steps = startSteps(null, null, false);
    expect(steps.map((s) => s.key)).toEqual(['crypto', 'money', 'limit', 'choose']);
    expect(steps.map((s) => s.done)).toEqual([false, false, false, false]);
    expect(startSteps(0, null, false, true).map((s) => s.done)).toEqual([true, false, false, false]);
    const funded = startSteps(25, null, false, true);
    expect(funded.map((s) => s.done)).toEqual([true, true, false, false]);
    expect(funded[1].detail).toBe('$25.00 in your own wallet');
  });

  it('ticks the loss-limit step once any limit is set, and says what it does', () => {
    const steps = startSteps(10_000, { ...limits, dailyLossLimitPct: 5, monthlyLossLimitPct: 20 }, true);
    expect(steps.map((s) => s.done)).toEqual([true, true, false]);
    expect(steps[1].detail).toBe('Pauses automatic trading at 5% a day · 20% a month.');
  });
});
