import type { StockLevels, StockProfile, StockQuote } from '@osprey/shared';

import stockLevelsFixture from '../../../../../../packages/shared/fixtures/api/stock-levels.json';
import stockProfileFixture from '../../../../../../packages/shared/fixtures/api/stock-profile.json';
import {
  accessLine,
  accessNote,
  accessNow,
  afterGodMode,
  dayTime,
  godModeNow,
  godModeText,
  fromQuiz,
  isAbove,
  levelLine,
  levelMeta,
  levelSource,
  lockedReason,
  quizDue,
  splitPopular,
  switchText,
  tierOf,
  typedIt,
  unlocksAt,
  untilQuiz,
  whyLine,
} from '../access';

const guide = stockLevelsFixture as StockLevels;
/** The fixture: Steady from the quiz, God mode asked for and waiting. */
const steadyWaiting = stockProfileFixture as StockProfile;

// Local times, so the words read the same in any time zone.
const NOW = new Date(2026, 11, 14, 14, 5);
const at = (day: number, hour = 14, minute = 5) => new Date(2026, 11, day, hour, minute).toISOString();
const OFF = { status: 'off', askedAt: null, onAt: null } as const;
const WAITING = { status: 'waiting', askedAt: at(14), onAt: at(15) } as const;
const ON = { status: 'on', askedAt: at(12), onAt: at(13) } as const;

const notTaken: StockProfile = { level: null, suggested: null, why: null, quizAt: null, levelAt: null, access: 'training', godMode: OFF };
const steady: StockProfile = {
  level: 'steady',
  suggested: 'steady',
  why: 'Your answers point to steady growth with moderate falls.',
  quizAt: at(14, 9),
  levelAt: at(14, 9),
  access: 'training',
  godMode: OFF,
};
const bold: StockProfile = { ...steady, level: 'bold', levelAt: at(14, 10), access: 'standard' };
const god: StockProfile = { ...steady, access: 'god', godMode: ON };

describe('the tiers', () => {
  it('finds a tier and says what it lets you buy', () => {
    expect(tierOf(guide, 'training').name).toBe('Training wheels');
    expect(tierOf(guide, 'god').kinds).toEqual(['fund', 'stock', 'leveraged']);
    expect(accessLine(tierOf(guide, 'training'))).toBe(
      'Training wheels: funds on Osprey’s list only. By hand, at most 50% in one and one trade a day in each. Stock mixes trade with Approve each trade.',
    );
    expect(accessLine(tierOf(guide, 'standard'))).toBe('Standard: funds and single stocks, with no caps. Leveraged and inverse funds need God mode.');
    expect(accessLine(tierOf(guide, 'god'))).toBe('God mode: any stock or fund, leveraged and inverse ones too, with no caps.');
  });
});

