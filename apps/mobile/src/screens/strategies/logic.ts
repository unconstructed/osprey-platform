import type {
  ActivityEntry,
  AutoTopUp,
  ModelAccount,
  Permission,
  Pool,
  RiskLevel,
  RiskLevelId,
  Rule,
  RuleTemplate,
  Strategy,
  Subscription,
  TradeCoin,
} from '@osprey/shared';
import { TRADE_COINS } from '@osprey/shared';

import { formatOption, formatPct, formatQty, formatSignedPct, formatSignedUsd, formatUsd, priceText } from '../../lib/format';

// The Strategies tab's plain logic: levels, typed settings, the permission a subscription needs, rule texts.

/** The five risk levels, lowest first (the API's order). */
export const LEVEL_ORDER: readonly RiskLevelId[] = ['cash-first', 'steady', 'balanced', 'bold', 'explorer'];
export const LEVEL_NAMES: Record<RiskLevelId, string> = {
  'cash-first': 'Cash-first',
  steady: 'Steady',
  balanced: 'Balanced',
  bold: 'Bold',
  explorer: 'Explorer',
};

export const levelRank = (id: RiskLevelId): number => LEVEL_ORDER.indexOf(id);

/** The loss limit a subscription may have, in percent (the API's LOSS_LIMIT_RANGE), to one decimal. */
export const LOSS_LIMIT_RANGE: NumberRange = { min: 1, max: 95, decimals: 1 };

/** A strategy's fee budget, in percent of its money in any 30 days (the API's feebudget.RANGE), to one decimal. */
export const FEE_BUDGET_RANGE: NumberRange = { min: 0.1, max: 10, decimals: 1 };
/** Quick picks for the fee budget; the default, 1%, is our recommendation. */
export const FEE_BUDGET_PICKS: readonly number[] = [0.5, 1, 2, 5];
export const DEFAULT_FEE_BUDGET = 1;
export const FEE_BUDGET_HELP =
  'The most it should pay in fees in 30 days. Past that, it buys at most once a week. Sells always go through.';
/** A strategy's own loss limit, in words. It sells nothing (owner, 2026-12-05). */
export const LOSS_LIMIT_HELP = 'Pauses the strategy when it falls this far below its peak. Nothing is sold: you keep its coins, and they still move with prices.';

/** `off`: 0 is also accepted and turns the setting off. */
export type NumberRange = { min: number; max: number; decimals?: number; off?: boolean };

/** A typed number inside its range, or null: empty, not a number, too many decimals, or out of range. */
export function parseNumber(input: string, range: NumberRange): number | null {
  const t = input.trim().replace(/%$/, '').trim();
  if (!/^\d+(\.\d*)?$/.test(t)) return null;
  const decimals = (t.split('.')[1] ?? '').length;
  const n = Number(t);
  if (decimals > (range.decimals ?? 0)) return null;
  if (range.off && n === 0) return 0;
  if (n < range.min || n > range.max) return null;
  return n;
}

/** Why a typed number can't be used, or null. Empty is "type one". */
export function numberProblem(input: string, range: NumberRange, unit = ''): string | null {
  if (parseNumber(input, range) !== null) return null;
  const kind = range.decimals ? 'a number' : 'a whole number';
  return `Type ${kind} from ${formatOption(range.min, unit)} to ${formatOption(range.max, unit)}${range.off ? ', or 0 for off' : ''}.`;
}

/** "Fees, last 30 days: $8.40 (0.8% of its money)": what a strategy's trades paid, beside its gain (owner, 2026-12-06). */
export function feesText(fees: number, value: number | null): string {
  if (fees <= 0) return 'Fees, last 30 days: none';
  const share = value !== null && value > 0 ? (fees / value) * 100 : null;
  const of = share === null ? '' : share < 0.1 ? ' (under 0.1% of its money)' : ` (${formatPct(share, 1)} of its money)`;
  return `Fees, last 30 days: ${formatUsd(fees)}${of}`;
}

/** The fee budget in words; `slowed` while it is used up (the strategy buys at most once a week). */
export function feeBudgetText(sub: Pick<Subscription, 'fees30dUsd' | 'feeBudgetPct' | 'feeBudgetUsd' | 'nextBuyAt'>): { text: string; slowed: boolean } {
  const budget = `${formatUsd(sub.feeBudgetUsd)}, ${formatPct(sub.feeBudgetPct, 1)} of its money`;
  if (sub.fees30dUsd <= 0 || sub.fees30dUsd < sub.feeBudgetUsd) return { text: `Fee budget: ${budget}, in any 30 days`, slowed: false };
  const next = sub.nextBuyAt ? ` Its next buy can be from ${formatDay(sub.nextBuyAt)}.` : '';
  return { text: `Fee budget used up (${budget}): it buys at most once a week until its fees are back under it. Sells always go through.${next}`, slowed: true };
}

/** Settings as the text in their fields. */
export function settingTexts(values: Record<string, number>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)]));
}

/**
 * What the typed settings say: every setting's value (a field that can't be read falls back to `fallback`, then to
 * our recommendation, so previews keep drawing) and the first problem, or null when all can be sent.
 */
