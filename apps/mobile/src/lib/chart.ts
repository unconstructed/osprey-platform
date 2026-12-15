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

/** Room left around a plot, in points. */
export type Margins = { top: number; right: number; bottom: number; left: number };

/** Where a value from 0 (the bottom) to 1 (the top) sits in a plot `height` tall. */
export function unitY(v: number, height: number, m: Margins): number {
  return m.top + (1 - v) * (height - m.top - m.bottom);
}

/**
 * A line through values from 0 (bottom) to 1 (top), spread evenly from the left margin to the right one: its SVG
 * path and each point's place. Two lines scaled together (normalisePoints) share one axis.
 */
export function unitLine(values: readonly number[], width: number, height: number, m: Margins): { d: string; points: { x: number; y: number }[] } {
  const span = width - m.left - m.right;
  const points = values.map((v, i) => ({ x: m.left + (values.length > 1 ? (i * span) / (values.length - 1) : span / 2), y: unitY(v, height, m) }));
  const d = points.length ? `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L')}` : '';
  return { d, points };
}
