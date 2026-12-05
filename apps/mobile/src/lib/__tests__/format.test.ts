import { formatCountdown, formatSignedPct, formatSignedUsd, formatUsd, formatWait, formatWhen, splitUsd, formatPrice, formatQty, zoneName, zoneNote } from '../format';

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
});

describe('times and waits', () => {
  it('names the time zone by its offset from UTC', () => {
    expect(zoneName(0)).toBe('UTC');
    expect(zoneName(-480)).toBe('UTC−8');
    expect(zoneName(330)).toBe('UTC+5:30');
    expect(zoneNote(-300)).toBe('Times are in your time zone (UTC−5).');
  });

  it('writes a wait unlike a clock time', () => {
    expect(formatWait(19)).toBe('19 s');
    expect(formatWait(65)).toBe('1 min 5 s');
    expect(formatWait(180)).toBe('3 min');
    expect(formatWait(-2)).toBe('0 s');
  });

  it('says Today when asked, and the date on other days', () => {
    const now = new Date(2026, 10, 30, 15, 0);
    expect(formatWhen(new Date(2026, 10, 30, 9, 5).toISOString(), now, true)).toBe('Today 09:05');
    expect(formatWhen(new Date(2026, 10, 30, 9, 5).toISOString(), now)).toBe('09:05');
    expect(formatWhen(new Date(2026, 10, 28, 9, 5).toISOString(), now, true)).toBe('28 Nov 09:05');
  });
});

describe('readsAsLoss', () => {
  it('is true only for figures that start with a minus', () => {
    const { formatSignedPct, formatSignedUsd, readsAsLoss } = jest.requireActual('../format');
    expect(readsAsLoss(formatSignedUsd(-5))).toBe(true);
    expect(readsAsLoss(formatSignedUsd(-0.001))).toBe(false);
    expect(readsAsLoss(formatSignedPct(-0.0001, 2))).toBe(false);
    expect(readsAsLoss(formatSignedPct(3))).toBe(false);
  });
});
