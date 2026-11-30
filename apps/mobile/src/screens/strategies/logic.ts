import type {
  ActivityEntry,
  Coin,
  ModelAccount,
  Permission,
  RiskLevelId,
  Rule,
  RuleTemplate,
  Strategy,
  Subscription,
  TradeCoin,
} from '@osprey/shared';

import { formatOption, formatPct, formatSignedPct, formatSignedUsd, formatUsd } from '../../lib/format';

// The Strategies tab's plain logic: levels, settings in steps, the permission a subscription needs, rule texts.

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
/** True when `level` is above `mine` (a strategy that needs confirmAboveLevel, a level change that needs confirmAbove). */
export const isAboveLevel = (level: RiskLevelId, mine: RiskLevelId): boolean => levelRank(level) > levelRank(mine);

/** A strategy's settings at their defaults. */
export function defaultSettings(strategy: Pick<Strategy, 'settings'>): Record<string, number> {
  return Object.fromEntries(strategy.settings.map((s) => [s.key, s.default]));
}

/** True when the settings differ from the defaults (then the app decides every 5 minutes, not the model account). */
export function isCustom(strategy: Pick<Strategy, 'settings'>, settings: Record<string, number>): boolean {
  return strategy.settings.some((s) => (settings[s.key] ?? s.default) !== s.default);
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

/** Coins a grant made now, then again after subscribing, will cover: what a grant gives today plus the strategy's. */
export function coinsAfterGrant(allowed: readonly Coin[], strategyCoins: readonly TradeCoin[]): Coin[] {
  return [...allowed, ...strategyCoins.filter((c) => !allowed.includes(c))];
}

/** "BTC, ETH and SOL". */
export function listText(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "29 Nov 2026". */
export function formatDay(iso: string): string {
  const d = new Date(iso);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${month} ${d.getFullYear()}`;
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
 * What the subscribe form promises about the starting position. Default settings copy the model account's mix (none
 * yet: the strategy's own rule decides); custom settings decide for themselves; while everything is paused nothing
 * trades, and the starting position isn't made later either.
 */
export function startingText(strategy: Pick<Strategy, 'modelAccount'>, custom: boolean, paused: boolean): string {
  if (paused) {
    return "Everything is paused, so it won't take a starting position: it holds cash. After you resume, it trades when the strategy's targets next change.";
  }
  const ma = custom ? null : strategy.modelAccount;
  if (ma) {
    const mix = mixText(ma.targets);
    return mix === 'All cash'
      ? 'The model account holds only cash right now, so there are no starting trades. It trades when the strategy’s targets change.'
      : `It takes its starting position at once: ${mix}, like the model account.`;
  }
  return 'It buys a starting position at once only if the strategy wants coins right now. If not, it holds cash until the strategy’s targets change.';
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
};

/** A rule setting's choices: a few steps inside its range, with its default and the current value always in. */
export function paramSteps(param: TemplateParam, current?: number | null): number[] {
  const steps = STEPS[param.unit].filter((v) => v >= param.min && v <= param.max);
  for (const v of [param.default, current]) if (typeof v === 'number' && v >= param.min && v <= param.max && !steps.includes(v)) steps.push(v);
  return steps.sort((a, b) => a - b);
}

/** A rule setting's value with its unit: "5%", "7 days", "$100", "4". */
export const paramText = (value: number, unit: TemplateParam['unit']): string => formatOption(value, unit);

export type RuleParams = Record<string, number | string>;

/** Starting values for the builder: each setting's default, and the first coin. */
export function initialParams(template: RuleTemplate, coin: TradeCoin | undefined): RuleParams {
  const out: RuleParams = coin ? { coin } : {};
  for (const p of template.params) if (p.default !== null) out[p.key] = p.default;
  return out;
}

const num = (v: number | string | undefined): number => (typeof v === 'number' ? v : Number(v));

/** The name the API gives a rule left unnamed. */
export function defaultRuleName(template: Rule['template'], params: RuleParams): string {
  const coin = String(params.coin ?? 'coin');
  return template === 'buy_the_dip' ? `Buy the ${coin} dip` : `Buy ${coin} after a ${num(params.dropPct)}% drop`;
}

/** What a rule does, in one line (the same words as the ledger). */
export function ruleSummary(template: Rule['template'], p: RuleParams): string {
  const exit = `Stop-loss ${num(p.stopLossPct)}%${p.takeProfitPct !== undefined ? `, take-profit ${num(p.takeProfitPct)}%` : ''}.`;
  if (template === 'buy_the_dip') {
    const days = num(p.lookbackDays);
    return (
      `Buys ${num(p.buyPctOfCash)}% of free cash when ${String(p.coin)} is ${num(p.dropPct)}% below its ${days}-day high, ` +
      `again every further ${num(p.furtherDropPct)}%, up to ${num(p.maxPctOfCash)}%. ${exit}`
    );
  }
  const runs = num(p.maxRunsPer30d);
  return (
    `Buys ${formatUsd(num(p.usd), Number.isInteger(num(p.usd)) ? 0 : 2)} of ${String(p.coin)} when it falls ${num(p.dropPct)}% ` +
    `within ${formatOption(num(p.windowHours), 'hours')}, at most ${runs} ${runs === 1 ? 'time' : 'times'} in 30 days. ${exit}`
  );
}

/** Why the form can't be sent yet (a setting missing), or null. The stop-loss gets its own reason. */
export function ruleProblem(template: RuleTemplate, params: RuleParams): string | null {
  if (!params.coin) return 'Pick a coin.';
  for (const p of template.params) {
    if (p.optional || params[p.key] !== undefined) continue;
    return p.key === 'stopLossPct' ? 'Pick a stop-loss: every rule needs one.' : `Pick ${p.label.toLowerCase()}.`;
  }
  if (template.template === 'buy_the_dip' && num(params.maxPctOfCash) < num(params.buyPctOfCash)) {
    return '"Use at most" must be at least the size of one buy.';
  }
  return null;
}

/** The params a PATCH needs: changed values, and null for an optional one turned off. */
export function changedParams(current: RuleParams, next: RuleParams): Record<string, number | string | null> {
  const out: Record<string, number | string | null> = {};
  for (const [k, v] of Object.entries(next)) if (current[k] !== v) out[k] = v;
  for (const k of Object.keys(current)) if (!(k in next)) out[k] = null;
  return out;
}

/** The price at which a lot's stop-loss sells it. */
export const stopPrice = (buyPrice: number, stopLossPct: number): number => buyPrice * (1 - stopLossPct / 100);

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
