import { chartStats, formatSignedPrice, pointWhen } from '../coinChart';

describe('the coin chart', () => {
  it('reads the change since the range opened, at the end or under a finger', () => {
    const end = chartStats([100, 120, 90, 110]);
    expect(end).toMatchObject({ price: 110, changeUsd: 10, high: 120, low: 90 });
    expect(end.changePct).toBeCloseTo(10);
    const under = chartStats([100, 120, 90, 110], 2);
    expect(under).toMatchObject({ price: 90, changeUsd: -10 });
    expect(under.changePct).toBeCloseTo(-10);
  });

  it("signs a change with the coin's decimals", () => {
    expect(formatSignedPrice(1204.5, 97_000)).toBe('+$1,204.50');
    expect(formatSignedPrice(-0.0034, 0.21)).toBe('−$0.0034');
    expect(formatSignedPrice(0.001, 97_000)).toBe('$0.00');
  });

  it('says when a point was', () => {
    const now = new Date(2026, 11, 5, 15, 0);
    expect(pointWhen(new Date(2026, 11, 5, 9, 30).getTime() / 1000, '1D', now)).toBe('Today 09:30');
    expect(pointWhen(new Date(2026, 11, 4, 18, 0).getTime() / 1000, '1M', now)).toBe('4 Dec 18:00');
    expect(pointWhen(new Date(2025, 11, 4, 12, 0).getTime() / 1000, '1Y', now)).toBe('4 Dec 2025');
  });
});
