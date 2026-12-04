import type { Signal } from '@osprey/shared';

// Placeholder data: the sample signal, strategies and guardrails.
// None of it is real and nothing is ever sent.

export const SIGNAL: Signal = {
  id: 'sig_7f3a21',
  strategy: 'dip-buy-btc',
  coin: 'BTC',
  direction: 'buy',
  targetShare: 0.25,
  reason: 'Sample signal. In Demo, Approve buys at the live price.',
  priceAtDecision: 91840,
  createdAt: '2026-11-29T09:00:00Z',
  expiresAt: '2026-11-29T09:14:00Z',
};

/**
 * What the Home card shows for SIGNAL: the user's own amount, the approval window, and
 * the dip (in percent over 24 hours) the strategy says it buys.
 */
export const SIGNAL_CARD = { strategyName: 'Steady Dip Buyer', amountUsd: 100, windowSecs: 14 * 60, orderRef: '7F3A-21', dipPct: 5 };

/** Placeholder strategies: names, sample numbers and a one-line description each. */
export const STRATEGIES = [
  {
    name: 'Steady Dip Buyer',
    on: true,
    maxDropPct: -14.2,
    return30dPct: 3.8,
    about: 'Buys a little BTC after it falls 5% or more in a day, and asks you first.',
  },
  {
    name: 'Balanced Rebalancer',
    on: true,
    maxDropPct: -9.6,
    return30dPct: 1.9,
    about: 'Nudges your mix back to its target when it drifts, a small trade at a time.',
  },
  {
    name: 'Trend Rider',
    on: false,
    maxDropPct: -18.1,
    return30dPct: -0.7,
    about: 'Holds more of a coin while its price trends up, and less once the trend fades.',
  },
];

export type Strategy = (typeof STRATEGIES)[number];

export const GUARDRAILS = { dailyLossLimitUsd: 250, lostTodayUsd: 0, maxPerTradeUsd: 500 };
