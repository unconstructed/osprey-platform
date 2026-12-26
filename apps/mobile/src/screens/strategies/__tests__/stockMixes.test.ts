import type { StockLevels, StockMix, StockProfile, StockRebalance, StockSubscription, StockTest } from '@osprey/shared';

import levelsFixture from '../../../../../../packages/shared/fixtures/api/stock-levels.json';
import mixesFixture from '../../../../../../packages/shared/fixtures/api/stock-mixes.json';
import rebalancesFixture from '../../../../../../packages/shared/fixtures/api/stock-rebalances.json';
import profileFixture from '../../../../../../packages/shared/fixtures/api/stock-profile.json';
import subscriptionsFixture from '../../../../../../packages/shared/fixtures/api/stock-subscriptions.json';
import testFixture from '../../../../../../packages/shared/fixtures/api/stock-test.json';
import { color } from '../../../theme';
import {
  addProblem,
  approvedView,
  approveByText,
  askAgainText,
  beforeTestText,
  cashLeftText,
  chartLabel,
  draftOf,
  expiredText,
  freeCashText,
  legStatusText,
  legText,
  lockedProblem,
  mixForLevel,
  mixProblem,
  newHoldingPct,
  normalisePoints,
  pointText,
  fallText,
  oldVersionNote,
  rebalanceText,
  worstDropLine,
  protectionText,
  rebalanceTitle,
  runStatusText,
  sameSettings,
  sessionDay,
  settingsOf,
  shortSpanText,
  splitPreview,
  splitText,
  stockMixDoes,
  startedText,
  startProblem,
  stepPct,
  testCostText,
  testState,
  testText,
  thinIndexes,
  wholeOf,
} from '../stockMixes';
import { summaryParts, tappable } from '../logic';

const mixes = mixesFixture.mixes as StockMix[];
const steady = mixes[1];
const explorer = mixes[4];
const run = subscriptionsFixture.subscriptions[0] as StockSubscription;
const rebalance = rebalancesFixture.rebalances[0] as StockRebalance;
const result = (testFixture as StockTest).result!;

describe('what a stock mix does', () => {
  const settings = steady.settings;
  it('says an Osprey mix by its parts, and when it trades', () => {
    expect(stockMixDoes(steady.holdings, settings)).toBe(`Keeps ${splitText(steady.holdings).replace(/ · (?=[^·]*$)/, ' and ').replaceAll(' · ', ', ')}. ${rebalanceText(settings)}`);
  });
  it('says your own mix by symbol, with the cash left', () => {
    const own = { ...settings, protectPct: 50 };
    expect(stockMixDoes([{ symbol: 'VTI', pct: 60 }, { symbol: 'BND', pct: 30 }], own)).toBe(
      `Keeps 60% VTI, 30% BND and 10% cash. ${rebalanceText(own)} Gain protection moves stocks to T-bills when the S&P 500 falls below its 200-day average.`,
    );
    const marked = summaryParts(stockMixDoes([{ symbol: 'VTI', pct: 60 }, { symbol: 'BND', pct: 30 }], { ...own, bandPoints: 0 }, tappable));
    expect(marked.flatMap((p) => (p.key ? [[p.key, p.words]] : []))).toEqual([['VTI', '60% VTI'], ['BND', '30% BND'], ['bandPct', `${own.bandPct}%`], ['protectPct', 'Gain protection']]);
    expect(stockMixDoes([], settings)).toMatch(/^All cash until you add a fund or stock\./);
    const many = ['A', 'B', 'C', 'D', 'E', 'F'].map((symbol) => ({ symbol, pct: 10 }));
    expect(stockMixDoes(many, settings)).toMatch(/^Keeps 6 holdings at the shares you set\./);
  });
});

