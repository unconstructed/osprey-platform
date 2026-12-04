import { TRADE_COINS } from '@osprey/shared';

import { findCoins, FIRST_COINS, visibleCoins } from '../coinList';

describe('findCoins', () => {
  it('keeps every coin for an empty search', () => {
    expect(findCoins(TRADE_COINS, '  ')).toEqual([...TRADE_COINS]);
  });
  it('matches the symbol or the name, in any case', () => {
    expect(findCoins(TRADE_COINS, 'btc')).toEqual(['BTC']);
    expect(findCoins(TRADE_COINS, ' Bitcoin ')).toEqual(['BTC']);
    expect(findCoins(TRADE_COINS, 'zzz')).toEqual([]);
  });
});

describe('visibleCoins', () => {
  it('shows the first few and counts the rest', () => {
    const { shown, hidden } = visibleCoins(TRADE_COINS, '', false);
    expect(shown).toEqual(TRADE_COINS.slice(0, FIRST_COINS));
    expect(hidden).toBe(TRADE_COINS.length - FIRST_COINS);
  });
  it('shows them all once expanded, or for a search', () => {
    expect(visibleCoins(TRADE_COINS, '', true)).toEqual({ shown: [...TRADE_COINS], hidden: 0 });
    expect(visibleCoins(TRADE_COINS, 'e', false).hidden).toBe(0);
  });
  it('never hides just one coin behind "Show 1 more"', () => {
    const seven = TRADE_COINS.slice(0, FIRST_COINS + 1);
    expect(visibleCoins(seven, '', false)).toEqual({ shown: [...seven], hidden: 0 });
  });
});
