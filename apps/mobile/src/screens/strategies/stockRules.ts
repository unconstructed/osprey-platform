import type { RuleTemplate, StockKind, StockLevels, StockProfile, StockRule, StockRuleLot, StockRuleSettings, StockRuleTest } from '@osprey/shared';

import { checkAmount, formatOption, formatSignedUsd, formatUsd } from '../../lib/format';
import { nyTime, sharesText } from '../trade/stocks';
import { listText, numberProblem, paramRange, parseNumber, PICKED, type Mark, type NumberRange, type TemplateParam } from './logic';
import { autoProblem, lockedProblem, monthOf, type TestState } from './stockMixes';

// Stock rules in words (docs/stocks-plan.md section 7): the form's draft and its problems, a rule's default name and
// what it does (the API's words, stock_rules.default_name and summary_text), its status, its open buys, the
// once-a-day warning, Test it first's state and what Delete changes. The API decides and checks again
// (stockrules.py); this only says it. Pure.

export type RuleKind = RuleTemplate['template'];
type Params = Record<string, number>;

/** The least money for a rule that buys (stock_rules.MIN_MONEY_USD), and the most symbols a rule watches. */
export const MIN_RULE_USD = 100;
export const MAX_RULE_SYMBOLS = 10;

/** "$590.12", "$1,234.50", "$0.0123": a share's price with 2 to 4 decimals (stock_rules.price_text). */
export function sharePriceText(p: number): string {
  const [whole, frac = ''] = p.toFixed(4).split('.');
  return `${formatUsd(Number(whole), 0)}.${frac.replace(/0+$/, '').padEnd(2, '0')}`;
}

/** "$100", "$1,250.50" (stock_rules.usd_text). */
const usdText = (v: number): string => formatOption(v, 'usd');
/** "SPY", "SPY and QQQ", "SPY, QQQ and DIA", or "5 stocks" past three. */
const few = (symbols: readonly string[], last: 'and' | 'or' = 'and'): string => (symbols.length <= 3 ? listText(symbols, last) : `${symbols.length} stocks`);

/** The name the API gives a rule left unnamed: "Buy the SPY dip", "Trailing stop on AAPL at 10%". */
export function stockRuleName(template: RuleKind, symbols: readonly string[], p: Params): string {
  const isFew = symbols.length <= 3;
  if (template === 'buy_the_dip') return isFew ? `Buy the ${listText(symbols)} dip` : `Buy the dip in ${symbols.length} stocks`;
  if (template === 'buy_at_price') return `Buy ${symbols[0]} at ${sharePriceText(p.price)}`;
  if (template === 'take_profit') return `Take profit on ${few(symbols)} at +${p.risePct}%`;
  if (template === 'trailing_stop') return `Trailing stop on ${few(symbols)} at ${p.trailPct}%`;
  return `Buy ${isFew ? listText(symbols) : `any of ${symbols.length} stocks`} after a ${p.dropPct}% drop`;
}

