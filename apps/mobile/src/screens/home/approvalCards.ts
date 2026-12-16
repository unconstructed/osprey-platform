import type { Approval, Fill, RealSwap, StockRebalance } from '@osprey/shared';

import { formatUsd } from '../../lib/format';

// Approval cards: the approvals waiting, plus the ones just decided on this screen (so the result stays in view
// after the list refreshes and drops them). Pure, for tests.

/** sending: approved on the real book, its swap on its way to Base (Activity shows how it ends). */
export type Outcome = { kind: 'approved'; fill: Fill } | { kind: 'sending'; swap: RealSwap } | { kind: 'skipped' } | { kind: 'failed'; message: string };
export type Decided = { approval: Approval; outcome: Outcome };
export type ApprovalCard = { approval: Approval; outcome: Outcome | null };

/** A stock mix's rebalance on the same list: approved (its trades are on their way), skipped or not made. */
export type RebalanceOutcome = { kind: 'approved'; rebalance: StockRebalance } | { kind: 'skipped' } | { kind: 'failed'; message: string };
export type RebalanceDecided = { rebalance: StockRebalance; outcome: RebalanceOutcome };
export type RebalanceCardData = { rebalance: StockRebalance; outcome: RebalanceOutcome | null };
/** One card on Home or in Approvals: a crypto approval or a stock mix's rebalance. */
export type AnyCard = ApprovalCard | RebalanceCardData;

export const cardId = (c: AnyCard): string => ('approval' in c ? c.approval.id : c.rebalance.id);
const cardAt = (c: AnyCard): number => Date.parse('approval' in c ? c.approval.createdAt : c.rebalance.createdAt);

/** Waiting approvals and decided ones, newest first, each once. A decision wins over the list's copy. */
export function approvalCards(pending: readonly Approval[], decided: Readonly<Record<string, Decided>>): ApprovalCard[] {
  const cards = new Map<string, ApprovalCard>();
  for (const a of pending) cards.set(a.id, { approval: a, outcome: null });
  for (const d of Object.values(decided)) cards.set(d.approval.id, { approval: d.approval, outcome: d.outcome });
  return [...cards.values()].sort((x, y) => Date.parse(y.approval.createdAt) - Date.parse(x.approval.createdAt));
}

/** Waiting rebalances and ones decided here, newest first, each once. A decision wins over the list's copy. */
export function rebalanceCards(waiting: readonly StockRebalance[], decided: Readonly<Record<string, RebalanceDecided>>): RebalanceCardData[] {
  const cards = new Map<string, RebalanceCardData>();
  for (const r of waiting) cards.set(r.id, { rebalance: r, outcome: null });
  for (const d of Object.values(decided)) cards.set(d.rebalance.id, { rebalance: d.rebalance, outcome: d.outcome });
  return [...cards.values()];
}

/** Crypto approvals and stock rebalances in one list, newest first. */
export function allCards(approvals: readonly ApprovalCard[], rebalances: readonly RebalanceCardData[]): AnyCard[] {
  return [...approvals, ...rebalances].sort((x, y) => cardAt(y) - cardAt(x));
}

/**
 * What Home shows: every card decided here (its result, until Done), then the first `max` still waiting. Decided
 * cards don't take a waiting one's place.
 */
export function homeCards<C extends AnyCard>(cards: readonly C[], max: number): C[] {
  let waiting = 0;
  return cards.filter((c) => c.outcome !== null || waiting++ < max);
}

/** Seconds left before an approval expires (0 when it has). */
export function secondsLeft(approval: Approval, nowMs: number): number {
  return Math.max(0, Math.floor((Date.parse(approval.expiresAt) - nowMs) / 1000));
}

/**
 * Why an approved trade filled at another amount than asked (cut to fit the level's limits, or re-sized to the
 * strategy's target at today's price: the API adds that to the fill's why), or null when it is the same.
 */
export function amountChange(a: Pick<Approval, 'usd' | 'why'>, f: Pick<Fill, 'usd' | 'why'>): string | null {
  if (Math.abs(f.usd - a.usd) < 0.005) return null;
  const extra = f.why.startsWith(a.why) ? f.why.slice(a.why.length).trim() : '';
  return `${formatUsd(f.usd)} instead of the ${formatUsd(a.usd)} asked. ${extra || 'The amount follows the live price and your limits.'}`;
}

/** "Buy $360.00 of BTC". */
export function approvalTitle(a: Pick<Approval, 'side' | 'usd' | 'coin'>): string {
  return `${a.side === 'buy' ? 'Buy' : 'Sell'} ${formatUsd(a.usd)} of ${a.coin}`;
}

/** 400s after which the approval still waits: live prices offline, or a buy whose cash comes from a sale not yet approved. */
const STILL_WAITING = ['prices_offline', 'sell_first'];

/**
 * Whether a failed approve or skip closes the card. A 4xx means the server decided (the approval is now failed,
 * expired or gone), unless it says the approval still waits; no answer or a server error leaves it waiting, so the
 * person can try again.
 */
export function closesCard(status: number, code = ''): boolean {
  return status >= 400 && status < 500 && !STILL_WAITING.includes(code);
}

/** The card whose Approve is the screen's one orange action: the first still waiting (null when none is). */
export function leadId(cards: readonly AnyCard[]): string | null {
  const lead = cards.find((c) => c.outcome === null);
  return lead ? cardId(lead) : null;
}

/** 400s after which a rebalance still waits: the mix or everything is paused, or trading is on hold for a while. */
const REBALANCE_STILL_WAITING = ['paused', 'kill_switch', 'strategy_halted'];

/** Like closesCard, for a rebalance: an expired or already decided one closes; a paused or held one still waits. */
export function closesRebalance(status: number, code = ''): boolean {
  return status >= 400 && status < 500 && !REBALANCE_STILL_WAITING.includes(code);
}
