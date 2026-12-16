import type { ActivityEntry, Strategy, Subscription } from '@osprey/shared';

import activityFixture from '../../../../../../packages/shared/fixtures/api/activity.json';
import strategiesFixture from '../../../../../../packages/shared/fixtures/api/strategies.json';
import subscriptionsFixture from '../../../../../../packages/shared/fixtures/api/subscriptions.json';
import {
  amountText,
  clockTime,
  dayLabel,
  exactQty,
  filterEntries,
  filterOf,
  groupByDay,
  kindTag,
  noMatchText,
  poolLabel,
  rememberedEntry,
  rememberEntries,
  sourceLabel,
} from '../entries';

const [sold, bought] = activityFixture as ActivityEntry[];
const subscriptions = subscriptionsFixture as Subscription[];
const strategies = strategiesFixture as Strategy[];
const entry = (kind: ActivityEntry['kind'], id = kind): ActivityEntry => ({ id, at: sold.at, kind, title: kind, detail: '', why: null, fill: null, amountUsd: null });

describe('activity filters', () => {
  it('sort every kind into trades, cash, approvals or controls', () => {
    expect(['trade', 'blocked', 'dropped'].map((k) => filterOf(k as ActivityEntry['kind']))).toEqual(['trades', 'trades', 'trades']);
    expect(filterOf('cash_in')).toBe('cash');
    expect(filterOf('approval_expired')).toBe('approvals');
    expect(['stock_order', 'stock_buy', 'stock_sell'].map((k) => filterOf(k as ActivityEntry['kind']))).toEqual(['trades', 'trades', 'trades']);
    expect(kindTag({ kind: 'stock_buy', fill: null })).toBe('Stock buy');
    expect(filterOf('permission_revoked')).toBe('controls');
    expect(filterOf('account_reset')).toBe('controls');
    expect(kindTag({ kind: 'god_mode', fill: null })).toBe('God mode');
    expect(filterOf('god_mode')).toBe('controls');
    expect(kindTag({ kind: 'real_money', fill: null })).toBe('Real money');
    expect(filterOf('real_money')).toBe('controls');
    expect(kindTag({ kind: 'level_changed', fill: null })).toBe('Level');
  });

  it('keep the order, newest first', () => {
    const list = [sold, entry('cash_in'), bought, entry('paused')];
    expect(filterEntries(list, 'trades').map((e) => e.id)).toEqual([sold.id, bought.id]);
    expect(filterEntries(list, 'all')).toHaveLength(4);
    expect(filterEntries(list, 'controls').map((e) => e.kind)).toEqual(['paused']);
  });
});

describe('fill details', () => {
  it('sign the cash a trade moved: a buy spends, a sell brings in the gross less the fee', () => {
    expect(amountText(bought)).toBe('−$100.00');
    expect(amountText(sold)).toBe('+$119.28');
    expect(amountText({ kind: 'cash_in', amountUsd: 500, fill: null })).toBe('+$500.00');
    expect(amountText({ kind: 'paused', amountUsd: null, fill: null })).toBeNull();
  });

  it('name the pool and the source', () => {
    expect(poolLabel({ subscriptionId: null }, undefined, undefined)).toBe('Free pool');
    expect(poolLabel({ subscriptionId: subscriptions[0].id }, subscriptions, strategies)).toBe("Steady mix's share");
    expect(poolLabel({ subscriptionId: 'gone' }, subscriptions, strategies)).toBe("A strategy's share (since stopped)");
    expect(sourceLabel('manual')).toBe('By hand');
    expect(exactQty(0.027735190123)).toBe('0.02773519');
    expect(exactQty(14.242857142857)).toBe('14.242857');
  });

  it('remember entries seen in the list for the details screen', () => {
    rememberEntries([sold]);
    expect(rememberedEntry(sold.id)).toBe(sold);
    expect(rememberedEntry('nope')).toBeUndefined();
  });
});

describe('the list by day', () => {
  // Local times, so the tests pass in any time zone.
  const now = new Date(2026, 11, 4, 15, 30);
  const at = (day: number, hour: number, minute = 0, year = 2026) => new Date(year, 11, day, hour, minute).toISOString();

  it('name each day: today, yesterday, then the date (with the year when it is another year)', () => {
    expect(dayLabel(at(4, 9), now)).toBe('Today');
    expect(dayLabel(at(3, 23, 59), now)).toBe('Yesterday');
    expect(dayLabel(new Date(2026, 10, 28, 12).toISOString(), now)).toBe('28 Nov');
    expect(dayLabel(at(31, 12, 0, 2025), now)).toBe('31 Dec 2025');
  });

  it('keep runs of one day together, in the order given', () => {
    const list = [at(4, 14), at(4, 9), at(3, 22), at(1, 10), at(1, 8)].map((when, i) => ({ id: String(i), at: when }));
    const groups = groupByDay(list, now);
    expect(groups.map((g) => g.label)).toEqual(['Today', 'Yesterday', '1 Dec']);
    expect(groups.map((g) => g.items.map((x) => x.id))).toEqual([['0', '1'], ['2'], ['3', '4']]);
    expect(groupByDay([], now)).toEqual([]);
  });

  it('show the clock time with two digits each', () => {
    expect(clockTime(at(4, 9, 5))).toBe('09:05');
  });

  it('tag what happened, and say when a filter finds nothing', () => {
    expect(kindTag(bought)).toBe('Buy');
    expect(kindTag(sold)).toBe('Sell');
    expect(kindTag({ kind: 'cash_out', fill: null })).toBe('Cash out');
    expect(kindTag({ kind: 'approval_skipped', fill: null })).toBe('Approval');
    expect(kindTag({ kind: 'permission_expired', fill: null })).toBe('Permission');
    expect(noMatchText('cash')).toBe('No matches for Cash');
  });
});

describe('money moved on Base (the real book)', () => {
  it('shows it under Cash, signed, as Received or Sent', () => {
    const entry = (kind: 'chain_in' | 'chain_out') => ({ kind, amountUsd: 25, fill: null }) as Pick<ActivityEntry, 'kind' | 'amountUsd' | 'fill'>;
    expect(filterOf('chain_in')).toBe('cash');
    expect(filterOf('chain_out')).toBe('cash');
    expect(kindTag(entry('chain_in'))).toBe('Received');
    expect(kindTag(entry('chain_out'))).toBe('Sent');
    expect(amountText(entry('chain_in'))).toBe('+$25.00');
    expect(amountText(entry('chain_out'))).toBe('−$25.00');
  });
});
