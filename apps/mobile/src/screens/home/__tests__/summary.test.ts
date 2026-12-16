import type { Account, Limits, Strategy, Subscription } from '@osprey/shared';

import accountFixture from '../../../../../../packages/shared/fixtures/api/account.json';
import strategiesFixture from '../../../../../../packages/shared/fixtures/api/strategies.json';
import subscriptionsFixture from '../../../../../../packages/shared/fixtures/api/subscriptions.json';
import { cashByPool, cryptoAndCash, justSetUp, lossToday, nothingSetUp, pauseText, poolsOf, setUpState, splitHead, splitNote, startSteps, strategyName } from '../summary';

const account = accountFixture as Account;
const subscriptions = subscriptionsFixture as Subscription[];
const strategies = strategiesFixture as Strategy[];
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
    expect(cashByPool(withSleeve, strategies).map((p) => [p.label, p.valueUsd, p.subscriptionId])).toEqual([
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
  it('names strategies and why trading is paused', () => {
    expect(strategyName('dip-buy-btc', strategies)).toBe('BTC dip buyer');
    expect(pauseText({ paused: true, reason: 'daily_loss_limit', since: null })).toBe('Paused by your daily loss limit. Nothing was sold: you still hold your coins, and they still move with prices.');
    expect(pauseText({ paused: false, reason: null, since: null })).toMatch(/sells nothing: you keep your coins/);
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

  it('starts at 1 of 3: the account is already open', () => {
    const steps = startSteps(10_000, null);
    expect(steps.map((s) => s.key)).toEqual(['account', 'limit', 'choose']);
    expect(steps.map((s) => s.done)).toEqual([true, false, false]);
    expect(steps[0].detail).toBe('$10,000.00 to practise with, at live prices');
    expect(startSteps(null, null)[0].detail).toBe('Pretend money at live prices');
    // REAL MONEY mode: never "pretend" next to real money
    expect(startSteps(299.95, 10, true)[0]).toMatchObject({ title: 'Your wallet on Base', detail: '$299.95 of real money, in your own wallet' });
    expect(JSON.stringify(startSteps(299.95, 10, true))).not.toMatch(/pretend|practise/i);
  });

  it('ticks the loss-limit step once a daily limit is set, and says what it does', () => {
    const steps = startSteps(10_000, 5);
    expect(steps.map((s) => s.done)).toEqual([true, true, false]);
    expect(steps[1].detail).toBe('Everything automatic pauses after a 5% loss in a day.');
  });
});

describe("the line under Home's balance", () => {
  it('adds up the two pretend balances', () => {
    expect(splitHead(10_000, { owner: 'osprey', equity: 1000 }, false)).toBe('Crypto $10,000.00 · Stocks $1,000.00');
    expect(splitHead(null, undefined, false)).toBe('Crypto … · Stocks Loading');
    expect(splitHead(10_000, undefined, true)).toBe("Crypto $10,000.00 · Stocks Didn't load");
    expect(splitNote({ owner: 'own' })).toContain('Two separate pretend balances');
  });

  it('keeps real-money stocks out of the pretend total, and says so', () => {
    expect(splitHead(10_000, { owner: 'real', equity: 412.5 }, false)).toBe('Crypto $10,000.00 · Real-money stocks $412.50, not in this total');
    expect(splitNote({ owner: 'real' })).toBe(
      'The total is your pretend crypto money only. Your stocks are real money in your Alpaca account, so they are never added to it.',
    );
  });
});
