// The arithmetic of a draggable bottom sheet, kept apart from the component so it
// can be tested. Heights are in points; a drag's dy and vy are positive downwards.

/** Drag a sheet this far below its lowest resting height to close it... */
export const CLOSE_DRAG = 80;
/** ...or flick it down at least this fast (points per millisecond). */
export const CLOSE_SPEED = 0.5;
/** How far ahead (ms) a flick is followed when picking where the sheet rests. */
const FLICK_MS = 200;

/** Resting heights, lowest first, from fractions of `max`. Fractions outside (0, 1] are ignored. */
export function snapHeights(fractions: readonly number[], max: number): number[] {
  return fractions
    .filter((f) => f > 0 && f <= 1)
    .sort((a, b) => a - b)
    .map((f) => Math.round(f * max));
}

/**
 * Mid-drag, from resting height `heights[level]`: the sheet's height (kept between the
 * lowest and tallest) and how far it has slid down below the lowest.
 */
export function snapMove(heights: readonly number[], level: number, dy: number): { height: number; drop: number } {
  const h = heights[level] - dy;
  const low = heights[0];
  const high = heights[heights.length - 1];
  return { height: Math.min(high, Math.max(low, h)), drop: Math.max(0, low - h) };
}

/**
 * Where a released drag goes: 'close', or the index of the height to rest at. With no
 * resting heights (a sheet that fits its content) it either closes or springs back (0).
 */
export function snapRelease(heights: readonly number[], level: number, dy: number, vy: number): 'close' | number {
  if (!heights.length) return dy > CLOSE_DRAG || vy > CLOSE_SPEED ? 'close' : 0;
  const h = heights[level] - dy;
  if (heights[0] - h > CLOSE_DRAG || (level === 0 && dy > 0 && vy > CLOSE_SPEED)) return 'close';
  const aim = h - vy * FLICK_MS;
  let best = 0;
  heights.forEach((x, i) => {
    if (Math.abs(x - aim) < Math.abs(heights[best] - aim)) best = i;
  });
  return best;
}
