// The balance chart's time ranges.

export const RANGES = ['1D', '1W', '1M', '1Y', 'ALL'] as const;
export type RangeKey = (typeof RANGES)[number];

const DAY = 86_400;
const SPAN: Record<Exclude<RangeKey, 'ALL'>, number> = { '1D': DAY, '1W': 7 * DAY, '1M': 30 * DAY, '1Y': 365 * DAY };

export const RANGE_WHEN: Record<RangeKey, string> = {
  '1D': 'Past day',
  '1W': 'Past week',
  '1M': 'Past month',
  '1Y': 'Past year',
  ALL: 'Since start',
};

/** Bar sizes Coinbase offers, smallest first, in seconds. */
const GRANULARITIES = [300, 3600, 21_600, 86_400];

export type Window = { start: number; end: number; granularity: number };

/**
 * The window to chart, in unix seconds. "ALL" runs from `startedAt` (at least one
 * day back). Bars are the smallest size that keeps it to about 300 points.
 */
export function rangeWindow(range: RangeKey, now: number, startedAt: number): Window {
  const span = range === 'ALL' ? Math.max(DAY, now - startedAt) : SPAN[range];
  const granularity = GRANULARITIES.find((g) => span / g <= 300) ?? GRANULARITIES[GRANULARITIES.length - 1];
  return { start: Math.floor((now - span) / granularity) * granularity, end: now, granularity };
}

/** The times to value the account at: every bar in the window, then `end` itself. */
export function windowTimes(w: Window): number[] {
  const times: number[] = [];
  for (let t = w.start; t < w.end; t += w.granularity) times.push(t);
  times.push(w.end);
  return times;
}
