import type { Holding, Signal } from '@osprey/shared';

import type { RangeKey } from './lib/ranges';
import { placeholderSeries } from './lib/series';

// Placeholder data: the Live account until login arrives, the sample signal,
// strategies and guardrails. None of it is real and nothing is ever sent.

export type RangeData = { values: number[]; changeUsd: number; changePct: number; when: string };
export type AccountData = { balanceUsd: number; ranges: Record<RangeKey, RangeData> };

/** The Live account until login arrives: placeholder numbers. */
export const LIVE_PLACEHOLDER: AccountData = {
  balanceUsd: 24816.42,
  ranges: {
    '1D': { values: placeholderSeries(7, 0.9, 4, 30, 3, 2.2), changeUsd: 312.08, changePct: 1.27, when: 'Today' },
    '1W': { values: placeholderSeries(11, 1.0, 5, 22, 3, 2.4), changeUsd: 604.11, changePct: 2.5, when: 'Past week' },
    '1M': { values: placeholderSeries(23, 1.1, 7, 34, 2.5, 3), changeUsd: 1193.4, changePct: 5.05, when: 'Past month' },
    '1Y': { values: placeholderSeries(5, 1.6, 10, 18, 4, 4), changeUsd: 6021.77, changePct: 32.04, when: 'Past year' },
    ALL: { values: placeholderSeries(3, 1.4, 14, 12, 4, 3), changeUsd: 9816.42, changePct: 65.44, when: 'All time' },
  },
};

export const SIGNAL: Signal = {
  id: 'sig_7f3a21',
  strategy: 'dip-buy-btc',
  coin: 'BTC',
  direction: 'buy',
  targetShare: 0.25,
  reason: 'A sample signal for testing. In Demo, Approve buys at the live price with pretend money.',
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

/** The Live placeholder's holdings; they add up to its balance. */
export const HOLDINGS: Holding[] = [
  { coin: 'BTC', valueUsd: 12408.21 },
  { coin: 'ETH', valueUsd: 7891.62 },
  { coin: 'USDC', valueUsd: 4516.59 },
];

export const GUARDRAILS = { dailyLossLimitUsd: 250, lostTodayUsd: 0, maxPerTradeUsd: 500 };
