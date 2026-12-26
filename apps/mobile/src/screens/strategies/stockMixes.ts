import type {
  Permission,
  StockAccount,
  StockKind,
  StockLeg,
  StockLevels,
  StockMix,
  StockMixHistory,
  StockMixSettings,
  StockPart,
  StockProfile,
  StockRebalance,
  StockSubscription,
  StockTest,
  StockTestResult,
} from '@osprey/shared';

import { formatPct, formatSignedPct, formatUsd } from '../../lib/format';
import { color } from '../../theme';
import { lockedReason } from '../trade/access';
import { nyTime, orderStatus } from '../trade/stocks';
import { listText, type Mark, type MixPreview, type NumberRange } from './logic';

// Stock mixes in words (docs/stocks-plan.md section 5): Osprey's five mixes and Your own stock mix, their split into
// stocks, bonds and T-bills, a run's status, a rebalance and its trades, the start form's problems, and Test it
// first's result. The API decides and checks again (stockmix.py); this only says it. Pure.

/** The smallest amount a stock mix starts with (the API's MIN_ALLOCATION_CENTS). */
export const MIN_MIX_USD = 100;
/** The most holdings a mix may have (stock_mix.MAX_HOLDINGS). */
export const MAX_HOLDINGS = 30;
/** Your own stock mix's slug on the API. */
export const OWN_STOCKS = 'own-stocks';
/** What your own stock mix is called until you name it (stockmix.OWN_NAME). */
export const OWN_STOCKS_NAME = 'Your own stock mix';
/** A stock mix's loss limit: a whole percent from 5 to 95 (stock_mix.LOSS_LIMIT_RANGE). */
export const STOCK_LOSS_RANGE: NumberRange = { min: 5, max: 95 };
export const STOCK_LOSS_PROBLEM = `Loss limit: type a whole number from ${STOCK_LOSS_RANGE.min}% to ${STOCK_LOSS_RANGE.max}%.`;
/** Quick picks for the loss limit: the five levels' budgets for falls. */
export const STOCK_LOSS_PICKS: readonly number[] = [10, 20, 30, 40, 50];
/** Your own stock mix's loss limit unless you pick another (stock_mix.OWN_LOSS_LIMIT_PCT). */
export const OWN_LOSS_LIMIT = 20;
/** Gain protection: how much of the stocks part may move to T-bills (stock_mix.PROTECT_CHOICES). */
export const PROTECT_PICKS: readonly number[] = [0, 25, 50, 75, 100];
export const GUARD_RANGE: NumberRange = { min: 5, max: 50 };
export const BAND_RANGE: NumberRange = { min: 5, max: 50 };

/** A mix's three parts, in the order they're drawn. */
export const PARTS: readonly StockPart[] = ['stocks', 'bonds', 'tbills'];
export const PART_NAMES: Record<StockPart, string> = { stocks: 'stocks', bonds: 'bonds', tbills: 'T-bills' };
/** Stocks sage, bonds mustard, T-bills graphite: never crypto's orange. */
export const PART_TINTS: Record<StockPart, string> = { stocks: color.sage, bonds: color.mustard, tbills: color.graphite };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mar 2020" from a session date ("2020-03-23"), read as written (no time zone shift). */
export function monthOf(day: string): string {
  const [y, m] = day.split('-');
  return `${MONTHS[Number(m) - 1] ?? ''} ${y}`;
}

type PartHolding = { pct: number; part: StockPart };

/** Each part's whole percent of the mix (cash is what's left). */
export function splitOf(holdings: readonly PartHolding[]): Record<StockPart, number> {
  const out: Record<StockPart, number> = { stocks: 0, bonds: 0, tbills: 0 };
  for (const h of holdings) out[h.part] += h.pct;
  return out;
}

/** "50% stocks · 40% bonds · 10% T-bills"; a part at 0 is left out, cash left over is named. */
export function splitText(holdings: readonly PartHolding[]): string {
  const split = splitOf(holdings);
  const cash = 100 - PARTS.reduce((sum, p) => sum + split[p], 0);
  return [...PARTS.filter((p) => split[p] > 0).map((p) => `${formatPct(split[p])} ${PART_NAMES[p]}`), cash > 0 ? `${formatPct(cash)} cash` : null]
    .filter(Boolean)
    .join(' · ');
}