export function readSettings(
  strategy: Pick<Strategy, 'settings'>,
  texts: Record<string, string>,
  fallback: Record<string, number> = {},
): { values: Record<string, number>; problem: string | null } {
  let problem: string | null = null;
  const values: Record<string, number> = {};
  for (const s of strategy.settings) {
    const n = parseNumber(texts[s.key] ?? '', s);
    if (n === null && problem === null) problem = `${s.label}: ${(numberProblem(texts[s.key] ?? '', s, s.unit) ?? '').toLowerCase()}`;
    values[s.key] = n ?? fallback[s.key] ?? s.default;
  }
  return { values, problem };
}

/**
 * How a "What it does" sentence says a setting's words. The words alone, unless the card can open the setting: then
 * `tappable`, which marks them with the setting's key for `summaryParts`.
 */
export type Mark = (key: string, words: string) => string;
const plain: Mark = (_, words) => words;
export const tappable: Mark = (key, words) => `[[${key}|${words}]]`;
/** The keys of what isn't a number setting: the coins or stocks picked, and the money put in. */
export const PICKED = 'picked';
export const MONEY = 'money';

/** A marked sentence in pieces: plain words, and words with the key of the setting they show. */
export function summaryParts(summary: string): { words: string; key?: string }[] {
  return summary
    .split(/(\[\[[^|\]]+\|[^\]]+\]\])/)
    .filter(Boolean)
    .map((piece) => {
      const m = /^\[\[([^|\]]+)\|([^\]]+)\]\]$/.exec(piece);
      return m ? { words: m[2], key: m[1] } : { words: piece };
    });
}

export type MixPart = { key: string; label: string; share: number };
export type MixPreview = { caption: string; parts: MixPart[] };

/**
 * A picture of what a strategy holds with these settings, as shares of its money (cash is the rest), kept inside its
 * level's limits like the server does. Mixes show their mix; the dip buyer what it holds after a dip; momentum its
 * equal parts.
 */
export function mixPreview(
  strategy: Pick<Strategy, 'own' | 'coins'>,
  values: Record<string, number>,
  level?: Pick<RiskLevel, 'minCashPct' | 'maxCoinPct'>,
): MixPreview {
  const cap = strategy.own || !level ? 1 : level.maxCoinPct / 100;
  // Your own mix is drawn as typed, also past 100% (the form says why it can't start), never scaled to fit.
  const room = strategy.own ? Infinity : !level ? 1 : 1 - level.minCashPct / 100;
  const fit = (parts: MixPart[]): MixPart[] => {
    const capped = parts.map((p) => ({ ...p, share: Math.min(Math.max(p.share, 0), cap) }));
    const total = capped.reduce((sum, p) => sum + p.share, 0);
    return (total > room ? capped.map((p) => ({ ...p, share: (p.share * room) / total })) : capped).filter((p) => p.share > 0.0005);
  };
  if (strategy.own) {
    return { caption: 'Its mix', parts: fit((Object.entries(ownMixTargets(values)) as [TradeCoin, number][]).map(([c, t]) => ({ key: c, label: c, share: t }))) };
  }
  if (values.cryptoSharePct !== undefined) {
    const crypto = values.cryptoSharePct / 100;
    const btc = (crypto * (values.btcSplitPct ?? 0)) / 100;
    return { caption: 'Its mix', parts: fit([{ key: 'BTC', label: 'BTC', share: btc }, { key: 'ETH', label: 'ETH', share: crypto - btc }]) };
  }
  if (values.buySharePct !== undefined) {
    return {
      caption: 'All cash while it waits. The most it buys',
      parts: fit([{ key: 'BTC', label: 'BTC', share: 1 }]),
    };
  }
  if (values.topK !== undefined) {
    const k = Math.max(1, Math.min(values.topK, strategy.coins.length));
    return {
      caption: `The ${k === 1 ? 'strongest coin' : `${k} strongest coins`} of ${strategy.coins.length}, when ${k === 1 ? 'it is' : 'all are'} rising`,
      parts: fit(Array.from({ length: k }, (_, i) => ({ key: `top${i}`, label: `No. ${i + 1}`, share: 1 / k }))),
    };
  }
  return { caption: '', parts: [] };
}

/**
 * The dip buyer in dollars, from its settings, so "50%" can't be read as half of all your cash: on `usd` put in, or on
 * $1,000 as an example. Null for the other strategies.
 */
export function dipExample(values: Record<string, number>, preview: MixPreview, usd: number | null = null, mark: Mark = plain): string | null {
  if (values.buySharePct === undefined) return null;
  const put = usd ?? 1000;
  const most = put * preview.parts.reduce((sum, p) => sum + p.share, 0);
  const each = Math.min((put * values.buySharePct) / 100, most);
  const money = (n: number) => formatUsd(n, Number.isInteger(n) ? 0 : 2);
  const stop = values.stopLossPct ? `, or down ${mark('stopLossPct', `${values.stopLossPct}%`)}` : '';
  const upTo = each < most ? `, up to ${money(most)}` : ', once';
  const high = values.lookbackHours ? ` from its ${mark('lookbackHours', highOver(values.lookbackHours))} high` : '';
  return (
    `${usd === null ? 'Put in' : 'You put in'} ${mark(MONEY, money(put))}: every time BTC falls ${mark('dropPct', `${values.dropPct}%`)}${high}, ` +
    `it buys ${mark('buySharePct', money(each))}${upTo}. It sells it all when BTC is ${mark('takeProfitPct', `${values.takeProfitPct}%`)} above the average price paid${stop}.`
  );
}

