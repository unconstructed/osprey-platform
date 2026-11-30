import type { ActivityEntry, Strategy, Subscription } from '@osprey/shared';

import activityFixture from '../../../../../../packages/shared/fixtures/api/activity.json';
import strategiesFixture from '../../../../../../packages/shared/fixtures/api/strategies.json';
import subscriptionsFixture from '../../../../../../packages/shared/fixtures/api/subscriptions.json';
import { amountText, exactQty, filterEntries, filterOf, poolLabel, rememberedEntry, rememberEntries, sourceLabel } from '../entries';

const [sold, bought] = activityFixture as ActivityEntry[];
const subscriptions = subscriptionsFixture as Subscription[];
const strategies = strategiesFixture as Strategy[];
const entry = (kind: ActivityEntry['kind'], id = kind): ActivityEntry => ({ id, at: sold.at, kind, title: kind, detail: '', why: null, fill: null, amountUsd: null });

describe('activity filters', () => {
  it('sort every kind into trades, cash, approvals or controls', () => {
    expect(['trade', 'blocked', 'dropped'].map((k) => filterOf(k as ActivityEntry['kind']))).toEqual(['trades', 'trades', 'trades']);
    expect(filterOf('cash_in')).toBe('cash');
    expect(filterOf('approval_expired')).toBe('approvals');
    expect(filterOf('permission_revoked')).toBe('controls');
    expect(filterOf('account_reset')).toBe('controls');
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
    expect(sourceLabel('hold_mix')).toBe('Hold this mix');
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
