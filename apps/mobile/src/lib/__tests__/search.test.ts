import { TRADE_COINS } from '@osprey/shared';

import { coinMatches, matchesText, shownQuery } from '../search';

describe('coinMatches', () => {
  it('matches every coin when nothing is typed', () => {
    expect(TRADE_COINS.every((c) => coinMatches(c, ''))).toBe(true);
    expect(TRADE_COINS.every((c) => coinMatches(c, '   '))).toBe(true);
  });

  it('finds a coin by name or symbol, in any case', () => {
    expect(coinMatches('BTC', 'bitc')).toBe(true);
    expect(coinMatches('BTC', 'btc')).toBe(true);
    expect(coinMatches('BTC', ' BTC ')).toBe(true);
    expect(coinMatches('AVAX', 'lanche')).toBe(true);
    expect(coinMatches('ETH', 'bitcoin')).toBe(false);
  });

  it('can match nothing', () => {
    expect(TRADE_COINS.filter((c) => coinMatches(c, 'zzz'))).toEqual([]);
  });
});

describe('shownQuery', () => {
  it('keeps a short query as typed, less outer spaces', () => {
    expect(shownQuery('  sol ')).toBe('sol');
  });

  it('cuts a long one with an ellipsis', () => {
    expect(shownQuery('abcdefghijklmnopqrstuvwxyz', 10)).toBe('abcdefghi…');
  });
});

describe('matchesText', () => {
  it('counts in words', () => {
    expect(matchesText(0)).toBe('No coins match');
    expect(matchesText(1)).toBe('1 coin matches');
    expect(matchesText(4)).toBe('4 coins match');
  });
});