/** "24-hour", "3-day": what a high is taken over. */
const highOver = (h: number): string => (h >= 48 && h % 24 === 0 ? `${h / 24}-day` : `${h}-hour`);

/** "24 hours", "3 days": hours in whole days from two days on. */
export const hoursInWords = (h: number): string => (h >= 48 && h % 24 === 0 ? `${h / 24} days` : formatOption(h, 'hours'));

/**
 * What a strategy does with these settings, in a sentence or two (its "What it does" card): the mix it keeps, the
 * dips it buys (`usd`: the money put in), or the coins it follows.
 */
export function strategyDoes(
  strategy: Pick<Strategy, 'own' | 'summary'>,
  values: Record<string, number>,
  preview: MixPreview,
  usd: number | null = null,
  mark: Mark = plain,
): string {
  const dips = dipExample(values, preview, usd, mark);
  if (dips) return dips;
  if (!preview.parts.length) return strategy.own ? `All cash until you ${mark(PICKED, 'pick your coins')}.` : strategy.summary;
  if (values.topK !== undefined) {
    const k = preview.parts.length;
    return (
      `Holds the ${mark('topK', k === 1 ? 'coin' : `${k} coins`)} that rose most in the last ${mark('lookbackHours', hoursInWords(values.lookbackHours))}${k === 1 ? '' : ', in equal parts'}, ` +
      `and looks again every ${mark('rotateHours', hoursInWords(values.rotateHours))}. A falling coin’s part stays in cash.`
    );
  }
  // Our mixes are one share in crypto, split between two coins; your own has a list of coins with a share each.
  const split = values.cryptoSharePct !== undefined;
  const shares = preview.parts.map((p) => mark(split ? 'btcSplitPct' : PICKED, `${formatPct(p.share * 100, 1)} ${p.label}`));
  const cash = 1 - preview.parts.reduce((sum, p) => sum + p.share, 0);
  const left = `${formatPct(cash * 100, 1)} cash`;
  if (cash > 0.0005) shares.push(split ? mark('cryptoSharePct', left) : left);
  return `Keeps ${listText(shares)}. When a coin drifts more than ${mark('bandPct', `${values.bandPct}%`)} from its share, it trades back.`;
}

/** Suggested loss limits: 5, 10, ... up to the level's budget for falls (the API's loss_limit_options). */
export function lossLimitSteps(level: Pick<RiskLevel, 'drawdownBudgetPct'>): number[] {
  const out: number[] = [];
  for (let p = 5; p <= level.drawdownBudgetPct; p += 5) out.push(p);
  return out;
}

/** Your own mix's setting for a coin's share: "btcPct" (the API's own_mix.key). */
export const ownMixKey = (coin: TradeCoin): string => `${coin.toLowerCase()}Pct`;

/** Your own mix's shares (0 to 1) from its settings, each coin above 0, in our coin order: the API's own_mix.targets_for. */
export function ownMixTargets(settings: Record<string, number>): Partial<Record<TradeCoin, number>> {
  const out: Partial<Record<TradeCoin, number>> = {};
  for (const c of TRADE_COINS) {
    const pct = settings[ownMixKey(c)] ?? 0;
    if (pct > 0) out[c] = pct / 100;
  }
  return out;
}

/** Your own mix in one line: "BTC 40 · ETH 25 · SOL 10", or the first three and how many more. Breaks between coins only. */
export function mixLine(mix: readonly { coin: TradeCoin; pct: number }[]): string {
  const shown = mix.length > 4 ? mix.slice(0, 3) : mix;
  const more = mix.length - shown.length;
  return [...shown.map((m) => `${m.coin}\u00a0${m.pct}`), ...(more ? [`+${more}`] : [])].join('\u00a0· ');
}

/** A coin's share a step up or down: the next multiple of 5, from 0 to 100. */
export const stepShare = (pct: number, by: 1 | -1): number =>
  Math.min(100, Math.max(0, by > 0 ? (Math.floor(pct / 5) + 1) * 5 : (Math.ceil(pct / 5) - 1) * 5));

/** A name as typed, on one line, as the API keeps it (mixnames.clean). */
const tidyName = (typed: string): string => typed.trim().replace(/\s+/g, ' ');

/** What a mix of your own will be called: the name typed, or `unnamed` ("Your own mix") without one. */
export const mixName = (typed: string, unnamed: string): string => tidyName(typed) || unnamed;

/** The name to save when it differs from the `saved` one ('' takes the name off); null when nothing changed. */
export function nameChange(typed: string, saved: string, unnamed: string): string | null {
  const name = mixName(typed, unnamed);
  return name === saved ? null : name === unnamed ? '' : name;
}

