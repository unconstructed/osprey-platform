import type { ActivityEntry, Fill, RiskLevel, RuleTemplate, TradeCoin } from '@osprey/shared';

import riskLevels from '../../../../../../packages/shared/risk-levels.json';
import ruleTemplates from '../../../../../../packages/shared/fixtures/api/rule-templates.json';
import {
  DEFAULT_LIMITS,
  changedParams,
  changedSettings,
  coinExits,
  defaultRuleName,
  defaultSettings,
  deleteRuleFacts,
  FEE_BUDGET_RANGE,
  feeBudgetText,
  feesText,
  fillsOf,
  initialParams,
  isCustom,
  levelFit,
  listText,
  lossLimitSteps,
  lowestFitting,
  mixPreview,
  nameChange,
  mixText,
  investedUsd,
  moneyMove,
  topUpText,
  modelRecord,
  nearPicks,
  numberProblem,
  ownMixKey,
  ownMixTargets,
  subscriptionCoins,
  paramHelp,
  paramRange,
  paramSteps,
  paramTexts,
  parseNumber,
  permissionNeed,
  readLimits,
  readRule,
  readSettings,
  pricePick,
  ruleBuys,
  ruleProblem,
  ruleSummary,
  ruleTiles,
  settingTexts,
  canSay,
  dipExample,
  simpleText,
  startingEntries,
  startingText,
  stopFacts,
  stopPrice,
  mixLine,
  mixName,
  stepShare,
  strategyDoes,
  typedShare,
  summaryParts,
  tappable,
} from '../logic';

const templates = ruleTemplates as RuleTemplate[];
const dip = templates.find((t) => t.template === 'buy_the_dip')!;
const drop = templates.find((t) => t.template === 'price_drop')!;
const atPrice = templates.find((t) => t.template === 'buy_at_price')!;
const takeProfit = templates.find((t) => t.template === 'take_profit')!;
const param = (t: RuleTemplate, key: string) => t.params.find((p) => p.key === key)!;

describe('levels', () => {
  it('give a mix the least risky level it fits, like the API', () => {
    const levels = riskLevels as RiskLevel[];
    expect(lowestFitting({ BTC: 0.1, ETH: 0.1 }, levels)).toBe('cash-first');
    expect(lowestFitting({ BTC: 0.24, ETH: 0.16 }, levels)).toBe('steady');
    expect(lowestFitting({ BTC: 0.64, ETH: 0.16 }, levels)).toBe('balanced');
    expect(lowestFitting({ BTC: 0.5, ETH: 0.5 }, levels)).toBe('bold');
    expect(lowestFitting({ BTC: 1 }, levels)).toBeNull();
    expect(lowestFitting({ SOL: 0.1 }, levels)).toBe('balanced');
    expect(lossLimitSteps({ drawdownBudgetPct: 15 })).toEqual([5, 10, 15]);
  });
});

describe('your own mix', () => {
  const levels = riskLevels as RiskLevel[];
  const own = { own: true, level: 'steady' as const, lossLimitOptions: [5, 10, 15, 20, 25, 30, 35] };
  it('takes any coins, and its level and loss limits from the mix', () => {
    expect(ownMixKey('AERO')).toBe('aeroPct');
    expect(ownMixTargets({ btcPct: 20, ethPct: 0, solPct: 15, bandPct: 10 })).toEqual({ BTC: 0.2, SOL: 0.15 });
    expect(subscriptionCoins({ own: true, coins: ['BTC', 'ETH', 'SOL'] }, { btcPct: 20, solPct: 15 })).toEqual(['BTC', 'SOL']);
    expect(subscriptionCoins({ own: false, coins: ['BTC', 'ETH'] }, { cryptoSharePct: 40 })).toEqual(['BTC', 'ETH']);
    expect(levelFit(own, { btcPct: 64, ethPct: 16 }, levels)).toEqual({ level: 'balanced', lossOptions: [5, 10, 15, 20, 25, 30, 35, 40, 45] });
    expect(levelFit(own, { btcPct: 20, aeroPct: 10 }, levels)).toMatchObject({ level: 'bold' });
    expect(levelFit(own, { btcPct: 100 }, levels)).toEqual({ level: null, problem: 'No risk level allows 100% BTC. Try less in any one coin.' });
    expect(levelFit(own, { btcPct: 60, ethPct: 50 }, levels)).toEqual({
      level: null,
      problem: 'Your coins add up to 110%. Keep them at 100% or less: the rest is cash.',
    });
    expect(levelFit(own, { btcPct: 0 }, undefined)).toEqual({ level: null, problem: 'Pick at least one coin for your mix.' });
    expect(levelFit(own, { btcPct: 25 }, undefined)).toEqual({ level: null, problem: 'Checking the risk levels…' });
    expect(levelFit({ ...own, own: false }, { btcPct: 100 }, undefined)).toEqual({ level: 'steady', lossOptions: own.lossLimitOptions });
  });
  it('suggests its level’s loss limit and a 1% fee budget until you type your own', () => {
    const fit = { level: 'steady' as const, lossOptions: [5, 10, 35] };
    expect(readLimits(fit, DEFAULT_LIMITS)).toEqual({ options: [5, 10, 35], suggested: 35, lossText: '35', lossLimit: 35, feeBudget: 1, problem: null, over: null, changed: false });
    expect(readLimits(fit, { loss: '35', fee: '1' }).changed).toBe(false); // typed, but the same
    expect(readLimits(fit, { loss: '20', fee: '1' })).toMatchObject({ lossLimit: 20, over: null, changed: true });
    expect(readLimits(fit, { loss: '50', fee: '2' })).toMatchObject({ feeBudget: 2, over: 'That loss limit is above the Steady level’s budget for falls, 35%.' });
    expect(readLimits(fit, { loss: '', fee: '1' }).problem).toMatch(/^Loss limit: /);
    expect(readLimits(fit, { loss: null, fee: '50' }).problem).toMatch(/^Fee budget: /);
    // A typed limit stays when the mix's level is unknown; without one there is nothing to suggest yet.
    expect(readLimits({ level: null, problem: '' }, { loss: '20', fee: '1' })).toMatchObject({ lossLimit: 20, problem: null });
    expect(readLimits({ level: null, problem: '' }, DEFAULT_LIMITS)).toMatchObject({ lossText: '', suggested: undefined, changed: false });
  });
  it('is always decided by the strategy engine, which buys the mix within a minute', () => {
    expect(isCustom({ own: true, settings: [] }, {})).toBe(true);
    expect(startingText({ modelAccount: null, own: true }, true, false)).toBe('The strategy engine buys your mix within a minute, at the prices then.');
  });
});

