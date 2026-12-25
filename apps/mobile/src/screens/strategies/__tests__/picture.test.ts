import { dipPicture, pictureLayout, pictureWords, rulePicture, type Picture } from '../picture';

const steps = (p: Picture | null) => p?.steps.map((s) => [s.kind, Number(s.price.toFixed(2)), s.label, ...(s.level ? [s.level] : [])]);
const dip = { dropPct: 5, lookbackDays: 7, buyPctOfCash: 10, furtherDropPct: 5, maxPctOfCash: 30, stopLossPct: 20, takeProfitPct: 10 };

describe('a rule’s picture', () => {
  it('buys the dip at each step down, then sells it all at once from the average paid', () => {
    const p = rulePicture('buy_the_dip', dip, 1000);
    const average = 3 / (1 / 95 + 1 / 90 + 1 / 85);
    expect(steps(p)).toEqual([
      ['start', 100, 'high'],
      ['buy', 95, 'buy $100', '−5%'],
      ['buy', 90, 'buy $100', '−10%'],
      ['buy', 85, 'buy $100', '−15%'],
      ['sell', Number((average * 1.1).toFixed(2)), 'sell it all'],
    ]);
    expect(p?.note).toBe('With $1,000, before fees. Not to scale.');
    // Our own settings: a 10% stop-loss sits under the last buy, so nothing sells on the way down.
    expect(steps(rulePicture('buy_the_dip', { ...dip, stopLossPct: 10 }, 1000))).toEqual(steps(p));
  });
  it('ends at a stop-loss that comes before the next buy', () => {
    const p = rulePicture('buy_the_dip', { ...dip, stopLossPct: 4, maxPctOfCash: 60 }, 1000);
    expect(steps(p)).toEqual([
      ['start', 100, 'high'],
      ['buy', 95, 'buy $100', '−5%'],
      ['sell', 91.2, 'stop-loss $96'],
    ]);
    expect(p?.note).toBe('With $1,000, before fees. Not to scale.');
  });
  it('holds on when there is no take-profit', () => {
    const { takeProfitPct: _tp, ...off } = dip;
    expect(steps(rulePicture('buy_the_dip', off, 1000))?.at(-1)).toEqual(['end', 99, 'still holding']);
  });
  it('spends what is left on the last buy, shows three, and says how many there are', () => {
    expect(steps(rulePicture('buy_the_dip', { ...dip, maxPctOfCash: 15 }, 1000))?.filter((s) => s[0] === 'buy')).toEqual([
      ['buy', 95, 'buy $100', '−5%'],
      ['buy', 90, 'buy $50', '−10%'],
    ]);
    const many = rulePicture('buy_the_dip', { ...dip, maxPctOfCash: 60 }, 1000);
    expect(many?.steps.filter((s) => s.kind === 'buy')).toHaveLength(3);
    expect(many?.note).toBe('With $1,000, before fees. Its first 3 of 6 buys.');
    // A step below zero can't happen: 60% down, then 120%.
    expect(rulePicture('buy_the_dip', { ...dip, dropPct: 50, furtherDropPct: 50 }, 1000)?.steps.filter((s) => s.kind === 'buy')).toHaveLength(1);
  });
  it('draws the other kinds', () => {
    expect(steps(rulePicture('price_drop', { usd: 50, dropPct: 8, windowHours: 24, maxRunsPer30d: 4, stopLossPct: 10, takeProfitPct: 20 }, 1000))).toEqual([
      ['start', 100, 'high'],
      ['buy', 92, 'buy $50', '−8%'],
      ['sell', 110.4, 'sell $60'],
    ]);
    expect(steps(rulePicture('buy_at_price', { usd: 100, price: 45000, stopLossPct: 10 }, 1000, 50000))).toEqual([
      ['start', 100, 'now'],
      ['buy', 90, 'buy $100', '$45,000'],
      ['end', 99, 'still holding'],
    ]);
    expect(steps(rulePicture('take_profit', { risePct: 20, sellPct: 25 }, 1000))).toEqual([
      ['start', 100, 'you paid'],
      ['sell', 120, 'sell 25%', '+20%'],
      ['sell', 144, 'sell 25%', '+44%'],
      ['sell', 172.8, 'sell 25%', '+73%'],
    ]);
    expect(rulePicture('take_profit', { risePct: 20, sellPct: 100 }, 1000)?.steps).toHaveLength(2);
    expect(steps(rulePicture('trailing_stop', { trailPct: 10 }, 1000))?.at(-1)).toEqual(['sell', 108, 'sell it all', '−10%']);
  });
  it('waits for the settings it needs', () => {
    expect(rulePicture('buy_the_dip', { ...dip, dropPct: 0 }, 1000)).toBeNull();
    expect(rulePicture('buy_at_price', { usd: 100 }, 1000)).toBeNull();
    expect(rulePicture('trailing_stop', {}, 1000)).toBeNull();
  });
});

describe('the dip buyer’s picture', () => {
  const v = { dropPct: 3, buySharePct: 10, takeProfitPct: 3, stopLossPct: 0, lookbackHours: 24 };
  it('sells everything at once, from the average price paid', () => {
    const p = dipPicture(v, 0.7, 1000);
    const buys = [97, 94.09, 91.2673];
    const average = 3 / buys.reduce((sum, b) => sum + 1 / b, 0);
    expect(p?.steps.filter((s) => s.kind === 'buy').map((s) => Number(s.price.toFixed(4)))).toEqual(buys);
    expect(p?.steps.at(-1)).toMatchObject({ kind: 'sell', label: 'sell it all' });
    expect(p?.steps.at(-1)?.price).toBeCloseTo(average * 1.03, 6);
    expect(p?.note).toBe('With $1,000, before fees. Its first 3 of 7 buys.');
  });
  it('stops at its stop-loss, and ends there', () => {
    const p = dipPicture({ ...v, dropPct: 5, stopLossPct: 4 }, 0.7, 1000);
    expect(steps(p)).toEqual([
      ['start', 100, 'high'],
      ['buy', 95, 'buy $100', '−5%'],
      ['sell', 91.2, 'stop-loss $96'],
    ]);
  });
  it('is only the dip buyer’s', () => {
    expect(dipPicture({ cryptoSharePct: 40 }, 0.4, 1000)).toBeNull();
  });
});

describe('the drawing', () => {
  it('keeps every step in the frame, left to right, higher prices higher up', () => {
    const p = rulePicture('buy_the_dip', { ...dip, stopLossPct: 10 }, 1000);
    if (!p) throw new Error('no picture');
    const { points, height, path } = pictureLayout(p, 320);
    points.forEach((a, i) => {
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.x).toBeLessThanOrEqual(320);
      expect(a.y).toBeGreaterThan(0);
      expect(a.y).toBeLessThan(height);
      if (i) expect(a.x).toBeGreaterThan(points[i - 1].x);
      for (const b of points) if (a.price > b.price) expect(a.y).toBeLessThan(b.y);
    });
    expect(path).toMatch(/^M[\d.]+ [\d.]+(C[\d. ]+)+$/);
  });
  it('is read out in words', () => {
    expect(pictureWords(rulePicture('trailing_stop', { trailPct: 10 }, 1000) as Picture)).toBe(
      'Drawing: you bought, then highest price, then sell it all at −10%. Not to scale.',
    );
  });
});
