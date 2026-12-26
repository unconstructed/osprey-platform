import { MAX_AMOUNT_USD, type Limits, type PauseState, type Permission, type RiskLevelId } from '@osprey/shared';

import { checkAmount, formatPct, formatUsd, formatWhen } from '../../lib/format';
import { levelRank, parseNumber, type NumberRange } from '../strategies/logic';

// The Account tab's words and small sums, kept apart from the screens so they can be tested.

/** A daily, weekly or monthly loss limit in percent, typed by the customer (the API's LOSS_LIMIT_RANGE); null is off. */
export type LossLimit = number | null;
export const ACCOUNT_LOSS_RANGE: NumberRange = { min: 0.5, max: 95, decimals: 1 };

/**
 * Where we suggest starting, by risk level: a day's, a week's and a month's fall that are unusual for that level, so the pause
 * is a real alarm and not a daily event. Starting points until the lab measures them; the customer types any value.
 */
export const SUGGESTED_LOSS_LIMITS: Record<RiskLevelId, { daily: number; weekly: number; monthly: number }> = {
  'cash-first': { daily: 2, weekly: 4, monthly: 8 },
  steady: { daily: 4, weekly: 8, monthly: 16 },
  balanced: { daily: 6, weekly: 12, monthly: 24 },
  bold: { daily: 8, weekly: 16, monthly: 32 },
  explorer: { daily: 10, weekly: 20, monthly: 40 },
};

/**
 * The level our loss-limit suggestion is for: the riskiest of the strategies you run (owner, 2026-12-05), or Steady
 * when you run none. `levels`: each running strategy's level (null while it can't be told).
 */
export function suggestionLevel(levels: readonly (RiskLevelId | null)[]): RiskLevelId {
  return levels.reduce<RiskLevelId>((top, l) => (l !== null && levelRank(l) > levelRank(top) ? l : top), 'steady');
}

/** Quick picks around a suggestion: half of it, it, and double. */
export const lossLimitPicks = (suggested: number): number[] => [suggested / 2, suggested, suggested * 2];

/** A loss limit field's text: empty is off (null), a number in range is that limit, anything else undefined. */
export function readLossLimit(input: string): LossLimit | undefined {
  if (input.trim() === '') return null;
  return parseNumber(input, ACCOUNT_LOSS_RANGE) ?? undefined;
}

/** Slippage steps offered on the limits screen (the API takes 0.1 to 10). */
export const SLIPPAGE_OPTIONS = [0.5, 1, 2, 3, 5] as const;

/** The API's bounds for a trade or day limit, in dollars. */
export const LIMIT_MIN_USD = 1;
export const LIMIT_MAX_USD = MAX_AMOUNT_USD;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "28 Feb 2027". */
export function formatDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "$2,500" (whole dollars), else "$2,500.50". */
export function formatCap(usd: number): string {
  return formatUsd(usd, Number.isInteger(usd) ? 0 : 2);
}

/** A trade or day limit, or a permission cap: "$2,500", or `none` ("No limit") when there is none. */
export function formatLimit(usd: number | null, none = 'No limit'): string {
  return usd === null ? none : formatCap(usd);
}

/** A limit or cap from its form: null when it is off (no limit), the amount when set, undefined while the amount
 * isn't valid yet. */
export function optionalAmount(on: boolean, input: string): number | null | undefined {
  if (!on) return null;
  return checkAmount(input, { min: LIMIT_MIN_USD, max: LIMIT_MAX_USD }).usd ?? undefined;
}

/** The smaller of two caps, where null (no cap) is above any amount. */
export function smallerCap(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.min(a, b);
}

/** ["$2,500 a trade", "$10,000 a day"]: only the amounts that are set. */
function amountsSet(trade: number | null, day: number | null): string[] {
  return [trade !== null ? `${formatCap(trade)} a trade` : '', day !== null ? `${formatCap(day)} a day` : ''].filter(Boolean);
}

/** "up to $50 a trade and $120 a day", "up to $120 a day", or "with no cap on the amount". */
export function capsText(trade: number | null, day: number | null): string {
  const set = amountsSet(trade, day);
  return set.length ? `up to ${set.join(' and ')}` : 'with no cap on the amount';
}

/** Whether trading is on, said plainly, and what a pause means. */
export function pauseText(pause: PauseState, now = new Date()): { title: string; detail: string } {
  if (!pause.paused) {
    return { title: 'Trading is on', detail: 'Strategies, rules and recurring buys can trade on their own.' };
  }
  const since = pause.since ? ` since ${formatWhen(pause.since, now)}` : '';
  const after = 'No automatic trades run until you resume. Nothing was sold: you keep what you hold, and it still moves with prices.';
  if (pause.reason === 'daily_loss_limit') return { title: `Paused by your daily loss limit${since}`, detail: after };
  if (pause.reason === 'weekly_loss_limit') return { title: `Paused by your weekly loss limit${since}`, detail: after };
  if (pause.reason === 'monthly_loss_limit') return { title: `Paused by your monthly loss limit${since}`, detail: after };
  if (pause.reason === 'wallet_short') return { title: `Paused: less money there than in Osprey's books${since}`, detail: after };
  if (pause.reason === 'order_lost') return { title: `Paused: an order in Coinbase can't be found${since}`, detail: `Look in Coinbase first, then resume. ${after}` };
  return { title: `Paused by you${since}`, detail: after };
}

