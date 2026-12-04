import {
  formatAgo,
  formatCountdown,
  formatDay,
  formatPrice,
  formatQty,
  formatSignedPct,
  formatSignedUsd,
  formatStarted,
  formatUsd,
  formatWhen,
  readsAsLoss,
  splitUsd,
} from '../format';

describe('format', () => {
  it('formats dollars with thousands separators', () => {
    expect(formatUsd(12404.18)).toBe('$12,404.18');
    expect(formatUsd(1234567.5)).toBe('$1,234,567.50');
    expect(formatUsd(100, 0)).toBe('$100');
  });

  it('always puts a sign on gains and losses', () => {
    expect(formatSignedUsd(312.08)).toBe('+$312.08');
    expect(formatSignedUsd(-5)).toBe('−$5.00');
    expect(formatSignedPct(3.8)).toBe('+3.8%');
    expect(formatSignedPct(-0.7)).toBe('−0.7%');
    expect(formatSignedPct(1.27, 2)).toBe('+1.27%');
    expect(formatSignedPct(-0.003, 2)).toBe('0.00%');
    expect(formatSignedUsd(-0.001)).toBe('$0.00');
  });

  it('reads a figure as a loss only when it shows a minus', () => {
    expect(readsAsLoss(formatSignedUsd(-0.15))).toBe(true);
    expect(readsAsLoss(formatSignedPct(-0.0015, 2))).toBe(false);
    expect(readsAsLoss(formatSignedPct(-0.5, 2))).toBe(true);
    expect(readsAsLoss(formatSignedUsd(-0.004))).toBe(false);
    expect(readsAsLoss(formatSignedUsd(12.3))).toBe(false);
  });

  it('splits a balance into whole dollars and cents', () => {
    expect(splitUsd(24816.42)).toEqual({ whole: '24,816', cents: '.42' });
  });

  it('formats coin prices and amounts', () => {
    expect(formatPrice(59388.85)).toBe('$59,388.85');
    expect(formatPrice(0.18342)).toBe('$0.1834');
    expect(formatQty(0.0016842)).toBe('0.001684');
    expect(formatQty(0.5)).toBe('0.5');
    expect(formatQty(1.25)).toBe('1.2500');
    expect(formatQty(1204.5)).toBe('1,204.50');
  });

  it('formats a countdown as mm:ss and never goes below zero', () => {
    expect(formatCountdown(840)).toBe('14:00');
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(-3)).toBe('00:00');
  });

  // Local times, so the tests pass in any time zone.
  const now = new Date(2026, 10, 29, 14, 30);
  const at = (y: number, mo: number, d: number, h = 9, mi = 0) => new Date(y, mo, d, h, mi).toISOString();

  it('names days as Today, Yesterday or a date', () => {
    expect(formatDay(at(2026, 10, 29), now)).toBe('Today');
    expect(formatDay(at(2026, 10, 28, 23, 59), now)).toBe('Yesterday');
    expect(formatDay(at(2026, 10, 27), now)).toBe('27 Nov');
    expect(formatDay(at(2025, 11, 31), now)).toBe('31 Dec 2025');
    // Yesterday across a month boundary.
    expect(formatDay(at(2026, 10, 30), new Date(2026, 11, 1, 8))).toBe('Yesterday');
  });

  it('says how long ago something was', () => {
    const t = now.getTime();
    expect(formatAgo(t - 4_000, t)).toBe('just now');
    expect(formatAgo(t + 5_000, t)).toBe('just now');
    expect(formatAgo(t - 12_000, t)).toBe('12s ago');
    expect(formatAgo(t - 3 * 60_000 - 20_000, t)).toBe('3 min ago');
    expect(formatAgo(t - 2 * 3_600_000, t)).toBe('2 h ago');
    expect(formatAgo(t - 4 * 86_400_000, t)).toBe('4 d ago');
  });

  it('says when an account was started', () => {
    expect(formatStarted(at(2026, 10, 29, 5, 0), now)).toBe('Started today 05:00');
    expect(formatStarted(at(2026, 10, 28), now)).toBe('Started 28 Nov');
    expect(formatStarted(at(2025, 0, 3), now)).toBe('Started 3 Jan 2025');
  });

  it('gives a time today and a date before', () => {
    expect(formatWhen(at(2026, 10, 29, 14, 5), now)).toBe('14:05');
    expect(formatWhen(at(2026, 10, 28, 9, 7), now)).toBe('28 Nov 09:07');
  });
});