/** A MixBar picture of a mix as its three parts, with their tints (MixBar's `tints`). */
export function splitPreview(holdings: readonly PartHolding[], caption = ''): MixPreview & { tints: string[] } {
  const split = splitOf(holdings);
  const parts = PARTS.filter((p) => split[p] > 0);
  return {
    caption,
    parts: parts.map((p) => ({ key: p, label: PART_NAMES[p], share: split[p] / 100 })),
    tints: parts.map((p) => PART_TINTS[p]),
  };
}

/** Tints for holdings drawn one by one: the stock tints first, then quieter ones; never crypto's orange. */
export const HOLDING_TINTS: readonly string[] = [color.sage, color.mustard, color.graphite, color.ink2, color.chartDim, '#B6B3AA', '#747169'];

/**
 * A MixBar picture of holdings one by one (Your own stock mix, or a run now or at its target), with their tints. Each
 * symbol keeps its tint by its place in `holdings`, so two bars of the same holdings match.
 */
export function holdingsPreview(holdings: readonly { symbol: string; pct: number | null }[], caption = ''): MixPreview & { tints: string[] } {
  const shown = holdings.map((h, i) => ({ ...h, tint: HOLDING_TINTS[i % HOLDING_TINTS.length] })).filter((h) => (h.pct ?? 0) > 0);
  return {
    caption,
    parts: shown.map((h) => ({ key: h.symbol, label: h.symbol, share: (h.pct ?? 0) / 100 })),
    tints: shown.map((h) => h.tint),
  };
}

/** The Osprey mix of a level ("stocks-steady"), from the catalog. */
export function mixForLevel(mixes: readonly StockMix[] | undefined, level: string | null): StockMix | undefined {
  return level ? mixes?.find((m) => m.level === level) : undefined;
}

/** What gain protection does in a mix, in one or two sentences. */
export function protectionText(name: string, settings: Pick<StockMixSettings, 'protectPct' | 'dropGuardPct'>): string {
  const p = settings.protectPct;
  if (p <= 0) return `None: ${name} keeps its stocks part in stocks.`;
  const moves = `${p >= 100 ? 'All' : formatPct(p)} of the stocks part moves to T-bills`;
  const guard =
    settings.dropGuardPct > 0
      ? ` It also moves when the mix falls ${formatPct(settings.dropGuardPct)} from its high, until the S&P 500 has stayed above its 200-day average for 20 sessions.`
      : '';
  return `When the S&P 500 closes below its 200-day average, ${moves.charAt(0).toLowerCase()}${moves.slice(1)}. It moves back when the S&P 500 closes above it.${guard}`;
}

/** Osprey's mixes since version 2: no gain protection, the calmer level is the protection. */
export const OSPREY_PROTECTION =
  'Off. Osprey tested rules that move stocks to T-bills in a fall, and none passed: they cost more in good years than they saved in bad ones. This mix keeps its shares. To fall less, pick a calmer mix.';

/** Your own mix's gain protection and drop guard: the customer may still choose them. */
export const OWN_PROTECTION_NOTE =
  'Osprey tested this on past prices and it did not pass: it cost about 2 points a year and often sold, then bought back higher. Osprey’s own mixes leave it off.';

/** Osprey's mixes' shares until the lab's sizing lands (StockMix.placeholder). */
export const PLACEHOLDER_NOTE = 'Placeholder shares: Osprey is still setting each mix’s shares and its worst past drops.';

/** A running Osprey mix started on an older version keeps its own settings (decision 12: you approve a new version).
 * Null for your own mix, a stopped one, or one on the current version (or when the mixes aren't read yet). */
export function oldVersionNote(
  run: Pick<StockSubscription, 'own' | 'status' | 'settings' | 'name' | 'version'>,
  mix: Pick<StockMix, 'version'> | undefined,
): string | null {
  if (run.own || run.status === 'stopped' || !mix || run.version >= mix.version) return null;
  const protection =
    run.settings.protectPct > 0 ? ' It also keeps gain protection on, which Osprey has turned off: it did not pass Osprey’s tests.' : '';
  return `Osprey has a newer version of ${run.name}, with new shares from its tests. Yours keeps the shares it started with.${protection} To use the new version, stop this mix and start it again.`;
}

/** The note under an Osprey mix's past figures. */
export const PAST_NOTE = 'Past results from stand-in funds, not these exact funds. They promise nothing about the future.';

