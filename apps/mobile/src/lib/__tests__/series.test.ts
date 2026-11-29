import { placeholderSeries, seededRandom } from '../series';

describe('placeholder series', () => {
  it('is identical for the same seed and different for another', () => {
    const a = placeholderSeries(7, 0.9, 4, 30, 3, 2.2);
    expect(placeholderSeries(7, 0.9, 4, 30, 3, 2.2)).toEqual(a);
    expect(placeholderSeries(8, 0.9, 4, 30, 3, 2.2)).not.toEqual(a);
  });

  it('has 48 points by default', () => {
    expect(placeholderSeries(1, 1, 1, 10, 2, 1)).toHaveLength(48);
  });

  it('draws random numbers from 0 up to, not including, 1', () => {
    const random = seededRandom(42);
    for (let i = 0; i < 1000; i++) {
      const v = random();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
