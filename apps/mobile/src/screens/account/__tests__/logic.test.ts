import type { Limits, Permission } from '@osprey/shared';

import {
  capsText,
  countCsvRows,
  daysLeft,
  formatLimit,
  limitsPatch,
  limitsSummary,
  listCoins,
  lossLimitPicks,
  lossLimitsPatch,
  lossLimitsProblem,
  readLossLimit,
  SUGGESTED_LOSS_LIMITS,
  suggestionLevel,
  lossLimitsSummary,
  optionalAmount,
  pauseText,
  permissionCapsProblem,
  permissionStatus,
  reminderText,
  smallerCap,
  withCurrent,
} from '../logic';

const LIMITS: Limits = { maxPerTradeUsd: 2500, maxPerDayUsd: 10000, slippagePct: 2, dailyLossLimitPct: null, weeklyLossLimitPct: 5, monthlyLossLimitPct: null };
const NOW = new Date('2026-11-30T12:00:00Z');
const perm = (p: Partial<Permission>): Permission => ({
  status: 'none',
  allowedCoins: ['BTC', 'ETH', 'USDC'],
  maxPerTradeUsd: 2500,
  maxPerDayUsd: 10000,
  grantedAt: null,
  expiresAt: null,
  usedTodayUsd: 0,
  ...p,
});

