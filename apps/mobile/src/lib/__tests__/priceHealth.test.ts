import { priceHealth, pricesDown, type PriceFacts } from '../priceHealth';

const NOW = 1_000_000;
const base: PriceFacts = { browserOffline: false, error: undefined, updatedAt: NOW - 1_000, stale: false, now: NOW, staleMs: 90_000 };

describe('priceHealth', () => {
  it('is live with fresh prices', () => {
    expect(priceHealth(base)).toBe('live');
  });

  it('is loading before the first prices', () => {
    expect(priceHealth({ ...base, updatedAt: null })).toBe('loading');
  });

  it('is offline when the browser has no network or Osprey was never reached', () => {
    expect(priceHealth({ ...base, browserOffline: true })).toBe('offline');
    expect(priceHealth({ ...base, error: { status: 0 } })).toBe('offline');
  });

  it('is late when the server refused, said so, or the prices are too old', () => {
    expect(priceHealth({ ...base, error: { status: 503 } })).toBe('late');
    expect(priceHealth({ ...base, stale: true })).toBe('late');
    expect(priceHealth({ ...base, updatedAt: NOW - 90_001 })).toBe('late');
  });

  it('only late and offline count as down', () => {
    expect(pricesDown('late')).toBe(true);
    expect(pricesDown('offline')).toBe(true);
    expect(pricesDown('live')).toBe(false);
    expect(pricesDown('loading')).toBe(false);
  });
});
