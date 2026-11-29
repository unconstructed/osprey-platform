import type { TradeCoin } from '@osprey/shared';
import { useEffect, useEffectEvent, useState } from 'react';

import { fetchCandles } from '../lib/coinbase';
import { valueSeries, type Amounts, type Candle, type Fill } from '../lib/paper';
import { RANGE_WHEN, rangeWindow, windowTimes, type RangeKey, type Window } from '../lib/ranges';

// The balance chart from real price history: what the account was worth at each
// point in the range, replaying its trades.

export type Period = { values: number[]; changeUsd: number; changePct: number; when: string };

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; bars: Promise<Candle[]> }>();

function candlesFor(coin: TradeCoin, w: Window): Promise<Candle[]> {
  const key = `${coin}:${w.granularity}:${w.start}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.bars;
  const bars = fetchCandles(coin, w.granularity, w.start, w.end);
  cache.set(key, { at: Date.now(), bars });
  bars.catch(() => cache.delete(key));
  return bars;
}

/** Null while the price history loads. The last point is `liveValue` when known. */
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
}): Period | null {
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const id = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 60_000);
    return () => clearInterval(id);
  }, []);

  const [series, setSeries] = useState<{ range: RangeKey; values: number[] } | null>(null);

  const load = useEffectEvent(async () => {
    const w = rangeWindow(range, minute * 60, startedAt);
    const coins = [...new Set([...(Object.keys(start.qty) as TradeCoin[]), ...fills.map((f) => f.coin)])];
    // Only cash, ever: the line is flat.
    if (coins.length === 0) return { range, values: [start.cash, start.cash] };
    const pairs = await Promise.all(coins.map((c) => candlesFor(c, w).then((bars) => [c, bars] as const)));
    return { range, values: valueSeries(start, fills, Object.fromEntries(pairs), windowTimes(w)) };
  });

  // Re-run only when the inputs really change, not on every render.
  const key = `${range}|${minute}|${startedAt}|${JSON.stringify(start)}|${fills.length}:${fills[0]?.id ?? ''}`;
  useEffect(() => {
    let alive = true;
    load()
      .then((next) => alive && setSeries(next))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [key]);

  // While a new range loads, show nothing rather than the old range under the new label.
  if (!series || series.range !== range) return null;
  const values = [...series.values];
  if (liveValue !== null) values[values.length - 1] = liveValue;
  const first = values[0];
  const changeUsd = values[values.length - 1] - first;
  return { values, changeUsd, changePct: first ? (changeUsd / first) * 100 : 0, when: RANGE_WHEN[range] };
}