/** A share as typed, to the nearest whole percent and 100 at most; nothing is 0. Null when it isn't a share ("-5"). */
export function typedShare(typed: string): number | null {
  const n = typed.trim().replace('%', '').replace(',', '.');
  return /^\d*\.?\d*$/.test(n) ? Math.min(100, Math.round(Number(n) || 0)) : null;
}

/** The coins a subscription buys: your own mix's coins, or the strategy's. */
export function subscriptionCoins(strategy: Pick<Strategy, 'own' | 'coins'>, settings: Record<string, number>): TradeCoin[] {
  return strategy.own ? (Object.keys(ownMixTargets(settings)) as TradeCoin[]) : [...strategy.coins];
}

/** The least risky level whose coins and limits fit these shares (cash is the rest), or null: the API's lowest_fitting. */
export function lowestFitting(targets: Partial<Record<TradeCoin, number>>, levels: readonly RiskLevel[]): RiskLevelId | null {
  const held = (Object.entries(targets) as [TradeCoin, number][]).filter(([, s]) => s > 0);
  const cash = 1 - held.reduce((sum, [, s]) => sum + s, 0);
  const fits = (lv: RiskLevel) =>
    cash * 100 >= lv.minCashPct - 1e-6 && held.every(([c, s]) => lv.coins.includes(c) && s * 100 <= lv.maxCoinPct + 1e-6);
  return [...levels].sort((a, b) => levelRank(a.id) - levelRank(b.id)).find(fits)?.id ?? null;
}

/** The slug of Your own mix, the strategy whose coins and shares you pick. */
export const OWN_MIX = 'own-mix';

export type LevelFit = { level: RiskLevelId; lossOptions: number[] } | { level: null; problem: string };

/**
 * A strategy's level and loss limit choices with these settings. Your own mix's come from its mix (`levels`: GET
 * /risk-levels, undefined while loading); a mix no level allows can't be started.
 */
export function levelFit(s: Pick<Strategy, 'own' | 'level' | 'lossLimitOptions'>, settings: Record<string, number>, levels: readonly RiskLevel[] | undefined): LevelFit {
  if (!s.own) return { level: s.level, lossOptions: s.lossLimitOptions };
  const targets = ownMixTargets(settings);
  const total = TRADE_COINS.reduce((sum, c) => sum + (settings[ownMixKey(c)] ?? 0), 0);
  if (total === 0) return { level: null, problem: 'Pick at least one coin for your mix.' };
  if (total > 100) return { level: null, problem: `Your coins add up to ${total}%. Keep them at 100% or less: the rest is cash.` };
  if (!levels) return { level: null, problem: 'Checking the risk levels…' };
  const id = lowestFitting(targets, levels);
  const level = levels.find((l) => l.id === id);
  return level
    ? { level: level.id, lossOptions: lossLimitSteps(level) }
    : { level: null, problem: `No risk level allows ${mixText(targets)}. Try less in any one coin.` };
}

/** What's typed for a strategy's loss limit and fee budget. `loss` null: our suggestion, its level's budget for falls. */
export type LimitTexts = { loss: string | null; fee: string };
export const DEFAULT_LIMITS: LimitTexts = { loss: null, fee: String(DEFAULT_FEE_BUDGET) };

export type Limits = {
  /** The loss limit's quick picks, our suggestion (the largest), and what its box shows. */
  options: readonly number[];
  suggested: number | undefined;
  lossText: string;
  lossLimit: number | null;
  feeBudget: number | null;
  /** Why they can't be used yet, or null. */
  problem: string | null;
  /** Said when the loss limit is looser than its level's budget. */
  over: string | null;
  /** True when either isn't our suggestion. */
  changed: boolean;
};

/** A strategy's loss limit and fee budget as typed: its page and its start form read them the same way. */
export function readLimits(fit: LevelFit, typed: LimitTexts): Limits {
  const options = fit.level ? fit.lossOptions : [];
  const suggested = options[options.length - 1];
  const lossText = typed.loss ?? (suggested !== undefined ? String(suggested) : '');
  const lossLimit = parseNumber(lossText, LOSS_LIMIT_RANGE);
  const feeBudget = parseNumber(typed.fee, FEE_BUDGET_RANGE);
  const why = (label: string, input: string, range: NumberRange) => `${label}: ${(numberProblem(input, range, '%') ?? '').toLowerCase()}`;
  return {
    options,
    suggested,
    lossText,
    lossLimit,
    feeBudget,
    problem: lossLimit === null ? why('Loss limit', lossText, LOSS_LIMIT_RANGE) : feeBudget === null ? why('Fee budget', typed.fee, FEE_BUDGET_RANGE) : null,
    over:
      fit.level && suggested !== undefined && lossLimit !== null && lossLimit > suggested
        ? `That loss limit is above the ${LEVEL_NAMES[fit.level]} level’s budget for falls, ${suggested}%.`
        : null,
    changed: lossLimit !== (suggested ?? null) || feeBudget !== DEFAULT_FEE_BUDGET,
  };
}

