import { TRADE_COINS } from '@osprey/shared';

import { coinName, rememberNames } from '../../../lib/coinNames';
import { findCoins, FIRST_COINS, MAX_COINS, PICKER_COINS, pickerCoins, visibleCoins } from '../coinList';

// Hundreds of coins, as Coinbase lists them: the featured ones first, then the rest.
const MANY = [...TRADE_COINS, ...Array.from({ length: 400 }, (_, i) => `C${i}`), 'PEPE', 'BTCST'];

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

describe('hundreds of coins', () => {
  it('finds a coin by the name the API gave it', () => {
    expect(coinName('PEPE')).toBe('PEPE'); // not seen yet: its symbol
    rememberNames([{ coin: 'PEPE', name: 'Pepe', featured: false }]);
    expect(coinName('PEPE')).toBe('Pepe');
    expect(findCoins(MANY, 'pepe')).toEqual(['PEPE']);
  });
  it('puts an exact symbol first, then symbols that start with the search', () => {
    expect(findCoins(MANY, 'btc')).toEqual(['BTC', 'BTCST']);
    expect(findCoins(MANY, 'c39').slice(0, 2)).toEqual(['C39', 'C390']);
  });
  it('never shows more than a screenful, folded or not', () => {
    expect(visibleCoins(MANY, '', false)).toEqual({ shown: MANY.slice(0, FIRST_COINS), hidden: MANY.length - FIRST_COINS });
    const open = visibleCoins(MANY, '', true);
    expect(open.shown).toEqual(MANY.slice(0, MAX_COINS));
    expect(open.hidden).toBe(MANY.length - MAX_COINS);
    expect(visibleCoins(MANY, 'c', false).shown).toHaveLength(MAX_COINS);
  });
  it("offers a form's picked coins, then the search's first matches", () => {
    expect(pickerCoins(TRADE_COINS.slice(0, 5), [], '')).toEqual(TRADE_COINS.slice(0, 5));
    expect(pickerCoins(MANY, [], '')).toEqual(MANY.slice(0, PICKER_COINS));
    expect(pickerCoins(MANY, ['C7'], 'pepe')).toEqual(['C7', 'PEPE']);
    expect(pickerCoins(MANY, ['BTC'], 'btc')).toEqual(['BTC', 'BTCST']);
  });
});
