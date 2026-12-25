import type { Account, HistoryPoint, Transfer } from '@osprey/shared';

import * as api from '../api/client';
import { useApi } from '../api/hooks';
import type { ApiError } from '../api/client';

// The balance chart: the account's value over a range, from GET /account/history (snapshots every 5 minutes, then
// the value now). Today's change and the change since the start come from GET /account, which leaves out cash
// added or taken out; the week and month changes leave it out too.

export const RANGES = ['1D', '1W', '1M', 'ALL'] as const;
export type RangeKey = (typeof RANGES)[number];

const PARAM: Record<RangeKey, api.HistoryRange> = { '1D': '1d', '1W': '1w', '1M': '1m', ALL: 'all' };

export const RANGE_WHEN: Record<RangeKey, string> = {
  '1D': 'Today',
  '1W': 'Past week',
  '1M': 'Past month',
  ALL: 'Since start',
};

export type Period = { values: number[]; changeUsd: number; changePct: number; when: string };

const DAY_MS = 86_400_000;
const SPAN_MS: Partial<Record<RangeKey, number>> = { '1W': 7 * DAY_MS, '1M': 30 * DAY_MS };

const HISTORY_POLL_MS = 60_000;

/**
 * Cash added (finished deposits and card top-ups) less cash taken out (when asked for) after `sinceMs`, as the API
 * counts it for today's change and the loss limits.
 */
export function netCashIn(transfers: readonly Transfer[], sinceMs: number): number {
  let total = 0;
  for (const t of transfers) {
    if (t.kind === 'withdrawal') {
      if (Date.parse(t.createdAt) > sinceMs) total -= t.usd;
    } else if (t.completedAt !== null && Date.parse(t.completedAt) > sinceMs) {
      total += t.usd;
    }
  }
  return Math.round(total * 100) / 100;
}

/**
 * The chart and change for `range`. Null while the history or the account loads, while prices are missing, and for
 * a week or month while the transfers load.
 */
export function periodOf(
  range: RangeKey,
  points: HistoryPoint[],
  account: Account,
  transfers?: readonly Transfer[],
  nowMs = Date.now(),
): Period | null {
  const now = account.totalValueUsd;
  if (now === null) return null;
  const values = points.map((p) => p.v);
  if (values.length === 0) values.push(now);
  // The last point is the value now: keep it in step with the account shown above it.
  values[values.length - 1] = now;
  if (values.length === 1) values.unshift(values[0]);
  const plain = Math.round((now - values[0]) * 100) / 100;
  let changeUsd: number;
  let base: number;
  if (range === '1D') {
    changeUsd = account.dayChangeUsd ?? plain;
    // Today's % is of the day's starting value, as the daily loss limit counts it.
    base = account.dayStartUsd ?? now - changeUsd;
  } else if (range === 'ALL' || Date.parse(account.startedAt) >= nowMs - (SPAN_MS[range] ?? 0)) {
    // Since the start (an account younger than the week or month too): the API's gain, cash moves left out.
    changeUsd = account.pnlUsd ?? plain;
    base = now - changeUsd;
  } else {
    if (!transfers) return null;
    // Cash moved after the first point. Points are whole seconds: a transfer in that same second is in its value.
    const since = Math.max(points.length ? (points[0].t + 1) * 1000 - 1 : Date.now(), Date.parse(account.startedAt));
    changeUsd = Math.round((plain - netCashIn(transfers, since)) * 100) / 100;
    base = now - changeUsd;
  }
  return { values, changeUsd, changePct: base > 0 ? (changeUsd / base) * 100 : 0, when: RANGE_WHEN[range] };
}

const NO_TRANSFERS: readonly Transfer[] = [];

/**
 * `paper`: added paper cash is left out of the week and month changes. Real money comes and goes on Base, outside
 * Osprey: nothing to leave out.
 */
export function useValueHistory(
  range: RangeKey,
  account: Account | undefined,
  paper: boolean,
): { period: Period | null; error: ApiError | undefined; refreshing: boolean; refresh: () => Promise<void> } {
  const param = PARAM[range];
  const q = useApi(`history:${param}`, () => api.getAccountHistory(param), { pollMs: HISTORY_POLL_MS });
  const added = useApi(paper ? 'transfers' : null, api.getTransfers);
  const period = q.data && account ? periodOf(range, q.data, account, paper ? added.data : NO_TRANSFERS) : null;
  // With the history and the account's value here, only the transfers can still hold a period back.
  const waitsOnAdded = !!q.data && !period && !!account && account.totalValueUsd !== null;
  return {
    period,
    error: q.data ? (waitsOnAdded ? added.error : undefined) : q.error,
    refreshing: q.refreshing || added.refreshing,
    refresh: async () => {
      await Promise.all([q.refresh(), added.refresh()]);
    },
  };
}