describe('strategy settings', () => {
  const strategy = {
    own: false,
    settings: [
      { key: 'cryptoSharePct', label: 'Crypto share', help: '', unit: '%' as const, options: [20, 40, 60], default: 40, min: 5, max: 80 },
      { key: 'bandPct', label: 'Drift band', help: '', unit: '%' as const, options: [30, 50], default: 30, min: 5, max: 100 },
    ],
  };
  it('take any typed whole number in the range, and say what is wrong otherwise', () => {
    expect(parseNumber('37', { min: 5, max: 80 })).toBe(37);
    expect(parseNumber(' 37% ', { min: 5, max: 80 })).toBe(37);
    for (const bad of ['', 'abc', '4', '81', '37.5', '-3', '1e2']) expect(parseNumber(bad, { min: 5, max: 80 })).toBeNull();
    expect(parseNumber('7.5', { min: 1, max: 95, decimals: 1 })).toBe(7.5);
    expect(parseNumber('7.25', { min: 1, max: 95, decimals: 1 })).toBeNull();
    expect(numberProblem('81', { min: 5, max: 80 }, '%')).toBe('Type a whole number from 5% to 80%.');
    expect(numberProblem('37', { min: 5, max: 80 }, '%')).toBeNull();
    // the dip buyer's stop-loss: 0 turns it off, any other value is at least 2% (owner, 2026-12-06)
    expect(parseNumber('0', { min: 2, max: 50, off: true })).toBe(0);
    expect(parseNumber('1', { min: 2, max: 50, off: true })).toBeNull();
    expect(parseNumber('0', { min: 2, max: 50 })).toBeNull();
    expect(numberProblem('1', { min: 2, max: 50, off: true }, '%')).toBe('Type a whole number from 2% to 50%, or 0 for off.');
    expect(readSettings(strategy, settingTexts({ cryptoSharePct: 37, bandPct: 30 }))).toEqual({ values: { cryptoSharePct: 37, bandPct: 30 }, problem: null });
    // a field that can't be read: the preview falls back, and the form says which one
    expect(readSettings(strategy, { cryptoSharePct: '500', bandPct: '30' }, { cryptoSharePct: 60 })).toEqual({
      values: { cryptoSharePct: 60, bandPct: 30 },
      problem: 'Crypto share: type a whole number from 5% to 80%.',
    });
  });
  it('draw what the strategy would hold, inside its level', () => {
    const steady = { minCashPct: 20, maxCoinPct: 60 };
    const mix = mixPreview({ own: false, coins: ['BTC', 'ETH'] }, { cryptoSharePct: 40, btcSplitPct: 60 }, steady);
    expect(mix.parts.map((p) => [p.key, Math.round(p.share * 100)])).toEqual([['BTC', 24], ['ETH', 16]]);
    // 100% BTC at Steady: capped at 60% in one coin
    expect(mixPreview({ own: false, coins: ['BTC', 'ETH'] }, { cryptoSharePct: 80, btcSplitPct: 100 }, steady).parts).toEqual([{ key: 'BTC', label: 'BTC', share: 0.6 }]);
    // your own mix: its coins in our order, and no level's limits
    const own = mixPreview({ own: true, coins: ['BTC', 'ETH', 'SOL'] }, { solPct: 30, btcPct: 50, ethPct: 0 }, steady);
    expect(own.parts).toEqual([{ key: 'BTC', label: 'BTC', share: 0.5 }, { key: 'SOL', label: 'SOL', share: 0.3 }]);
    // past 100% it is drawn as typed, not scaled: the form says why it can't start
    expect(mixPreview({ own: true, coins: ['BTC', 'ETH'] }, { btcPct: 60, ethPct: 50 }).parts.map((p) => p.share)).toEqual([0.6, 0.5]);
    expect(mixPreview({ own: true, coins: ['BTC'] }, { btcPct: 100 }, steady).parts[0]?.share).toBe(1);
    const dip = mixPreview({ own: false, coins: ['BTC'] }, { dropPct: 3, buySharePct: 90 }, { minCashPct: 10, maxCoinPct: 70 });
    expect(dip.caption).toBe('All cash while it waits. The most it buys');
    expect(dip.parts).toEqual([{ key: 'BTC', label: 'BTC', share: 0.7 }]);
    const top = mixPreview({ own: false, coins: ['BTC', 'ETH', 'SOL', 'LINK'] }, { topK: 3 }, { minCashPct: 0, maxCoinPct: 70 });
    expect(top.parts.map((p) => p.label)).toEqual(['No. 1', 'No. 2', 'No. 3']);
    expect(top.parts[0]?.share).toBeCloseTo(1 / 3);
  });
  it('start at the defaults, and know when they are custom', () => {
    expect(defaultSettings(strategy)).toEqual({ cryptoSharePct: 40, bandPct: 30 });
    expect(isCustom(strategy, { cryptoSharePct: 40, bandPct: 30 })).toBe(false);
    expect(isCustom(strategy, { cryptoSharePct: 60, bandPct: 30 })).toBe(true);
  });
  it('send only what changed', () => {
    expect(changedSettings({ cryptoSharePct: 40, bandPct: 30 }, { cryptoSharePct: 60, bandPct: 30 })).toEqual({ cryptoSharePct: 60 });
  });
});