/** A strategy's settings at their defaults. */
export function defaultSettings(strategy: Pick<Strategy, 'settings'>): Record<string, number> {
  return Object.fromEntries(strategy.settings.map((s) => [s.key, s.default]));
}

/**
 * True when the strategy engine decides with the customer's own settings rather than them following the model account:
 * Your own mix always, others when the settings differ from the defaults.
 */
export function isCustom(strategy: Pick<Strategy, 'settings' | 'own'>, settings: Record<string, number>): boolean {
  return strategy.own || strategy.settings.some((s) => (settings[s.key] ?? s.default) !== s.default);
}

/** Only the fields of `next` that differ from `current`. */
export function changedSettings(current: Record<string, number>, next: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(next).filter(([k, v]) => current[k] !== v));
}

export type PermissionNeed = { kind: 'none' } | { kind: 'coins'; coins: TradeCoin[] } | null;

/**
 * What the auto-trading permission lacks for these coins: no active permission at all, or some coins it doesn't
 * cover. null when it covers them all.
 */
export function permissionNeed(coins: readonly TradeCoin[], permission: Pick<Permission, 'status' | 'allowedCoins'>): PermissionNeed {
  if (permission.status !== 'active') return { kind: 'none' };
  const missing = coins.filter((c) => !permission.allowedCoins.includes(c));
  return missing.length ? { kind: 'coins', coins: missing } : null;
}

/** "BTC, ETH and SOL". */
export function listText(items: readonly string[], last: 'and' | 'or' = 'and'): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`;
}

/** "29 Nov 2026". */
export function formatDay(iso: string): string {
  const d = new Date(iso);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${month} ${d.getFullYear()}`;
}

export type MoveKind = 'add' | 'takeOut';

/** The most that can be added to or taken out of a strategy, and the line under the amount. */
export function moneyMove(kind: MoveKind, m: { putIn: number; cash: number; free: number | undefined; min: number }): { max: number | undefined; hint: string } {
  if (kind === 'add') return { max: m.free, hint: m.free === undefined ? 'Checking your free cash…' : `You have ${formatUsd(m.free)} free.` };
  const max = Math.max(0, Math.round(Math.min(m.cash, m.putIn - m.min) * 100) / 100);
  return { max, hint: `Up to ${formatUsd(max)}. Only its cash can come out; nothing is sold.` };
}

/** What a strategy's coins or shares are worth: its value less its cash. Null while a price is missing. */
export function investedUsd(value: number | null, cash: number): number | null {
  return value === null ? null : Math.max(0, Math.round((value - cash) * 100) / 100);
}

/** "$50.00 every week. Next: 7 Dec 2026." */
export function topUpText(t: AutoTopUp): string {
  return `${formatUsd(t.usd)} every ${t.every}. Next: ${formatDay(t.nextAt)}.`;
}

/** The model account's live record, in words: value, change since start, worst fall, since when. */
export function modelRecord(ma: ModelAccount): { value: string; change: string; changePct: string; maxFall: string; since: string; down: boolean } {
  const change = ma.valueUsd - ma.startUsd;
  return {
    value: formatUsd(ma.valueUsd),
    change: formatSignedUsd(change),
    changePct: formatSignedPct(ma.returnPct, 2),
    maxFall: formatPct(ma.maxDrawdownPct, 1),
    since: formatDay(ma.startedAt),
    down: change < 0,
  };
}

/** "24% BTC, 16% ETH, 60% cash" from target shares (0 to 1). */
export function mixText(targets: Partial<Record<TradeCoin, number>>): string {
  const parts = (Object.entries(targets) as [TradeCoin, number][]).filter(([, t]) => t > 0).sort((a, b) => b[1] - a[1]);
  const cash = 1 - parts.reduce((sum, [, t]) => sum + t, 0);
  if (!parts.length) return 'All cash';
  const words = parts.map(([c, t]) => `${formatPct(t * 100, 1)} ${c}`);
  if (cash > 0.0005) words.push(`${formatPct(cash * 100, 1)} cash`);
  return words.join(', ');
}

/**
 * What the subscribe form promises about the starting position. Default settings copy the model account's mix at once
 * (none yet: cash until the engine's first trades). With your own settings, and for Your own mix, the strategy engine
 * decides it within a minute. While everything is paused nothing trades until you resume.
 */
export function startingText(strategy: Pick<Strategy, 'modelAccount' | 'own'>, custom: boolean, paused: boolean): string {
  if (paused) {
    return "Everything is paused, so it holds cash for now. It takes its starting position at today's prices when you resume.";
  }
  if (strategy.own) return 'The strategy engine buys your mix within a minute, at the prices then.';
  if (custom) {
    return 'The strategy engine takes it up within a minute. It buys a starting position then only if the strategy wants coins right now. If not, it holds cash until its targets change.';
  }
  const ma = strategy.modelAccount;
  if (ma) {
    const mix = mixText(ma.targets);
    return mix === 'All cash'
      ? 'The model account holds only cash right now, so there are no starting trades. It trades when the strategy’s targets change.'
      : `It takes its starting position at once: ${mix}, like the model account.`;
  }
  return 'The strategy engine has not reported yet, so it holds cash until the engine’s first trades.';
}