/** "−14.3%": a fall, with a real minus sign. */
export function fallText(pct: number): string {
  return `\u2212${formatPct(pct, 1)}`;
}

/** A card's one line: the drop the mix fell most in, next to the S&P 500's over the same drop. */
export function worstDropLine(history: StockMixHistory | null): string | null {
  if (!history || history.falls.length === 0) return null;
  const worst = history.falls.reduce((a, b) => (b.pct > a.pct ? b : a));
  return `${worst.name}: ${fallText(worst.pct)} vs. ${fallText(worst.sp500Pct)} for the S&P 500`;
}

/** When a mix trades back to its shares, in one sentence. */
export function rebalanceText(settings: Pick<StockMixSettings, 'bandPct' | 'bandPoints'>, mark: Mark = (_, words) => words): string {
  return settings.bandPoints > 0
    ? `It checks its mix once a month and trades back only when a holding is more than ${settings.bandPoints} points off its share.`
    : `It trades back to its mix once a month, or when a holding drifts more than ${mark('bandPct', `${settings.bandPct}%`)} from its share.`;
}

/** What a stock mix does, for its "What it does" card: the shares it keeps and when it trades back. Osprey's mixes are
 * told by part (stocks, bonds, T-bills), your own by holding. */
export function stockMixDoes(holdings: readonly { symbol: string; pct: number; part?: StockPart }[], settings: StockMixSettings, mark: Mark = (_, words) => words): string {
  const held = holdings.filter((h) => h.pct > 0);
  const cash = 100 - held.reduce((sum, h) => sum + h.pct, 0);
  const byPart = held.length > 0 && held.every((h) => h.part !== undefined);
  const words = byPart ? splitText(held as PartHolding[]).split(' · ') : held.map((h) => mark(h.symbol, `${formatPct(h.pct, 1)} ${h.symbol}`));
  if (!byPart && cash > 0.05) words.push(`${formatPct(cash, 1)} cash`);
  const keeps = !held.length ? 'All cash until you add a fund or stock.' : words.length > 5 ? `Keeps ${held.length} holdings at the shares you set.` : `Keeps ${listText(words)}.`;
  const guard = settings.protectPct > 0 ? ` ${mark('protectPct', 'Gain protection')} moves stocks to T-bills when the S&P 500 falls below its 200-day average.` : '';
  return `${keeps} ${rebalanceText(settings, mark)}${guard}`;
}

/** "Pauses the mix if it falls 20% from its high. Nothing is sold." */
export function lossLimitText(pct: number): string {
  return `Pauses the mix if it falls ${formatPct(pct)} from its high. Nothing is sold.`;
}

/**
 * Why Your own stock mix's settings can't be used, or null: the API's checks (stock_mix.validate_stock_settings) in
 * its order and words. `canTrade`: whether a symbol can be traded here (from the search), when known.
 */
export function mixProblem(settings: StockMixSettings, canTrade?: (symbol: string) => boolean): string | null {
  const { holdings } = settings;
  if (!holdings.length) return 'Pick at least one holding.';
  if (holdings.length > MAX_HOLDINGS) return `A mix can hold at most ${MAX_HOLDINGS} holdings.`;
  const seen = new Set<string>();
  for (const h of holdings) {
    if (!Number.isInteger(h.pct) || h.pct < 1 || h.pct > 100) return 'Each holding is a whole percent from 1 to 100.';
    const symbol = h.symbol.trim().toUpperCase();
    if (!symbol) return 'Pick a fund or stock for each holding.';
    if (canTrade && !canTrade(symbol)) return `${symbol} can't be traded here.`;
    if (seen.has(symbol)) return `${symbol} is in the mix twice.`;
    seen.add(symbol);
  }
  const total = holdings.reduce((sum, h) => sum + h.pct, 0);
  if (total > 100) return `Your holdings add up to ${total}%. Make them 100% or less; the rest stays in cash.`;
  if (!PROTECT_PICKS.includes(settings.protectPct)) return 'Gain protection moves none, a quarter, half, most or all of the stocks part.';
  const g = settings.dropGuardPct;
  if (!Number.isInteger(g) || (g !== 0 && (g < GUARD_RANGE.min || g > GUARD_RANGE.max))) {
    return `The drop guard is off or a whole percent from ${GUARD_RANGE.min} to ${GUARD_RANGE.max}.`;
  }
  const b = settings.bandPct;
  if (!Number.isInteger(b) || b < BAND_RANGE.min || b > BAND_RANGE.max) return `The drift band is a whole percent from ${BAND_RANGE.min} to ${BAND_RANGE.max}.`;
  if (g > 0 && settings.protectPct === 0) return 'Pick how much gain protection moves first.';
  return null;
}

