import type { TradeCoin } from '@osprey/shared';
import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';

import { fetchCandles } from '../lib/coinbase';
import { valueSeries, type Amounts, type Candle, type Fill } from '../lib/paper';
import { RANGE_WHEN, rangeWindow, windowTimes, type RangeKey, type Window } from '../lib/ranges';

// The balance chart from real price history: what the account was worth at each
// point in the range, replaying its trades.

export type Period = {
  values: number[];
  /** When each value was (unix seconds), for scrubbing. */
  times: number[];
  changeUsd: number;
  changePct: number;
  when: string;
};

export type History = {
  /** Null while the history loads, or when it failed. */
  period: Period | null;
  loading: boolean;
  /** This range's history didn't load. `retry` asks again. */
  failed: boolean;
  retry: () => void;
};

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; bars: Promise<Candle[]> }>();

function candlesFor(coin: TradeCoin, w: Window): Promise<Candle[]> {
  const key = `${coin}:${w.granularity}:${w.start}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.bars;
  const bars = fetchCandles(coin, w.granularity, w.start, w.end);
  cache.set(key, { at: Date.now(), bars });
  // A failed fetch is forgotten, so the next try (or Try again) asks Coinbase again.
  bars.catch(() => cache.delete(key));
  return bars;
}

type Series = { range: RangeKey; values: number[]; times: number[] };

/** The account's value over `range`. The last point is `liveValue` when known. */
export function useValueHistory({
  start,
  fills,
  startedAt,
  range,
  liveValue,
}: {
  start: { cash: number; qty: Amounts };
  fills: Fill[];
  /** Unix seconds: where "ALL" begins. */
  startedAt: number;
  range: RangeKey;
  liveValue: number | null;
}): History {
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const id = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 60_000);
    return () => clearInterval(id);
  }, []);

  const [series, setSeries] = useState<Series | null>(null);
  // The range whose history last failed. A failure belongs to its range: switching to
  // another one (or a success) clears it.
  const [failedRange, setFailedRange] = useState<RangeKey | null>(null);
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => {
    setFailedRange(null);
    setTick((t) => t + 1);
  }, []);

  const load = useEffectEvent(async (): Promise<Series> => {
    const w = rangeWindow(range, minute * 60, startedAt);
    const times = windowTimes(w);
    const coins = [...new Set([...(Object.keys(start.qty) as TradeCoin[]), ...fills.map((f) => f.coin)])];
    // Only cash, ever: the line is flat.
    if (coins.length === 0) return { range, values: [start.cash, start.cash], times: [w.start, w.end] };
    const pairs = await Promise.all(coins.map((c) => candlesFor(c, w).then((bars) => [c, bars] as const)));
    return { range, values: valueSeries(start, fills, Object.fromEntries(pairs), times), times };
  });

  // Re-run only when the inputs really change (or Try again), not on every render.
  const key = `${range}|${minute}|${startedAt}|${JSON.stringify(start)}|${fills.length}:${fills[0]?.id ?? ''}|${tick}`;
  useEffect(() => {
    let alive = true;
    load().then(
      (next) => {
        if (!alive) return;
        setSeries(next);
        setFailedRange(null);
      },
      () => {
        if (alive) setFailedRange(range);
      },
    );
    return () => {
      alive = false;
    };
  }, [key, range]);

  // While a new range loads, show nothing rather than the old range under the new label.
  const current = series && series.range === range ? series : null;
  const period = useMemo<Period | null>(() => {
    if (!current) return null;
    const values = [...current.values];
    if (liveValue !== null) values[values.length - 1] = liveValue;
    const first = values[0];
    const changeUsd = values[values.length - 1] - first;
    return { values, times: current.times, changeUsd, changePct: first ? (changeUsd / first) * 100 : 0, when: RANGE_WHEN[current.range] };
  }, [current, liveValue]);

  const failed = !period && failedRange === range;
  return { period, loading: !period && !failed, failed, retry };
}
