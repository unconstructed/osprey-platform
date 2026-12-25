import type { Rule } from '@osprey/shared';

import { formatUsd, priceText } from '../../lib/format';

// The drawing on a "What it does" card, as steps: where the price goes, and where the rule or strategy buys and sells.
// An example, not a forecast, and not to scale. Pure; RulePicture draws it.

export type PictureStep = {
  /** 'turn' and 'end' are places on the line where nothing trades. */
  kind: 'start' | 'buy' | 'sell' | 'turn' | 'end';
  /** Where it is, with the start at 100. Only the order matters. */
  price: number;
  label: string;
  /** Printed at the right on this step's line: "−5%". */
  level?: string;
};
export type Picture = { steps: PictureStep[]; note: string };

/** Buys (and sells) drawn before the picture says how many more there are. */
const SHOWN = 3;
const EPS = 1e-9;
/** The example's money when nothing is typed. */
export const EXAMPLE_USD = 1000;

const money = (usd: number): string => formatUsd(usd, Number.isInteger(usd) || usd >= 100 ? 0 : 2);
const pct = (n: number): string => `${Number(n.toFixed(1))}%`;

type Exits = { stopLossPct?: number; takeProfitPct?: number };
type Buy = { usd: number; price: number; level: string };

/** Buys at these prices on the way down, then everything sold at once, from the average price paid. A stop-loss that comes before the next buy ends it. */
function fallAndRise(start: string, buys: readonly Buy[], exit: Exits): PictureStep[] {
  const steps: PictureStep[] = [{ kind: 'start', price: 100, label: start }];
  let usd = 0;
  let coins = 0;
  for (const { level, ...buy } of buys) {
    const stop = coins && exit.stopLossPct ? (usd / coins) * (1 - exit.stopLossPct / 100) : 0;
    if (stop >= buy.price - EPS) return [...steps, { kind: 'sell', price: stop, label: `stop-loss ${money(coins * stop)}` }];
    usd += buy.usd;
    coins += buy.usd / buy.price;
    steps.push({ kind: 'buy', price: buy.price, label: `buy ${money(buy.usd)}`, level });
  }
  if (exit.takeProfitPct === undefined) return [...steps, { kind: 'end', price: Math.max(99, buys[0].price + 1), label: 'still holding' }];
  const up = 1 + exit.takeProfitPct / 100;
  return [...steps, { kind: 'sell', price: (usd / coins) * up, label: buys.length > 1 ? 'sell it all' : `sell ${money(usd * up)}` }];
}

const EXAMPLE_NOTE = 'Before fees. Not to scale.';
/** The first SHOWN of these buys, drawn on `cash`; the note says how many there are when the drawing leaves some out. */
function ladder(buys: readonly Buy[], exit: Exits, cash: number): Picture | null {
  if (!buys.length) return null;
  const steps = fallAndRise('high', buys.slice(0, SHOWN), exit);
  const more = buys.length > SHOWN && steps.filter((s) => s.kind === 'buy').length === SHOWN;
  return { steps, note: `With ${money(cash)}, before fees. ${more ? `Its first ${SHOWN} of ${buys.length} buys.` : 'Not to scale.'}` };
}

/** Equal buys of `each` until `most` is spent, the last one whatever is left. */
function split(each: number, most: number): number[] {
  const out: number[] = [];
  for (let left = most; left >= 0.01 && out.length < 1000; left -= each) out.push(Math.min(each, left));
  return out;
}

/**
 * A rule's drawing, on `usd` of cash (or of the rule's own money). `now`: the live price, for Buy at a price. Null
 * until the settings it needs are set.
 */
