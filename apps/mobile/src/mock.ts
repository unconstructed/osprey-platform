import type { AccountMode, Holding, Signal } from '@osprey/shared';

import { placeholderSeries } from './lib/series';

// Placeholder data for the Home screen. None of it is real and nothing is ever sent.

export const RANGES = ['1D', '1W', '1M', '1Y', 'ALL'] as const;
export type RangeKey = (typeof RANGES)[number];

export type RangeData = { values: number[]; changeUsd: number; changePct: number; when: string };
export type AccountData = { balanceUsd: number; ranges: Record<RangeKey, RangeData> };

const demoSinceStart: RangeData = {
  values: placeholderSeries(19, 1.1, 5, 30, 3, 2),
  changeUsd: 412.6,
  changePct: 4.13,
  when: 'Since start',
};

/** Live is the user's own wallet; Demo is pretend money. */
export const ACCOUNTS: Record<AccountMode, AccountData> = {
  live: {
    balanceUsd: 24816.42,
    ranges: {
      '1D': { values: placeholderSeries(7, 0.9, 4, 30, 3, 2.2), changeUsd: 312.08, changePct: 1.27, when: 'Today' },
      '1W': { values: placeholderSeries(11, 1.0, 5, 22, 3, 2.4), changeUsd: 604.11, changePct: 2.5, when: 'Past week' },
      '1M': { values: placeholderSeries(23, 1.1, 7, 34, 2.5, 3), changeUsd: 1193.4, changePct: 5.05, when: 'Past month' },
      '1Y': { values: placeholderSeries(5, 1.6, 10, 18, 4, 4), changeUsd: 6021.77, changePct: 32.04, when: 'Past year' },
      ALL: { values: placeholderSeries(3, 1.4, 14, 12, 4, 3), changeUsd: 9816.42, changePct: 65.44, when: 'All time' },
    },
  },
  demo: {
    balanceUsd: 10412.6,
    ranges: {
      '1D': { values: placeholderSeries(13, 0.9, 2.5, 26, 3, 1.2), changeUsd: 58.2, changePct: 0.56, when: 'Today' },
      '1W': { values: placeholderSeries(17, 1.0, 3.5, 20, 3, 1.6), changeUsd: 131.75, changePct: 1.28, when: 'Past week' },
      '1M': { ...demoSinceStart, when: 'Past month' },
      '1Y': demoSinceStart,
      ALL: demoSinceStart,
    },
  },
};

export const SIGNAL: Signal = {
  id: 'sig_7f3a21',
  strategy: 'dip-buy-btc',
  coin: 'BTC',
  direction: 'buy',
  targetShare: 0.25,
  reason: 'BTC is down 6.2% in 24 hours. This strategy buys dips of 5% or more.',
  priceAtDecision: 91840,
  createdAt: '2026-11-29T09:00:00Z',
  expiresAt: '2026-11-29T09:14:00Z',
};

/** What the Home card shows for SIGNAL: the user's own amount and the approval window. */
export const SIGNAL_CARD = { strategyName: 'Steady Dip Buyer', amountUsd: 100, windowSecs: 14 * 60, orderRef: '7F3A-21' };

export const STRATEGIES = [
  { name: 'Steady Dip Buyer', on: true, maxDropPct: -14.2, return30dPct: 3.8 },
  { name: 'Balanced Rebalancer', on: true, maxDropPct: -9.6, return30dPct: 1.9 },
  { name: 'Trend Rider', on: false, maxDropPct: -18.1, return30dPct: -0.7 },
];

/** Adds up to the live balance. */
export const HOLDINGS: Holding[] = [
  { coin: 'BTC', valueUsd: 12408.21 },
  { coin: 'ETH', valueUsd: 7891.62 },
  { coin: 'USDC', valueUsd: 4516.59 },
];

export const GUARDRAILS = { dailyLossLimitUsd: 250, lostTodayUsd: 0, maxPerTradeUsd: 500 };