describe('what is locked', () => {
  it('says where each kind unlocks, for each tier', () => {
    expect(['fund', 'stock', 'leveraged'].map((k) => unlocksAt(k as 'fund', notTaken, guide, NOW))).toEqual([null, 'Unlocks at Balanced', 'Unlocks in God mode']);
    expect(['fund', 'stock', 'leveraged'].map((k) => unlocksAt(k as 'fund', steady, guide, NOW))).toEqual([null, 'Unlocks at Balanced', 'Unlocks in God mode']);
    expect(['fund', 'stock', 'leveraged'].map((k) => unlocksAt(k as 'fund', bold, guide, NOW))).toEqual([null, null, 'Unlocks in God mode']);
    expect(['fund', 'stock', 'leveraged'].map((k) => unlocksAt(k as 'fund', god, guide, NOW))).toEqual([null, null, null]);
  });

  it('opens up once God mode turns on, without asking the API again', () => {
    const waiting = { ...steady, godMode: WAITING };
    expect(unlocksAt('leveraged', waiting, guide, NOW)).toBe('Unlocks in God mode');
    expect(unlocksAt('leveraged', waiting, guide, new Date(2026, 11, 15, 14, 5))).toBeNull();
    expect(accessNow(waiting, NOW)).toBe('training');
    expect(accessNow(waiting, new Date(2026, 11, 15, 14, 5))).toBe('god');
  });

  it('says why Buy is off', () => {
    expect(lockedReason('stock', steady, guide, NOW)).toBe('Single stocks and other funds unlock at Balanced. Change your stock level or unlock God mode in Account.');
    expect(lockedReason('stock', notTaken, guide, NOW)).toBe(
      'Training wheels: funds on Osprey’s list only until you take the quiz (Strategies, Stocks). Single stocks and other funds unlock at Balanced, or in God mode (Account).',
    );
    expect(lockedReason('leveraged', bold, guide, NOW)).toBe('Leveraged and inverse funds need God mode (Account).');
    expect(lockedReason('leveraged', steady, guide, NOW)).toBe('Leveraged and inverse funds need God mode (Account).');
    expect(lockedReason('fund', steady, guide, NOW)).toBeNull();
    expect(lockedReason('stock', bold, guide, NOW)).toBeNull();
    expect(lockedReason('leveraged', god, guide, NOW)).toBeNull();
  });

  it('adds a footnote only when something shown is locked', () => {
    expect(accessNote(notTaken, guide, ['fund', 'stock'], NOW)).toBe(
      'Training wheels: funds on Osprey’s list only until you take the quiz (Strategies, Stocks). Single stocks and other funds unlock at Balanced, or in God mode (Account).',
    );
    expect(accessNote(steady, guide, ['fund', 'stock'], NOW)).toBe('Steady holds funds on Osprey’s list only. Single stocks and other funds unlock at Balanced, or in God mode (Account).');
    expect(accessNote(steady, guide, ['leveraged'], NOW)).toBe('Leveraged and inverse funds need God mode (Account).');
    expect(accessNote(bold, guide, ['fund', 'stock', 'leveraged'], NOW)).toBe('Leveraged and inverse funds need God mode (Account).');
    expect(accessNote(bold, guide, ['fund', 'stock'], NOW)).toBeNull();
    expect(accessNote(steady, guide, ['fund'], NOW)).toBeNull();
    expect(accessNote(god, guide, ['stock', 'leveraged'], NOW)).toBeNull();
  });
});

describe('your level in words', () => {
  it('names it above the stocks list', () => {
    expect(levelMeta(notTaken, guide, NOW)).toBe('Training wheels');
    expect(levelMeta(steady, guide, NOW)).toBe('Your level: Steady');
    expect(levelMeta(god, guide, NOW)).toBe('God mode');
  });

  it('gives Account’s row its detail', () => {
    expect(dayTime(at(15))).toBe('15 Dec 14:05');
    expect(levelLine(notTaken, guide, NOW)).toBe('Not set yet · Training wheels');
    expect(levelLine(steady, guide, NOW)).toBe('Steady · Training wheels');
    expect(levelLine(bold, guide, NOW)).toBe('Bold · Standard');
    expect(levelLine({ ...steady, godMode: WAITING }, guide, NOW)).toBe('Steady · God mode turns on 15 Dec 14:05');
    expect(levelLine(god, guide, NOW)).toBe('Steady · God mode');
    expect(levelLine({ ...notTaken, godMode: WAITING }, guide, NOW)).toBe('Not set yet · God mode turns on 15 Dec 14:05');
  });

  it('says where the level came from', () => {
    expect(levelSource(steady, guide)).toBe('From your quiz');
    expect(levelSource(steady, guide, true)).toBe('From your quiz, 14 Dec 2026');
    expect(levelSource(bold, guide)).toBe('You picked it · Osprey suggested Steady');
    expect(levelSource(bold, guide, true)).toBe('You picked it, 14 Dec 2026 · Osprey suggested Steady');
    expect(levelSource(steadyWaiting, guide)).toBe('From your quiz');
  });

  it('says what you can buy until the quiz, God mode included', () => {
    expect(untilQuiz(notTaken, guide, NOW)).toBe('Until then you have Training wheels: funds on Osprey’s list only.');
    expect(untilQuiz({ ...notTaken, godMode: WAITING }, guide, NOW)).toBe(
      'Until then you have Training wheels: funds on Osprey’s list only. God mode turns on 15 Dec 14:05.',
    );
    expect(untilQuiz({ ...notTaken, access: 'god', godMode: ON }, guide, NOW)).toBe('God mode is on: Osprey’s caps are off for stocks.');
    expect(untilQuiz({ ...notTaken, godMode: WAITING }, guide, new Date(2026, 11, 15, 14, 5))).toBe('God mode is on: Osprey’s caps are off for stocks.');
  });

  it('labels the quiz’s reason once you pick another level', () => {
    expect(fromQuiz(steady)).toBe(true);
    expect(fromQuiz(bold)).toBe(false);
    expect(whyLine(steady, guide)).toBe('Your answers point to steady growth with moderate falls.');
    expect(whyLine(bold, guide)).toBe('Why Osprey suggested Steady: your answers point to steady growth with moderate falls.');
    expect(whyLine(notTaken, guide)).toBeNull();
  });

  it('nudges a retake once a year', () => {
    const day = 24 * 60 * 60 * 1000;
    const quizAt = steady.quizAt as string;
    expect(quizDue(steady, new Date(Date.parse(quizAt) + 364 * day))).toBe(false);
    expect(quizDue(steady, new Date(Date.parse(quizAt) + 366 * day))).toBe(true);
    expect(quizDue(notTaken, NOW)).toBe(false);
  });
});

