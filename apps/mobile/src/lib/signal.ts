import { formatUsd } from './format';

// Words for the sample signal on Home. Display only: nothing here trades.

export type SignalCopy = { coin: string; strategyName: string; dipPct: number };

/**
 * Why the sample signal is showing, from the coin's move over 24 hours (in percent).
 * A real dip says what the strategy looks for; anything else says it's a sample.
 */
export function signalWhy(change24hPct: number | null, s: SignalCopy): string {
  if (change24hPct === null || !Number.isFinite(change24hPct)) return 'Sample signal. In Demo, Approve buys at the live price.';
  const size = Math.abs(change24hPct).toFixed(1);
  if (change24hPct <= -s.dipPct) return `${s.coin} is down ${size}% in 24 hours. ${s.strategyName} buys dips of ${s.dipPct}% or more.`;
  if (size === '0.0') return `${s.coin} is flat over 24 hours. This sample shows how approving works.`;
  return `${s.coin} is ${change24hPct > 0 ? 'up' : 'down'} ${size}% in 24 hours. This sample shows how approving works.`;
}

/**
 * After an approval, the account now: "You now hold $99.70 of BTC, 1.0% of your Demo.
 * Cash left $9,900.00."
 */
export function boughtSummary({
  coin,
  heldUsd,
  totalUsd,
  cashUsd,
  account,
}: {
  coin: string;
  heldUsd: number;
  totalUsd: number;
  cashUsd: number;
  /** "Demo" or "Live". */
  account: string;
}): string {
  const share = totalUsd > 0 ? (heldUsd / totalUsd) * 100 : 0;
  return `You now hold ${formatUsd(heldUsd)} of ${coin}, ${share.toFixed(1)}% of your ${account}. Cash left ${formatUsd(cashUsd)}.`;
}

/** How much of the approval window is left, from 0 to 1. */
export function windowLeft(secondsLeft: number, windowSecs: number): number {
  if (!(windowSecs > 0)) return 0;
  return Math.max(0, Math.min(1, secondsLeft / windowSecs));
}

/** The last minute of the window, while it's running: the timer turns to "live". */
export const lastMinute = (secondsLeft: number, paused: boolean) => !paused && secondsLeft > 0 && secondsLeft <= 60;

/** A short order reference from a fill's id: its last six characters. */
export const orderRef = (id: string) => id.slice(-6).toUpperCase();
