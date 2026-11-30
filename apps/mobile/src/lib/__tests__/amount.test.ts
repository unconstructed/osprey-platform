import { checkAmount, formatOption, formatPct, parseUsd } from '../format';

describe('amounts typed by the customer', () => {
  it('parse dollars with commas or a $ sign, to the cent', () => {
    expect(parseUsd('1,250.5')).toBe(1250.5);
    expect(parseUsd('$20')).toBe(20);
    expect(parseUsd('0.005')).toBe(0.01);
    expect(parseUsd('abc')).toBeNull();
    expect(parseUsd('.')).toBeNull();
    expect(parseUsd('-5')).toBeNull();
  });

  it('say why an amount is not valid yet; empty is not an error', () => {
    expect(checkAmount('')).toEqual({ usd: null, error: null });
    expect(checkAmount('0')).toEqual({ usd: null, error: 'Enter an amount above $0.' });
    expect(checkAmount('0.5', { min: 1 })).toEqual({ usd: null, error: 'The smallest amount is $1.00.' });
    expect(checkAmount('30000', { max: 25000 })).toEqual({ usd: null, error: "That's more than $25,000.00." });
    expect(checkAmount('100', { min: 1, max: 25000 })).toEqual({ usd: 100, error: null });
  });
});

describe('setting options', () => {
  it('show their unit, and null as Off', () => {
    expect(formatOption(5, '%')).toBe('5%');
    expect(formatOption(12, 'hours')).toBe('12 hours');
    expect(formatOption(1, 'hours')).toBe('1 hour');
    expect(formatOption(3, 'coins')).toBe('3 coins');
    expect(formatOption(100, 'usd')).toBe('$100');
    expect(formatOption(7, '')).toBe('7');
    expect(formatOption(null, '%')).toBe('Off');
    expect(formatOption('week')).toBe('week');
    expect(formatPct(12.5, 1)).toBe('12.5%');
    expect(formatPct(5)).toBe('5%');
  });
});