/** What a rule does, in plain words (the "What it does" line; stock_rules.summary_text). */
export function stockRuleSummary(template: RuleKind, symbols: readonly string[], p: Params, mark: Mark = (_, words) => words): string {
  const pct = (key: string) => mark(key, `${p[key]}%`);
  const which = (last: 'and' | 'or') => mark(PICKED, symbols.length ? few(symbols, last) : 'a stock you pick');
  const yours = symbols.length ? `your ${mark(PICKED, few(symbols))} shares` : mark(PICKED, 'the shares you pick');
  const each = symbols.length > 1 ? ' for each stock' : '';
  const exits = `when it closes ${p.takeProfitPct !== undefined ? `up ${pct('takeProfitPct')} or ` : ''}down ${pct('stopLossPct')}.`;
  if (template === 'buy_the_dip') {
    return (
      `Buys with ${pct('buyPctOfCash')} of its cash when ${which('or')} closes ${pct('dropPct')} below its ${mark('lookbackDays', `${p.lookbackDays}-day`)} high, ` +
      `again every further ${pct('furtherDropPct')}, up to ${pct('maxPctOfCash')}${each}. Sells ${symbols.length > 1 ? 'all of a stock' : 'it all'} ${exits.slice(0, -1)} from the average price paid.`
    );
  }
  if (template === 'price_drop') {
    return (
      `Buys ${mark('usd', usdText(p.usd))} of ${which('or')} when ${symbols.length > 1 ? 'one' : 'it'} closes ${pct('dropPct')} below its ${mark('windowDays', `${p.windowDays}-day`)} high, ` +
      `at most ${mark('maxRunsPer30d', `${p.maxRunsPer30d} time${p.maxRunsPer30d === 1 ? '' : 's'}`)} in 30 days${each}. Sells each buy ${exits}`
    );
  }
  if (template === 'buy_at_price') {
    const price = mark('price', p.price === undefined ? 'a price you pick' : sharePriceText(p.price));
    return `Buys ${mark('usd', usdText(p.usd))} of ${which('or')} once, when it closes at ${price} or lower. Sells it ${exits}`;
  }
  if (template === 'take_profit') {
    const when = `of ${yours} when they close ${pct('risePct')} above what you paid`;
    return p.sellPct >= 100 ? `Sells ${mark('sellPct', 'all')} ${when}.` : `Sells ${pct('sellPct')} ${when}, and again at each further ${p.risePct}% rise.`;
  }
  return `Sells all ${yours} when they close ${pct('trailPct')} below their highest close since you've held them.`;
}

// The form (StockRuleNewScreen): a draft as typed, and what it means.

/** One stock or fund the rule watches. `kind` decides whether your access lets a rule buy it. */
export type RuleSymbol = { symbol: string; name: string; kind: StockKind };
/** The form: each setting's text by key (an amount too; empty is off for an optional one), the money typed. */
export type StockRuleDraft = { template: RuleKind; symbols: RuleSymbol[]; texts: Record<string, string>; moneyText: string };

/** A setting's unit as the app shows it: the API's 'days' are trading days. */
export const unitOf = (p: TemplateParam): string => (p.unit === 'days' ? 'trading days' : p.unit);
/** What may be typed for a setting: as crypto's, but a share's price takes at most 4 decimals (the API's). */
export const stockParamRange = (p: TemplateParam): NumberRange => ({ ...paramRange(p), decimals: p.unit === 'price' ? 4 : paramRange(p).decimals });

/** A new form for a kind of rule: each setting at its default (the price and an optional one empty). `from` keeps
 * the stocks picked so far (the first one only, for a rule that watches one) and the money typed. */
export function draftFor(t: RuleTemplate, from?: Pick<StockRuleDraft, 'symbols' | 'moneyText'>): StockRuleDraft {
  const texts = Object.fromEntries(t.params.map((p) => [p.key, p.default !== null ? String(p.default) : '']));
  const symbols = from?.symbols ?? [];
  return { template: t.template, symbols: t.oneCoin ? symbols.slice(0, 1) : symbols, texts, moneyText: from?.moneyText ?? '' };
}

/** Why a stock can't be added to the rule, or null: it's in already, or the rule is full. A rule that watches one
 * stock swaps it instead. */
export function ruleAddProblem(symbols: readonly { symbol: string }[], symbol: string, oneSymbol: boolean): string | null {
  if (symbols.some((s) => s.symbol.toUpperCase() === symbol.toUpperCase())) return 'In this rule';
  if (!oneSymbol && symbols.length >= MAX_RULE_SYMBOLS) return `A rule watches at most ${MAX_RULE_SYMBOLS} stocks or funds.`;
  return null;
}

/**
 * What the form says: the settings to send (StockRuleSettings; an optional setting left empty is left out) and why
 * they can't be used yet, or null: the API's checks (stock_rules.validate) in its order and words, then, for a rule
 * that buys, your access (Training wheels buys only the funds on Osprey's list). Selling is never locked.
 */
