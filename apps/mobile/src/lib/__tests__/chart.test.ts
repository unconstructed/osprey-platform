import { chartPaths, unitLine, unitY } from '../chart';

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

describe('unitLine', () => {
  const m = { top: 8, right: 68, bottom: 8, left: 0 };
  it('spreads values from the left edge to the right margin, 1 at the top and 0 at the bottom', () => {
    const l = unitLine([0, 0.5, 1], 368, 168, m);
    expect(l.points).toEqual([
      { x: 0, y: 160 },
      { x: 150, y: 84 },
      { x: 300, y: 8 },
    ]);
    expect(l.d).toBe('M0.0 160.0 L150.0 84.0 L300.0 8.0');
    expect(unitY(1, 168, m)).toBe(8);
  });
  it('copes with one value or none', () => {
    expect(unitLine([0.5], 100, 100, m).points[0].x).toBe(16);
    expect(unitLine([], 100, 100, m).d).toBe('');
  });
});
