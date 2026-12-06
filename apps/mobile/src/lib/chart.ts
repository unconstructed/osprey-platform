// SVG path data for the balance chart.

export type ChartPaths = {
  /** The price line. */
  line: string;
  /** The area under the line, for the lit dot pattern. */
  area: string;
  /** Height of the first value: the dashed "where this period opened" line. */
  openY: number;
  /** The latest value, where the live dot sits. */
  last: { x: number; y: number };
  /** Every value's place, for a marker on one (a finger on the chart). */
  points: { x: number; y: number }[];
};

/**
 * Scales `values` into a `width` x `height` box, leaving margins at the top, bottom and right.
 * The vertical scale covers at least `minSpan`, so cents of change don't look like a crash.
 */
export function chartPaths(values: number[], width: number, height = 84, top = 14, bottom = 6, right = 14, minSpan = 0): ChartPaths {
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