export function readStockRule(
  t: RuleTemplate,
  d: StockRuleDraft,
  access?: { profile: StockProfile | undefined; guide: StockLevels | undefined; now?: Date },
): { settings: StockRuleSettings; problem: string | null } {
  const symbols = d.symbols.map((s) => s.symbol.trim().toUpperCase());
  const params: Params = {};
  let typed: string | null = null;
  for (const p of t.params) {
    const raw = (d.texts[p.key] ?? '').trim();
    if (raw === '') continue;
    if (p.unit === 'usd') {
      const { usd } = checkAmount(raw, { min: p.min, max: p.max });
      if (usd !== null) params[p.key] = usd;
      else typed ??= `${p.label}: type an amount from ${usdText(p.min)} to ${usdText(p.max)}.`;
      continue;
    }
    const n = parseNumber(raw, stockParamRange(p));
    if (n !== null) params[p.key] = n;
    else typed ??= `${p.label}: ${(numberProblem(raw, stockParamRange(p), unitOf(p)) ?? '').toLowerCase()}`;
  }
  const money = t.buys ? checkAmount(d.moneyText).usd : 0;
  const settings: StockRuleSettings = { template: t.template, symbols, params, allocationUsd: money ?? 0 };
  const problem =
    symbolsProblem(t, symbols) ??
    typed ??
    missingProblem(t, params) ??
    (t.buys ? (moneyProblem(params, money) ?? (access ? lockedProblem(d.symbols, access.profile, access.guide, access.now) : null)) : null);
  return { settings, problem };
}

function symbolsProblem(t: RuleTemplate, symbols: readonly string[]): string | null {
  if (!symbols.length) return 'Pick at least one stock or fund for this rule.';
  if (symbols.length > MAX_RULE_SYMBOLS) return `A rule watches at most ${MAX_RULE_SYMBOLS} stocks or funds.`;
  if (t.oneCoin && symbols.length !== 1) return 'Pick one stock or fund: this rule buys it at the price you pick.';
  return null;
}

function missingProblem(t: RuleTemplate, params: Params): string | null {
  for (const p of t.params) {
    if (p.optional || params[p.key] !== undefined) continue;
    if (p.key === 'stopLossPct') return `Every rule needs a stop-loss: pick how far below the buy price to sell (${p.min}% to ${p.max}%).`;
    if (p.unit === 'price') return 'Type the price to buy at.';
    if (p.unit === 'usd') return 'Enter the amount to buy.';
    return `Set ${p.label.toLowerCase()}.`;
  }
  if (t.template === 'buy_the_dip' && params.maxPctOfCash < params.buyPctOfCash) return 'The most this rule may use must be at least the size of one buy.';
  return null;
}

function moneyProblem(params: Params, money: number | null): string | null {
  if (money === null) return `Enter the money for this rule: at least ${usdText(MIN_RULE_USD)}.`;
  if (money < MIN_RULE_USD) return `Money for this rule starts at ${usdText(MIN_RULE_USD)}.`;
  if (params.usd !== undefined && params.usd > money) return `The amount to buy can't be more than the money for this rule (${usdText(money)}).`;
  return null;
}

/**
 * Why Start is off once the test is done, or null: the API's checks (stockrules.start) the app can know. `free`: the
 * free stock cash (undefined while it loads or when it couldn't be read: `freeError` says why). A rule that only
 * sells keeps no money.
 */
export function ruleStartProblem(o: {
  buys: boolean;
  money: number;
  free: number | undefined;
  freeError?: string;
  mode: 'approve' | 'auto';
  permission: boolean | undefined;
}): string | null {
  if (o.buys) {
    if (o.free === undefined) return o.freeError ? `Can't check your stock cash: ${o.freeError}` : 'Checking your free stock cash…';
    if (o.money > o.free) return `You have ${formatUsd(o.free)} of stock cash free.`;
  }
  if (o.mode === 'auto') {
    const auto = autoProblem(o.permission);
    if (auto) return auto;
    if (o.permission === undefined) return 'Checking the auto-trading permission…';
  }
  return null;
}