// ---------------------------------------------------------------------------------------------------------------
// Rules

export type TemplateParam = RuleTemplate['params'][number];

const STEPS: Record<TemplateParam['unit'], number[]> = {
  '%': [1, 2, 3, 5, 10, 15, 20, 30, 50, 75, 100],
  days: [1, 2, 3, 5, 7],
  hours: [1, 4, 12, 24, 48, 72, 168],
  '': [1, 2, 4, 8, 15, 30],
  usd: [],
  price: [], // a coin's own price: the builder offers picks below the live price instead
};

/** A rule setting's quick picks: a few steps inside its range, with its default always in. Any other value is typed. */
export function paramSteps(param: TemplateParam): number[] {
  const steps = STEPS[param.unit].filter((v) => v >= param.min && v <= param.max);
  if (param.default !== null && !steps.includes(param.default)) steps.push(param.default);
  return steps.sort((a, b) => a - b);
}

/** Up to five of a setting's picks, around the one we suggest (around the middle when we suggest none). */
export function nearPicks(options: readonly number[], recommended?: number, count = 5): number[] {
  const at = recommended !== undefined && options.includes(recommended) ? options.indexOf(recommended) : Math.floor(options.length / 2);
  const from = Math.max(0, Math.min(at - Math.floor(count / 2), options.length - count));
  return options.slice(from, from + count);
}

/** What may be typed for a rule setting: its range, whole numbers where the rule needs them, else one decimal (a price: six). */
export const paramRange = (param: TemplateParam): NumberRange => ({
  min: param.min,
  max: param.max,
  decimals: param.whole ? 0 : param.unit === 'price' ? 6 : 1,
});

/** Quick picks for a price to buy at, in % below the live price. */
export const PRICE_PICKS: readonly number[] = [5, 10, 20];

/** The price `pct`% below `now`, to four significant figures (six decimals at most): "58900" for 5% below $62,000. */
export const pricePick = (now: number, pct: number): number => Number(Number((now * (1 - pct / 100)).toPrecision(4)).toFixed(6));

/** Whether a rule buys: it opens lots, each with a stop-loss, and needs its coins in the permission. Take profit and
 * Trailing stop only sell what the free pool holds (RuleTemplate['buys']). */
export const ruleBuys = (template: Rule['template']): boolean => template !== 'take_profit' && template !== 'trailing_stop';

/** A rule's settings; its coins sit beside them (`Rule['coins']`). */
export type RuleParams = Rule['params'];

/** Starting values for the builder: each setting's default. */
export function initialParams(template: RuleTemplate): RuleParams {
  const out: RuleParams = {};
  for (const p of template.params) if (p.default !== null) out[p.key] = p.default;
  return out;
}

/** The name the API gives a rule left unnamed. */
export function defaultRuleName(template: Rule['template'], params: RuleParams, coins: readonly TradeCoin[]): string {
  const few = coins.length <= 3;
  const which = few ? listText(coins) : `${coins.length} coins`;
  if (template === 'buy_the_dip') return few ? `Buy the ${listText(coins)} dip` : `Buy the dip in ${coins.length} coins`;
  if (template === 'buy_at_price') return `Buy ${coins[0]} at ${priceText(params.price)}`;
  if (template === 'take_profit') return `Take profit on ${which} at +${params.risePct}%`;
  if (template === 'trailing_stop') return `Trailing stop on ${which} at ${params.trailPct}%`;
  return `Buy ${few ? listText(coins) : `any of ${coins.length} coins`} after a ${params.dropPct}% drop`;
}

/** Whether a rule's sentence can be written: every setting it needs is set. Its coins and its price may still be to pick. */
export function canSay(template: Pick<RuleTemplate, 'params'>, p: RuleParams): boolean {
  return template.params.every((s) => s.optional || s.unit === 'price' || p[s.key] !== undefined);
}

