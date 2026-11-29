// Seeded placeholder price series, so the charts look real and stay the same on every run.

/** Small seeded random number generator (mulberry32). Returns numbers from 0 up to, not including, 1. */
export function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A smoothed random walk of `points` values that rises by `trend` overall and
 * has one dip of `dipDepth`, `dipWidth` points wide, centred on point `dipAt`.
 */
export function placeholderSeries(
  seed: number,
  volatility: number,
  trend: number,
  dipAt: number,
  dipWidth: number,
  dipDepth: number,
  points = 48,
): number[] {
  const random = seededRandom(seed);
  const walk = [0];
  for (let i = 1; i < points; i++) walk.push(walk[i - 1] + (random() - 0.5) * volatility);
  const end = walk[points - 1];
  const shaped = walk.map((x, k) => {
    const progress = k / (points - 1);
    const dip = dipDepth * Math.exp(-((k - dipAt) ** 2) / (2 * dipWidth * dipWidth));
    return x - end * progress + trend * progress - dip;
  });
  return shaped.map((v, k) => (k === 0 || k === points - 1 ? v : (shaped[k - 1] + 2 * v + shaped[k + 1]) / 4));
}