describe('a mix split into stocks, bonds and T-bills', () => {
  it('gives three parts in sage, mustard and graphite, never orange', () => {
    const p = splitPreview(steady.holdings, 'Steady mix');
    expect(p.parts.map((x) => [x.label, x.share])).toEqual([
      ['stocks', 0.3],
      ['bonds', 0.4],
      ['T-bills', 0.3],
    ]);
    expect(p.tints).toEqual([color.sage, color.mustard, color.graphite]);
    expect(p.tints).not.toContain(color.accent);
  });
  it('says it in one line, leaving out an empty part', () => {
    expect(splitText(steady.holdings)).toBe('30% stocks · 40% bonds · 30% T-bills');
    expect(splitText(explorer.holdings)).toBe('70% stocks · 30% bonds');
    expect(splitPreview(explorer.holdings).parts.map((x) => x.key)).toEqual(['stocks', 'bonds']);
    expect(splitText([{ pct: 60, part: 'stocks' }])).toBe('60% stocks · 40% cash');
  });
  it("finds the suggested level's mix", () => {
    expect(mixForLevel(mixes, 'steady')?.name).toBe('Steady mix');
    expect(mixForLevel(mixes, null)).toBeUndefined();
  });
  it('says what gain protection does', () => {
    expect(mixes.every((m) => m.settings.protectPct === 0 && !m.placeholder && m.settings.bandPoints === 5)).toBe(true); // the lab's plain mixes
    expect(protectionText('Steady mix', { ...steady.settings, protectPct: 75 })).toBe(
      'When the S&P 500 closes below its 200-day average, 75% of the stocks part moves to T-bills. It moves back when the S&P 500 closes above it.',
    );
    expect(protectionText('Explorer mix', explorer.settings)).toBe('None: Explorer mix keeps its stocks part in stocks.');
    expect(protectionText('Your own stock mix', { protectPct: 100, dropGuardPct: 15 })).toContain('all of the stocks part moves to T-bills');
    expect(protectionText('Your own stock mix', { protectPct: 100, dropGuardPct: 15 })).toContain('falls 15% from its high');
  });
});

describe('mixProblem', () => {
  const ok = { holdings: [{ symbol: 'SPY', pct: 60 }, { symbol: 'BND', pct: 40 }], protectPct: 50, dropGuardPct: 15, bandPct: 25, bandPoints: 0 };
  it('passes a good mix', () => {
    expect(mixProblem(ok)).toBeNull();
    expect(mixProblem({ ...ok, holdings: [{ symbol: 'spy', pct: 5 }] })).toBeNull();
  });
  it('gives each problem in the API’s words', () => {
    expect(mixProblem({ ...ok, holdings: [] })).toBe('Pick at least one holding.');
    expect(mixProblem({ ...ok, holdings: [{ symbol: 'SPY', pct: 64 }, { symbol: 'BND', pct: 40 }] })).toBe(
      'Your holdings add up to 104%. Make them 100% or less; the rest stays in cash.',
    );
    const many = Array.from({ length: 31 }, (_, i) => ({ symbol: `S${i}`, pct: 1 }));
    expect(mixProblem({ ...ok, holdings: many })).toBe('A mix can hold at most 30 holdings.');
    expect(mixProblem(ok, (s) => s !== 'BND')).toBe("BND can't be traded here.");
    expect(mixProblem({ ...ok, holdings: [{ symbol: 'SPY', pct: 2.5 }] })).toBe('Each holding is a whole percent from 1 to 100.');
    expect(mixProblem({ ...ok, holdings: [{ symbol: 'SPY', pct: 0 }] })).toBe('Each holding is a whole percent from 1 to 100.');
    expect(mixProblem({ ...ok, holdings: [{ symbol: 'SPY', pct: 10 }, { symbol: 'spy', pct: 10 }] })).toBe('SPY is in the mix twice.');
    expect(mixProblem({ ...ok, protectPct: 0 })).toBe('Pick how much gain protection moves first.');
    expect(mixProblem({ ...ok, dropGuardPct: 60 })).toBe('The drop guard is off or a whole percent from 5 to 50.');
    expect(mixProblem({ ...ok, bandPct: 2 })).toBe('The drift band is a whole percent from 5 to 50.');
  });
  it('matches settings whatever the case of a symbol', () => {
    expect(sameSettings(ok, { ...ok, holdings: [{ symbol: 'spy', pct: 60 }, { symbol: 'BND', pct: 40 }] })).toBe(true);
    expect(sameSettings(ok, { ...ok, bandPct: 30 })).toBe(false);
  });
});

