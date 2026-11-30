import type { Account, HoldMix, Limits, PauseState, RecurringBuy, Rule, Strategy, Subscription } from '@osprey/shared';

import { formatUsd } from '../../lib/format';

// What Home says about the account: the loss limit used today, where the money sits, whether anything is set up.
// Pure, for tests.

export type LossToday = {
  /** Lost since the start of the UTC day (0 when up). Null while prices are missing. */
  lostUsd: number | null;
  /** The daily loss limit in dollars: its % of the day's starting value, without cash added or taken out today (as
   * the API counts it). Null when off or unknown. */
  limitUsd: number | null;
  /** Share of the limit used, 0 to 1. Null when there is no limit. */
  used: number | null;
};

export function lossToday(account: Pick<Account, 'totalValueUsd' | 'dayChangeUsd' | 'dayStartUsd'> | undefined, limits: Limits): LossToday {
  const total = account?.totalValueUsd ?? null;
  const change = account?.dayChangeUsd ?? null;
  if (total === null || change === null) return { lostUsd: null, limitUsd: null, used: null };
  const lostUsd = Math.max(0, -change);
  const pct = limits.dailyLossLimitPct;
  const base = account?.dayStartUsd ?? null;
  if (pct === null || base === null) return { lostUsd, limitUsd: null, used: null };
  const limitUsd = Math.round((base * pct) / 100 * 100) / 100;
  return { lostUsd, limitUsd, used: limitUsd > 0 ? Math.min(1, lostUsd / limitUsd) : null };
}

const PAUSE_REASON: Record<NonNullable<PauseState['reason']>, string> = {
  user: 'You paused everything.',
  daily_loss_limit: 'Paused by your daily loss limit.',
  weekly_loss_limit: 'Paused by your weekly loss limit.',
};

export function pauseText(pause: PauseState): string {
  if (!pause.paused) return 'Stops every strategy, rule, recurring buy and the mix. Nothing is sold.';
  return `${pause.reason ? PAUSE_REASON[pause.reason] : 'Everything is paused.'} Holdings stay as they are.`;
}

/** A strategy's name from its slug, or the slug while the list loads. */
export function strategyName(slug: string, strategies: readonly Strategy[] | undefined): string {
  return strategies?.find((s) => s.slug === slug)?.name ?? slug;
}

export type PoolLine = { key: string; label: string; detail: string; valueUsd: number | null; subscriptionId: string | null };

/** The free pool, then each strategy's sleeve. The free pool's value is the total less the sleeves. */
export function poolsOf(account: Account, strategies: readonly Strategy[] | undefined): PoolLine[] {
  const sleeves = account.sleeves;
  const sleeveSum = sleeves.reduce<number | null>((sum, s) => (sum === null || s.valueUsd === null ? null : sum + s.valueUsd), 0);
  const free = account.totalValueUsd === null || sleeveSum === null ? null : Math.round((account.totalValueUsd - sleeveSum) * 100) / 100;
  return [
    { key: 'free', label: 'Free pool', detail: 'For hand trades, rules and the mix', valueUsd: free, subscriptionId: null },
    ...sleeves.map((s) => ({
      key: s.subscriptionId,
      label: strategyName(s.strategy, strategies),
      detail: `Put in ${formatUsd(s.allocationUsd)}`,
      valueUsd: s.valueUsd,
      subscriptionId: s.subscriptionId,
    })),
  ];
}

export type SetUp = {
  subscriptions?: readonly Subscription[];
  rules?: readonly Rule[];
  recurring?: readonly RecurringBuy[];
  holdMix?: HoldMix;
};

/** True only when every list has loaded and nothing runs on its own yet: Home shows "Get started". */
export function nothingSetUp({ subscriptions, rules, recurring, holdMix }: SetUp): boolean {
  if (!subscriptions || !rules || !recurring || !holdMix) return false;
  return subscriptions.length === 0 && rules.length === 0 && recurring.length === 0 && !holdMix.enabled;
}

/** "40% crypto: 60% BTC, 40% ETH of it". */
export function holdMixText(m: Pick<HoldMix, 'cryptoSharePct' | 'btcSplitPct'>): string {
  return `${m.cryptoSharePct}% crypto: ${m.btcSplitPct}% BTC, ${100 - m.btcSplitPct}% ETH of it`;
}