export function rulePicture(template: Rule['template'], p: Record<string, number>, usd: number, now?: number): Picture | null {
  const exit = { stopLossPct: p.stopLossPct, takeProfitPct: p.takeProfitPct as number | undefined };
  if (template === 'buy_the_dip') {
    if (!(p.dropPct && p.furtherDropPct && p.buyPctOfCash && p.maxPctOfCash)) return null;
    const buys = split((usd * p.buyPctOfCash) / 100, (usd * p.maxPctOfCash) / 100)
      .map((spend, i) => ({ usd: spend, fall: p.dropPct + i * p.furtherDropPct }))
      .filter((b) => b.fall < 100)
      .map((b) => ({ usd: b.usd, price: 100 - b.fall, level: `−${pct(b.fall)}` }));
    return ladder(buys, exit, usd);
  }
  if (template === 'price_drop') {
    if (!(p.dropPct && p.usd)) return null;
    return { steps: fallAndRise('high', [{ usd: p.usd, price: 100 - p.dropPct, level: `−${pct(p.dropPct)}` }], exit), note: EXAMPLE_NOTE };
  }
  if (template === 'buy_at_price') {
    if (!(p.price && p.usd)) return null;
    const at = now && p.price < now ? (100 * p.price) / now : 95;
    return { steps: fallAndRise('now', [{ usd: p.usd, price: at, level: priceText(p.price) }], exit), note: EXAMPLE_NOTE };
  }
  if (template === 'take_profit') {
    if (!(p.risePct && p.sellPct)) return null;
    const sells = Array.from({ length: p.sellPct >= 100 ? 1 : SHOWN }, (_, i) => 100 * (1 + p.risePct / 100) ** (i + 1));
    return {
      steps: [
        { kind: 'start', price: 100, label: 'you paid' },
        ...sells.map((price): PictureStep => ({ kind: 'sell', price, label: p.sellPct >= 100 ? 'sell it all' : `sell ${pct(p.sellPct)}`, level: `+${Math.round(price - 100)}%` })),
      ],
      note: p.sellPct >= 100 ? 'Not to scale.' : 'And so on. Not to scale.',
    };
  }
  if (!p.trailPct) return null;
  return {
    steps: [
      { kind: 'start', price: 100, label: 'you bought' },
      { kind: 'turn', price: 120, label: 'highest price' },
      { kind: 'sell', price: 120 * (1 - p.trailPct / 100), label: 'sell it all', level: `−${pct(p.trailPct)}` },
    ],
    note: 'Not to scale.',
  };
}

/**
 * The BTC dip buyer's drawing, on `usd` put in: each buy after a fresh fall, then everything sold at once from the
 * average price paid. `mostShare`: the most of the money it buys with (the level's cap). Null for other strategies.
 */
export function dipPicture(v: Record<string, number>, mostShare: number, usd: number): Picture | null {
  if (!(v.dropPct && v.buySharePct && v.takeProfitPct)) return null;
  const buys = split((usd * v.buySharePct) / 100, usd * mostShare).map((spend, i) => ({
    usd: spend,
    price: 100 * (1 - v.dropPct / 100) ** (i + 1),
    level: `−${pct(v.dropPct)}`,
  }));
  return ladder(buys, { stopLossPct: v.stopLossPct || undefined, takeProfitPct: v.takeProfitPct }, usd);
}

/** The drawing in words, for a screen reader. */
export const pictureWords = (p: Picture): string => `Drawing: ${p.steps.map((s) => [s.label, s.level].filter(Boolean).join(' at ')).join(', then ')}. ${p.note}`;

export type PicturePoint = PictureStep & { x: number; y: number; falling: boolean };

/**
 * Where each step goes in a drawing `width` wide: evenly spaced across, and down by the order of the prices, so the
 * labels never sit on each other however close or far apart the prices are.
 */
export function pictureLayout(p: Picture, width: number): { points: PicturePoint[]; height: number; path: string } {
  const prices = [...new Set(p.steps.map((s) => Number(s.price.toFixed(6))))].sort((a, b) => b - a);
  const row = prices.length > 5 ? 24 : prices.length > 3 ? 30 : 44;
  const top = 26;
  const height = top + (prices.length - 1) * row + 24;
  const first = 84;
  const last = width - 48;
  const n = p.steps.length - 1;
  const points = p.steps.map((s, i): PicturePoint => ({
    ...s,
    x: i === 0 ? 6 : n === 1 ? (first + last) / 2 : first + ((i - 1) * (last - first)) / (n - 1),
    y: top + prices.indexOf(Number(s.price.toFixed(6))) * row,
    falling: i > 0 && s.price < p.steps[i - 1].price,
  }));
  return { points, height, path: smoothPath(points) };
}

/** A smooth line through the points that never goes past one: flat at each turn. */
function smoothPath(pts: readonly { x: number; y: number }[]): string {
  const slope = pts.slice(1).map((q, i) => (q.y - pts[i].y) / (q.x - pts[i].x));
  const tan = pts.map((_, i) => {
    const a = slope[i - 1];
    const b = slope[i];
    if (a === undefined || b === undefined || a * b <= 0) return 0;
    return (2 * a * b) / (a + b);
  });
  const f = (v: number) => v.toFixed(1);
  return pts.reduce((d, q, i) => {
    if (i === 0) return `M${f(q.x)} ${f(q.y)}`;
    const a = pts[i - 1];
    const h = (q.x - a.x) / 3;
    return `${d}C${f(a.x + h)} ${f(a.y + tan[i - 1] * h)} ${f(q.x - h)} ${f(q.y - tan[i] * h)} ${f(q.x)} ${f(q.y)}`;
  }, '');
}
