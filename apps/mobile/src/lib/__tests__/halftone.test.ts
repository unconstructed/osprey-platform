import { dotRadius, fadeBefore, halftonePath } from '../halftone';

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

  it('shrinks dots towards a cut edge, and drops them past it', () => {
    const box = { width: 200, height: 200 };
    const plain = halftonePath(100, 100, 60, 6, 2.8, 0.6, box);
    const faded = halftonePath(100, 100, 60, 6, 2.8, 0.6, box, undefined, fadeBefore(110, 24));
    const xs = [...faded.matchAll(/M(-?[\d.]+) /g)].map((m) => Number(m[1]));
    expect(faded.length).toBeLessThan(plain.length);
    // Every dot ends before the edge (its left side is at x - r).
    xs.forEach((x) => expect(x).toBeLessThan(110));
  });

  it('fadeBefore runs from 1 down to 0 at the edge', () => {
    const f = fadeBefore(100, 50);
    expect(f(40)).toBeGreaterThanOrEqual(1);
    expect(f(75)).toBeCloseTo(0.5);
    expect(f(100)).toBe(0);
    expect(fadeBefore(100, 0)(99)).toBe(1);
    expect(fadeBefore(100, 0)(101)).toBe(0);
  });
});
