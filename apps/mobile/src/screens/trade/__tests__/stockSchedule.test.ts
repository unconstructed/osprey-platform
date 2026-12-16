import type { StockRecurringBuy } from '@osprey/shared';

import { describeStockBuy, describeStockSchedule, newStockDraft, recurringDetail, stockDraftOf, toStockRequest } from '../stockSchedule';

const rb: StockRecurringBuy = {
  id: 'r1',
  symbol: 'SPY',
  usd: 50,
  every: 'week',
  weekday: 2,
  mode: 'approve',
  status: 'active',
  nextRunAt: '2026-12-02T14:35:00Z',
  waiting: null,
  realMoney: false,
};

describe('recurring stock buys in words', () => {
  it('says when it buys', () => {
    expect(describeStockSchedule(rb)).toBe('Every Wednesday at the market open');
    expect(describeStockSchedule({ every: 'day', weekday: null })).toBe('Every trading day at the market open');
    expect(describeStockSchedule({ every: 'month', weekday: null })).toBe('The first trading day of each month, at the open');
    expect(describeStockBuy({ usd: 12.5, symbol: 'VOO' })).toBe('$12.50 of VOO');
  });

  it('builds the request from the form', () => {
    expect(toStockRequest(newStockDraft())).toEqual({ symbol: 'SPY', usd: 50, every: 'week', weekday: 0, mode: 'approve' });
    expect(toStockRequest({ ...stockDraftOf(rb), every: 'day', symbol: ' voo ' })).toEqual({ symbol: 'VOO', usd: 50, every: 'day', weekday: null, mode: 'approve' });
    expect(toStockRequest({ ...newStockDraft(), amount: '' })).toBeNull();
  });

  it('puts what waits first on the Trade row', () => {
    expect(recurringDetail(undefined)).toBe('Buy a stock or fund on a schedule');
    expect(recurringDetail([])).toBe('Buy a stock or fund on a schedule');
    expect(recurringDetail([rb, { ...rb, id: 'r2', status: 'paused' }])).toBe('2 set up, 1 paused');
    const w = { since: '2026-12-02T14:35:00Z', until: '2026-12-02T21:00:00Z', note: null };
    expect(recurringDetail([rb, { ...rb, id: 'r2', waiting: w }])).toBe('1 waiting for your OK');
  });
});
