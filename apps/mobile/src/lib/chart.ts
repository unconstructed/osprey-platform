// SVG path data for the balance chart, and where a finger or pointer lands on it.

export type ChartPoint = { x: number; y: number };

export type ChartPaths = {
  /** The price line. */
  line: string;
  /** The area under the line, for the lit dot pattern. */
  area: string;
  /** Height of the first value: the dashed "where this period opened" line. */
  openY: number;
  /** The latest value, where the live dot sits. */
  last: ChartPoint;
  /** Every value's place, for scrubbing. */
  points: ChartPoint[];
};

/** The chart keeps this much room on the right for the live dot and its ping. */
export const CHART_RIGHT = 14;

/**
 * Scales `values` into a `width` x `height` box, leaving margins at the top, bottom and right.
 * The vertical scale covers at least `minSpan`, so cents of change don't look like a crash.
 */
export function chartPaths(values: number[], width: number, height = 84, top = 14, bottom = 6, right = CHART_RIGHT, minSpan = 0): ChartPaths {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = Math.max(hi - lo, minSpan) || 1;
  const min = (lo + hi) / 2 - span / 2;
  const xEnd = width - right;
  const points = values.map((v, i) => ({
    x: (i * xEnd) / Math.max(1, values.length - 1),
    y: top + (1 - (v - min) / span) * (height - top - bottom),
  }));
  const line = `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')}`;
  return {
    line,
    area: `${line} L${xEnd} ${height} L0 ${height} Z`,
    openY: points[0].y,
    last: points[points.length - 1],
    points,
  };
}

/**
 * The value nearest to `x` on a chart of `count` values drawn `width` wide (the same
 * spacing as chartPaths). Anything left of the chart is the first value; anything in
 * the right margin or beyond is the last.
 */
export function nearestIndex(x: number, count: number, width: number, right = CHART_RIGHT): number {
  if (count <= 1 || !Number.isFinite(x)) return 0;
  const xEnd = width - right;
  if (xEnd <= 0) return count - 1;
  const i = Math.round((x / xEnd) * (count - 1));
  return Math.max(0, Math.min(count - 1, i));
}
