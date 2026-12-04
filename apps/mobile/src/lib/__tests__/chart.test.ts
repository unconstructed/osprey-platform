import { chartPaths, nearestIndex } from '../chart';

describe('chartPaths', () => {
  const p = chartPaths([3, 1, 4, 1, 5], 358);

  it('starts at the left edge and ends 14 pt from the right', () => {
    expect(p.line.startsWith('M0.0 ')).toBe(true);
    expect(p.last.x).toBeCloseTo(344);
  });

  it('puts the highest value at the top margin and scales the rest', () => {
    expect(p.last.y).toBeCloseTo(14); // 5 is the highest value
    expect(p.openY).toBeCloseTo(46); // 3 is halfway between 1 and 5
  });

  it('closes the area under the line', () => {
    expect(p.area.endsWith('Z')).toBe(true);
  });

  it('copes with a flat line', () => {
    expect(Number.isFinite(chartPaths([2, 2, 2], 100).last.y)).toBe(true);
  });
});

describe('chartPaths points', () => {
  it('places every value, the last one where the live dot sits', () => {
    const p = chartPaths([3, 1, 4, 1, 5], 358);
    expect(p.points).toHaveLength(5);
    expect(p.points[0].x).toBe(0);
    expect(p.points[4]).toEqual(p.last);
  });
});

describe('nearestIndex', () => {
  // 5 values on a 358-wide chart: x = 0, 86, 172, 258, 344.
  it('finds the value under the pointer', () => {
    expect(nearestIndex(0, 5, 358)).toBe(0);
    expect(nearestIndex(86, 5, 358)).toBe(1);
    expect(nearestIndex(130, 5, 358)).toBe(2);
    expect(nearestIndex(344, 5, 358)).toBe(4);
  });

  it('clamps to the ends, the right margin included', () => {
    expect(nearestIndex(-20, 5, 358)).toBe(0);
    expect(nearestIndex(355, 5, 358)).toBe(4);
    expect(nearestIndex(9999, 5, 358)).toBe(4);
  });

  it('copes with one value, no width or a bad x', () => {
    expect(nearestIndex(100, 1, 358)).toBe(0);
    expect(nearestIndex(100, 0, 358)).toBe(0);
    expect(nearestIndex(5, 5, 10)).toBe(4);
    expect(nearestIndex(Number.NaN, 5, 358)).toBe(0);
  });

  it('agrees with where chartPaths draws each point', () => {
    const p = chartPaths([1, 2, 3, 4, 5, 6, 7], 300);
    p.points.forEach((pt, i) => expect(nearestIndex(pt.x, 7, 300)).toBe(i));
  });
});
