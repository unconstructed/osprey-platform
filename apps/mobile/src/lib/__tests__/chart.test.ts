import { chartPaths } from '../chart';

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