/** What a rule does, in one line (the same words as the ledger). Each of several coins has its own cap or count. */
export function ruleSummary(template: Rule['template'], p: RuleParams, coins: readonly TradeCoin[], mark: Mark = plain): string {
  const pct = (key: string) => mark(key, `${p[key]}%`);
  const several = coins.length > 1;
  const when = `when it’s ${p.takeProfitPct !== undefined ? `up ${pct('takeProfitPct')} or ` : ''}down ${pct('stopLossPct')}`;
  const exit =
    template === 'buy_the_dip'
      ? `Sells ${several ? 'all of a coin' : 'it all'} ${when} from the average price paid.`
      : `Sells ${template === 'buy_at_price' ? 'it' : 'each buy'} ${when}.`;
  const each = several ? ' for each coin' : '';
  const which = mark(PICKED, coins.length ? listText(coins, 'or') : 'a coin you pick');
  const held = coins.length ? `the ${which} you hold` : `the ${mark(PICKED, 'coin you pick')}`;
  const usd = () => mark('usd', formatUsd(p.usd, Number.isInteger(p.usd) ? 0 : 2));
  const one = several ? 'one' : 'it';
  if (template === 'buy_at_price') {
    const price = p.price === undefined ? `it falls to ${mark('price', 'a price you pick')}` : `its price is ${mark('price', priceText(p.price))} or lower`;
    return `Buys ${usd()} of ${which} once, when ${price}. ${exit}`;
  }
  if (template === 'take_profit') {
    return (
      `Sells ${pct('sellPct')} of ${held} when ${one} is ${pct('risePct')} above what you paid, ` +
      `and again at each further ${p.risePct}% rise${each}.`
    );
  }
  if (template === 'trailing_stop') {
    return `Sells all ${held} when ${one} falls ${pct('trailPct')} from its highest price since you bought it${each}.`;
  }
  if (template === 'buy_the_dip') {
    return (
      `Buys ${pct('buyPctOfCash')} of free cash when ${which} is ${pct('dropPct')} below its ${mark('lookbackDays', `${p.lookbackDays}-day`)} high, ` +
      `again every further ${pct('furtherDropPct')}, up to ${pct('maxPctOfCash')}${each}. ${exit}`
    );
  }
  const runs = p.maxRunsPer30d;
  return (
    `Buys ${usd()} of ${which} when ${one} falls ${pct('dropPct')} ` +
    `within ${mark('windowHours', formatOption(p.windowHours, 'hours'))}, at most ${mark('maxRunsPer30d', `${runs} ${runs === 1 ? 'time' : 'times'}`)} in 30 days${each}. ${exit}`
  );
}

/** A rule's settings in the order its boxes show them: what it buys (or sells) first, then the limit and the exits. */
export function ruleTiles(template: Pick<RuleTemplate, 'params'>): { main: TemplateParam[]; exits: TemplateParam[] } {
  const exit = ['maxPctOfCash', 'takeProfitPct', 'stopLossPct'];
  const by = (keys: string[]) => keys.map((k) => template.params.find((p) => p.key === k)).filter((p) => p !== undefined);
  const main = template.params.filter((p) => !exit.includes(p.key) && p.key !== 'lookbackDays');
  return { main: [...by(['lookbackDays']), ...main], exits: by(exit) };
}

/** One line on what a rule's setting means, for its sheet. `what`: what the rule trades. */
export function paramHelp(key: string, what: 'coin' | 'stock', template?: Rule['template']): string {
  const sells = template === 'buy_the_dip' ? `Sells all of a ${what} once it’s` : 'Sells a buy once it’s';
  const from = template === 'buy_the_dip' ? ' from the average price paid' : '';
  const cash = what === 'coin' ? 'your free cash' : 'the cash this rule has then';
  const HELP: Record<string, string> = {
    usd: 'What each buy spends.',
    price: 'It buys once, when the price is this or lower.',
    dropPct: 'How far it must fall from its recent high before it buys.',
    lookbackDays: 'How far back it looks for the recent high.',
    windowHours: 'How far back it looks for the high it fell from.',
    windowDays: 'How far back it looks for the high it fell from.',
    furtherDropPct: 'How much further it must fall for each next buy.',
    buyPctOfCash: `How much of ${cash} each buy spends.`,
    maxPctOfCash: `The most one dip in one ${what} can spend, as a share of ${cash}.`,
    maxRunsPer30d: `The most times it buys one ${what} in 30 days.`,
    takeProfitPct: `${sells} up this much${from}. Off: it never sells for a profit.`,
    stopLossPct: `${sells} down this much${from}. Every rule that buys needs one.`,
    risePct: 'How far above what you paid it sells, and how much further for each next sale.',
    sellPct: 'How much of what you hold it sells each time.',
    trailPct: 'Sells all of it once it’s this far below its highest price.',
  };
  return HELP[key] ?? '';
}

/** A rule's typed settings (every one but the amount) as the text in their fields; one left off is empty. */
export function paramTexts(template: RuleTemplate, params: RuleParams): Record<string, string> {
  const typed = template.params.filter((p) => p.unit !== 'usd');
  return Object.fromEntries(typed.map((p) => [p.key, typeof params[p.key] === 'number' ? String(params[p.key]) : '']));
}

/**
 * What the rule builder's fields say: the params to send (`base` holds the amount; an optional setting left empty is
 * left out) and why it can't be sent yet, or null.
 */
export function readRule(
  template: RuleTemplate,
  coins: readonly TradeCoin[],
  base: RuleParams,
  texts: Record<string, string>,
): { params: RuleParams; problem: string | null } {
  const params = { ...base };
  let typed: string | null = null;
  for (const p of template.params) {
    if (p.unit === 'usd') continue;
    delete params[p.key];
    const t = (texts[p.key] ?? '').trim();
    if (t === '' && (p.optional || p.key === 'stopLossPct' || p.unit === 'price')) continue; // off, or its own reason below
    const n = parseNumber(t, paramRange(p));
    if (n !== null) params[p.key] = n;
    else typed ??= `${p.label}: ${(numberProblem(t, paramRange(p), p.unit) ?? '').toLowerCase()}`;
  }
  return { params, problem: coins.length ? (typed ?? ruleProblem(template, coins, params)) : PICK_COIN };
}

const PICK_COIN = 'Pick at least one coin.';

