import { snapHeights, snapMove, snapRelease } from '../snap';

describe('snapHeights', () => {
  it('turns fractions into heights, lowest first, ignoring nonsense', () => {
    expect(snapHeights([1, 0.5], 800)).toEqual([400, 800]);
    expect(snapHeights([0, 1.5, -1, 0.25], 800)).toEqual([200]);
  });
});

describe('snapMove', () => {
  const hs = [400, 800];
  it('grows and shrinks between the lowest and tallest heights', () => {
    expect(snapMove(hs, 0, -100)).toEqual({ height: 500, drop: 0 });
    expect(snapMove(hs, 0, -900)).toEqual({ height: 800, drop: 0 });
    expect(snapMove(hs, 1, 200)).toEqual({ height: 600, drop: 0 });
  });

  it('slides down once below the lowest', () => {
    expect(snapMove(hs, 0, 60)).toEqual({ height: 400, drop: 60 });
  });
});

describe('snapRelease', () => {
  const hs = [400, 800];
  it('closes a sheet that fits its content when dragged or flicked down', () => {
    expect(snapRelease([], 0, 90, 0)).toBe('close');
    expect(snapRelease([], 0, 20, 0.8)).toBe('close');
    expect(snapRelease([], 0, 40, 0.1)).toBe(0);
  });

  it('rests at the nearest height, following a flick', () => {
    expect(snapRelease(hs, 0, -300, 0)).toBe(1);
    expect(snapRelease(hs, 0, -100, 0)).toBe(0);
    expect(snapRelease(hs, 0, -100, -2)).toBe(1);
    expect(snapRelease(hs, 1, 150, 0)).toBe(1);
    expect(snapRelease(hs, 1, 150, 1.5)).toBe(0);
  });

  it('closes from the lowest height only, when dragged well below it or flicked down', () => {
    expect(snapRelease(hs, 0, 100, 0)).toBe('close');
    expect(snapRelease(hs, 0, 30, 0.8)).toBe('close');
    expect(snapRelease(hs, 1, 300, 0.8)).toBe(0);
  });
});
