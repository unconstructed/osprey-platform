import type { Account, Limits, PauseState, RecurringBuy, Rule, StockAccount, Strategy, Subscription } from '@osprey/shared';

import { formatUsd } from '../../lib/format';
import { isReal } from '../../lib/realMoney';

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
  if (!pause.paused) return 'Stops every strategy, rule, recurring buy and the mix. It sells nothing: you keep your coins.';
  return `${pause.reason ? PAUSE_REASON[pause.reason] : 'Everything is paused.'} Nothing was sold: you still hold your coins, and they still move with prices.`;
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

export type CashLine = { key: string; label: string; valueUsd: number; subscriptionId: string | null };

/** The cash in each pool, in the order "Where it sits" lists them: free cash (the free pool's), then each strategy's. */
export function cashByPool(account: Account, strategies: readonly Strategy[] | undefined): CashLine[] {
  return [
    { key: 'free', label: 'Free cash', valueUsd: account.free.cash, subscriptionId: null },
    ...account.sleeves.map((s) => ({ key: s.subscriptionId, label: strategyName(s.strategy, strategies), valueUsd: s.cash, subscriptionId: s.subscriptionId })),
  ];
}

/** Home's Crypto / Cash switch: what is in coins (null while a coin has no price) and what is in cash, every pool. */
export function cryptoAndCash(account: Account): { cryptoUsd: number | null; cashUsd: number } {
  const cents = (usd: number) => Math.round(usd * 100);
  const crypto = account.holdings.filter((h) => h.coin !== 'USDC').reduce((sum, h) => sum + cents(h.valueUsd), 0);
  const cash = account.sleeves.reduce((sum, s) => sum + cents(s.cash), cents(account.free.cash));
  return { cryptoUsd: account.totalValueUsd === null ? null : crypto / 100, cashUsd: cash / 100 };
}

/**
 * The line under Home's balance, which opens the split: the two Demo balances it adds up, or, with real money on, the
 * pretend crypto total and the real-money stocks, which are kept out of it.
 */
export function splitHead(cryptoUsd: number | null, stocks: Pick<StockAccount, 'owner' | 'equity'> | undefined, failed: boolean): string {
  const crypto = cryptoUsd === null ? '…' : formatUsd(cryptoUsd);
  const stockLine = stocks ? formatUsd(stocks.equity) : failed ? "Didn't load" : 'Loading';
  return stocks && isReal(stocks.owner) ? `Crypto ${crypto} · Real-money stocks ${stockLine}, not in this total` : `Crypto ${crypto} · Stocks ${stockLine}`;
}

/** What the open split says under its figures. */
export function splitNote(stocks: Pick<StockAccount, 'owner'> | undefined): string {
  return stocks && isReal(stocks.owner)
    ? 'The total is your pretend crypto money only. Your stocks are real money in your Alpaca account, so they are never added to it.'
    : 'Two separate pretend balances, shown as one total: crypto cash buys coins, stock cash buys stocks. The chart and its change are crypto only for now.';
}

export type SetUp = {
  subscriptions?: readonly Subscription[];
  rules?: readonly Rule[];
  recurring?: readonly RecurringBuy[];
};

/** 'fresh': every list has loaded and nothing runs on its own yet. 'loading' until all three are in. */
export type SetUpState = 'loading' | 'fresh' | 'set';

export function setUpState({ subscriptions, rules, recurring }: SetUp): SetUpState {
  if (!subscriptions || !rules || !recurring) return 'loading';
  return subscriptions.length === 0 && rules.length === 0 && recurring.length === 0 ? 'fresh' : 'set';
}

/** True only when every list has loaded and nothing runs on its own yet: Home shows "Get started". */
export function nothingSetUp(lists: SetUp): boolean {
  return setUpState(lists) === 'fresh';
}

/**
 * The moment something was set up while Home watched: straight from 'fresh' to 'set'. Never across a reload (a
 * login, a mode switch), which passes through 'loading', so old news is never celebrated.
 */
export function justSetUp(before: SetUpState | null, now: SetUpState): boolean {
  return before === 'fresh' && now === 'set';
}

export type StartStep = { key: 'account' | 'limit' | 'choose'; title: string; detail: string; done: boolean };

/**
 * "Get started" as three steps. The account is already open, so it starts at 1 of 3 (people finish what they've
 * started); then a daily loss limit (a safety net, owner 2026-12-05) and choosing what runs on the money. It
 * rewards setting up safely, never trading: nothing here counts trades.
 */
export function startSteps(valueUsd: number | null, dailyLossLimitPct: number | null, real = false): StartStep[] {
  return [
    real
      ? {
          key: 'account',
          title: 'Your wallet on Base',
          detail: valueUsd === null ? 'Real money, in your own wallet' : `${formatUsd(valueUsd)} of real money, in your own wallet`,
          done: true,
        }
      : {
          key: 'account',
          title: 'Pretend account ready',
          detail: valueUsd === null ? 'Pretend money at live prices' : `${formatUsd(valueUsd)} to practise with, at live prices`,
          done: true,
        },
    {
      key: 'limit',
      title: 'Set a daily loss limit',
      detail:
        dailyLossLimitPct === null
          ? 'Pauses everything automatic if a day goes badly.'
          : `Everything automatic pauses after a ${dailyLossLimitPct}% loss in a day.`,
      done: dailyLossLimitPct !== null,
    },
    {
      key: 'choose',
      title: 'Choose what runs on it',
      detail: 'A strategy, your own mix or a rule. Each can ask you first.',
      done: false,
    },
  ];
}
