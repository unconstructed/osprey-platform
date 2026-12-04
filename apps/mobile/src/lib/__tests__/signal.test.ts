import { boughtSummary, lastMinute, orderRef, signalWhy, windowLeft } from '../signal';

const S = { coin: 'BTC', strategyName: 'Steady Dip Buyer', dipPct: 5 };

describe('signalWhy', () => {
  it('names the dip when the coin is down by the strategy’s threshold or more', () => {
    expect(signalWhy(-9, S)).toBe('BTC is down 9.0% in 24 hours. Steady Dip Buyer buys dips of 5% or more.');
    expect(signalWhy(-5, S)).toBe('BTC is down 5.0% in 24 hours. Steady Dip Buyer buys dips of 5% or more.');
  });

  it('calls it a sample otherwise, up or down', () => {
    expect(signalWhy(1.07, S)).toBe('BTC is up 1.1% in 24 hours. This sample shows how approving works.');
    expect(signalWhy(-2.34, S)).toBe('BTC is down 2.3% in 24 hours. This sample shows how approving works.');
  });

  it('says flat rather than "up 0.0%"', () => {
    expect(signalWhy(0.01, S)).toBe('BTC is flat over 24 hours. This sample shows how approving works.');
    expect(signalWhy(-0.04, S)).toBe('BTC is flat over 24 hours. This sample shows how approving works.');
  });

  it('falls back without a quote', () => {
    expect(signalWhy(null, S)).toBe('Sample signal. In Demo, Approve buys at the live price.');
    expect(signalWhy(Number.NaN, S)).toBe('Sample signal. In Demo, Approve buys at the live price.');
  });
});

describe('boughtSummary', () => {
  it('says what is held, its share and the cash left', () => {
    expect(boughtSummary({ coin: 'BTC', heldUsd: 99.7, totalUsd: 9999.7, cashUsd: 9900, account: 'Demo' })).toBe(
      'You now hold $99.70 of BTC, 1.0% of your Demo. Cash left $9,900.00.',
    );
  });

  it('copes with an empty account', () => {
    expect(boughtSummary({ coin: 'BTC', heldUsd: 0, totalUsd: 0, cashUsd: 0, account: 'Demo' })).toContain('0.0% of your Demo');
  });
});

describe('windowLeft and lastMinute', () => {
  it('runs from 1 to 0 and never past either end', () => {
    expect(windowLeft(840, 840)).toBe(1);
    expect(windowLeft(420, 840)).toBe(0.5);
    expect(windowLeft(-3, 840)).toBe(0);
    expect(windowLeft(900, 840)).toBe(1);
    expect(windowLeft(10, 0)).toBe(0);
  });

  it('marks the last minute only while the window runs', () => {
    expect(lastMinute(60, false)).toBe(true);
    expect(lastMinute(61, false)).toBe(false);
    expect(lastMinute(30, true)).toBe(false);
    expect(lastMinute(0, false)).toBe(false);
  });
});

describe('orderRef', () => {
  it('keeps the last six characters', () => {
    expect(orderRef('MIK2ARZQ65')).toBe('ARZQ65');
  });
});
