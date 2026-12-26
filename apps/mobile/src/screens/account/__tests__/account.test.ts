import type { PauseState } from '@osprey/shared';

import { bySide, tradingText } from '../logic';

const NOW = new Date('2026-12-26T17:00:00Z');
const ON: PauseState = { paused: false, reason: null, since: null };
const BY_YOU: PauseState = { paused: true, reason: 'user', since: '2026-12-26T16:00:00Z' };
const BY_LOSS: PauseState = { paused: true, reason: 'daily_loss_limit', since: '2026-12-26T16:00:00Z' };

describe('one Account page for both sides', () => {
  test('trading is on only when every side is on', () => {
    const t = tradingText([{ name: 'Crypto', pause: ON }, { name: 'Stocks', pause: ON }], NOW);
    expect([t.title, t.paused]).toEqual(['Trading is on', 'none']);
  });

  test('one side paused says which, and why', () => {
    const crypto = tradingText([{ name: 'Crypto', pause: BY_LOSS }, { name: 'Stocks', pause: ON }], NOW);
    expect([crypto.title, crypto.paused]).toEqual(['Crypto is paused, stocks are on', 'some']);
    expect(crypto.detail).toMatch(/^Crypto: paused by your daily loss limit since .*\. Nothing was sold\.$/);
    expect(tradingText([{ name: 'Crypto', pause: ON }, { name: 'Stocks', pause: BY_YOU }], NOW).title).toBe('Stocks are paused, crypto is on');
  });

  test('both paused names each reason', () => {
    const t = tradingText([{ name: 'Crypto', pause: BY_LOSS }, { name: 'Stocks', pause: BY_YOU }], NOW);
    expect([t.title, t.paused]).toEqual(['Everything is paused', 'all']);
    expect(t.detail).toMatch(/Crypto: paused by your daily loss limit.* Stocks: paused by you/);
  });

  test('crypto in Coinbase is one more, named when it pauses', () => {
    const t = tradingText([{ name: 'Crypto', pause: ON }, { name: 'Coinbase', pause: { ...BY_YOU, reason: 'order_lost' } }, { name: 'Stocks', pause: ON }], NOW);
    expect([t.title, t.paused]).toEqual(['Coinbase paused, the rest is on', 'some']);
    expect(t.detail).toContain("Coinbase: paused: an order in Coinbase can't be found");
  });

  test('one side only keeps its own words', () => {
    expect(tradingText([{ name: 'Stocks', pause: BY_YOU }], NOW).title).toMatch(/^Paused by you since/);
    expect(tradingText([{ name: 'Stocks', pause: BY_YOU }], NOW).paused).toBe('all');
  });

  test('a side that has not answered is never counted as on or paused', () => {
    const on = tradingText([{ name: 'Crypto', pause: undefined }, { name: 'Stocks', pause: ON }], NOW);
    expect([on.title, on.paused]).toEqual(['Stocks: trading is on', 'none']);
    const off = tradingText([{ name: 'Crypto', pause: BY_YOU }, { name: 'Stocks', pause: undefined }], NOW);
    expect(off.title).toMatch(/^Crypto: paused by you since/);
    expect(off.paused).toBe('some');
  });

  test('a setting both sides share shows once, else a line each', () => {
    expect(bySide([{ name: 'Crypto', text: 'Off' }, { name: 'Stocks', text: 'Off' }])).toBe('Off');
    expect(bySide([{ name: 'Crypto', text: 'On' }, { name: 'Stocks', text: 'Off' }])).toBe('Crypto: On\nStocks: Off');
  });
});