describe('limits', () => {
  it('sums them up in one line', () => {
    expect(limitsSummary(LIMITS)).toBe('$2,500 a trade · $10,000 a day · 2% slippage');
    expect(limitsSummary({ ...LIMITS, maxPerTradeUsd: 99.5, slippagePct: 0.5 })).toBe('$99.50 a trade · $10,000 a day · 0.5% slippage');
    expect(lossLimitsSummary(LIMITS)).toBe('5% a week');
    expect(lossLimitsSummary({ dailyLossLimitPct: 4, weeklyLossLimitPct: 8, monthlyLossLimitPct: 16 })).toBe('4% a day · 8% a week · 16% a month');
    expect(lossLimitsSummary({ dailyLossLimitPct: null, weeklyLossLimitPct: null, monthlyLossLimitPct: null })).toBe('Off');
  });

  it('name only the limits that are set: none by default', () => {
    expect(limitsSummary({ ...LIMITS, maxPerTradeUsd: null, maxPerDayUsd: null })).toBe('No trade limits · 2% slippage');
    expect(limitsSummary({ ...LIMITS, maxPerTradeUsd: null })).toBe('$10,000 a day · 2% slippage');
    expect(formatLimit(null)).toBe('No limit');
    expect(formatLimit(null, 'No cap')).toBe('No cap');
    expect(formatLimit(2500.5)).toBe('$2,500.50');
  });

  it('read a limit from its form: off is none, an amount not valid yet is undefined', () => {
    expect(optionalAmount(false, '500')).toBeNull();
    expect(optionalAmount(true, '500')).toBe(500);
    expect(optionalAmount(true, '')).toBeUndefined();
    expect(optionalAmount(true, '0.5')).toBeUndefined();
  });

  it('sends only what changed', () => {
    expect(limitsPatch(LIMITS, { maxPerTradeUsd: 2500, maxPerDayUsd: 10000, slippagePct: 2 })).toBeNull();
    expect(limitsPatch(LIMITS, { maxPerTradeUsd: 500, maxPerDayUsd: 10000, slippagePct: 1 })).toEqual({
      maxPerTradeUsd: 500,
      slippagePct: 1,
    });
    expect(limitsPatch(LIMITS, { maxPerTradeUsd: undefined, maxPerDayUsd: 10000, slippagePct: 1 })).toBeNull();
    expect(limitsPatch(LIMITS, { maxPerTradeUsd: null, maxPerDayUsd: 10000, slippagePct: 2 })).toEqual({ maxPerTradeUsd: null });
    const none = { ...LIMITS, maxPerTradeUsd: null, maxPerDayUsd: null };
    expect(limitsPatch(none, { maxPerTradeUsd: null, maxPerDayUsd: null, slippagePct: 2 })).toBeNull();
    expect(limitsPatch(none, { maxPerTradeUsd: null, maxPerDayUsd: 800, slippagePct: 2 })).toEqual({ maxPerDayUsd: 800 });
    expect(lossLimitsPatch(LIMITS, { daily: null, weekly: 5, monthly: null })).toBeNull();
    expect(lossLimitsPatch(LIMITS, { daily: 3, weekly: null, monthly: null })).toEqual({ dailyLossLimitPct: 3, weeklyLossLimitPct: null });
    // typed: empty is off, a number in range is the limit, anything else can't be saved
    expect(readLossLimit('')).toBeNull();
    expect(readLossLimit('7.5')).toBe(7.5);
    expect(readLossLimit('0.2')).toBeUndefined();
    expect(readLossLimit('abc')).toBeUndefined();
    expect(lossLimitsPatch(LIMITS, { daily: readLossLimit('7.5'), weekly: readLossLimit('abc'), monthly: null })).toBeNull();
    expect(lossLimitsPatch(LIMITS, { daily: readLossLimit('7.5'), weekly: readLossLimit('5'), monthly: null })).toEqual({ dailyLossLimitPct: 7.5 });
    expect(lossLimitsPatch(LIMITS, { daily: null, weekly: 5, monthly: 20 })).toEqual({ monthlyLossLimitPct: 20 });
    expect(lossLimitsProblem({ daily: 4, weekly: null, monthly: 16 })).toBeNull();
    expect(lossLimitsProblem({ daily: 9, weekly: 8, monthly: null })).toBe('Weekly can’t be lower than daily.');
    expect(lossLimitsProblem({ daily: 4, weekly: 8, monthly: 6 })).toBe('Monthly can’t be lower than weekly.');
    expect(lossLimitsProblem({ daily: 4, weekly: null, monthly: 3 })).toBe('Monthly can’t be lower than daily.');
    expect(lossLimitsProblem({ daily: undefined, weekly: null, monthly: null })).toContain('0.5% to 95%');
    expect(lossLimitPicks(SUGGESTED_LOSS_LIMITS.steady.daily)).toEqual([2, 4, 8]);
  });

  it('suggests loss limits for the riskiest strategy you run, or Steady', () => {
    expect(suggestionLevel([])).toBe('steady');
    expect(suggestionLevel(['cash-first'])).toBe('steady');
    expect(suggestionLevel(['balanced', 'bold', null, 'steady'])).toBe('bold');
  });

  it('keeps a stored value outside the choices as a choice', () => {
    expect(withCurrent([0.5, 1, 2], 2)).toEqual([0.5, 1, 2]);
    expect(withCurrent([0.5, 1, 2], 1.5)).toEqual([0.5, 1, 1.5, 2]);
    expect(withCurrent<number | null>([null, 2, 5], 3)).toEqual([null, 2, 3, 5]);
  });
});

describe('pause', () => {
  it('says why trading is paused', () => {
    expect(pauseText({ paused: false, reason: null, since: null }).title).toBe('Trading is on');
    expect(pauseText({ paused: true, reason: 'user', since: null }, NOW).title).toBe('Paused by you');
    expect(pauseText({ paused: true, reason: 'daily_loss_limit', since: null }, NOW).title).toMatch(/daily loss limit/);
    expect(pauseText({ paused: true, reason: 'weekly_loss_limit', since: null }, NOW).detail).toMatch(/until you resume/);
  });
});