/** Whether two rules' settings are the same (a test of one lets the other start). Symbols in any case. */
export function sameRule(a: StockRuleSettings, b: StockRuleSettings): boolean {
  const key = (s: StockRuleSettings) =>
    JSON.stringify([
      s.template,
      s.symbols.map((x) => x.trim().toUpperCase()),
      Object.entries(s.params).sort(([x], [y]) => (x < y ? -1 : 1)),
      s.allocationUsd,
    ]);
  return key(a) === key(b);
}

/** Where Test it first stands for the rule on screen: as a mix's (testState), against these exact settings. */
export function ruleTestState(test: Pick<StockRuleTest, 'status' | 'rule'> | undefined, settings: StockRuleSettings): TestState {
  if (!test) return 'none';
  if (!sameRule(test.rule, settings)) return 'stale';
  if (test.status === 'done' || test.status === 'failed') return test.status;
  return 'testing';
}

// The once-a-day warning, the rule's status and its page.

/** A share's price and the gap risk, beside the stop-loss (rules that buy) or the settings (rules that only sell).
 * `ask`: with Approve each trade, each trade waits for your OK. */
export function onceADayText(o: { buys: boolean; mode: 'approve' | 'auto' }): { title: string; short: string; body: string; ask: string | null } {
  const what = o.buys ? 'a stop-loss' : 'this rule’s sale';
  const past = o.buys ? 'your stop-loss' : 'the close that set it off';
  return {
    title: 'Checked once a day, after the close',
    short: `A fast fall can go well past ${past}.`,
    body:
      'This rule looks at each trading day’s closing price. Anything it decides is traded the next trading day, from 10:00 AM New York time. ' +
      `So ${what} isn’t instant: if a price falls fast during the day, or opens lower after news, the sale can come well below ${past}.`,
    ask:
      o.mode === 'approve'
        ? 'Each trade waits for your OK until 15 minutes before the close. If you don’t approve a sale, the rule asks again the next trading day.'
        : null,
  };
}

/** The rule page's line on how it's checked. */
export function checkedText(buys: boolean): string {
  return buys
    ? 'Checked once a day after the close. A stop-loss sells the next trading day, so a fast fall can go past it. Your limits per trade and per day apply to its sales too.'
    : 'Checked once a day after the close. It sells the next trading day, so a fast fall can go past the close that set it off. Your limits per trade and per day apply to its sales too.';
}

/**
 * A rule's status in a few words. `allPaused`: everything is paused (Account); `placing`: its trade is being placed.
 * The next look is at 10:00 New York, on the last close before it (the day isn't named: after a holiday it is an
 * earlier one).
 */
export function ruleStatusText(
  rule: Pick<StockRule, 'status' | 'pausedReason' | 'waitingRebalanceId' | 'nextCheckAt'>,
  o: { now?: Date; allPaused?: boolean; placing?: boolean } = {},
): string {
  const now = o.now ?? new Date();
  if (rule.status === 'stopped') {
    if (rule.pausedReason === 'disconnected') return 'Stopped: your Alpaca account was disconnected';
    return rule.pausedReason === 'real_money_off' ? 'Stopped: real money was turned off' : 'Deleted';
  }
  if (rule.status === 'paused') return 'Paused';
  if (o.allPaused) return 'On hold: everything is paused';
  if (o.placing) return 'Trading now';
  if (rule.waitingRebalanceId) return 'Wants to trade: approve on Home';
  if (!rule.nextCheckAt) return 'Waits for the market';
  if (Date.parse(rule.nextCheckAt) <= now.getTime() + 60_000) return 'Looks now';
  return `Next look: ${nyTime(rule.nextCheckAt)}`;
}

/** "Dec 12" from a New York date ("2026-12-12"), read as written. */
const dayText = (day: string): string => `${monthOf(day).split(' ')[0]} ${Number(day.split('-')[2])}`;

/** One open buy: "0.41 SPY bought at $590.12 on Dec 12 · stop-loss: sells after a close at or below $531.108", and
 * the take-profit when set. The buy price is the real fill; the closes that sell it are in today's prices, so after a
 * split they no longer sit `stopLossPct` below it and the line says so. */
