import { dotRadius, halftonePath } from '../halftone';

describe('halftone', () => {
  it('shrinks dots with distance from the centre', () => {
    expect(dotRadius(0, 100, 3, 0.6)).toBe(3);
    expect(dotRadius(50, 100, 3, 0.6)).toBeLessThan(3);
    expect(dotRadius(100, 100, 3, 0.6)).toBe(0);
  });

  it('leaves dots out where asked, for example under a card', () => {
    const box = { width: 200, height: 200 };
    const all = halftonePath(100, 100, 60, 6, 2.8, 0.6, box);
    const some = halftonePath(100, 100, 60, 6, 2.8, 0.6, box, (x) => x < 100);
    expect(some.length).toBeGreaterThan(0);
    expect(some.length).toBeLessThan(all.length);
  });

  it('keeps every dot inside the box', () => {
    const d = halftonePath(0, 0, 60, 6, 2.8, 0.6, { width: 30, height: 30 });
    const ys = [...d.matchAll(/M-?[\d.]+ (-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(ys.length).toBeGreaterThan(0);
    ys.forEach((y) => {
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(30);
    });
  });
});