/** One side's pause, with its name ("Crypto"). */
export type SidePause = { name: 'Crypto' | 'Coinbase' | 'Stocks'; pause: PauseState | undefined };

/** Whether trading is on for every side you have, in one title and line: "Trading is on", "Everything is paused", or
 * "Crypto is paused, stocks are on". Each paused side says why. While one side is unknown, only the other is named, and
 * it never says everything is paused. */
export function tradingText(sides: readonly SidePause[], now = new Date()): { title: string; detail: string; paused: 'none' | 'some' | 'all' } {
  const known = sides.flatMap((s) => (s.pause ? [{ name: s.name, pause: s.pause }] : []));
  if (known.length === 1 && sides.length > 1) {
    const one = pauseText(known[0].pause, now);
    return { ...one, title: `${known[0].name}: ${lowerFirst(one.title)}`, paused: known[0].pause.paused ? 'some' : 'none' };
  }
  const off = known.filter((s) => s.pause.paused);
  if (off.length === 0) return { ...pauseText({ paused: false, since: null, reason: null }, now), paused: 'none' };
  if (known.length === 1) return { ...pauseText(off[0].pause, now), paused: 'all' };
  const why = off.map((s) => `${s.name}: ${lowerFirst(pauseText(s.pause, now).title)}.`).join(' ');
  if (off.length === known.length) return { title: 'Everything is paused', detail: `${why} Nothing was sold.`, paused: 'all' };
  const title =
    sides.length > 2
      ? `${off.map((s) => s.name).join(' and ')} paused, the rest is on`
      : off[0].name === 'Crypto' ? 'Crypto is paused, stocks are on' : 'Stocks are paused, crypto is on';
  return { title, detail: `${why} Nothing was sold.`, paused: 'some' };
}
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** A setting's line where each side has its own: once when they say the same, else a line for each ("Crypto: ..."). */
export function bySide(sides: readonly { name: string; text: string }[]): string {
  return sides.every((s) => s.text === sides[0].text) ? (sides[0]?.text ?? '') : sides.map((s) => `${s.name}: ${s.text}`).join('\n');
}

/** "$2,500 a trade · $10,000 a day · 2% slippage, naming only the limits that are set ("No trade limits · 2% slippage"). */
export function limitsSummary(limits: Limits): string {
  const set = amountsSet(limits.maxPerTradeUsd, limits.maxPerDayUsd);
  return `${set.length ? set.join(' · ') : 'No trade limits'} · ${formatPct(limits.slippagePct, 1)} slippage`;
}

/** The account's three loss limits. */
export type LossLimits = Pick<Limits, 'dailyLossLimitPct' | 'weeklyLossLimitPct' | 'monthlyLossLimitPct'>;

/** "4% a day · 8% a week", naming only the ones that are on, or "Off". */
export function lossLimitsSummary(limits: LossLimits): string {
  const on = [
    [limits.dailyLossLimitPct, 'day'],
    [limits.weeklyLossLimitPct, 'week'],
    [limits.monthlyLossLimitPct, 'month'],
  ].filter(([v]) => v !== null);
  return on.length ? on.map(([v, per]) => `${v}% a ${per}`).join(' · ') : 'Off';
}

/** Only what the form changed, or null when nothing did (or a limit isn't a valid amount yet: undefined). A limit of
 * null is no limit. */
export function limitsPatch(
  current: Limits,
  form: { maxPerTradeUsd: number | null | undefined; maxPerDayUsd: number | null | undefined; slippagePct: number },
): Partial<Limits> | null {
  if (form.maxPerTradeUsd === undefined || form.maxPerDayUsd === undefined) return null;
  const patch: Partial<Limits> = {};
  if (form.maxPerTradeUsd !== current.maxPerTradeUsd) patch.maxPerTradeUsd = form.maxPerTradeUsd;
  if (form.maxPerDayUsd !== current.maxPerDayUsd) patch.maxPerDayUsd = form.maxPerDayUsd;
  if (form.slippagePct !== current.slippagePct) patch.slippagePct = form.slippagePct;
  return Object.keys(patch).length ? patch : null;
}

export type LossForm = { daily: LossLimit | undefined; weekly: LossLimit | undefined; monthly: LossLimit | undefined };

/** The loss limits the form changed, or null when none did (or one can't be read yet: undefined). */
export function lossLimitsPatch(current: LossLimits, form: LossForm): Partial<Limits> | null {
  if (form.daily === undefined || form.weekly === undefined || form.monthly === undefined) return null;
  const patch: Partial<Limits> = {};
  if (form.daily !== current.dailyLossLimitPct) patch.dailyLossLimitPct = form.daily;
  if (form.weekly !== current.weeklyLossLimitPct) patch.weeklyLossLimitPct = form.weekly;
  if (form.monthly !== current.monthlyLossLimitPct) patch.monthlyLossLimitPct = form.monthly;
  return Object.keys(patch).length ? patch : null;
}