export function lotText(lot: StockRuleLot, stopLossPct?: number): string {
  const split = stopLossPct !== undefined && Math.abs(lot.stopPrice / (lot.buyPrice * (1 - stopLossPct / 100)) - 1) > 0.001;
  const stop = `${sharesText(lot.qty)} ${lot.symbol} bought at ${sharePriceText(lot.buyPrice)} on ${dayText(lot.boughtOn)} · stop-loss: sells after a close at or below ${sharePriceText(lot.stopPrice)}`;
  const both = lot.takeProfitPrice !== null ? `${stop} · take-profit: after a close at or above ${sharePriceText(lot.takeProfitPrice)}` : stop;
  return split ? `${both} (prices after a split)` : both;
}

/** A rule's open buys, a line each; Buy the dip's by stock, with the closes that sell all of it. */
export function openBuyTexts(rule: Pick<StockRule, 'template' | 'params' | 'lots'>): string[] {
  if (rule.template !== 'buy_the_dip') return rule.lots.map((l) => lotText(l, rule.params.stopLossPct));
  return [...new Set(rule.lots.map((l) => l.symbol))].map((symbol) => {
    const lots = rule.lots.filter((l) => l.symbol === symbol);
    const bought = listText(lots.map((l) => `${sharesText(l.qty)} at ${sharePriceText(l.buyPrice)} on ${dayText(l.boughtOn)}`));
    const { stopPrice, takeProfitPrice } = lots[0];
    const take = takeProfitPrice === null ? '' : ` or at or above ${sharePriceText(takeProfitPrice)}`;
    return `${symbol}: ${bought}. Sells it all after a close at or below ${sharePriceText(stopPrice)}${take}.`;
  });
}

/** What a stopped rule's page says: deleted by you, or stopped when you disconnected your own account or when
 * real money was turned off (by you, or by the server at its start: the Activity entry says which). */
export function stoppedText(rule: Pick<StockRule, 'pausedReason'>, buys: boolean): string {
  if (rule.pausedReason === 'disconnected') return 'Stopped when you disconnected your Alpaca account. Nothing was sold.';
  if (rule.pausedReason === 'real_money_off') return 'Stopped when real money was turned off. Nothing was sold: its shares stay in your real-money account.';
  return buys ? 'Deleted. Nothing was sold: its shares and cash became yours.' : 'Deleted. Nothing was sold: your shares stay as they are.';
}

/** What Delete changes, for its confirm sheet: nothing is sold; a rule that buys hands its book to you, unwatched. */
export function deleteRuleText(rule: Pick<StockRule, 'holdings' | 'cashUsd'>, buys: boolean): string {
  if (!buys) return 'It stops for good. Your shares stay as they are.';
  const start = 'It stops for good and a trade waiting for your OK is cancelled.';
  const shares = rule.holdings.filter((h) => h.qty > 0).map((h) => `${sharesText(h.qty)} ${h.symbol}`);
  const cash = rule.cashUsd >= 0.01 ? `${formatUsd(rule.cashUsd)} cash` : null;
  if (shares.length) return `${start} Nothing is sold: its ${listText([...shares, ...(cash ? [cash] : [])])} become yours, but its stop-loss no longer watches them.`;
  if (cash) return `${start} Nothing is sold: its ${cash} becomes free stock cash.`;
  return `${start} It holds nothing, so nothing else changes.`;
}

/** The right side of a rule's row in Strategies: a rule that buys shows its book's value and the change on its
 * money; one that only sells shows that it watches your shares. */
export function ruleRowValue(rule: Pick<StockRule, 'valueUsd' | 'allocationUsd'>, buys: boolean): { top: string | null; bottom: string; loss: boolean } {
  if (!buys) return { top: null, bottom: 'Your shares', loss: false };
  const value = rule.valueUsd;
  if (value === null) return { top: formatUsd(rule.allocationUsd), bottom: 'kept for it', loss: false };
  const change = value - rule.allocationUsd;
  return { top: formatUsd(value), bottom: formatSignedUsd(change), loss: Math.round(change * 100) < 0 };
}
