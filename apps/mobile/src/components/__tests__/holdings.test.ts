import { holdingsMeta, lateText } from '../HoldingsCard';

describe('lateText', () => {
  it('names one late coin', () => {
    expect(lateText(['BTC'])).toBe('Prices for BTC are late, so the mix is hidden.');
  });
  it('names up to three, then counts', () => {
    expect(lateText(['BTC', 'ETH', 'SOL'])).toBe('Prices for BTC, ETH and SOL are late, so the mix is hidden.');
    expect(lateText(['BTC', 'ETH', 'SOL', 'XRP'])).toBe('Prices for 4 coins are late, so the mix is hidden.');
  });
});

describe('holdingsMeta', () => {
  const cash = { coin: 'USDC' as const, valueUsd: 100 };
  it('counts late coins as assets too', () => {
    expect(holdingsMeta([cash], ['BTC'])).toBe('2 assets');
    expect(holdingsMeta([cash])).toBe('1 asset');
  });
  it('says nothing yet while loading', () => {
    expect(holdingsMeta([cash], ['BTC'], true)).toBe('…');
  });
});