/** Why the form can't be saved, or null: one can't be read, or a longer period's limit is below a shorter one's (it
 * would always trip first). */
export function lossLimitsProblem(form: LossForm): string | null {
  const { daily, weekly, monthly } = form;
  if (daily === undefined || weekly === undefined || monthly === undefined) {
    return `Type ${ACCOUNT_LOSS_RANGE.min}% to ${ACCOUNT_LOSS_RANGE.max}%, or leave it empty for off.`;
  }
  const below = (a: LossLimit, b: LossLimit) => a !== null && b !== null && a < b;
  if (below(weekly, daily)) return 'Weekly can’t be lower than daily.';
  if (below(monthly, weekly)) return 'Monthly can’t be lower than weekly.';
  if (below(monthly, daily)) return 'Monthly can’t be lower than daily.';
  return null;
}

/** A value the API sent, as one of the choices (a stored value outside them shows as its own choice). */
export function withCurrent<T extends number | null>(options: readonly T[], current: T): T[] {
  return options.includes(current) ? [...options] : [...options, current].sort((a, b) => (a ?? -1) - (b ?? -1));
}

const DAY_MS = 86_400_000;
/** Days the permission has left, rounded up (0 once it's past). */
export function daysLeft(expiresAt: string, now = new Date()): number {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / DAY_MS));
}

/** The permission's state in a word, and a line about its dates. */
export function permissionStatus(p: Permission, now = new Date()): { label: string; on: boolean; detail: string } {
  if (p.status === 'active' && p.expiresAt) {
    const left = daysLeft(p.expiresAt, now);
    return { label: 'On', on: true, detail: `On until ${formatDay(p.expiresAt)} (${left} day${left === 1 ? '' : 's'} left)` };
  }
  if (p.status === 'expired') return { label: 'Ended', on: false, detail: p.expiresAt ? `Ended on ${formatDay(p.expiresAt)}` : 'Ended' };
  if (p.status === 'revoked') return { label: 'Off', on: false, detail: 'Off (turned off)' };
  return { label: 'Off', on: false, detail: 'Off (not granted yet)' };
}

/** The 7-day reminder: when it comes, or that it's due now. Null unless the permission is on. */
export function reminderText(p: Permission, now = new Date()): string | null {
  if (p.status !== 'active' || !p.expiresAt) return null;
  const left = daysLeft(p.expiresAt, now);
  if (left <= 7) return `It ends in ${left} day${left === 1 ? '' : 's'}. Grant it again to keep Auto-trade running for another 90 days.`;
  const remind = new Date(new Date(p.expiresAt).getTime() - 7 * DAY_MS).toISOString();
  return `Your inbox reminds you on ${formatDay(remind)}, 7 days before it ends.`;
}

/** How many coins listCoins() names before "and N more". */
export const LIST_COINS = 8;

/** "BTC, ETH and USDC"; a long list names the first few: "BTC, ETH, ... and 412 more". */
export function listCoins(coins: readonly string[]): string {
  if (coins.length <= 1) return coins.join('');
  if (coins.length > LIST_COINS) return `${coins.slice(0, LIST_COINS - 2).join(', ')} and ${coins.length - (LIST_COINS - 2)} more`;
  return `${coins.slice(0, -1).join(', ')} and ${coins[coins.length - 1]}`;
}

/** How many trades a tax-export CSV holds: its records, less the note line and the header. */
export function countCsvRows(csv: string): number {
  let records = 0;
  let inQuotes = false;
  let lineHasText = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') inQuotes = !inQuotes;
    if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (lineHasText) records++;
      lineHasText = false;
      continue;
    }
    lineHasText = true;
  }
  if (lineHasText) records++;
  const notes = csv.startsWith('#') ? 1 : 0;
  return Math.max(0, records - notes - 1);
}

/** Why the permission's caps can't be granted yet: an amount not valid yet (undefined), the trade cap over the day
 * cap, or over your own limits. A cap of null is no cap (your own limits, if any, still apply). */
export function permissionCapsProblem(
  trade: number | null | undefined,
  day: number | null | undefined,
  limits: Pick<Limits, 'maxPerTradeUsd' | 'maxPerDayUsd'>,
): string | null {
  if (trade === undefined || day === undefined) return 'Enter an amount, or pick No cap.';
  const { maxPerTradeUsd: ownTrade, maxPerDayUsd: ownDay } = limits;
  const [effTrade, effDay] = [smallerCap(trade, ownTrade), smallerCap(day, ownDay)];
  if (effTrade !== null && effDay !== null && effTrade > effDay) return "The most per trade can't be more than the most per day.";
  if (trade !== null && ownTrade !== null && trade > ownTrade) return `The most per trade can't be more than your own limit of ${formatCap(ownTrade)}. Change your limits first.`;
  if (day !== null && ownDay !== null && day > ownDay) return `The most per day can't be more than your own limit of ${formatCap(ownDay)}. Change your limits first.`;
  return null;
}
