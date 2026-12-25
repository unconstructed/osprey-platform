import type { RuleTemplate, StockLevels, StockProfile, StockRule, StockRuleTest } from '@osprey/shared';

import levelsFixture from '../../../../../../packages/shared/fixtures/api/stock-levels.json';
import profileFixture from '../../../../../../packages/shared/fixtures/api/stock-profile.json';
import ruleFixture from '../../../../../../packages/shared/fixtures/api/stock-rule.json';
import ruleTestFixture from '../../../../../../packages/shared/fixtures/api/stock-rule-test.json';
import rulesFixture from '../../../../../../packages/shared/fixtures/api/stock-rules.json';
import templatesFixture from '../../../../../../packages/shared/fixtures/api/stock-rule-templates.json';
import {
  checkedText,
  deleteRuleText,
  draftFor,
  lotText,
  onceADayText,
  openBuyTexts,
  readStockRule,
  ruleAddProblem,
  ruleRowValue,
  ruleStartProblem,
  ruleStatusText,
  ruleTestState,
  sameRule,
  sharePriceText,
  stockRuleName,
  stockRuleSummary,
  stoppedText,
  type StockRuleDraft,
} from '../stockRules';
import { summaryParts, tappable } from '../logic';

const templates = templatesFixture as RuleTemplate[];
const tpl = (key: RuleTemplate['template']) => templates.find((t) => t.template === key)!;
const dip = rulesFixture.rules[0] as StockRule;
const takeProfit = ruleFixture as StockRule;
const ruleTest = ruleTestFixture as StockRuleTest;
const guide = levelsFixture as StockLevels;
const profile = profileFixture as StockProfile; // Steady, God mode on
const training: StockProfile = { ...profile, access: 'training', godMode: { status: 'off', askedAt: null, onAt: null } as const };
const spy = { symbol: 'SPY', name: 'SPDR S&P 500 ETF', kind: 'fund' as const };
const aapl = { symbol: 'AAPL', name: 'Apple', kind: 'stock' as const };

// The API's own words (stock_rules.default_name and summary_text), printed from the Python for these settings.
describe('a rule’s name and what it does, as the API says them', () => {
  it('names each kind of rule', () => {
    expect(stockRuleName('buy_the_dip', ['SPY'], dip.params)).toBe('Buy the SPY dip');
    expect(stockRuleName('buy_the_dip', ['SPY', 'QQQ', 'DIA', 'VTI'], {})).toBe('Buy the dip in 4 stocks');
    expect(stockRuleName('price_drop', ['AAPL', 'MSFT'], { dropPct: 5 })).toBe('Buy AAPL and MSFT after a 5% drop');
    expect(stockRuleName('buy_at_price', ['SPY'], { price: 531.1 })).toBe('Buy SPY at $531.10');
    expect(stockRuleName('take_profit', ['SPY', 'QQQ'], { risePct: 20 })).toBe('Take profit on SPY and QQQ at +20%');
    expect(stockRuleName('trailing_stop', ['A', 'B', 'C', 'D'], { trailPct: 12 })).toBe('Trailing stop on 4 stocks at 12%');
  });
  it('says what each does', () => {
    expect(stockRuleSummary('buy_the_dip', ['SPY'], dip.params)).toBe(
      'Buys with 25% of its cash when SPY closes 5% below its 20-day high, again every further 5%, up to 100%. Sells it all when it closes up 20% or down 10% from the average price paid.',
    );
    expect(stockRuleSummary('price_drop', ['AAPL', 'MSFT'], { usd: 250.5, dropPct: 5, windowDays: 5, maxRunsPer30d: 1, stopLossPct: 10 })).toBe(
      'Buys $250.50 of AAPL or MSFT when one closes 5% below its 5-day high, at most 1 time in 30 days for each stock. Sells each buy when it closes down 10%.',
    );
    expect(stockRuleSummary('buy_at_price', ['SPY'], { usd: 100, price: 531.1, stopLossPct: 8 })).toBe(
      'Buys $100 of SPY once, when it closes at $531.10 or lower. Sells it when it closes down 8%.',
    );
    expect(stockRuleSummary('take_profit', ['SPY'], { risePct: 20, sellPct: 25 })).toBe(
      'Sells 25% of your SPY shares when they close 20% above what you paid, and again at each further 20% rise.',
    );
    expect(stockRuleSummary('take_profit', ['SPY', 'QQQ'], { risePct: 20, sellPct: 100 })).toBe('Sells all of your SPY and QQQ shares when they close 20% above what you paid.');
    expect(stockRuleSummary('trailing_stop', ['SPY'], { trailPct: 12 })).toBe("Sells all your SPY shares when they close 12% below their highest close since you've held them.");
  });
  it('opens every setting a rule has, by its key, and changes no words', () => {
    for (const t of templates) {
      const params = Object.fromEntries(t.params.map((p) => [p.key, p.default ?? p.min]));
      const parts = summaryParts(stockRuleSummary(t.template, ['SPY'], params, tappable));
      expect(parts.map((p) => p.words).join('')).toBe(stockRuleSummary(t.template, ['SPY'], params));
      expect(new Set(parts.flatMap((p) => p.key ?? []))).toEqual(new Set([...t.params.map((p) => p.key), 'picked']));
    }
    expect(stockRuleSummary('trailing_stop', [], { trailPct: 12 })).toBe("Sells all the shares you pick when they close 12% below their highest close since you've held them.");
    expect(stockRuleSummary('buy_at_price', [], { usd: 100, stopLossPct: 8 })).toBe('Buys $100 of a stock you pick once, when it closes at a price you pick or lower. Sells it when it closes down 8%.');
  });
  it('writes a share price with 2 to 4 decimals', () => {
    expect([590.12, 1234.5, 0.0123, 531.108, 5].map(sharePriceText)).toEqual(['$590.12', '$1,234.50', '$0.0123', '$531.108', '$5.00']);
  });
});

