import type { Approval, Fill, StockRebalance } from '@osprey/shared';

import approvalsFixture from '../../../../../../packages/shared/fixtures/api/approvals.json';
import rebalancesFixture from '../../../../../../packages/shared/fixtures/api/stock-rebalances.json';
import {
  allCards,
  amountChange,
  approvalCards,
  approvalTitle,
  cardId,
  closesCard,
  closesRebalance,
  homeCards,
  leadId,
  rebalanceCards,
  secondsLeft,
  type ApprovalCard,
} from '../approvalCards';

const [btc, eth] = approvalsFixture as Approval[];
const fill = { id: 'f1', coin: 'BTC', side: 'buy', qty: 0.0072, price: 50000, usd: 360, fee: 1.08 } as Fill;

describe('approval cards', () => {
  it('keep a decision in view after the list drops it, newest first', () => {
    const later = { ...eth, id: 'later', createdAt: '2026-11-30T12:05:00Z' };
    const cards = approvalCards([later], { [btc.id]: { approval: btc, outcome: { kind: 'approved', fill } } });
    expect(cards.map((c) => [c.approval.id, c.outcome?.kind ?? null])).toEqual([
      ['later', null],
      [btc.id, 'approved'],
    ]);
  });

  it('show each approval once, with its decision winning over the waiting copy', () => {
    const cards = approvalCards([btc, eth], { [btc.id]: { approval: btc, outcome: { kind: 'skipped' } } });
    expect(cards).toHaveLength(2);
    expect(cards.find((c) => c.approval.id === btc.id)?.outcome).toEqual({ kind: 'skipped' });
  });

  it("on Home, show every decided card and the first few waiting: a decided card doesn't take a waiting one's place", () => {
    const wait = (id: string): ApprovalCard => ({ approval: { ...btc, id }, outcome: null });
    const done = (id: string): ApprovalCard => ({ approval: { ...btc, id }, outcome: { kind: 'skipped' } });
    const shown = homeCards([done('d1'), wait('w1'), done('d2'), wait('w2'), wait('w3'), wait('w4')], 3);
    expect(shown.map((c) => c.approval.id)).toEqual(['d1', 'w1', 'd2', 'w2', 'w3']);
  });

  it('give the orange Approve to the first card still waiting, and none when nothing waits', () => {
    const wait = (id: string): ApprovalCard => ({ approval: { ...btc, id }, outcome: null });
    const done = (id: string): ApprovalCard => ({ approval: { ...btc, id }, outcome: { kind: 'skipped' } });
    expect(leadId([done('d1'), wait('w1'), wait('w2')])).toBe('w1');
    expect(leadId([done('d1')])).toBeNull();
    expect(leadId([])).toBeNull();
  });

  it('put stock rebalances on the same list, newest first, and count them', () => {
    const rb = rebalancesFixture.rebalances[0] as StockRebalance;
    const older = { ...rb, id: 'rb-old', createdAt: '2020-01-01T00:00:00Z' };
    const newer = { ...rb, id: 'rb-new', createdAt: '2030-01-01T00:00:00Z' };
    const stock = rebalanceCards([older, newer], { [older.id]: { rebalance: older, outcome: { kind: 'skipped' } } });
    const cards = allCards(approvalCards([btc], {}), stock);
    expect(cards.map(cardId)).toEqual(['rb-new', btc.id, 'rb-old']);
    expect(cards.filter((c) => c.outcome === null)).toHaveLength(2);
    expect(leadId(cards)).toBe('rb-new');
    expect(homeCards(cards, 1).map(cardId)).toEqual(['rb-new', 'rb-old']);
  });

  it('keep a rebalance open when the mix or trading is only paused', () => {
    expect(closesRebalance(400, 'expired')).toBe(true);
    expect(closesRebalance(400, 'already_placing')).toBe(true);
    expect(closesRebalance(400, 'paused')).toBe(false);
    expect(closesRebalance(400, 'kill_switch')).toBe(false);
    expect(closesRebalance(503, 'broker_unavailable')).toBe(false);
  });

  it('say why an approved trade filled at another amount than asked', () => {
    const asked = { usd: 800, why: 'Steady mix: back to its mix.' };
    expect(amountChange(asked, { usd: 800, why: asked.why })).toBeNull();
    const cut = 'Cut from $800.00 to $799.43 to keep at least 20% cash (the Steady level\'s limit).';
    expect(amountChange(asked, { usd: 799.43, why: `${asked.why} ${cut}` })).toBe(`$799.43 instead of the $800.00 asked. ${cut}`);
    expect(amountChange(asked, { usd: 790, why: 'Other.' })).toBe('$790.00 instead of the $800.00 asked. The amount follows the live price and your limits.');
  });

  it('count down to the expiry and stop at zero', () => {
    const created = Date.parse(btc.createdAt);
    expect(secondsLeft(btc, created)).toBe(15 * 60);
    expect(secondsLeft(btc, created + 14 * 60_000 + 500)).toBe(59);
    expect(secondsLeft(btc, created + 20 * 60_000)).toBe(0);
  });

  it('say what the trade is, and close only when the server decided', () => {
    expect(approvalTitle(btc)).toBe('Buy $360.00 of BTC');
    expect(approvalTitle({ side: 'sell', usd: 12.5, coin: 'ETH' })).toBe('Sell $12.50 of ETH');
    expect(closesCard(400)).toBe(true);
    expect(closesCard(404)).toBe(true);
    expect(closesCard(0)).toBe(false);
    expect(closesCard(503)).toBe(false);
    // still waiting: approve the sale that pays for this buy first, or prices are back soon
    expect(closesCard(400, 'sell_first')).toBe(false);
    expect(closesCard(400, 'prices_offline')).toBe(false);
    expect(closesCard(400, 'expired')).toBe(true);
  });
});