describe('beforeTestText', () => {
  it('says what is tested before a test, with the money a sell-only rule is tested on', () => {
    expect(beforeTestText('mix')).toBe(
      'Runs your mix on real past prices from about 10 years back, trading costs included, against the S&P 500. It takes about a minute. Your mix starts only after a test of exactly these settings.',
    );
    expect(beforeTestText('rule')).toBe(
      'Runs this rule on real past prices from about 10 years back, checked once a day like the real rule, with trading costs, against the S&P 500 with the same money. It takes about a minute. The rule starts only after a test of exactly these settings.',
    );
    expect(beforeTestText('sells')).toBe(
      'Runs this rule on real past prices from about 10 years back, checked once a day like the real rule, on $10,000 of the shares it watches bought at the start, with trading costs, against the S&P 500 with the same $10,000. It takes about a minute. The rule starts only after a test of exactly these settings.',
    );
  });
});

describe('testText', () => {
  it('says what the test is, over which years, and how the mix did against the S&P 500', () => {
    const t = testText(result);
    expect(t.caption).toBe(
      'Hypothetical: how this mix would have done from Mar 2019 to Nov 2026 with $10,000, on real past prices, trading costs included. Past results don’t promise future ones.',
    );
    expect(t.rows).toEqual([
      { label: 'Ends at', mix: '$17,321', sp500: '$26,350' },
      { label: 'Each year', mix: '+7.4%', sp500: '+13.3%' },
      { label: 'Worst drop', mix: '−17.9%', sp500: '−33.7%', mixNote: 'Mar 2020', sp500Note: 'Mar 2020' },
    ]);
    expect(t.short).toBe('VXUS has prices only from Mar 2019, so the test covers the last 7 years.');
  });
  it('names every young holding, and none when all are old enough', () => {
    const two = { ...result, years: 1.5, shortHistory: [...result.shortHistory, { symbol: 'XYZ', since: '2025-06-02' }] };
    expect(testText(two).short).toBe('VXUS has prices only from Mar 2019 and XYZ from Jun 2025, so the test covers the last 1.5 years.');
    expect(testText({ ...result, shortHistory: [] }).short).toBeNull();
    const all = { ...result, years: 5, shortHistory: ['SPY', 'BND', 'VXUS'].map((symbol) => ({ symbol, since: '2020-07-27' })) };
    expect(testText(all).short).toBe('Prices here start in Jul 2020, so the test covers the last 5 years.');
  });
  it('words a stock rule’s test, and one that starts with the shares it watches', () => {
    expect(testText(result, 'rule').caption).toBe(
      'Hypothetical: how this rule would have done from Mar 2019 to Nov 2026 with $10,000, on real past prices, trading costs included. Past results don’t promise future ones.',
    );
    expect(testText(result, 'sells').caption).toBe(
      'Hypothetical: how this rule would have done from Mar 2019 to Nov 2026 with $10,000 of the shares it watches, bought at the start, on real past prices, trading costs included. Past results don’t promise future ones.',
    );
    expect(shortSpanText(0.7, 'rule')).toBe('The test covers only 8 months of prices, too little to say much about this rule.');
    expect(pointText({ mix: 8210.4, sp500: 7105 }, 'This rule')).toBe('This rule $8,210 · S&P 500 $7,105');
    expect(chartLabel(result, 'This rule')).toContain('This rule went from $10,000');
  });
});

describe('normalisePoints', () => {
  it('scales both lines onto one axis from the lowest to the highest value', () => {
    const n = normalisePoints([
      { at: '2019-03-01', mix: 10_000, sp500: 10_000 },
      { at: '2019-03-08', mix: 9_000, sp500: 12_000 },
      { at: '2019-03-15', mix: Number.NaN, sp500: 11_000 },
    ]);
    expect(n).toEqual({ at: ['2019-03-01', '2019-03-08'], mix: [1 / 3, 0], sp500: [1 / 3, 1], min: 9_000, max: 12_000 });
  });
  it('puts a flat line in the middle and copes with no points', () => {
    expect(normalisePoints([{ at: 'a', mix: 5, sp500: 5 }]).mix).toEqual([0.5]);
    expect(normalisePoints([])).toEqual({ at: [], mix: [], sp500: [], min: 0, max: 0 });
  });
});