describe('auto-trading permission', () => {
  it('counts the days left, rounding up', () => {
    expect(daysLeft('2026-12-01T12:00:00Z', NOW)).toBe(1);
    expect(daysLeft('2026-12-01T13:00:00Z', NOW)).toBe(2);
    expect(daysLeft('2026-11-01T00:00:00Z', NOW)).toBe(0);
  });

  it('describes each state', () => {
    expect(permissionStatus(perm({}), NOW)).toEqual({ label: 'Off', on: false, detail: 'Off (not granted yet)' });
    expect(permissionStatus(perm({ status: 'revoked' }), NOW).detail).toBe('Off (turned off)');
    expect(permissionStatus(perm({ status: 'expired', expiresAt: '2026-11-20T12:00:00Z' }), NOW).label).toBe('Ended');
    const on = permissionStatus(perm({ status: 'active', expiresAt: '2027-02-28T12:00:00Z' }), NOW);
    expect(on.on).toBe(true);
    expect(on.detail).toMatch(/^On until 28 Feb 2027 \(90 days left\)$/);
  });

  it('tells when the 7-day reminder comes, or that the end is near', () => {
    expect(reminderText(perm({}), NOW)).toBeNull();
    expect(reminderText(perm({ status: 'active', expiresAt: '2027-02-28T12:00:00Z' }), NOW)).toMatch(/reminds you on 21 Feb 2027/);
    expect(reminderText(perm({ status: 'active', expiresAt: '2026-12-03T12:00:00Z' }), NOW)).toMatch(/ends in 3 days/);
    expect(reminderText(perm({ status: 'active', expiresAt: '2026-12-01T12:00:00Z' }), NOW)).toMatch(/ends in 1 day\./);
  });

  it('lists coins in words', () => {
    expect(listCoins(['BTC'])).toBe('BTC');
    expect(listCoins(['BTC', 'ETH', 'USDC'])).toBe('BTC, ETH and USDC');
    const many = Array.from({ length: 400 }, (_, i) => `C${i}`);
    expect(listCoins(many)).toBe('C0, C1, C2, C3, C4, C5 and 394 more');
    expect(listCoins(many.slice(0, 8))).toBe('C0, C1, C2, C3, C4, C5, C6 and C7');
  });
});

describe('tax export', () => {
  it('counts trades, not the note, the header or line breaks inside quotes', () => {
    const head = '# Pretend money only (Osprey testnet alpha). Not for a real tax return.\r\ndate,account,coin\r\n';
    expect(countCsvRows(head)).toBe(0);
    expect(countCsvRows(`${head}2026-11-30,a,BTC\r\n2026-11-30,a,"ETH, with ""quotes""\nand a new line"\r\n`)).toBe(2);
    expect(countCsvRows('date,coin\nx,BTC')).toBe(1);
  });
});

describe('the auto-trading permission caps', () => {
  const limits = { maxPerTradeUsd: 3000, maxPerDayUsd: 10_000 };
  it('are never above your own limits', () => {
    expect(permissionCapsProblem(1000, 2000, limits)).toBeNull();
    expect(permissionCapsProblem(5000, 10_000, limits)).toBe("The most per trade can't be more than your own limit of $3,000. Change your limits first.");
    expect(permissionCapsProblem(3000, 12_000, limits)).toMatch(/most per day can't be more than your own limit of \$10,000/);
    expect(permissionCapsProblem(2000, 1000, limits)).toBe("The most per trade can't be more than the most per day.");
    expect(permissionCapsProblem(undefined, 1000, limits)).toBe('Enter an amount, or pick No cap.');
  });

  it('may be left off: no cap, with your own limits still applying', () => {
    const none = { maxPerTradeUsd: null, maxPerDayUsd: null };
    expect(permissionCapsProblem(null, null, none)).toBeNull();
    expect(permissionCapsProblem(50_000, null, none)).toBeNull();
    expect(permissionCapsProblem(null, null, limits)).toBeNull();
    expect(permissionCapsProblem(5000, null, { maxPerTradeUsd: null, maxPerDayUsd: 1000 })).toBe("The most per trade can't be more than the most per day.");
    expect(smallerCap(null, 3000)).toBe(3000);
    expect(smallerCap(null, null)).toBeNull();
    expect(smallerCap(500, 3000)).toBe(500);
    expect(capsText(null, null)).toBe('with no cap on the amount');
    expect(capsText(50, 120)).toBe('up to $50 a trade and $120 a day');
    expect(capsText(null, 120.5)).toBe('up to $120.50 a day');
  });
});
