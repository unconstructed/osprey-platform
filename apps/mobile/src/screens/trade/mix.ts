import type { HoldMix } from '@osprey/shared';

// Hold this mix: which mixes Steady's limits allow (crypto 0 to 100 - minCashPct in steps of 5, the BTC/ETH split in
// steps of 10, each coin at most maxCoinPct of the free pool), and the form's draft. The API checks the same.

export type MixLimits = { minCashPct: number; maxCoinPct: number };

/** Crypto shares to pick from: 0%, 5%, ... up to what leaves the minimum cash. */
export function cryptoOptions(l: MixLimits): number[] {
  const out: number[] = [];
  for (let p = 0; p <= 100 - l.minCashPct; p += 5) out.push(p);
  return out;
}

/** BTC's part of the crypto (the rest is ETH), in steps of 10, keeping each coin within maxCoinPct. */
export function splitOptions(crypto: number, l: MixLimits): number[] {
  const out: number[] = [];
  for (let s = 0; s <= 100; s += 10) {
    if ((crypto * s) / 100 <= l.maxCoinPct && (crypto * (100 - s)) / 100 <= l.maxCoinPct) out.push(s);
  }
  return out;
}

/** `split` if it is allowed with `crypto`, else the nearest allowed one. */
export function fitSplit(crypto: number, split: number, l: MixLimits): number {
  const options = splitOptions(crypto, l);
  if (options.includes(split)) return split;
  return options.reduce((best, s) => (Math.abs(s - split) < Math.abs(best - split) ? s : best), options[0] ?? 50);
}

/** Target shares of the free pool, in percent. */
export function targetsOf(crypto: number, split: number): { BTC: number; ETH: number; USDC: number } {
  const btc = Math.round(crypto * split) / 100;
  return { BTC: btc, ETH: Math.round((crypto - btc) * 100) / 100, USDC: 100 - crypto };
}

export type MixDraft = Pick<HoldMix, 'cryptoSharePct' | 'btcSplitPct' | 'bandPct' | 'capPer30d' | 'resetDays' | 'mode'>;

export const draftOfMix = (m: HoldMix): MixDraft => ({
  cryptoSharePct: m.cryptoSharePct,
  btcSplitPct: m.btcSplitPct,
  bandPct: m.bandPct,
  capPer30d: m.capPer30d,
  resetDays: m.resetDays,
  mode: m.mode,
});

const KEYS: (keyof MixDraft)[] = ['cryptoSharePct', 'btcSplitPct', 'bandPct', 'capPer30d', 'resetDays', 'mode'];

/** True when the draft differs from what is saved. */
export const mixChanged = (draft: MixDraft, saved: HoldMix): boolean => KEYS.some((k) => draft[k] !== saved[k]);

/** "2 per 30 days" / "No limit". */
export function capLabel(cap: number | null): string {
  if (cap === null) return 'No limit';
  return `${cap} per 30 days`;
}

/** "90 days" / "Never". */
export const resetLabel = (days: number | null) => (days === null ? 'Never' : `${days} days`);

/** Days between rebalances for a cap of `cap` per 30 days (ceil(30 / cap)); null for no limit. As the API counts. */
export const waitDays = (cap: number | null): number | null => (cap === null ? null : Math.ceil(30 / cap));

/** "31 Dec": a day in the device's time zone. */
export function shortDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`;
}

/**
 * What a rebalance now does to the automatic ones: it counts as a rebalance as soon as its trades are made or sent
 * for your OK (skipping one later doesn't undo that), so with a cap the next automatic one waits.
 */
export function rebalanceNowCapText(cap: number | null, nowMs: number): string {
  const days = waitDays(cap);
  if (days === null) return 'It counts as a rebalance, but you set no limit, so automatic rebalancing can carry on as usual.';
  return `It counts as one of your rebalances (${capLabel(cap)}), as soon as its trades are made or sent for your OK, even if you skip one. Automatic rebalancing then waits until ${shortDay(nowMs + days * 86_400_000)}.`;
}

/** What the next check does with the mix outside its band: rebalance now, or wait for the cap. */
export function outsideBandText(nextAllowedAt: string | null, cap: number | null, nowMs: number): string {
  const next = nextAllowedAt ? Date.parse(nextAllowedAt) : null;
  if (next === null || next <= nowMs) return 'When on, the next check (every 5 minutes) rebalances.';
  return `When on, it rebalances at the first check after ${shortDay(next)}: you allow ${capLabel(cap)}, and the last rebalance was recent. Trades that fix Steady's limits don't wait.`;
}
