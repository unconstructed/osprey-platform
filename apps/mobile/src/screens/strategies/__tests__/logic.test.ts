import type { ActivityEntry, Fill, RuleTemplate } from '@osprey/shared';

import ruleTemplates from '../../../../../../packages/shared/fixtures/api/rule-templates.json';
import {
  changedParams,
  changedSettings,
  coinsAfterGrant,
  defaultSettings,
  fillsOf,
  isAboveLevel,
  isCustom,
  listText,
  mixText,
  modelRecord,
  paramSteps,
  permissionNeed,
  ruleProblem,
  ruleSummary,
  startingEntries,
  startingText,
  stopPrice,
} from '../logic';

const templates = ruleTemplates as RuleTemplate[];
const dip = templates.find((t) => t.template === 'buy_the_dip')!;
const drop = templates.find((t) => t.template === 'price_drop')!;
const param = (t: RuleTemplate, key: string) => t.params.find((p) => p.key === key)!;

describe('levels', () => {
  it('rank the five levels, lowest first', () => {
    expect(isAboveLevel('bold', 'steady')).toBe(true);
    expect(isAboveLevel('steady', 'steady')).toBe(false);
    expect(isAboveLevel('cash-first', 'balanced')).toBe(false);
  });
});

describe('strategy settings', () => {
  const strategy = {
    settings: [
      { key: 'cryptoSharePct', label: '', help: '', unit: '%' as const, options: [20, 40, 60], default: 40 },
      { key: 'bandPct', label: '', help: '', unit: '%' as const, options: [30, 50], default: 30 },
    ],
  };
  it('start at the defaults, and know when they are custom', () => {
    expect(defaultSettings(strategy)).toEqual({ cryptoSharePct: 40, bandPct: 30 });
    expect(isCustom(strategy, { cryptoSharePct: 40, bandPct: 30 })).toBe(false);
    expect(isCustom(strategy, { cryptoSharePct: 60, bandPct: 30 })).toBe(true);
  });
  it('send only what changed', () => {
    expect(changedSettings({ cryptoSharePct: 40, bandPct: 30 }, { cryptoSharePct: 60, bandPct: 30 })).toEqual({ cryptoSharePct: 60 });
  });
});

describe('the auto-trading permission a subscription needs', () => {
  it('says when there is none, or which coins it lacks', () => {
    expect(permissionNeed(['BTC'], { status: 'none', allowedCoins: ['BTC', 'ETH', 'USDC'] })).toEqual({ kind: 'none' });
    expect(permissionNeed(['BTC'], { status: 'revoked', allowedCoins: ['BTC'] })).toEqual({ kind: 'none' });
    expect(permissionNeed(['BTC', 'SOL', 'LINK'], { status: 'active', allowedCoins: ['BTC', 'ETH', 'USDC'] })).toEqual({ kind: 'coins', coins: ['SOL', 'LINK'] });
    expect(permissionNeed(['BTC', 'ETH'], { status: 'active', allowedCoins: ['BTC', 'ETH', 'USDC'] })).toBeNull();
  });
  it('lists the coins a grant then covers, without repeats', () => {
    expect(coinsAfterGrant(['BTC', 'ETH', 'USDC'], ['BTC', 'SOL'])).toEqual(['BTC', 'ETH', 'USDC', 'SOL']);
    expect(listText(['BTC', 'ETH', 'SOL'])).toBe('BTC, ETH and SOL');
    expect(listText(['BTC'])).toBe('BTC');
  });
});