describe('runStatusText', () => {
  const now = new Date('2026-12-14T16:00:00Z');
  it('covers each state', () => {
    expect(runStatusText({ ...run, nextCheckAt: '2026-12-15T15:00:00Z' }, { now })).toBe('Next rebalance check Tue 10:00 AM ET');
    expect(runStatusText({ ...run, nextCheckAt: now.toISOString() }, { now })).toBe('Checks its mix now');
    expect(runStatusText({ ...run, nextCheckAt: null }, { now })).toBe('Waits for the market');
    expect(runStatusText({ ...run, waitingRebalanceId: 'r1' }, { now })).toBe('Wants to rebalance: approve on Home');
    expect(runStatusText(run, { now, placing: true })).toBe('Trading now');
    expect(runStatusText(run, { now, allPaused: true })).toBe('On hold: everything is paused');
    expect(runStatusText({ ...run, status: 'paused', pausedReason: 'loss_limit' }, { now })).toBe('Paused: fell 20% from its high');
    expect(runStatusText({ ...run, status: 'paused', pausedReason: 'user' }, { now })).toBe('Paused');
    expect(runStatusText({ ...run, status: 'stopped' }, { now })).toBe('Stopped');
    expect(runStatusText({ ...run, status: 'stopped', pausedReason: 'real_money_off' }, { now })).toBe('Stopped: real money was turned off');
  });
});
describe('oldVersionNote', () => {
  it('speaks only for a running Osprey mix on an older version', () => {
    const v2 = { ...run, own: false, version: 2, settings: { ...run.settings, protectPct: 0 } };
    expect(oldVersionNote(v2, steady)).toContain('Yours keeps the shares it started with. To use the new version, stop this mix and start it again.');
    expect(oldVersionNote({ ...v2, version: 1, settings: { ...v2.settings, protectPct: 75 } }, steady)).toContain('keeps gain protection on');
    expect(oldVersionNote({ ...v2, version: 3 }, steady)).toBeNull();
    expect(oldVersionNote({ ...v2, status: 'stopped' as const }, steady)).toBeNull();
    expect(oldVersionNote({ ...v2, own: true }, steady)).toBeNull();
    expect(oldVersionNote(v2, undefined)).toBeNull();
  });
});
describe("an Osprey mix's past", () => {
  it('shows the drop it fell most in next to the S&P 500', () => {
    expect(worstDropLine(steady.history)).toBe('2022: \u221215.3% vs. \u221225.5% for the S&P 500');
    expect(worstDropLine(explorer.history)).toBe('2008-09: \u221238.4% vs. \u221254.6% for the S&P 500');
    expect(worstDropLine(null)).toBeNull();
    expect(fallText(4)).toBe('\u22124%');
  });
  it('says how each mix trades back', () => {
    expect(rebalanceText(steady.settings)).toBe('It checks its mix once a month and trades back only when a holding is more than 5 points off its share.');
    expect(rebalanceText({ bandPct: 25, bandPoints: 0 })).toBe('It trades back to its mix once a month, or when a holding drifts more than 25% from its share.');
  });
});