/** Why the rule can't be sent yet (no coin, a setting missing), or null. The stop-loss gets its own reason. */
export function ruleProblem(template: RuleTemplate, coins: readonly TradeCoin[], params: RuleParams): string | null {
  if (!coins.length) return PICK_COIN;
  if (template.oneCoin && coins.length > 1) return 'Pick one coin.';
  for (const p of template.params) {
    if (p.optional || params[p.key] !== undefined) continue;
    if (p.unit === 'price') return 'Type the price to buy at.';
    return p.key === 'stopLossPct' ? 'Set a stop-loss: every rule needs one.' : `Set ${p.label.toLowerCase()}.`;
  }
  if (template.template === 'buy_the_dip' && params.maxPctOfCash < params.buyPctOfCash) {
    return `“${template.params.find((p) => p.key === 'maxPctOfCash')?.label}” must be at least the size of one buy.`;
  }
  return null;
}

/** The params a PATCH needs: changed values, and null for an optional one turned off. */
export function changedParams(current: RuleParams, next: RuleParams): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [k, v] of Object.entries(next)) if (current[k] !== v) out[k] = v;
  for (const k of Object.keys(current)) if (!(k in next)) out[k] = null;
  return out;
}

/** What deleting a rule changes, plainly, for its confirm sheet: its open lots stay, unwatched. */
export function deleteRuleFacts(rule: Pick<Rule, 'lots' | 'template'>): string {
  if (!ruleBuys(rule.template)) return 'It stops for good and its approvals are cancelled. It sells nothing: your coins stay as they are.';
  const n = rule.lots.length;
  if (n === 0) return 'It stops for good and its approvals are cancelled. It holds no open lots, so nothing else changes.';
  const held: Partial<Record<TradeCoin, number>> = {};
  for (const lot of rule.lots) held[lot.coin] = (held[lot.coin] ?? 0) + lot.qty;
  const coins = listText((Object.entries(held) as [TradeCoin, number][]).map(([c, q]) => `${formatQty(q)} ${c}`));
  return `It stops for good and its approvals are cancelled. Its ${n === 1 ? 'open lot' : `${n} open lots`} (${coins}) ${n === 1 ? 'stays' : 'stay'} in your free pool and nothing is sold, but its stop-loss no longer watches ${n === 1 ? 'it' : 'them'}.`;
}

/** The price at which a lot's stop-loss sells it. */
export const stopPrice = (buyPrice: number, stopLossPct: number): number => buyPrice * (1 - stopLossPct / 100);

/** For Buy the dip, which sells all of a coin at once: each coin it holds, the average paid (by quantity) and the prices that sell it. */
export function coinExits(rule: Pick<Rule, 'lots' | 'params'>): { coin: TradeCoin; average: number; stop: number; take: number | null }[] {
  const { stopLossPct = 0, takeProfitPct } = rule.params;
  return [...new Set(rule.lots.map((l) => l.coin))].map((coin) => {
    const lots = rule.lots.filter((l) => l.coin === coin);
    const average = lots.reduce((sum, l) => sum + l.qty * l.buyPrice, 0) / lots.reduce((sum, l) => sum + l.qty, 0);
    return { coin, average, stop: stopPrice(average, stopLossPct), take: takeProfitPct === undefined ? null : average * (1 + takeProfitPct / 100) };
  });
}

/** What stopping a subscription hands back, for its confirm sheet: its cash and coins, nothing sold. */
export function stopFacts(pool: Pool): string {
  const coins = (Object.entries(pool.qty) as [TradeCoin, number][]).filter(([, q]) => q > 0).map(([c, q]) => `${formatQty(q)} ${c}`);
  const what = coins.length ? `Its ${formatUsd(pool.cash)} cash and ${listText(coins)}` : `Its ${formatUsd(pool.cash)} cash`;
  return `It stops trading for good. ${what} ${coins.length ? 'go' : 'goes'} back to your free pool; nothing is sold. Approvals it was waiting on are cancelled.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Activity

/** What a new subscription's starting position became: its trades, refusals and approvals asked for. */
export function startingEntries(entries: readonly ActivityEntry[], sub: Pick<Subscription, 'id' | 'createdAt'>): ActivityEntry[] {
  const since = Date.parse(sub.createdAt);
  return entries.filter(
    (e) => Date.parse(e.at) >= since && (e.fill?.subscriptionId === sub.id || (e.kind !== 'trade' && (e.why ?? '').startsWith('Starting position'))),
  );
}

/** Trades made in one subscription's sleeve, or by one rule. */
export function fillsOf(entries: readonly ActivityEntry[], by: { subscriptionId?: string; ruleId?: string }): ActivityEntry[] {
  return entries.filter(
    (e) => e.kind === 'trade' && e.fill !== null && (by.subscriptionId ? e.fill.subscriptionId === by.subscriptionId : e.fill.ruleId === by.ruleId),
  );
}

/** What the simple form starts with, in words: our settings, Approve each trade and the recommended loss limit. */
export function simpleText(lossLimit: number | null): string {
  const loss = lossLimit !== null ? ` It pauses if it falls ${lossLimit}% from its peak.` : '';
  return `Our recommended settings. It asks before every trade.${loss}`;
}