/** Whether two mixes' settings are the same (a test of one unlocks the start of the other). Symbols in any case. */
export function sameSettings(a: StockMixSettings, b: StockMixSettings): boolean {
  const key = (s: StockMixSettings) =>
    JSON.stringify([s.holdings.map((h) => [h.symbol.trim().toUpperCase(), h.pct]), s.protectPct, s.dropGuardPct, s.bandPct, s.bandPoints]);
  return key(a) === key(b);
}

/** "the last 7 years" for a test's span. */
function spanText(years: number): string {
  if (years >= 2) return `${Math.floor(years)} years`;
  if (years >= 1) return `${years.toFixed(1)} years`;
  return `${Math.max(1, Math.round(years * 12))} months`;
}

/** One measure of a test, your mix against the S&P 500; a note goes under a value (the month of a worst drop). */
export type TestRow = { label: string; mix: string; sp500: string; mixNote?: string; sp500Note?: string };
export type TestText = { caption: string; rows: TestRow[]; short: string | null };
/** What was tested: a stock mix, a stock rule that buys with its money, or one that sells only the shares it watches
 * (its test starts with that money in those shares). */
export type TestSubject = 'mix' | 'rule' | 'sells';
/** Test it first's words before a test. A sell-only rule has no money of its own: it is tested on 10,000 USD of the
 * shares it watches (engine-stocks' START_USD, the result's startUsd). */
export function beforeTestText(subject: TestSubject): string {
  if (subject === 'mix') {
    return 'Runs your mix on real past prices from about 10 years back, trading costs included, against the S&P 500. It takes about a minute. Your mix starts only after a test of exactly these settings.';
  }
  const money = subject === 'sells' ? 'on $10,000 of the shares it watches bought at the start, with trading costs, against the S&P 500 with the same $10,000' : 'with trading costs, against the S&P 500 with the same money';
  return `Runs this rule on real past prices from about 10 years back, checked once a day like the real rule, ${money}. It takes about a minute. The rule starts only after a test of exactly these settings.`;
}

/** The tested line's name beside the S&P 500's, in the table and the chart. */
export const subjectName = (s: TestSubject): string => (s === 'mix' ? 'Your mix' : 'This rule');

/** Test it first's result in words: the caption that says what it is, three measures (mix vs S&P 500), and why it's
 * shorter. */
export function testText(r: StockTestResult, subject: TestSubject = 'mix'): TestText {
  const money = subject === 'sells' ? `${formatUsd(r.startUsd, 0)} of the shares it watches, bought at the start,` : `${formatUsd(r.startUsd, 0)},`;
  const caption =
    `Hypothetical: how this ${subject === 'mix' ? 'mix' : 'rule'} would have done from ${monthOf(r.from)} to ${monthOf(r.to)} with ${money} ` +
    'on real past prices, trading costs included. Past results don’t promise future ones.';
  const drop = (pct: number) => formatSignedPct(-pct, 1);
  const rows: TestRow[] = [
    { label: 'Ends at', mix: formatUsd(r.mix.endUsd, 0), sp500: formatUsd(r.sp500.endUsd, 0) },
    { label: 'Each year', mix: formatSignedPct(r.mix.yearlyPct, 1), sp500: formatSignedPct(r.sp500.yearlyPct, 1) },
    { label: 'Worst drop', mix: drop(r.mix.worstDropPct), sp500: drop(r.sp500.worstDropPct), mixNote: monthOf(r.mix.worstDropTo), sp500Note: monthOf(r.sp500.worstDropTo) },
  ];
  const [first, ...rest] = r.shortHistory;
  // When every holding's prices start the same month, it's where the prices themselves start: say it once.
  const sameStart = rest.length > 0 && rest.every((s) => monthOf(s.since) === monthOf(first.since));
  const short = !first
    ? null
    : sameStart
      ? `Prices here start in ${monthOf(first.since)}, so the test covers the last ${spanText(r.years)}.`
      : `${listText([`${first.symbol} has prices only from ${monthOf(first.since)}`, ...rest.map((s) => `${s.symbol} from ${monthOf(s.since)}`)])}, so the test covers the last ${spanText(r.years)}.`;
  return { caption, rows, short };
}

