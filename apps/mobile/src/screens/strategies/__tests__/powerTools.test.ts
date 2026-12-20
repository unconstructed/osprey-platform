import type { StockTest, StockTestNearby, StockTestResult } from '@osprey/shared';

import testFixture from '../../../../../../packages/shared/fixtures/api/stock-test.json';
import { doubleCostsText, hasPowerTools, nearbyView, rangeText, verdictText } from '../powerTools';

const done = testFixture as StockTest;
const R = done.result as StockTestResult;
const plain: StockTestResult = { ...R, range: undefined, doubleCosts: undefined, nearby: undefined };

describe('power tools on Test it first', () => {
  it('leaves out a test run before they shipped', () => {
    expect(hasPowerTools(R)).toBe(true);
    expect(hasPowerTools(plain)).toBe(false);
    expect(rangeText(plain)).toBeNull();
    expect(doubleCostsText(plain)).toBeNull();
    expect(nearbyView(plain)).toBeNull();
  });

  it('says the range of outcomes in plain words', () => {
    const t = rangeText(R)!;
    expect(t.rows).toEqual([
      { label: 'Typical', value: '+6.1% a year' },
      { label: 'A bad run', value: '+1.2% a year' },
      { label: 'Worst 1 in 20', value: '−0.4% a year' },
      { label: 'Worst fall, 1 in 20', value: '−28.5%' },
    ]);
    expect(t.bump).toContain('0.71, against 0.82 for the S&P 500');
    expect(t.how).toContain('2,000 other ways');
  });

  it('shows both results at double costs and warns when the doubled one loses money', () => {
    const t = doubleCostsText(R)!;
    expect(t.line).toBe('At double costs: +7.0% a year instead of +7.4%.');
    expect(t.rows[2]).toEqual({ label: 'Cost a trade', now: '0.05%', doubled: '0.10%' });
    expect(t.warning).toBeNull();
    const losing = { ...R, doubleCosts: { ...R.doubleCosts!, mix: { ...R.doubleCosts!.mix, yearlyPct: -0.5 } } };
    expect(doubleCostsText(losing, 'rule')!.warning).toBe('This rule depends on cheap trading: at double costs it loses money.');
  });

  it('draws one setting as a row with the pick in the middle, and marks a skipped cell', () => {
    const v = nearbyView(R)!;
    expect(v.verdict).toBe(verdictText('solid'));
    expect(v.tone).toBe('good');
    expect(v.grid!.rowHeads).toEqual(['20', '25', '30']);
    expect(v.grid!.cells).toHaveLength(3);
    expect(v.grid!.cells.map((row) => row.map((c) => [c.text, c.tone]))).toEqual([
      [['+7.1%', 'kept']],
      [['+7.4%', 'pick']],
      [['—', 'none']],
    ]);
    expect(v.grid!.cells[2][0].label).toBe('Drift band 30: not tested, out of time');
  });

  it('draws two settings as a 3 x 3 grid and three or more as a list', () => {
    const cell = (band: number, guard: number, y: number | null, kept: number | null) => ({
      values: { bandPct: band, dropGuardPct: guard }, yearlyPct: y, worstDropPct: y === null ? null : 10, keptPct: kept, skipped: y === null ? 'outside the allowed range' : null,
    });
    const cells = [20, 25, 30].flatMap((b) => [12, 15, 18].map((g) => cell(b, g, b === 30 ? 2 : 7, b === 30 ? 27 : 95))).filter((c) => !(c.values.bandPct === 25 && c.values.dropGuardPct === 15));
    const grid: StockTestNearby = {
      mode: 'grid',
      settings: [{ key: 'bandPct', label: 'Drift band', value: 25 }, { key: 'dropGuardPct', label: 'Drop guard', value: 15 }],
      pick: { bandPct: 25, dropGuardPct: 15 },
      cells,
      verdict: 'fragile',
      keepPct: 70,
    };
    const v = nearbyView({ ...R, nearby: grid })!;
    expect(v.tone).toBe('bad');
    expect(v.grid!.colHeads).toEqual(['12', '15', '18']);
    expect(v.grid!.cells[1][1].tone).toBe('pick');
    expect(v.grid!.cells[2].every((c) => c.tone === 'lost')).toBe(true);
    expect(v.grid!.cells[0][2].label).toBe('Drift band 20, Drop guard 18: +7.0% a year');

    const each: StockTestNearby = {
      mode: 'each',
      settings: [{ key: 'a', label: 'Fall', value: 5 }, { key: 'b', label: 'Look back', value: 20 }, { key: 'c', label: 'Stop-loss', value: 10 }],
      pick: { a: 5, b: 20, c: 10 },
      cells: [{ values: { a: 4, b: 20, c: 10 }, yearlyPct: 3, worstDropPct: 9, keptPct: 40, skipped: null }],
      verdict: 'fragile',
      keepPct: 70,
    };
    const l = nearbyView({ ...R, nearby: each })!;
    expect(l.grid).toBeNull();
    expect(l.list).toEqual([{ text: 'Fall 4 (yours 5): +3.0% a year', tone: 'lost' }]);
    expect(nearbyView({ ...R, nearby: { ...each, mode: 'none' } })).toBeNull();
  });
});