describe('a rebalance', () => {
  it('names the mix and each trade', () => {
    expect(rebalanceTitle(rebalance)).toBe('Steady mix wants to rebalance');
    expect(rebalanceTitle({ ...rebalance, kind: 'rule', mixName: 'Buy the SPY dip' })).toBe('Buy the SPY dip wants to trade');
    expect(legText({ symbol: 'BND', side: 'sell', usd: 120 })).toBe('Sell about $120.00 of BND');
    expect(legText(rebalance.legs[0])).toBe('Buy about $350.00 of SPY');
    expect(legStatusText({ status: null })).toBe('Not sent yet');
    expect(legStatusText({ status: 'filled' })).toBe('Filled');
    expect(legStatusText({ status: 'refused' })).toBe('Not traded');
  });
  it('says what Approve did: approved, some trades left out, nothing to trade, or not traded', () => {
    const legs = [{ ...rebalance.legs[0], side: 'sell' as const }, ...rebalance.legs.slice(1)];  // sells and buys
    const approved = approvedView({ status: 'placing', statusReason: null, legs });
    expect(approved).toEqual({ glyph: 'check', title: 'Approved', body: 'Its sells go first; its buys follow when they fill. Each trade shows in Activity.', haptic: true });
    const some = '2 of its 4 trades were not made: It’s over your limit of $50.00 per trade.';
    expect(approvedView({ status: 'done', statusReason: some, legs })).toMatchObject({ glyph: 'check', title: 'Approved', haptic: true });
    expect(approvedView({ status: 'done', statusReason: some, legs }).body).toContain(some);
    const none = '4 of its 4 trades were not made: It’s over your limit of $50.00 per trade.';
    expect(approvedView({ status: 'failed', statusReason: none, legs })).toEqual({ glyph: 'dash', title: 'Not traded', body: none, haptic: false });
    const back = 'Nothing to trade any more: the mix is back on its mix.';
    expect(approvedView({ status: 'done', statusReason: back, legs: [] })).toEqual({ glyph: 'dash', title: 'Nothing to trade', body: back, haptic: false });
    expect(approvedView({ status: 'done', statusReason: null, legs: [], kind: 'rule' }).body).toBe('Nothing to trade any more.');
  });
  it('says when a mix asks again, and when a rule looks again', () => {
    expect(askAgainText(rebalance)).toBe('Steady mix asks again in a later session if it’s still off its mix.');
    const rule = { ...rebalance, kind: 'rule' as const, mixName: 'Buy the SPY dip' };
    expect(askAgainText(rule)).toBe('Buy the SPY dip looks again after the next close.');
    expect(expiredText(rule)).toBe('It expired at 3:45 PM ET. Buy the SPY dip looks again after the next close.');
  });
  it('says when it must be approved by, in New York time', () => {
    const now = new Date('2026-11-30T16:00:00Z');
    expect(approveByText(rebalance.expiresAt, now)).toBe('Approve by 3:45 PM ET today. Sells go first; buys follow when they fill.');
    expect(approveByText(rebalance.expiresAt, new Date('2026-11-29T16:00:00Z'))).toContain('Approve by Mon 3:45 PM ET.');
    expect(approveByText(rebalance.expiresAt, now, [{ side: 'sell' }, { side: 'buy' }])).toBe('Approve by 3:45 PM ET today. Sells go first; buys follow when they fill.');
    // Only buys (a mix's first trade, a rule's buy) or only sells: no "sells go first".
    expect(approveByText(rebalance.expiresAt, now, rebalance.legs)).toBe('Approve by 3:45 PM ET today.');
    expect(approveByText(rebalance.expiresAt, now, [{ side: 'sell' }])).toBe('Approve by 3:45 PM ET today.');
    expect(approvedView({ status: 'placing', statusReason: null, legs: rebalance.legs }).body).toBe('Each trade shows in Activity.');
  });
});