/**
 * Test it first's two lines for a chart: the weekly values of the mix and the S&P 500, each scaled from 0 (the lowest
 * of both) to 1 (the highest of both), so the two share one axis. Points with a missing value are left out.
 */
export function normalisePoints(points: readonly { at: string; mix: number; sp500: number }[]): {
  at: string[];
  mix: number[];
  sp500: number[];
  min: number;
  max: number;
} {
  const ok = points.filter((p) => Number.isFinite(p.mix) && Number.isFinite(p.sp500));
  if (!ok.length) return { at: [], mix: [], sp500: [], min: 0, max: 0 };
  const all = ok.flatMap((p) => [p.mix, p.sp500]);
  const min = Math.min(...all);
  const max = Math.max(...all);
  const scale = (v: number) => (max > min ? (v - min) / (max - min) : 0.5);
  return { at: ok.map((p) => p.at), mix: ok.map((p) => scale(p.mix)), sp500: ok.map((p) => scale(p.sp500)), min, max };
}

/**
 * A run's status in a few words. `allPaused`: everything is paused (Account); `placing`: a rebalance of it is trading.
 */
export function runStatusText(
  run: Pick<StockSubscription, 'status' | 'pausedReason' | 'lossLimitPct' | 'waitingRebalanceId' | 'nextCheckAt'>,
  o: { now?: Date; allPaused?: boolean; placing?: boolean } = {},
): string {
  const now = o.now ?? new Date();
  if (run.status === 'stopped') return run.pausedReason === 'real_money_off' ? 'Stopped: real money was turned off' : 'Stopped';
  if (run.status === 'paused') {
    if (run.pausedReason === 'loss_limit') return `Paused: fell ${formatPct(run.lossLimitPct)} from its high`;
    if (run.pausedReason === 'disconnected') return 'Paused: your Alpaca account was disconnected';
    return 'Paused';
  }
  if (o.allPaused) return 'On hold: everything is paused';
  if (o.placing) return 'Trading now';
  if (run.waitingRebalanceId) return 'Wants to rebalance: approve on Home';
  if (!run.nextCheckAt) return 'Waits for the market';
  if (Date.parse(run.nextCheckAt) <= now.getTime() + 60_000) return 'Checks its mix now';
  return `Next rebalance check ${nyTime(run.nextCheckAt)}`;
}

/** "Steady mix wants to rebalance"; a stock rule's: "Buy the SPY dip wants to trade". */
export function rebalanceTitle(rb: Pick<StockRebalance, 'mixName' | 'kind'>): string {
  return `${rb.mixName} wants to ${rb.kind === 'rule' ? 'trade' : 'rebalance'}`;
}

/** "Sell about $120.00 of BND": sells go by shares, so the dollars are an estimate; buys follow the cash they get. */
export function legText(leg: Pick<StockLeg, 'side' | 'usd' | 'symbol'>): string {
  return `${leg.side === 'buy' ? 'Buy' : 'Sell'} about ${formatUsd(leg.usd)} of ${leg.symbol}`;
}

/** Where one trade of a rebalance stands, once it has been approved. */
export function legStatusText(leg: Pick<StockLeg, 'status'>): string {
  if (leg.status === null) return 'Not sent yet';
  if (leg.status === 'refused') return 'Not traded';
  if (leg.status === 'skipped') return 'Skipped: too small';
  return orderStatus({ status: leg.status, waitedForOpen: false });
}

const nyDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const nyClock = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(d);

/** True when a trade both sells and buys, so its sells go first and its buys wait for them. Unknown legs count as both. */
export function sellsThenBuys(legs?: readonly Pick<StockLeg, 'side'>[]): boolean {
  return !legs || (legs.some(l => l.side === 'sell') && legs.some(l => l.side === 'buy'));
}

/** "Approve by 3:45 PM ET today. Sells go first; buys follow when they fill." The second sentence only when the trade
 * both sells and buys. */
