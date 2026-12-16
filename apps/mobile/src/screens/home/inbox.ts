import type { InboxMessage } from '@osprey/shared';

// What the inbox shows about a message beyond its words. Pure, for tests.

/** A message about a trade still waiting for an OK: tapping it opens the approvals. */
export const opensApprovals = (m: Pick<InboxMessage, 'kind'>) => m.kind === 'approval_waiting' || m.kind === 'stock_recurring_waiting';

const KIND_LABEL: Record<string, string> = {
  approval_waiting: 'Approval',
  stock_recurring_waiting: 'Approval',
  approval_handled: 'Approval',
  approval_expired: 'Approval',
  auto_fill: 'Auto-trade',
  blocked: 'Not traded',
  catch_up_stopped: 'Not traded',
  loss_limit: 'Loss limit',
  paused: 'Paused',
  permission_expired: 'Permission',
  permission_expiring: 'Permission',
  strategy_halted: 'Strategy',
  transfer_done: 'Transfer',
};

/** The small mono tag over a message ("APPROVAL", "TRANSFER"): what it's about, at a glance. */
export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? 'Notice';
}

/** "2 unread", or "All read" when nothing is. */
export function unreadMeta(unread: number): string {
  return unread === 0 ? 'All read' : `${unread} unread`;
}