describe('picking a level', () => {
  it('ranks by the guide’s order', () => {
    expect(isAbove('bold', 'steady', guide)).toBe(true);
    expect(isAbove('steady', 'steady', guide)).toBe(false);
    expect(isAbove('cash-first', 'steady', guide)).toBe(false);
    expect(isAbove('explorer', null, guide)).toBe(false);
  });

  it('says what a switch means', () => {
    expect(switchText(steady, 'bold', guide, NOW)).toBe(
      'Osprey suggested Steady. Bold allows single stocks (Standard access), with bigger falls. You can switch back any time.',
    );
    expect(switchText(bold, 'steady', guide, NOW)).toBe('Steady holds funds on Osprey’s list only (Training wheels). Stocks you hold stay; you can still sell them.');
    expect(switchText({ ...bold, suggested: 'explorer' }, 'balanced', guide, NOW)).toBe('Balanced allows single stocks (Standard access). You can switch back any time.');
    expect(switchText({ ...steady, suggested: 'cash-first' }, 'steady', guide, NOW)).toBe(
      'Osprey suggested Cash-first. Steady holds funds on Osprey’s list only (Training wheels), with bigger falls. You can switch back any time.',
    );
    expect(switchText({ ...god, level: 'bold', access: 'god' }, 'steady', guide, NOW)).toBe(
      'Steady holds funds on Osprey’s list only (Training wheels). Stocks you hold stay; you can still sell them. While God mode is on, Osprey’s caps stay off.',
    );
  });
});

describe('God mode', () => {
  it('flips to on at exactly onAt', () => {
    expect(godModeNow(WAITING, new Date(2026, 11, 15, 14, 4, 59))).toBe('waiting');
    expect(godModeNow(WAITING, new Date(2026, 11, 15, 14, 5))).toBe('on');
    expect(godModeNow(OFF, NOW)).toBe('off');
    expect(godModeNow(ON, NOW)).toBe('on');
  });

  it('says where it stands', () => {
    expect(godModeText(OFF, NOW)).toBe('God mode removes Osprey’s caps on stocks. Anyone can ask; it turns on 24 hours later.');
    expect(godModeText(WAITING, NOW)).toBe('God mode turns on 15 Dec 14:05. You can cancel until then.');
    expect(godModeText(ON, NOW)).toBe('God mode is on. Osprey’s caps are off for stocks; the kill switch, your limits and your broker’s limits still apply.');
    expect(afterGodMode(god, guide).name).toBe('Training wheels');
    expect(afterGodMode({ ...god, level: 'bold' }, guide).name).toBe('Standard');
    expect(afterGodMode({ ...god, level: null }, guide).name).toBe('Training wheels');
  });

  it('reads the typed words as loosely as the API does', () => {
    for (const ok of ['I understand', ' i understand. ', '“I understand”', '‘I understand.’', '"I understand".', 'I UNDERSTAND']) expect([ok, typedIt(ok)]).toEqual([ok, true]);
    for (const no of ['I understand it', '', 'I understand..', 'understand', 'yes']) expect([no, typedIt(no)]).toEqual([no, false]);
  });
});

describe('the popular list', () => {
  it('splits funds from stocks, keeping the order in each', () => {
    const q = (symbol: string, kind: StockQuote['kind']): StockQuote => ({ symbol, name: symbol, kind, price: 1, prevClose: 1, at: null });
    const list = [q('SPY', 'fund'), q('AAPL', 'stock'), q('VOO', 'fund'), q('TQQQ', 'leveraged'), q('MSFT', 'stock')];
    const { funds, stocks } = splitPopular(list);
    expect(funds.map((x) => x.symbol)).toEqual(['SPY', 'VOO']);
    expect(stocks.map((x) => x.symbol)).toEqual(['AAPL', 'TQQQ', 'MSFT']);
  });
});