describe('the model account', () => {
  it('reads as value against start, worst fall and since when', () => {
    const r = modelRecord({
      startedAt: '2026-11-29T12:00:00Z',
      startUsd: 10000,
      valueUsd: 9650.2,
      returnPct: -3.5,
      maxDrawdownPct: 5.4,
      targets: {},
      updatedAt: '2026-11-30T12:00:00Z',
      series: [],
    });
    expect(r).toMatchObject({ value: '$9,650.20', change: '−$349.80', changePct: '−3.50%', maxFall: '5.4%', down: true });
    expect(r.since).toMatch(/Nov 2026$/);
  });
  it('says its mix with the cash left over', () => {
    expect(mixText({ BTC: 0.24, ETH: 0.16 })).toBe('24% BTC, 16% ETH, 60% cash');
    expect(mixText({})).toBe('All cash');
  });
  it('says the starting position is taken on resume when everything is paused', () => {
    expect(startingText({ modelAccount: null }, false, true)).toMatch(/takes its starting position at today's prices when you resume/);
  });
});

describe('rule settings', () => {
  it('come in steps inside the range, with the default and current value in', () => {
    expect(paramSteps(param(dip, 'lookbackDays'))).toEqual([1, 2, 3, 5, 7]);
    expect(paramSteps(param(dip, 'stopLossPct'))).toEqual([1, 2, 3, 5, 10, 15, 20, 30, 50]);
    expect(paramSteps(param(dip, 'stopLossPct'), 12)).toContain(12);
    expect(paramSteps(param(drop, 'maxRunsPer30d'))).toEqual([1, 2, 4, 8, 15, 30]);
  });
  it('need a coin and a stop-loss, and say why', () => {
    const ok = { coin: 'BTC', dropPct: 5, lookbackDays: 7, buyPctOfCash: 10, furtherDropPct: 5, maxPctOfCash: 30, stopLossPct: 10 };
    expect(ruleProblem(dip, ok)).toBeNull();
    expect(ruleProblem(dip, { ...ok, coin: '' })).toBe('Pick a coin.');
    const { stopLossPct: _sl, ...noStop } = ok;
    expect(ruleProblem(dip, noStop)).toBe('Pick a stop-loss: every rule needs one.');
    expect(ruleProblem(dip, { ...ok, maxPctOfCash: 5 })).toMatch(/at least the size of one buy/);
  });
  it('read as one line', () => {
    expect(ruleSummary('price_drop', { coin: 'ETH', usd: 50, dropPct: 5, windowHours: 24, maxRunsPer30d: 1, stopLossPct: 10, takeProfitPct: 8 })).toBe(
      'Buys $50 of ETH when it falls 5% within 24 hours, at most 1 time in 30 days. Stop-loss 10%, take-profit 8%.',
    );
  });
  it('send changes, and null for a setting turned off', () => {
    expect(changedParams({ coin: 'BTC', stopLossPct: 10, takeProfitPct: 5 }, { coin: 'ETH', stopLossPct: 10 })).toEqual({ coin: 'ETH', takeProfitPct: null });
    expect(stopPrice(100, 10)).toBeCloseTo(90);
  });
});

describe('activity', () => {
  const fill = (over: Partial<Fill>): Fill => ({
    id: 'f',
    at: '2026-11-30T12:00:00Z',
    coin: 'BTC',
    side: 'buy',
    qty: 1,
    price: 1,
    usd: 1,
    fee: 0,
    source: 'strategy',
    why: '',
    subscriptionId: null,
    ruleId: null,
    ...over,
  });
  const entry = (over: Partial<ActivityEntry>): ActivityEntry => ({
    id: Math.random().toString(),
    at: '2026-11-30T12:00:00Z',
    kind: 'trade',
    title: '',
    detail: '',
    why: null,
    fill: null,
    amountUsd: null,
    ...over,
  });
  const list = [
    entry({ kind: 'trade', fill: fill({ subscriptionId: 's1' }) }),
    entry({ kind: 'blocked', why: 'Starting position: 30% BTC' }),
    entry({ kind: 'blocked', why: 'Something else' }),
    entry({ kind: 'trade', fill: fill({ subscriptionId: 's2' }) }),
    entry({ kind: 'trade', at: '2026-11-30T11:00:00Z', fill: fill({ subscriptionId: 's1' }) }),
    entry({ kind: 'trade', fill: fill({ ruleId: 'r1' }) }),
  ];
  it('finds what a new subscription’s starting position became', () => {
    expect(startingEntries(list, { id: 's1', createdAt: '2026-11-30T12:00:00Z' })).toHaveLength(2);
  });
  it('finds the trades of one subscription or rule', () => {
    expect(fillsOf(list, { subscriptionId: 's1' })).toHaveLength(2);
    expect(fillsOf(list, { ruleId: 'r1' })).toHaveLength(1);
  });
});