describe('starting a mix', () => {
  const base = { usd: 1000, free: 8450, mode: 'approve' as const, permission: false, lossLimit: 20, own: false, tested: false };
  it('passes a good start', () => {
    expect(startProblem(base)).toBeNull();
    expect(startProblem({ ...base, mode: 'auto', permission: true })).toBeNull(); // any tier, Training wheels too
    expect(startProblem({ ...base, own: true, tested: true })).toBeNull();
  });
  it('says the minimum, the cash, the permission and the test', () => {
    expect(startProblem({ ...base, usd: 50 })).toBe('A stock mix starts at $100.');
    expect(startProblem({ ...base, usd: null })).toBe('Enter how much to put in: at least $100.00.');
    expect(startProblem({ ...base, usd: 9000 })).toBe('You have $8,450.00 of stock cash free.');
    expect(startProblem({ ...base, mode: 'auto' })).toBe(
      'Auto-trade needs the auto-trading permission. Turn it on in Account, or start with Approve each trade.',
    );
    expect(startProblem({ ...base, own: true })).toBe('Test it first: run the test for these exact holdings before you start.');
    expect(startProblem({ ...base, lossLimit: null })).toContain('Loss limit');
  });
  it('says why the free stock cash is unknown, not "Checking…" for ever', () => {
    expect(startProblem({ ...base, free: undefined })).toBe('Checking your free stock cash…');
    expect(startProblem({ ...base, free: undefined, freeError: 'Sign in to Alpaca again in Account.' })).toBe(
      "Can't check your stock cash: Sign in to Alpaca again in Account.",
    );
  });
  it('says when the first trades come: soon in the trading window, else after the market opens', () => {
    const now = new Date('2026-12-28T15:10:00Z');
    expect(startedText({ name: 'Steady mix', nextCheckAt: '2026-12-28T15:10:30Z' }, now)).toBe('Steady mix started. Its first trades come in the next few minutes.');
    expect(startedText({ name: 'Steady mix', nextCheckAt: '2026-12-29T15:00:00Z' }, now)).toBe('Steady mix started. Its first trades come about 30 minutes after the market opens.');
    expect(startedText({ name: 'Steady mix', nextCheckAt: null }, now)).toContain('about 30 minutes after');
  });
  it('says what stock cash is free and what is kept', () => {
    expect(freeCashText({ cash: 10_000, freeCash: 10_000, owner: 'real' })).toBe('You have $10,000.00 of stock cash free.');
    expect(freeCashText({ cash: 10_000, freeCash: 8_450, owner: 'real' })).toBe(
      'You have $8,450.00 of stock cash free. $1,550.00 is kept for your stock mixes and rules and buys waiting to fill.',
    );
  });
});

describe('building your own stock mix', () => {
  it('starts blank, or as a Make it mine copy of an Osprey mix', () => {
    expect(draftOf()).toEqual({ holdings: [], protectPct: 0, guardText: '', bandText: '25' });
    const copy = draftOf(steady);
    expect(copy.holdings.map((h) => [h.symbol, h.pctText, h.kind])).toEqual(steady.holdings.map((h) => [h.symbol, String(h.pct), 'fund']));
    // a copy trades as your own mixes do: monthly, and on a drift past its band (not the lab's 5 points)
    expect(sameSettings(settingsOf(copy), { ...steady.settings, bandPoints: 0 })).toBe(true);
    expect(mixProblem(settingsOf(copy))).toBeNull();
  });

  it('reads what is typed: whole percents only, an empty drop guard is off', () => {
    expect([wholeOf('35'), wholeOf(' 35% '), wholeOf(''), wholeOf('3.5'), wholeOf('abc')]).toEqual([35, 35, NaN, NaN, NaN]);
    const d = { holdings: [{ symbol: 'bnd', name: 'Bond fund', kind: 'fund' as const, pctText: '40' }], protectPct: 50, guardText: '', bandText: '25' };
    expect(settingsOf(d)).toEqual({ holdings: [{ symbol: 'BND', pct: 40 }], protectPct: 50, dropGuardPct: 0, bandPct: 25, bandPoints: 0 });
    expect(settingsOf({ ...d, guardText: '15' }).dropGuardPct).toBe(15);
    expect(mixProblem(settingsOf({ ...d, holdings: [{ ...d.holdings[0], pctText: '' }] }))).toBe('Each holding is a whole percent from 1 to 100.');
    expect(mixProblem(settingsOf({ ...d, guardText: 'x' }))).toBe('The drop guard is off or a whole percent from 5 to 50.');
    expect(mixProblem(settingsOf({ ...d, protectPct: 0, guardText: '15' }))).toBe('Pick how much gain protection moves first.');
  });

  it('says the cash left and gives a new holding 10%, or what is left', () => {
    expect(cashLeftText([{ pct: 60 }, { pct: 35 }])).toBe('Cash left: 5%');
    expect(cashLeftText([{ pct: 60 }, { pct: 44 }])).toBe('Over 100% by 4%');
    expect(cashLeftText([{ pct: 60 }, { pct: NaN }])).toBe('Cash left: 40%');
    expect([newHoldingPct([]), newHoldingPct([{ pct: 95 }]), newHoldingPct([{ pct: 100 }])]).toEqual([10, 5, 1]);
  });

  it('steps a share by whole percents from 1 to 100', () => {
    expect([stepPct('35', 1), stepPct('35', -1), stepPct('1', -1), stepPct('100', 1), stepPct('', 1)]).toEqual(['36', '34', '1', '100', '1']);
  });

  it('adds a holding once, up to 30', () => {
    expect(addProblem([{ symbol: 'SPY' }], 'spy')).toBe('In your mix');
    expect(addProblem([{ symbol: 'SPY' }], 'BND')).toBeNull();
    expect(addProblem(Array.from({ length: 30 }, (_, i) => ({ symbol: `S${i}` })), 'BND')).toBe('A mix can hold at most 30 holdings.');
  });

  it('keeps single stocks out on Training wheels, in step 3’s words', () => {
    const guide = levelsFixture as StockLevels;
    const profile: StockProfile = { ...(profileFixture as StockProfile), access: 'training', godMode: { status: 'off', askedAt: null, onAt: null } as const }; // Steady, Training wheels
    const before = new Date('2026-11-30T13:00:00Z');
    expect(lockedProblem([{ symbol: 'SPY', kind: 'fund' }], profile, guide, before)).toBeNull();
    expect(lockedProblem([{ symbol: 'AAPL', kind: 'stock' }], profile, guide, before)).toBe(
      'AAPL: Single stocks and other funds unlock at Balanced. Change your stock level or unlock God mode in Account.',
    );
    expect(lockedProblem([{ symbol: 'AAPL', kind: 'stock' }], profileFixture as StockProfile, guide, before)).toBeNull(); // God mode on
    expect(lockedProblem([{ symbol: 'AAPL', kind: 'stock' }], undefined, guide, before)).toBeNull();
  });
});