describe('the form', () => {
  const dipForm = (over: Partial<StockRuleDraft> = {}): StockRuleDraft => ({ ...draftFor(tpl('buy_the_dip')), symbols: [spy], moneyText: '1000', ...over });
  it('starts each kind at its defaults, keeping the stocks picked (one for Buy at a price)', () => {
    const d = draftFor(tpl('buy_the_dip'));
    expect(d.texts).toEqual({ dropPct: '5', lookbackDays: '20', buyPctOfCash: '25', furtherDropPct: '5', maxPctOfCash: '100', stopLossPct: '10', takeProfitPct: '' });
    expect(draftFor(tpl('buy_at_price'), { symbols: [spy, aapl], moneyText: '500' })).toMatchObject({ symbols: [spy], moneyText: '500', texts: { usd: '100', price: '' } });
  });
  it('reads good settings as the API takes them', () => {
    const r = readStockRule(tpl('buy_the_dip'), dipForm({ texts: { ...dipForm().texts, takeProfitPct: '20' } }));
    expect(r.problem).toBeNull();
    expect(r.settings).toEqual({ template: 'buy_the_dip', symbols: ['SPY'], params: dip.params, allocationUsd: 1000 });
    const sells = readStockRule(tpl('trailing_stop'), { ...draftFor(tpl('trailing_stop')), symbols: [aapl], moneyText: '50' });
    expect(sells).toEqual({ settings: { template: 'trailing_stop', symbols: ['AAPL'], params: { trailPct: 10 }, allocationUsd: 0 }, problem: null });
  });
  it('gives each problem in the API’s words and order', () => {
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ symbols: [] })).problem).toBe('Pick at least one stock or fund for this rule.');
    expect(readStockRule(tpl('buy_at_price'), { ...draftFor(tpl('buy_at_price')), symbols: [spy, aapl], moneyText: '1000' }).problem).toBe(
      'Pick one stock or fund: this rule buys it at the price you pick.',
    );
    const many = Array.from({ length: 11 }, (_, i) => ({ ...spy, symbol: `S${i}` }));
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ symbols: many })).problem).toBe('A rule watches at most 10 stocks or funds.');
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ texts: { ...dipForm().texts, stopLossPct: '' } })).problem).toBe(
      'Every rule needs a stop-loss: pick how far below the buy price to sell (2% to 50%).',
    );
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ texts: { ...dipForm().texts, stopLossPct: '60' } })).problem).toBe('Stop-loss: type a number from 2% to 50%.');
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ texts: { ...dipForm().texts, lookbackDays: '4' } })).problem).toBe(
      'Look back: type a whole number from 5 trading days to 60 trading days.',
    );
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ texts: { ...dipForm().texts, maxPctOfCash: '20' } })).problem).toBe(
      'The most this rule may use must be at least the size of one buy.',
    );
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ moneyText: '' })).problem).toBe('Enter the money for this rule: at least $100.');
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ moneyText: '99' })).problem).toBe('Money for this rule starts at $100.');
    const atPrice = { ...draftFor(tpl('buy_at_price')), symbols: [spy], moneyText: '100' };
    expect(readStockRule(tpl('buy_at_price'), atPrice).problem).toBe('Type the price to buy at.');
    expect(readStockRule(tpl('buy_at_price'), { ...atPrice, texts: { ...atPrice.texts, price: '531.12345' } }).problem).toBe('Buy at: type a number from $0.01 to $1,000,000.');
    expect(readStockRule(tpl('buy_at_price'), { ...atPrice, texts: { ...atPrice.texts, price: '531.1', usd: '150' } }).problem).toBe(
      "The amount to buy can't be more than the money for this rule ($100).",
    );
  });
  it('keeps Training wheels to the funds on Osprey’s list for a rule that buys, never for one that only sells', () => {
    const access = { profile: training, guide, now: new Date('2026-11-30T13:00:00Z') }; // Steady, Training wheels
    expect(readStockRule(tpl('buy_the_dip'), dipForm({ symbols: [aapl] }), access).problem).toBe(
      'AAPL: Single stocks and other funds unlock at Balanced. Change your stock level or unlock God mode in Account.',
    );
    expect(readStockRule(tpl('buy_the_dip'), dipForm(), access).problem).toBeNull();
    expect(readStockRule(tpl('take_profit'), { ...draftFor(tpl('take_profit')), symbols: [aapl] }, access).problem).toBeNull();
  });
  it('adds a stock once, up to 10', () => {
    expect(ruleAddProblem([spy], 'spy', false)).toBe('In this rule');
    expect(ruleAddProblem(Array.from({ length: 10 }, (_, i) => ({ symbol: `S${i}` })), 'AAPL', false)).toBe('A rule watches at most 10 stocks or funds.');
    expect(ruleAddProblem([spy], 'AAPL', true)).toBeNull();
  });
  it('starts only with the free stock cash and, for Auto-trade, the permission', () => {
    const base = { buys: true, money: 1000, free: 8450, mode: 'approve' as const, permission: false };
    expect(ruleStartProblem(base)).toBeNull();
    expect(ruleStartProblem({ ...base, money: 9000 })).toBe('You have $8,450.00 of stock cash free.');
    expect(ruleStartProblem({ ...base, free: undefined })).toBe('Checking your free stock cash…');
    expect(ruleStartProblem({ ...base, buys: false, money: 0, free: undefined })).toBeNull();
    expect(ruleStartProblem({ ...base, mode: 'auto' })).toBe('Auto-trade needs the auto-trading permission. Turn it on in Account, or start with Approve each trade.');
    expect(ruleStartProblem({ ...base, mode: 'auto', permission: true })).toBeNull(); // any tier, Training wheels too
  });
});