export function approveByText(expiresAt: string, now = new Date(), legs?: readonly Pick<StockLeg, 'side'>[]): string {
  const end = new Date(expiresAt);
  const when = nyDay(end) === nyDay(now) ? `${nyClock(end)} ET today` : nyTime(expiresAt);
  return sellsThenBuys(legs) ? `Approve by ${when}. Sells go first; buys follow when they fill.` : `Approve by ${when}.`;
}

/** What a rebalance card says once Approve came back: approved (trading, or traded with some trades left out), nothing
 * to trade any more, or not traded at all. `haptic`: the success buzz, only when something trades. */
export function approvedView(r: Pick<StockRebalance, 'status' | 'statusReason' | 'legs'> & { kind?: StockRebalance['kind'] }): {
  glyph: 'check' | 'dash';
  title: string;
  body: string;
  haptic: boolean;
} {
  if (!r.legs.length) {
    return { glyph: 'dash', title: 'Nothing to trade', body: r.statusReason ?? (r.kind === 'rule' ? 'Nothing to trade any more.' : 'The mix is back on its mix.'), haptic: false };
  }
  if (r.status === 'failed') return { glyph: 'dash', title: 'Not traded', body: r.statusReason ?? 'Nothing was traded.', haptic: false };
  const body = sellsThenBuys(r.legs)
    ? 'Its sells go first; its buys follow when they fill. Each trade shows in Activity.'
    : 'Each trade shows in Activity.';
  return { glyph: 'check', title: 'Approved', body: r.statusReason ? `${body} ${r.statusReason}` : body, haptic: true };
}

/** What a closed rebalance card says, after Skip or when it expired. A stock rule decides again at its next look. */
export function askAgainText(rb: Pick<StockRebalance, 'mixName' | 'kind'>): string {
  if (rb.kind === 'rule') return `${rb.mixName} looks again after the next close.`;
  return `${rb.mixName} asks again in a later session if it’s still off its mix.`;
}
export function expiredText(rb: Pick<StockRebalance, 'expiresAt' | 'mixName' | 'kind'>): string {
  return `It expired at ${nyClock(new Date(rb.expiresAt))} ET. ${askAgainText(rb)}`;
}

/** The stock cash a new mix or rule or a hand buy may use, and how much is kept for mixes, rules and waiting buys. */
export function freeCashText(account: Pick<StockAccount, 'cash' | 'freeCash' | 'owner'>): string {
  const kept = Math.round((account.cash - account.freeCash) * 100) / 100;
  const base = `You have ${formatUsd(account.freeCash)} of stock cash free.`;
  if (kept < 0.01) return base;
  return `${base} ${formatUsd(kept)} is kept for your stock mixes and rules and buys waiting to fill.`;
}

/** Whether the auto-trading permission is on now (one permission for all automatic trading). */
export function permissionOn(p: Pick<Permission, 'status' | 'expiresAt'> | undefined, now = new Date()): boolean | undefined {
  if (!p) return undefined;
  return p.status === 'active' && (p.expiresAt === null || Date.parse(p.expiresAt) > now.getTime());
}

/** Auto-trade, on any access tier (Training wheels too): it needs the auto-trading permission. */
export function autoProblem(permission: boolean | undefined): string | null {
  if (permission === false) return 'Auto-trade needs the auto-trading permission. Turn it on in Account, or start with Approve each trade.';
  return null;
}

/**
 * Why Start is off, or null: the API's checks (stockmix.start) in words, as far as the app can know them. `usd`: the
 * amount typed (null when empty or not a number); `free`: the free stock cash (undefined while it loads or when it
 * couldn't be read: `freeError` then says why); `tested`: Your own stock mix has a finished test of these settings.
 */
export function startProblem(o: {
  usd: number | null;
  free: number | undefined;
  mode: 'approve' | 'auto';
  permission: boolean | undefined;
  lossLimit: number | null;
  own: boolean;
  tested: boolean;
  freeError?: string;
}): string | null {
  if (o.lossLimit === null) return STOCK_LOSS_PROBLEM;
  if (o.usd === null) return `Enter how much to put in: at least ${formatUsd(MIN_MIX_USD)}.`;
  if (o.usd < MIN_MIX_USD) return `A stock mix starts at ${formatUsd(MIN_MIX_USD, 0)}.`;
  if (o.free === undefined) return o.freeError ? `Can't check your stock cash: ${o.freeError}` : 'Checking your free stock cash…';
  if (o.usd > o.free) return `You have ${formatUsd(o.free)} of stock cash free.`;
  if (o.mode === 'auto') {
    const auto = autoProblem(o.permission);
    if (auto) return auto;
    if (o.permission === undefined) return 'Checking the auto-trading permission…';
  }
  if (o.own && !o.tested) return 'Test it first: run the test for these exact holdings before you start.';
  return null;
}