describe('Test it first', () => {
  const test = testFixture as StockTest;
  it('is done, failed, still testing, or out of date once the settings change', () => {
    expect(testState(undefined, test.settings)).toBe('none');
    expect(testState(test, test.settings)).toBe('done');
    expect(testState({ ...test, status: 'failed' }, test.settings)).toBe('failed');
    expect(testState({ ...test, status: 'running' }, test.settings)).toBe('testing');
    expect(testState({ ...test, status: 'waiting' }, test.settings)).toBe('testing');
    expect(testState(test, { ...test.settings, bandPct: 30 })).toBe('stale');
  });

  it('reads out a week of the chart and sums the chart up', () => {
    expect(sessionDay('2020-03-23')).toBe('23 Mar 2020');
    expect(pointText({ mix: 8210.4, sp500: 7105 })).toBe('Your mix $8,210 · S&P 500 $7,105');
    expect(chartLabel(result)).toBe(
      'Chart of a hypothetical test from Mar 2019 to Nov 2026. Your mix went from $10,000 to $17,321; the S&P 500 went from $10,000 to $26,350.',
    );
  });

  it('thins a long line to what a narrow chart can draw, keeping both ends', () => {
    expect(thinIndexes(4, 10)).toEqual([0, 1, 2, 3]);
    const t = thinIndexes(516, 100);
    expect([t.length, t[0], t[t.length - 1]]).toEqual([100, 0, 515]);
    expect(t.every((v, i) => i === 0 || v > t[i - 1])).toBe(true);
  });

  it('says the trading cost, and when a test covers under a year', () => {
    expect(testCostText(result)).toBe('141 trades in the test, each paying a 0.05% trading cost (0.01% for SPY, QQQ and DIA).');
    expect(shortSpanText(7.74)).toBeNull();
    expect(shortSpanText(0.7)).toBe('The test covers only 8 months of prices, too little to say much about this mix.');
  });
});