describe('Test it first for a rule', () => {
  it('counts only a test of exactly these settings and money', () => {
    const settings = ruleTest.rule;
    expect(ruleTestState(undefined, settings)).toBe('none');
    expect(ruleTestState(ruleTest, { ...settings, symbols: ['vxus', 'spy'].reverse().map((s) => s.toUpperCase()) })).toBe('done');
    expect(ruleTestState(ruleTest, { ...settings, allocationUsd: 2000 })).toBe('stale');
    expect(ruleTestState(ruleTest, { ...settings, params: { ...settings.params, takeProfitPct: 20 } })).toBe('stale');
    expect(ruleTestState({ ...ruleTest, status: 'running' }, settings)).toBe('testing');
    expect(sameRule(settings, { ...settings, params: Object.fromEntries(Object.entries(settings.params).reverse()) })).toBe(true);
  });
});

describe('a rule’s status and page', () => {
  const now = new Date('2026-12-14T21:00:00Z');
  it('says where it stands', () => {
    const r = { ...dip, nextCheckAt: '2026-12-15T15:00:00Z' };
    expect(ruleStatusText(r, { now })).toBe('Next look: Tue 10:00 AM ET');
    expect(ruleStatusText({ ...r, nextCheckAt: now.toISOString() }, { now })).toBe('Looks now');
    expect(ruleStatusText({ ...r, waitingRebalanceId: 'r1' }, { now })).toBe('Wants to trade: approve on Home');
    expect(ruleStatusText(r, { now, placing: true })).toBe('Trading now');
    expect(ruleStatusText(r, { now, allPaused: true })).toBe('On hold: everything is paused');
    expect(ruleStatusText({ ...r, status: 'paused', pausedReason: 'user' }, { now })).toBe('Paused');
    expect(ruleStatusText({ ...r, status: 'stopped', pausedReason: 'disconnected' }, { now })).toBe('Stopped: your Alpaca account was disconnected');
    expect(ruleStatusText({ ...r, status: 'stopped', pausedReason: 'real_money_off' }, { now })).toBe('Stopped: real money was turned off');
    expect(ruleStatusText({ ...r, status: 'stopped', pausedReason: 'user' }, { now })).toBe('Deleted');
    expect(ruleStatusText({ ...r, status: 'stopped', pausedReason: null }, { now })).toBe('Deleted');
  });
  it('says why a stopped rule stopped', () => {
    expect(stoppedText({ pausedReason: 'disconnected' }, true)).toBe('Stopped when you disconnected your Alpaca account. Nothing was sold.');
    expect(stoppedText({ pausedReason: 'disconnected' }, false)).toBe('Stopped when you disconnected your Alpaca account. Nothing was sold.');
    expect(stoppedText({ pausedReason: 'real_money_off' }, true)).toBe('Stopped when real money was turned off. Nothing was sold: its shares stay in your real-money account.');
    expect(stoppedText({ pausedReason: null }, true)).toBe('Deleted. Nothing was sold: its shares and cash became yours.');
    expect(stoppedText({ pausedReason: 'user' }, false)).toBe('Deleted. Nothing was sold: your shares stay as they are.');
  });
  it('lists each open buy with the closes that sell it', () => {
    const own = { ...dip.lots[0], stopPrice: 540, takeProfitPrice: 720 };
    const line = '0.5 SPY bought at $600.00 on Nov 30 · stop-loss: sells after a close at or below $540.00 · take-profit: after a close at or above $720.00';
    expect(lotText(own, 10)).toBe(line);
    expect(openBuyTexts({ template: 'price_drop', params: { stopLossPct: 10 }, lots: [own] })).toEqual([line]);
    const lot = { ...dip.lots[1], qty: 0.41, buyPrice: 590.12, boughtOn: '2026-12-12', stopPrice: 531.108, takeProfitPrice: null };
    expect(lotText(lot, 10)).toBe('0.41 SPY bought at $590.12 on Dec 12 · stop-loss: sells after a close at or below $531.108');
    expect(lotText(lot)).toBe('0.41 SPY bought at $590.12 on Dec 12 · stop-loss: sells after a close at or below $531.108');
  });
  it('lists Buy the dip’s buys by stock, with the closes that sell all of it', () => {
    expect(openBuyTexts(dip)).toEqual(['SPY: 0.5 at $600.00 on Nov 30 and 0.25 at $560.00 on Nov 30. Sells it all after a close at or below $528.00 or at or above $704.00.']);
    const lots = [{ ...dip.lots[0], takeProfitPrice: null }];
    expect(openBuyTexts({ ...dip, lots })).toEqual(['SPY: 0.5 at $600.00 on Nov 30. Sells it all after a close at or below $528.00.']);
  });
  it('says when the closes that sell a buy are in prices after a split', () => {
    const lot = { ...dip.lots[1], qty: 0.42, buyPrice: 590.12, boughtOn: '2026-12-01', stopPrice: 265.554, takeProfitPrice: null };
    expect(lotText(lot, 10)).toBe('0.42 SPY bought at $590.12 on Dec 1 · stop-loss: sells after a close at or below $265.554 (prices after a split)');
    expect(lotText({ ...lot, takeProfitPrice: 354.072 }, 10)).toBe(
      '0.42 SPY bought at $590.12 on Dec 1 · stop-loss: sells after a close at or below $265.554 · take-profit: after a close at or above $354.072 (prices after a split)',
    );
  });
  it('warns that it is checked once a day, and that each trade waits for your OK', () => {
    const w = onceADayText({ buys: true, mode: 'approve' });
    expect(w.title).toBe('Checked once a day, after the close');
    expect(w.body).toBe(
      'This rule looks at each trading day’s closing price. Anything it decides is traded the next trading day, from 10:00 AM New York time. So a stop-loss isn’t instant: if a price falls fast during the day, or opens lower after news, the sale can come well below your stop-loss.',
    );
    expect(w.ask).toBe('Each trade waits for your OK until 15 minutes before the close. If you don’t approve a sale, the rule asks again the next trading day.');
    expect(onceADayText({ buys: true, mode: 'auto' }).ask).toBeNull();
    expect(onceADayText({ buys: false, mode: 'auto' }).body).toContain('So this rule’s sale isn’t instant');
    expect(checkedText(true)).toContain('A stop-loss sells the next trading day');
  });
  it('says what Delete changes: nothing is sold', () => {
    expect(deleteRuleText(dip, true)).toBe(
      'It stops for good and a trade waiting for your OK is cancelled. Nothing is sold: its 0.75 SPY and $560.00 cash become yours, but its stop-loss no longer watches them.',
    );
    expect(deleteRuleText({ holdings: [], cashUsd: 1000 }, true)).toBe('It stops for good and a trade waiting for your OK is cancelled. Nothing is sold: its $1,000.00 cash becomes free stock cash.');
    expect(deleteRuleText(takeProfit, false)).toBe('It stops for good. Your shares stay as they are.');
  });
  it('shows a book’s value, or your shares for a rule that only sells', () => {
    expect(ruleRowValue(dip, true)).toEqual({ top: '$1,010.00', bottom: '+$10.00', loss: false });
    expect(ruleRowValue({ valueUsd: 950, allocationUsd: 1000 }, true)).toEqual({ top: '$950.00', bottom: '−$50.00', loss: true });
    expect(ruleRowValue(takeProfit, false)).toEqual({ top: null, bottom: 'Your shares', loss: false });
  });
});
