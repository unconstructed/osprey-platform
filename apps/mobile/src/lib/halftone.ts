// Halftone dots for the Orrery background, as SVG path data.

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Dot radius at `distance` from the centre: largest there, fading to nothing at `reach`. */
export function dotRadius(distance: number, reach: number, maxRadius: number, gamma: number): number {
  return distance >= reach ? 0 : maxRadius * Math.pow(1 - distance / reach, gamma);
}

/** A scale for halftonePath that fades dots to nothing over the last `width` points before `edge` (on the right). */
export function fadeBefore(edge: number, width: number): (x: number) => number {
  return (x) => (width > 0 ? (edge - x) / width : x < edge ? 1 : 0);
}

/** One circle as path data (two arcs), so thousands of dots fit in a single path. */
export function circlePath(x: number, y: number, r: number): string {
  return `M${r1(x - r)} ${r1(y)}a${r1(r)} ${r1(r)} 0 1 0 ${r1(2 * r)} 0a${r1(r)} ${r1(r)} 0 1 0 ${r1(-2 * r)} 0`;
}

/**
 * A riso-style halftone disc: dots on a `step` grid centred on (cx, cy), shrinking
 * towards `reach`, kept inside `box` and left out wherever `skip` returns true.
 * `scale` (0 to 1) shrinks dots further, for a soft edge where the art is cut off.
 */
export function halftonePath(
  cx: number,
  cy: number,
  reach: number,
  step: number,
  maxRadius: number,
  gamma: number,
  box: { width: number; height: number },
  skip?: (x: number, y: number) => boolean,
  scale?: (x: number, y: number) => number,
): string {
  const x0 = Math.max(0, cx - reach);
  const x1 = Math.min(box.width, cx + reach);
  const y0 = Math.max(0, cy - reach);
  const y1 = Math.min(box.height, cy + reach);
  const startX = cx - Math.floor((cx - x0) / step) * step;
  const startY = cy - Math.floor((cy - y0) / step) * step;
  let d = '';
  for (let y = startY; y <= y1; y += step) {
    for (let x = startX; x <= x1; x += step) {
      if (skip?.(x, y)) continue;
      const r = dotRadius(Math.hypot(x - cx, y - cy), reach, maxRadius, gamma) * (scale ? Math.max(0, Math.min(1, scale(x, y))) : 1);
      if (r >= 0.35) d += circlePath(x, y, r);
    }
  }
  return d;
}