describe('the auto-trading permission a subscription needs', () => {
  it('says when there is none, or which coins it lacks', () => {
    expect(permissionNeed(['BTC'], { status: 'none', allowedCoins: ['BTC', 'ETH', 'USDC'] })).toEqual({ kind: 'none' });
    expect(permissionNeed(['BTC'], { status: 'revoked', allowedCoins: ['BTC'] })).toEqual({ kind: 'none' });
    expect(permissionNeed(['BTC', 'SOL', 'LINK'], { status: 'active', allowedCoins: ['BTC', 'ETH', 'USDC'] })).toEqual({ kind: 'coins', coins: ['SOL', 'LINK'] });
    expect(permissionNeed(['BTC', 'ETH'], { status: 'active', allowedCoins: ['BTC', 'ETH', 'USDC'] })).toBeNull();
  });
  it('lists items in words', () => {
    expect(listText(['BTC', 'ETH', 'SOL'])).toBe('BTC, ETH and SOL');
    expect(listText(['BTC'])).toBe('BTC');
    expect(listText(['BTC', 'ETH'], 'or')).toBe('BTC or ETH');
  });
});

describe('the model account', () => {
  it('reads as value against start, worst fall and since when', () => {
    const r = modelRecord({
      startedAt: '2026-11-29T12:00:00Z',
      startUsd: 10000,
      valueUsd: 9650.2,
      returnPct: -3.5,
      maxDrawdownPct: 5.4,
      targets: {},
      updatedAt: '2026-11-30T12:00:00Z',
      series: [],
    });
    expect(r).toMatchObject({ value: '$9,650.20', change: '−$349.80', changePct: '−3.50%', maxFall: '5.4%', down: true });
    expect(r.since).toMatch(/Nov 2026$/);
  });
  it('says its mix with the cash left over', () => {
    expect(mixText({ BTC: 0.24, ETH: 0.16 })).toBe('24% BTC, 16% ETH, 60% cash');
    expect(mixText({})).toBe('All cash');
  });
  it('says the starting position is taken on resume when everything is paused', () => {
    expect(startingText({ modelAccount: null, own: false }, false, true)).toMatch(/takes its starting position at today's prices when you resume/);
  });
});

describe('rule settings', () => {
  it('offer quick picks inside the range, with our starting value in', () => {
    expect(paramSteps(param(dip, 'lookbackDays'))).toEqual([1, 2, 3, 5, 7]);
    expect(paramSteps(param(dip, 'stopLossPct'))).toEqual([2, 3, 5, 10, 15, 20, 30, 50]); // every exit at least 2% (owner, 2026-12-06)
    expect(paramSteps(param(drop, 'maxRunsPer30d'))).toEqual([1, 2, 4, 8, 15, 30]);
    expect(paramSteps({ ...param(dip, 'dropPct'), default: 7 })).toContain(7);
  });
  it('take any typed value in the range: one decimal for percents, whole numbers for days, hours and counts', () => {
    expect(paramRange(param(dip, 'dropPct'))).toEqual({ min: 1, max: 50, decimals: 1 });
    expect(paramRange(param(dip, 'lookbackDays'))).toEqual({ min: 1, max: 7, decimals: 0 });
    expect(paramRange(param(drop, 'windowHours')).decimals).toBe(0);
    expect(paramRange(param(drop, 'maxRunsPer30d')).decimals).toBe(0);
    const btc: TradeCoin[] = ['BTC'];
    const base = {};
    const start = initialParams(dip);
    const texts = paramTexts(dip, start);
    expect(texts).toEqual({ dropPct: '5', lookbackDays: '7', buyPctOfCash: '10', furtherDropPct: '5', maxPctOfCash: '30', stopLossPct: '10', takeProfitPct: '' });
    expect(readRule(dip, btc, start, texts)).toEqual({ params: start, problem: null });
    // typed values replace what was there; an empty take-profit is off, a typed one is sent
    const typed = readRule(dip, btc, start, { ...texts, dropPct: '7.5', stopLossPct: '12', takeProfitPct: '9' });
    expect(typed.problem).toBeNull();
    expect(typed.params).toEqual({ ...start, dropPct: 7.5, stopLossPct: 12, takeProfitPct: 9 });
    expect(readRule(dip, btc, { ...start, takeProfitPct: 9 }, texts).params).toEqual(start);
    // what can't be read is said, and never sent as something else
    expect(readRule(dip, btc, base, { ...texts, dropPct: '60' }).problem).toBe('First fall: type a number from 1% to 50%.');
    expect(readRule(dip, btc, base, { ...texts, lookbackDays: '2.5' }).problem).toBe('Look back: type a whole number from 1 day to 7 days.');
    expect(readRule(dip, btc, base, { ...texts, dropPct: '' }).problem).toBe('First fall: type a number from 1% to 50%.');
    expect(readRule(dip, btc, base, { ...texts, takeProfitPct: 'abc' }).problem).toBe('Take profit: type a number from 2% to 100%.');
    expect(readRule(dip, btc, base, { ...texts, stopLossPct: '' }).problem).toBe('Set a stop-loss: every rule needs one.');
    expect(readRule(dip, btc, base, { ...texts, stopLossPct: '0' }).problem).toBe('Stop-loss: type a number from 2% to 50%.');
    expect(readRule(dip, btc, base, { ...texts, buyPctOfCash: '40' }).problem).toMatch(/at least the size of one buy/);
    expect(readRule(dip, [], start, texts).problem).toBe('Pick at least one coin.');
    // the amount stays in `base`: a missing one is asked for
    const dropTexts = paramTexts(drop, initialParams(drop));
    expect(dropTexts.usd).toBeUndefined();
    expect(readRule(drop, ['ETH', 'SOL'], initialParams(drop), dropTexts).problem).toBeNull();
    expect(readRule(drop, ['ETH'], {}, dropTexts).problem).toBe('Set amount.');
  });
  it('need a coin and a stop-loss, and say why', () => {
    const ok = { dropPct: 5, lookbackDays: 7, buyPctOfCash: 10, furtherDropPct: 5, maxPctOfCash: 30, stopLossPct: 10 };
    expect(ruleProblem(dip, ['BTC'], ok)).toBeNull();
    expect(ruleProblem(dip, [], ok)).toBe('Pick at least one coin.');
    const { stopLossPct: _sl, ...noStop } = ok;
    expect(ruleProblem(dip, ['BTC'], noStop)).toBe('Set a stop-loss: every rule needs one.');
    expect(ruleProblem(dip, ['BTC'], { ...ok, maxPctOfCash: 5 })).toMatch(/at least the size of one buy/);
  });
  it('read as one line', () => {
    const dropParams = { usd: 50, dropPct: 5, windowHours: 24, maxRunsPer30d: 1, stopLossPct: 10, takeProfitPct: 8 };
    expect(ruleSummary('price_drop', dropParams, ['ETH'])).toBe(
      'Buys $50 of ETH when it falls 5% within 24 hours, at most 1 time in 30 days. Sells each buy when it’s up 8% or down 10%.',
    );
    // several coins: each has its own count or cap, in the same words as the API's ledger
    expect(ruleSummary('price_drop', dropParams, ['BTC', 'ETH', 'SOL'])).toBe(
      'Buys $50 of BTC, ETH or SOL when one falls 5% within 24 hours, at most 1 time in 30 days for each coin. Sells each buy when it’s up 8% or down 10%.',
    );
    const dipParams = { dropPct: 5, lookbackDays: 1, buyPctOfCash: 10, furtherDropPct: 5, maxPctOfCash: 25, stopLossPct: 30 };
    expect(ruleSummary('buy_the_dip', dipParams, ['BTC', 'ETH'])).toBe(
      'Buys 10% of free cash when BTC or ETH is 5% below its 1-day high, again every further 5%, up to 25% for each coin. Sells all of a coin when it’s down 30% from the average price paid.',
    );
  });
  it('are named as the API names them', () => {
    expect(defaultRuleName('buy_the_dip', {}, ['BTC'])).toBe('Buy the BTC dip');
    expect(defaultRuleName('buy_the_dip', {}, ['BTC', 'ETH'])).toBe('Buy the BTC and ETH dip');
    expect(defaultRuleName('buy_the_dip', {}, ['BTC', 'ETH', 'SOL', 'XRP'])).toBe('Buy the dip in 4 coins');
    expect(defaultRuleName('price_drop', { dropPct: 5 }, ['BTC', 'ETH', 'SOL'])).toBe('Buy BTC, ETH and SOL after a 5% drop');
    expect(defaultRuleName('price_drop', { dropPct: 5 }, ['BTC', 'ETH', 'SOL', 'XRP'])).toBe('Buy any of 4 coins after a 5% drop');
    expect(defaultRuleName('buy_at_price', { price: 58900.5 }, ['BTC'])).toBe('Buy BTC at $58,900.5');
    expect(defaultRuleName('buy_at_price', { price: 0.1651 }, ['XRP'])).toBe('Buy XRP at $0.1651');
    expect(defaultRuleName('take_profit', { risePct: 20 }, ['BTC', 'ETH'])).toBe('Take profit on BTC and ETH at +20%');
    expect(defaultRuleName('trailing_stop', { trailPct: 7.5 }, ['BTC', 'ETH', 'SOL', 'XRP'])).toBe('Trailing stop on 4 coins at 7.5%');
  });
  it('buy at a price: one coin, a price typed or picked below the live one', () => {
    expect([atPrice.buys, atPrice.oneCoin, takeProfit.buys, takeProfit.oneCoin]).toEqual([true, true, false, false]);
    expect([ruleBuys('buy_at_price'), ruleBuys('take_profit'), ruleBuys('trailing_stop')]).toEqual([true, false, false]);
    const price = param(atPrice, 'price');
    expect(paramRange(price).decimals).toBe(6);
    expect(paramSteps(price)).toEqual([]);
    expect(pricePick(62000, 5)).toBe(58900);
    expect(pricePick(0.18342, 10)).toBe(0.1651);
    const texts = paramTexts(atPrice, initialParams(atPrice));
    expect(texts.price).toBe('');
    expect(readRule(atPrice, ['BTC'], { usd: 100 }, texts).problem).toBe('Type the price to buy at.');
    expect(readRule(atPrice, ['BTC'], { usd: 100 }, { ...texts, price: '0.1234567' }).problem).toBe(
      'Buy at: type a number from $0.000001 to $10,000,000.',
    );
    expect(readRule(atPrice, ['BTC'], { usd: 100 }, { ...texts, price: '58900.5' })).toEqual({
      params: { usd: 100, price: 58900.5, stopLossPct: 10 },
      problem: null,
    });
    expect(ruleProblem(atPrice, ['BTC', 'ETH'], { usd: 100, price: 5, stopLossPct: 10 })).toBe('Pick one coin.');
    expect(ruleSummary('buy_at_price', { usd: 100, price: 58900, stopLossPct: 10 }, ['BTC'])).toBe(
      'Buys $100 of BTC once, when its price is $58,900 or lower. Sells it when it’s down 10%.',
    );
  });
  it('take profit and trailing stop: sell what you hold, no stop-loss', () => {
    expect(readRule(takeProfit, ['BTC'], {}, paramTexts(takeProfit, initialParams(takeProfit)))).toEqual({
      params: { risePct: 20, sellPct: 25 },
      problem: null,
    });
    expect(paramRange(param(takeProfit, 'risePct')).min).toBe(2); // every exit at least 2% (owner, 2026-12-06)
    expect(ruleSummary('take_profit', { risePct: 20, sellPct: 25 }, ['BTC'])).toBe(
      'Sells 25% of the BTC you hold when it is 20% above what you paid, and again at each further 20% rise.',
    );
    expect(ruleSummary('trailing_stop', { trailPct: 10 }, ['BTC', 'ETH'])).toBe(
      'Sells all the BTC or ETH you hold when one falls 10% from its highest price since you bought it for each coin.',
    );
  });
  it('lay their settings out: what they buy first, then the limit and the exits', () => {
    const keys = (t: RuleTemplate) => [ruleTiles(t).main.map((p) => p.key), ruleTiles(t).exits.map((p) => p.key)];
    expect(keys(dip)).toEqual([['lookbackDays', 'dropPct', 'buyPctOfCash', 'furtherDropPct'], ['maxPctOfCash', 'takeProfitPct', 'stopLossPct']]);
    expect(keys(atPrice)).toEqual([['usd', 'price'], ['takeProfitPct', 'stopLossPct']]);
    expect(keys(takeProfit)).toEqual([['risePct', 'sellPct'], []]);
    // every setting of every kind has a line for its sheet
    for (const t of templates) for (const p of t.params) expect(paramHelp(p.key, 'coin')).not.toBe('');
    expect(paramHelp('stopLossPct', 'coin', 'buy_the_dip')).toMatch(/^Sells all of a coin once .* from the average price paid\./);
    expect(paramHelp('stopLossPct', 'coin', 'price_drop')).toMatch(/^Sells a buy once/);
  });
  it('offer a few picks around ours', () => {
    expect(nearPicks([1, 2, 3, 5, 8, 10, 15, 20], 5)).toEqual([2, 3, 5, 8, 10]);
    expect(nearPicks([1, 2, 3, 5, 8, 10], 1)).toEqual([1, 2, 3, 5, 8]);
    expect(nearPicks([1, 2, 3, 5, 8, 10], 10)).toEqual([2, 3, 5, 8, 10]);
    expect(nearPicks([24, 72, 168], 72)).toEqual([24, 72, 168]);
    expect(nearPicks([])).toEqual([]);
  });
  it('send changes, and null for a setting turned off', () => {
    expect(changedParams({ dropPct: 5, stopLossPct: 10, takeProfitPct: 5 }, { dropPct: 7, stopLossPct: 10 })).toEqual({ dropPct: 7, takeProfitPct: null });
    expect(stopPrice(100, 10)).toBeCloseTo(90);
  });
});

describe('activity', () => {
  const fill = (over: Partial<Fill>): Fill => ({
    id: 'f',
    at: '2026-11-30T12:00:00Z',
    coin: 'BTC',
    side: 'buy',
    qty: 1,
    price: 1,
    usd: 1,
    fee: 0,
    source: 'strategy',
    why: '',
    subscriptionId: null,
    ruleId: null,
    ...over,
  });
  const entry = (over: Partial<ActivityEntry>): ActivityEntry => ({
    id: Math.random().toString(),
    at: '2026-11-30T12:00:00Z',
    kind: 'trade',
    title: '',
    detail: '',
    why: null,
    fill: null,
    amountUsd: null,
    ...over,
  });
  const list = [
    entry({ kind: 'trade', fill: fill({ subscriptionId: 's1' }) }),
    entry({ kind: 'blocked', why: 'Starting position: 30% BTC' }),
    entry({ kind: 'blocked', why: 'Something else' }),
    entry({ kind: 'trade', fill: fill({ subscriptionId: 's2' }) }),
    entry({ kind: 'trade', at: '2026-11-30T11:00:00Z', fill: fill({ subscriptionId: 's1' }) }),
    entry({ kind: 'trade', fill: fill({ ruleId: 'r1' }) }),
  ];
  it('finds what a new subscription’s starting position became', () => {
    expect(startingEntries(list, { id: 's1', createdAt: '2026-11-30T12:00:00Z' })).toHaveLength(2);
  });
  it('finds the trades of one subscription or rule', () => {
    expect(fillsOf(list, { subscriptionId: 's1' })).toHaveLength(2);
    expect(fillsOf(list, { ruleId: 'r1' })).toHaveLength(1);
  });
});

describe('what a destructive confirm says', () => {
  it('stopping a strategy hands back its cash and coins, nothing sold', () => {
    expect(stopFacts({ cash: 400, qty: { BTC: 0.0041, ETH: 0 } })).toBe(
      'It stops trading for good. Its $400.00 cash and 0.0041 BTC go back to your free pool; nothing is sold. Approvals it was waiting on are cancelled.',
    );
    expect(stopFacts({ cash: 1000, qty: {} })).toMatch(/^It stops trading for good\. Its \$1,000\.00 cash goes back/);
  });
  it('deleting a rule keeps its lots, which its stop-loss stops watching', () => {
    const dipRule = { template: 'buy_the_dip' as const };
    expect(deleteRuleFacts({ ...dipRule, lots: [] })).toMatch(/holds no open lots/);
    const lot = { coin: 'BTC' as const, qty: 0.001, buyPrice: 90000, at: '2026-12-01T00:00:00Z' };
    expect(deleteRuleFacts({ ...dipRule, lots: [lot] })).toMatch(/Its open lot \(0\.001 BTC\) stay.*watches it\.$/);
    expect(deleteRuleFacts({ ...dipRule, lots: [lot, lot] })).toMatch(/Its 2 open lots \(0\.002 BTC\) stay.*watches them\.$/);
    // a rule that only sells holds no lots: nothing is sold
    expect(deleteRuleFacts({ template: 'trailing_stop', lots: [] })).toMatch(/It sells nothing: your coins stay as they are\.$/);
  });
});

describe('coinExits', () => {
  it('gives each coin one set of prices, from the average paid by quantity', () => {
    const at = '2026-12-24T12:00:00Z';
    const lots = [
      { coin: 'BTC' as const, qty: 0.01, buyPrice: 100_000, at },
      { coin: 'ETH' as const, qty: 1, buyPrice: 4_000, at },
      { coin: 'BTC' as const, qty: 0.03, buyPrice: 80_000, at },
    ];
    const [btc, eth] = coinExits({ lots, params: { stopLossPct: 10, takeProfitPct: 20 } });
    expect(btc.coin).toBe('BTC');
    expect(btc.average).toBeCloseTo(85_000, 6);
    expect(btc.stop).toBeCloseTo(76_500, 6);
    expect(btc.take).toBeCloseTo(102_000, 6);
    expect(eth.stop).toBeCloseTo(3_600, 6);
    expect(coinExits({ lots, params: { stopLossPct: 10 } })[0].take).toBeNull();
  });
});

describe('dipExample', () => {
  const dip = { own: false, coins: ['BTC' as const] };
  const level = { minCashPct: 10, maxCoinPct: 70 };
  it('says the dip buyer’s share in dollars of what is put in, capped by its level', () => {
    const v = { dropPct: 3, lookbackHours: 24, buySharePct: 10, takeProfitPct: 3, stopLossPct: 0 };
    expect(dipExample(v, mixPreview(dip, v, level))).toBe('Put in $1,000: every time BTC falls 3% from its 24-hour high, it buys $100, up to $700. It sells it all when BTC is 3% above the average price paid.');
    const more = { ...v, lookbackHours: 72, buySharePct: 100, stopLossPct: 5 };
    expect(dipExample(more, mixPreview(dip, more, level), 250)).toBe('You put in $250: every time BTC falls 3% from its 3-day high, it buys $175, once. It sells it all when BTC is 3% above the average price paid, or down 5%.');
    expect(dipExample({ topK: 3 }, { caption: '', parts: [] })).toBeNull();
  });
});

describe('the coin list of your own mix', () => {
  it('says the mix in one line', () => {
    const mix = (['BTC', 'ETH', 'SOL', 'XRP', 'ADA'] as const).map((coin, i) => ({ coin, pct: 30 - i * 5 }));
    const line = (n: number) => mixLine(mix.slice(0, n)).replace(/\u00a0/g, ' ');
    expect(line(1)).toBe('BTC 30');
    expect(line(4)).toBe('BTC 30 · ETH 25 · SOL 20 · XRP 15');
    expect(line(5)).toBe('BTC 30 · ETH 25 · SOL 20 · +2');
    expect(mixLine(mix)).toContain('BTC\u00a030\u00a0· ETH'); // a line breaks between coins, never inside one
  });
  it('steps a share by 5, from 0 to 100', () => {
    expect([0, 5, 12, 40, 98, 100].map((p) => stepShare(p, 1))).toEqual([5, 10, 15, 45, 100, 100]);
    expect([0, 3, 5, 12, 40, 100].map((p) => stepShare(p, -1))).toEqual([0, 0, 0, 10, 35, 95]);
  });
  it('names your own mix, and sends a name only when it changed', () => {
    const unnamed = 'Your own mix';
    expect([mixName('  Rainy   day ', unnamed), mixName('  ', unnamed)]).toEqual(['Rainy day', unnamed]);
    expect(nameChange('Rainy day', unnamed, unnamed)).toBe('Rainy day');
    expect(nameChange(' Rainy  day ', 'Rainy day', unnamed)).toBeNull();
    expect(nameChange('', 'Rainy day', unnamed)).toBe(''); // takes it off
    expect([nameChange('', unnamed, unnamed), nameChange(unnamed, unnamed, unnamed)]).toEqual([null, null]);
  });

  it('reads a typed share as a whole percent, 100 at most, and never as another number', () => {
    expect(['', '0', '07', '12.', '40%', '250'].map(typedShare)).toEqual([0, 0, 7, 12, 40, 100]);
    expect(['2.5', '2,5', '2.4', '.', '99.6'].map(typedShare)).toEqual([3, 3, 2, 0, 100]); // not 25
    expect(['-5', 'abc', '1e2', '1.2.3'].map(typedShare)).toEqual([null, null, null, null]);
  });
});

describe('what a strategy does', () => {
  const level = { minCashPct: 10, maxCoinPct: 70 };
  const own = { own: false, summary: 'Its own words.' };
  it('says a mix’s shares, its cash and when it trades back', () => {
    const preview = { caption: '', parts: [{ label: 'BTC', share: 0.25 }, { label: 'ETH', share: 0.15 }] } as never;
    expect(strategyDoes(own, { bandPct: 5 }, preview)).toBe('Keeps 25% BTC, 15% ETH and 60% cash. When a coin drifts more than 5% from its share, it trades back.');
  });
  it('uses the dip buyer’s own example', () => {
    const v = { dropPct: 3, buySharePct: 10, takeProfitPct: 3, stopLossPct: 0 };
    const preview = mixPreview({ own: false, coins: ['BTC' as const] }, v, level);
    expect(strategyDoes(own, v, preview, 250)).toBe(dipExample(v, preview, 250));
  });
  it('says how the momentum strategy picks', () => {
    const v = { topK: 2, lookbackHours: 168, rotateHours: 24 };
    const two = { caption: '', parts: [{ label: '1st', share: 0.4 }, { label: '2nd', share: 0.4 }] } as never;
    expect(strategyDoes(own, v, two)).toBe(
      'Holds the 2 coins that rose most in the last 7 days, in equal parts, and looks again every 24 hours. A falling coin’s part stays in cash.',
    );
  });
  it('waits for coins in your own mix', () => {
    expect(strategyDoes({ own: true, summary: '' }, {}, { caption: '', parts: [] })).toBe('All cash until you pick your coins.');
    expect(strategyDoes(own, {}, { caption: '', parts: [] })).toBe('Its own words.');
  });
});

describe('the words that open a setting', () => {
  const wordsOf = (summary: string) => Object.fromEntries(summaryParts(summary).flatMap((p) => (p.key ? [[p.key, p.words]] : [])));
  const said = (summary: string) => summaryParts(summary).map((p) => p.words).join('');

  it('marks a strategy’s settings, and changes none of its words', () => {
    const level = { minCashPct: 10, maxCoinPct: 70 };
    const dip = { dropPct: 3, lookbackHours: 24, buySharePct: 10, takeProfitPct: 3, stopLossPct: 5 };
    const preview = mixPreview({ own: false, coins: ['BTC'] }, dip, level);
    const s = { own: false, summary: '' };
    const marked = strategyDoes(s, dip, preview, 250, tappable);
    expect(said(marked)).toBe(strategyDoes(s, dip, preview, 250));
    expect(wordsOf(marked)).toEqual({ money: '$250', dropPct: '3%', lookbackHours: '24-hour', buySharePct: '$25', takeProfitPct: '3%', stopLossPct: '5%' });

    const steady = { cryptoSharePct: 40, btcSplitPct: 60, bandPct: 20 };
    expect(wordsOf(strategyDoes(s, steady, mixPreview({ own: false, coins: ['BTC', 'ETH'] }, steady), null, tappable))).toEqual({ btcSplitPct: '16% ETH', cryptoSharePct: '60% cash', bandPct: '20%' });
    const own = { btcPct: 30, solPct: 20, bandPct: 25 };
    // Your own mix: each coin opens the one list.
    expect(strategyDoes({ own: true, summary: '' }, own, mixPreview({ own: true, coins: ['BTC', 'SOL'] }, own), null, tappable)).toMatch(
      /^Keeps \[\[picked\|30% BTC\]\], \[\[picked\|20% SOL\]\] and 50% cash\. .*\[\[bandPct\|25%\]\]/,
    );
    expect(wordsOf(strategyDoes({ own: true, summary: '' }, {}, { caption: '', parts: [] }, null, tappable))).toEqual({ picked: 'pick your coins' });
  });

  it('opens every setting a rule has, by its key', () => {
    for (const t of (ruleTemplates as RuleTemplate[])) {
      const params = Object.fromEntries(t.params.map((p) => [p.key, p.default ?? p.min]));
      const marked = ruleSummary(t.template, params, ['BTC', 'ETH'], tappable);
      expect(said(marked)).toBe(ruleSummary(t.template, params, ['BTC', 'ETH']));
      expect(Object.keys(wordsOf(marked)).sort()).toEqual([...t.params.map((p) => p.key), 'picked'].sort());
    }
  });

  it('says a rule before its coin and price are picked, but not without a setting', () => {
    const t = (ruleTemplates as RuleTemplate[]).find((x) => x.template === 'buy_at_price')!;
    expect(canSay(t, { usd: 100, stopLossPct: 10 })).toBe(true);
    expect(canSay(t, { usd: 100 })).toBe(false);
    expect(ruleSummary('buy_at_price', { usd: 100, stopLossPct: 10 }, [])).toBe('Buys $100 of a coin you pick once, when it falls to a price you pick. Sells it when it’s down 10%.');
    expect(ruleSummary('trailing_stop', { trailPct: 10 }, [])).toBe('Sells all the coin you pick when it falls 10% from its highest price since you bought it.');
  });
});

describe('simpleText', () => {
  it('says in words what the simple subscribe form starts with', () => {
    expect(simpleText(35)).toBe('Our recommended settings. It asks before every trade. It pauses if it falls 35% from its peak.');
    expect(simpleText(null)).toBe('Our recommended settings. It asks before every trade.');
  });
});


describe("fees beside a strategy's gain", () => {
  it('say what its trades paid in the last 30 days, and what share of its money that is', () => {
    expect(feesText(1.2, 1000)).toBe('Fees, last 30 days: $1.20 (0.1% of its money)');
    expect(feesText(8.4, 1000)).toBe('Fees, last 30 days: $8.40 (0.8% of its money)');
    expect(feesText(0.03, 1000)).toBe('Fees, last 30 days: $0.03 (under 0.1% of its money)');
    expect(feesText(1.2, null)).toBe('Fees, last 30 days: $1.20');
    expect(feesText(0, 1000)).toBe('Fees, last 30 days: none');
  });

  it('says the fee budget, and once used up that it buys at most once a week and from when', () => {
    const sub = { fees30dUsd: 1.2, feeBudgetPct: 1, feeBudgetUsd: 10, nextBuyAt: null };
    expect(feeBudgetText(sub)).toEqual({ text: 'Fee budget: $10.00, 1% of its money, in any 30 days', slowed: false });
    expect(feeBudgetText({ ...sub, fees30dUsd: 10.5, nextBuyAt: '2026-12-13T12:00:00Z' })).toEqual({
      text: 'Fee budget used up ($10.00, 1% of its money): it buys at most once a week until its fees are back under it. Sells always go through. Its next buy can be from 13 Dec 2026.',
      slowed: true,
    });
    expect(feeBudgetText({ ...sub, fees30dUsd: 10, feeBudgetPct: 0.5 }).text).toBe('Fee budget used up ($10.00, 0.5% of its money): it buys at most once a week until its fees are back under it. Sells always go through.');
    expect(parseNumber('0.5', FEE_BUDGET_RANGE)).toBe(0.5);
    expect(parseNumber('0.05', FEE_BUDGET_RANGE)).toBeNull();
    expect(parseNumber('11', FEE_BUDGET_RANGE)).toBeNull();
    expect(numberProblem('', FEE_BUDGET_RANGE, '%')).toBe('Type a number from 0.1% to 10%.');
  });
});

describe('a strategy’s money', () => {
  const m = { putIn: 1000, cash: 400, free: 250, min: 10 };
  it('adds at most the free cash', () => {
    expect(moneyMove('add', m)).toEqual({ max: 250, hint: 'You have $250.00 free.' });
    expect(moneyMove('add', { ...m, free: undefined }).max).toBeUndefined();
  });
  it('takes out at most its cash, and leaves the minimum', () => {
    expect(moneyMove('takeOut', m).max).toBe(400);
    expect(moneyMove('takeOut', { ...m, cash: 1000 }).max).toBe(990);
    expect(moneyMove('takeOut', { ...m, putIn: 5 }).max).toBe(0);
  });
  it('splits its value into what is invested and its cash', () => {
    expect(investedUsd(3002.92, 1800.67)).toBe(1202.25);
    expect(investedUsd(500, 500)).toBe(0);
    expect(investedUsd(null, 500)).toBeNull();
  });
  it('says when the next top-up is', () => {
    expect(topUpText({ usd: 50, every: 'week', nextAt: '2026-12-07T12:00:00Z' })).toBe('$50.00 every week. Next: 7 Dec 2026.');
  });
});
