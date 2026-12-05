import type { Account, Transfer } from '@osprey/shared';

import accountFixture from '../../../../../packages/shared/fixtures/api/account.json';
import historyFixture from '../../../../../packages/shared/fixtures/api/history.json';
import { netCashIn, periodOf } from '../useValueHistory';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));
jest.mock('../../state/toast', () => ({ useToast: () => ({ show: jest.fn() }) }));

const account = accountFixture as Account;
/** Long after the fixture account opened. */
const LATER = Date.parse(account.startedAt) + 60 * 86_400_000;
const points = [
  { t: 1, v: 10_000 },
  { t: 2, v: 10_200 },
  { t: 3, v: 10_150 },
];

describe('the balance chart', () => {
  it("shows today's change from the account (cash moves left out), ending on the value now", () => {
    const p = periodOf('1D', points, { ...account, totalValueUsd: 10_096.7, dayChangeUsd: 96.7, dayStartUsd: 10_000 });
    expect(p?.values).toEqual([10_000, 10_200, 10_096.7]);
    expect(p?.changeUsd).toBe(96.7);
    expect(p?.changePct).toBeCloseTo(0.967, 3);
    expect(p?.when).toBe('Today');
  });

  it("gives today's % of the day's starting value, without cash added today (as the loss limit counts it)", () => {
    const p = periodOf('1D', points, { ...account, totalValueUsd: 14_710, dayChangeUsd: -290, dayStartUsd: 10_000 });
    expect(p?.changePct).toBeCloseTo(-2.9, 5);
  });

  it('shows the change in value over a week, and the gain since the start for ALL', () => {
    expect(periodOf('1W', points, { ...account, totalValueUsd: 10_150 }, [], LATER)?.changeUsd).toBe(150);
    expect(periodOf('1W', points, { ...account, totalValueUsd: 10_150 }, undefined, LATER)).toBeNull(); // the transfers are loading
    // An account younger than the week: its change since the start, as for ALL.
    expect(periodOf('1W', points, { ...account, totalValueUsd: 10_150, pnlUsd: 120 }, [], Date.parse(account.startedAt) + 3_600_000)?.changeUsd).toBe(120);
    const all = periodOf('ALL', points, { ...account, totalValueUsd: 10_150, pnlUsd: 120 });
    expect(all?.changeUsd).toBe(120);
    expect(all?.when).toBe('Since start');
  });

  it("leaves cash added or taken out during a week or month out of its change", () => {
    const start = Date.parse(account.startedAt) / 1000;
    const week = [{ t: start, v: 10_000 }, { t: start + 3600, v: 11_400 }];
    const at = (s: number) => new Date((start + s) * 1000).toISOString();
    const transfers = [
      { id: 'a', kind: 'card', usd: 250, status: 'completed', createdAt: at(60), completesAt: at(60), completedAt: at(60) },
      { id: 'b', kind: 'deposit', usd: 1000, status: 'completed', createdAt: at(60), completesAt: at(80), completedAt: at(90) },
      { id: 'c', kind: 'deposit', usd: 300, status: 'pending', createdAt: at(100), completesAt: at(120), completedAt: null },
      { id: 'd', kind: 'withdrawal', usd: 100, status: 'pending', createdAt: at(200), completesAt: at(220), completedAt: null },
      { id: 'e', kind: 'card', usd: 999, status: 'completed', createdAt: at(-60), completesAt: at(-60), completedAt: at(-60) },
    ] as Transfer[];
    expect(netCashIn(transfers, start * 1000)).toBe(1150);
    const p = periodOf('1W', week, { ...account, totalValueUsd: 11_127 }, transfers, LATER);
    expect(p?.changeUsd).toBe(-23);
  });

  it('counts cash moved in the same second as the first point as already in its value', () => {
    const start = Date.parse(account.startedAt) / 1000;
    const first = [{ t: start + 10, v: 11_000 }, { t: start + 20, v: 10_997 }];
    const card = { id: 'a', kind: 'card', usd: 1000, status: 'completed', createdAt: '', completesAt: '', completedAt: new Date((start + 10.4) * 1000).toISOString() } as Transfer;
    expect(periodOf('1W', first, { ...account, totalValueUsd: 10_997 }, [card], LATER)?.changeUsd).toBe(-3);
  });

  it('draws a flat line from one point, and nothing while prices are missing', () => {
    expect(periodOf('1M', [historyFixture[0]], { ...account, totalValueUsd: 9998.5 }, [], LATER)?.values).toEqual([9998.5, 9998.5]);
    expect(periodOf('1D', [], { ...account, totalValueUsd: 10_000, dayChangeUsd: 0 })?.values).toEqual([10_000, 10_000]);
    expect(periodOf('1D', points, { ...account, totalValueUsd: null })).toBeNull();
  });
});
