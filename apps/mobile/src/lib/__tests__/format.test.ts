import { formatCountdown, formatSignedPct, formatSignedUsd, formatUsd, splitUsd, formatPrice, formatQty } from '../format';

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