/** The toast after a start: when its first trades come. The trading window is open now when its next check is due. */
export function startedText({ name, nextCheckAt }: Pick<StockSubscription, 'name' | 'nextCheckAt'>, now = new Date()): string {
  const inWindow = nextCheckAt !== null && Date.parse(nextCheckAt) <= now.getTime() + 60_000;
  return `${name} started. Its first trades come ${inWindow ? 'in the next few minutes' : 'about 30 minutes after the market opens'}.`;
}

// Your own stock mix's builder (StockBuildScreen): a draft of the form as typed, and what it means.

/** Gain protection's five picks in words. */
export const PROTECT_NAMES: Record<number, string> = { 0: 'None', 25: 'A quarter', 50: 'Half', 75: 'Most', 100: 'All' };
/** The drop guard's quick picks, and the one we'd start with when it's on. */
export const GUARD_PICKS: readonly number[] = [10, 15, 20, 30];
export const OWN_GUARD = 15;
/** The drift band's quick picks, and the default (stock_mix.DEFAULT_BAND_PCT). */
export const BAND_PICKS: readonly number[] = [10, 25, 50];
export const OWN_BAND = 25;

/** One holding as the builder shows it: its share is the text typed. `kind` decides whether your access allows it. */
export type DraftHolding = { symbol: string; name: string; kind: StockKind; pctText: string };
/** The builder's form. guardText: empty is off. */
export type MixDraft = { holdings: DraftHolding[]; protectPct: number; guardText: string; bandText: string };

/** A whole number typed ("35", "35%"), or NaN for anything else (empty, decimals, letters). */
export function wholeOf(t: string): number {
  const s = t.trim().replace(/%$/, '').trim();
  return /^\d{1,4}$/.test(s) ? Number(s) : NaN;
}

/** A blank mix, or a copy of an Osprey mix (Make it mine): its holdings, gain protection, drop guard and band. Every
 * Osprey mix holds funds on Osprey's list only. */
export function draftOf(mix?: Pick<StockMix, 'holdings' | 'settings'>): MixDraft {
  if (!mix) return { holdings: [], protectPct: 0, guardText: '', bandText: String(OWN_BAND) };
  return {
    holdings: mix.holdings.map((h) => ({ symbol: h.symbol, name: h.name, kind: 'fund', pctText: String(h.pct) })),
    protectPct: mix.settings.protectPct,
    guardText: mix.settings.dropGuardPct > 0 ? String(mix.settings.dropGuardPct) : '',
    bandText: String(mix.settings.bandPct),
  };
}

/** The settings the draft says, as the API takes them. A share, guard or band that isn't a whole number is NaN, which
 * mixProblem names. */
export function settingsOf(d: MixDraft): StockMixSettings {
  return {
    holdings: d.holdings.map((h) => ({ symbol: h.symbol.trim().toUpperCase(), pct: wholeOf(h.pctText) })),
    protectPct: d.protectPct,
    dropGuardPct: d.guardText.trim() === '' ? 0 : wholeOf(d.guardText),
    bandPct: wholeOf(d.bandText),
    bandPoints: 0,
  };
}

const heldPct = (holdings: readonly { pct: number }[]) => holdings.reduce((sum, h) => sum + (Number.isFinite(h.pct) ? h.pct : 0), 0);

/** "Cash left: 5%", or by how much the holdings are over 100%. */
export function cashLeftText(holdings: readonly { pct: number }[]): string {
  const left = 100 - heldPct(holdings);
  return left >= 0 ? `Cash left: ${left}%` : `Over 100% by ${-left}%`;
}

/** A new holding's share: 10%, or the cash left when that's less (at least 1%). */
export function newHoldingPct(holdings: readonly { pct: number }[]): number {
  return Math.max(1, Math.min(10, 100 - heldPct(holdings)));
}

