import { change24hPct, getJson, parseCandles, parseStats } from '../coinbase';
import { rangeWindow, windowTimes } from '../ranges';

describe('Coinbase parsing', () => {
  it('reads the price and the 24-hour open from stats', () => {
    const q = parseStats({ open: '59043.91', last: '59380.93', high: '60033.66' });
    expect(q).toEqual({ price: 59380.93, open24h: 59043.91 });
    expect(change24hPct(q!)).toBeCloseTo(0.5708, 3);
    expect(parseStats({ message: 'NotFound' })).toBeNull();
  });

  it('reads candles oldest first and skips bad rows', () => {
    const rows = [
      [1795957200, 1, 2, 1.5, 59412.17, 7],
      [1795953600, 1, 2, 1.5, 58894.26, 7],
      ['bad'],
    ];
    expect(parseCandles(rows)).toEqual([
      { t: 1795953600, close: 58894.26 },
      { t: 1795957200, close: 59412.17 },
    ]);
    expect(parseCandles({ message: 'error' })).toEqual([]);
  });
});

describe('rangeWindow', () => {
  const now = 1_800_000_000;
  it('keeps each range to about 300 bars', () => {
    expect(rangeWindow('1D', now, 0).granularity).toBe(300);
    expect(rangeWindow('1W', now, 0).granularity).toBe(3600);
    expect(rangeWindow('1M', now, 0).granularity).toBe(21_600);
    expect(rangeWindow('1Y', now, 0).granularity).toBe(86_400);
  });

  it('runs ALL from the start, at least a day back', () => {
    const w = rangeWindow('ALL', now, now - 60);
    expect(w.granularity).toBe(300);
    expect(now - w.start).toBeGreaterThanOrEqual(86_400);
    const times = windowTimes(w);
    expect(times[times.length - 1]).toBe(now);
  });
});

describe('getJson', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  it('gives up on a request that never answers, so prices never freeze', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    global.fetch = jest.fn((_url: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    }) as unknown as typeof fetch;
    const pending = getJson('/products/BTC-USD/stats', 10_000);
    const settled = expect(pending).rejects.toThrow('too long');
    jest.advanceTimersByTime(10_000);
    await settled;
    expect(signal?.aborted).toBe(true);
  });

  it('returns the JSON when Coinbase answers in time', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ last: '1' }) })) as unknown as typeof fetch;
    await expect(getJson('/x')).resolves.toEqual({ last: '1' });
  });
});
