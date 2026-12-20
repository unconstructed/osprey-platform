import type { StockTestNearby, StockTestResult } from '@osprey/shared';

import { formatSignedPct } from '../../lib/format';

// Test it first's power tools in words (docs/power-user-tools.md): the range of outcomes, "what if fees double?" and
// the nearby settings. The engine computes them (services/engine/src/osprey_engine/testextras.py); a test run before
// they shipped has none, and the card leaves them out.

export const hasPowerTools = (r: StockTestResult): boolean => Boolean(r.range || r.doubleCosts || r.nearby);

const yearly = (pct: number) => `${formatSignedPct(pct, 1)} a year`;

/** The range of outcomes: four lines and a return-per-bump line, or null without one. */
export function rangeText(r: StockTestResult): { rows: { label: string; value: string }[]; bump: string; how: string } | null {
  const g = r.range;
  if (!g) return null;
  return {
    rows: [
      { label: 'Typical', value: yearly(g.typicalYearlyPct) },
      { label: 'A bad run', value: yearly(g.badYearlyPct) },
      { label: 'Worst 1 in 20', value: yearly(g.worst20YearlyPct) },
      { label: 'Worst fall, 1 in 20', value: formatSignedPct(-g.worstDropPct, 1) },
    ],
    bump: `Return per bump (Sharpe ratio): ${g.sharpe.toFixed(2)}, against ${g.sp500Sharpe.toFixed(2)} for the S&P 500. Higher means steadier gains for the ups and downs.`,
    how: `The test’s own days, reshuffled in month-long blocks into ${g.paths.toLocaleString('en-US')} other ways the same years could have gone. A bad run is 1 in 10.`,
  };
}

/** "What if trading costs twice as much?": both results side by side, and a warning when the doubled one loses
 * money while the test itself doesn't. Null without one. */
export function doubleCostsText(r: StockTestResult, subject: 'mix' | 'rule' = 'mix'): {
  rows: { label: string; now: string; doubled: string }[];
  line: string;
  warning: string | null;
} | null {
  const d = r.doubleCosts;
  if (!d) return null;
  const cost = (bps: number) => `${(bps / 100).toFixed(2)}%`;
  return {
    rows: [
      { label: 'Each year', now: formatSignedPct(r.mix.yearlyPct, 1), doubled: formatSignedPct(d.mix.yearlyPct, 1) },
      { label: 'Worst drop', now: formatSignedPct(-r.mix.worstDropPct, 1), doubled: formatSignedPct(-d.mix.worstDropPct, 1) },
      { label: 'Cost a trade', now: cost(r.costBps), doubled: cost(d.costBps) },
    ],
    line: `At double costs: ${yearly(d.mix.yearlyPct)} instead of ${formatSignedPct(r.mix.yearlyPct, 1)}.`,
    warning:
      d.mix.yearlyPct < 0 && r.mix.yearlyPct >= 0 ? `This ${subject} depends on cheap trading: at double costs it loses money.` : null,
  };
}

export type CellTone = 'pick' | 'kept' | 'lost' | 'none';

export type NearbyCell = { text: string; tone: CellTone; label: string };

/** The nearby settings: the verdict, and a grid (one or two settings: rows by the first, columns by the second, the
 * pick in the middle) or a list (three or more, each nudged alone). Null without one. */
export function nearbyView(r: StockTestResult): {
  verdict: string;
  tone: 'good' | 'bad' | 'none';
  grid: { rowLabel: string; colLabel: string | null; rowHeads: string[]; colHeads: string[]; cells: NearbyCell[][] } | null;
  list: { text: string; tone: CellTone }[];
  note: string;
} | null {
  const n = r.nearby;
  if (!n || n.mode === 'none') return null;
  const pickYearly = r.mix.yearlyPct;
  const find = (values: Record<string, number>) => n.cells.find((c) => sameValues(c.values, values));
  const cellOf = (values: Record<string, number>): NearbyCell => {
    const label = n.settings.map((s) => `${s.label} ${values[s.key]}`).join(', ');
    if (sameValues(values, n.pick)) return { text: formatSignedPct(pickYearly, 1), tone: 'pick', label: `Your pick, ${label}: ${yearly(pickYearly)}` };
    const c = find(values);
    if (!c || c.yearlyPct === null) return { text: '—', tone: 'none', label: `${label}: not tested${c?.skipped ? `, ${c.skipped}` : ''}` };
    const tone = toneOf(c.keptPct, n.keepPct);
    return { text: formatSignedPct(c.yearlyPct, 1), tone, label: `${label}: ${yearly(c.yearlyPct)}` };
  };
  let grid = null;
  const list: { text: string; tone: CellTone }[] = [];
  if (n.mode === 'grid') {
    const [a, b] = n.settings;
    const steps = (key: string) => [...new Set([...n.cells.map((c) => c.values[key]), n.pick[key]])].sort((x, y) => x - y);
    const rows = steps(a.key);
    const cols = b ? steps(b.key) : [null];
    grid = {
      rowLabel: a.label,
      colLabel: b ? b.label : null,
      rowHeads: rows.map(String),
      colHeads: b ? (cols as number[]).map(String) : [],
      cells: rows.map((rv) => cols.map((cv) => cellOf(b && cv !== null ? { [a.key]: rv, [b.key]: cv } : { [a.key]: rv }))),
    };
  } else {
    for (const s of n.settings) {
      for (const c of n.cells.filter((c) => c.values[s.key] !== n.pick[s.key])) {
        const what = `${s.label} ${c.values[s.key]} (yours ${n.pick[s.key]})`;
        list.push(
          c.yearlyPct === null
            ? { text: `${what}: not tested${c.skipped ? `, ${c.skipped}` : ''}`, tone: 'none' }
            : { text: `${what}: ${yearly(c.yearlyPct)}`, tone: toneOf(c.keptPct, n.keepPct) },
        );
      }
    }
  }
  return {
    verdict: verdictText(n.verdict),
    tone: n.verdict === 'solid' ? 'good' : n.verdict === 'fragile' ? 'bad' : 'none',
    grid,
    list,
    note: `Each setting nudged 20% down and up, each a test of its own. Solid means every neighbour keeps at least ${Math.round(n.keepPct)}% of your yearly return.`,
  };
}

export function verdictText(v: StockTestNearby['verdict']): string {
  switch (v) {
    case 'solid':
      return 'Solid: nearby settings do about as well.';
    case 'fragile':
      return 'Fragile: small changes lose most of the gain. Your pick may be a lucky spike.';
    case 'no_gain':
      return 'Your pick doesn’t make money in this test, so there’s no gain to keep.';
    default:
      return 'No nearby settings could be tested.';
  }
}

function toneOf(kept: number | null, keep: number): CellTone {
  if (kept === null) return 'none';
  return kept >= keep ? 'kept' : 'lost';
}

function sameValues(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}