/** One step of a share's stepper: from what's typed (nothing counts as 0), kept from 1 to 100. */
export function stepPct(t: string, by: number): string {
  const n = wholeOf(t);
  return String(Math.min(100, Math.max(1, (Number.isFinite(n) ? n : 0) + by)));
}

/** Why a stock can't be added to the mix, or null: it's in already, or the mix is full. */
export function addProblem(holdings: readonly { symbol: string }[], symbol: string): string | null {
  if (holdings.some((h) => h.symbol.toUpperCase() === symbol.toUpperCase())) return 'In your mix';
  if (holdings.length >= MAX_HOLDINGS) return `A mix can hold at most ${MAX_HOLDINGS} holdings.`;
  return null;
}

/**
 * Where Test it first stands for the settings on screen: nothing asked yet, waiting or running, done, failed, or
 * stale (the last test was of other settings: "Out of date: test again").
 */
export type TestState = 'none' | 'testing' | 'done' | 'failed' | 'stale';
export function testState(test: Pick<StockTest, 'status' | 'settings'> | undefined, settings: StockMixSettings): TestState {
  if (!test) return 'none';
  if (!sameSettings(test.settings, settings)) return 'stale';
  if (test.status === 'done' || test.status === 'failed') return test.status;
  return 'testing';
}

/** A session date ("2020-03-23") as "23 Mar 2020", read as written. */
export function sessionDay(day: string): string {
  const [y, m, d] = day.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? ''} ${y}`;
}

/** One week of the test chart in words: "Your mix $8,210 · S&P 500 $7,105" (or "This rule …"). */
export function pointText(p: { mix: number; sp500: number }, name = 'Your mix'): string {
  return `${name} ${formatUsd(p.mix, 0)} · S&P 500 ${formatUsd(p.sp500, 0)}`;
}

/**
 * At most `max` of `n` points, evenly spread, always the first and the last: a long weekly line drawn in a narrow
 * chart stays a line, not a scribble.
 */
export function thinIndexes(n: number, max: number): number[] {
  if (n <= max || max < 2) return Array.from({ length: n }, (_, i) => i);
  const out = Array.from({ length: max }, (_, i) => Math.round((i * (n - 1)) / (max - 1)));
  return [...new Set(out)];
}

/** What the test chart shows, for a screen reader. `name`: the tested line's ("Your mix", "This rule"). */
export function chartLabel(r: Pick<StockTestResult, 'from' | 'to' | 'startUsd' | 'mix' | 'sp500'>, name = 'Your mix'): string {
  return (
    `Chart of a hypothetical test from ${monthOf(r.from)} to ${monthOf(r.to)}. ${name} went from ${formatUsd(r.startUsd, 0)} to ` +
    `${formatUsd(r.mix.endUsd, 0)}; the S&P 500 went from ${formatUsd(r.startUsd, 0)} to ${formatUsd(r.sp500.endUsd, 0)}.`
  );
}

/** Why a holding can't go in your mix with your stock access, in step 3's words ("AAPL: Single stocks and other funds
 * unlock at Balanced. …"), or null. Unknown while the profile or the guide loads. */
export function lockedProblem(
  holdings: readonly { symbol: string; kind: StockKind }[],
  profile: StockProfile | undefined,
  guide: StockLevels | undefined,
  now = new Date(),
): string | null {
  if (!profile || !guide) return null;
  for (const h of holdings) {
    const why = lockedReason(h.kind, profile, guide, now);
    if (why) return `${h.symbol}: ${why}`;
  }
  return null;
}

/** A note when a finished test covers under a year (the engine normally refuses those), or null. */
export function shortSpanText(years: number, subject: TestSubject = 'mix'): string | null {
  return years >= 1 ? null : `The test covers only ${spanText(years)} of prices, too little to say much about this ${subject === 'mix' ? 'mix' : 'rule'}.`;
}

/** "141 trades in the test, each paying a 0.05% trading cost (0.01% for SPY, QQQ and DIA)." The engine charges the
 * big index funds less (stocktest.py INDEX_FEE_BPS). */
export function testCostText(r: Pick<StockTestResult, 'trades' | 'costBps'>): string {
  const cost = `${(r.costBps / 100).toFixed(2)}%`;
  return `${r.trades} ${r.trades === 1 ? 'trade' : 'trades'} in the test, each paying a ${cost} trading cost (0.01% for SPY, QQQ and DIA).`;
}
