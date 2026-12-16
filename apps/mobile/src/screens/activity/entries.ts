import type { ActivityEntry, ActivityKind, Fill, Source, Strategy, Subscription } from '@osprey/shared';

import { formatUsd } from '../../lib/format';

// Activity's filters and the words for a fill's source and pool. Pure, for tests.

export const FILTERS = ['all', 'trades', 'cash', 'approvals', 'controls'] as const;
export type Filter = (typeof FILTERS)[number];

export const FILTER_LABEL: Record<Filter, string> = {
  all: 'All',
  trades: 'Trades',
  cash: 'Cash',
  approvals: 'Approvals',
  controls: 'Controls',
};

/** What each filter is called when it finds nothing: "No trades yet". */
const FILTER_NOUN: Record<Filter, string> = {
  all: 'activity',
  trades: 'trades',
  cash: 'cash moves',
  approvals: 'approvals',
  controls: 'changes to your settings',
};

/** Which filter (besides All) an entry belongs to. Trades include blocked and dropped ones, with the reason. */
export function filterOf(kind: ActivityKind): Exclude<Filter, 'all'> {
  if (kind === 'trade' || kind === 'blocked' || kind === 'dropped' || kind.startsWith('stock_')) return 'trades';
  if (kind === 'cash_in' || kind === 'cash_out' || kind === 'chain_in' || kind === 'chain_out') return 'cash';
  if (kind.startsWith('approval_')) return 'approvals';
  return 'controls';
}

export function filterEntries(entries: readonly ActivityEntry[], filter: Filter): ActivityEntry[] {
  return filter === 'all' ? [...entries] : entries.filter((e) => filterOf(e.kind) === filter);
}

export function emptyText(filter: Filter): string {
  return `No ${FILTER_NOUN[filter]} yet`;
}

/** A filter that finds nothing: "No matches for Cash". */
export function noMatchText(filter: Filter): string {
  return `No matches for ${FILTER_LABEL[filter]}`;
}

/** A short printed tag for what happened, above the entry: "Buy", "Cash in", "Blocked". */
export function kindTag(e: Pick<ActivityEntry, 'kind' | 'fill'>): string {
  switch (e.kind) {
    case 'trade':
      return e.fill?.side === 'sell' ? 'Sell' : 'Buy';
    case 'blocked':
      return 'Blocked';
    case 'dropped':
      return 'Dropped';
    case 'cash_in':
      return 'Cash in';
    case 'cash_out':
      return 'Cash out';
    case 'subscription_started':
    case 'subscription_changed':
    case 'subscription_stopped':
      return 'Strategy';
    case 'rule_changed':
      return 'Rule';
    case 'permission_granted':
    case 'permission_revoked':
    case 'permission_expired':
      return 'Permission';
    case 'paused':
      return 'Paused';
    case 'resumed':
      return 'Resumed';
    case 'limits_changed':
      return 'Limits';
    case 'level_changed':
      return 'Level';
    case 'account_reset':
      return 'Reset';
    case 'stock_order':
      return 'Stock order';
    case 'stock_buy':
      return 'Stock buy';
    case 'stock_sell':
      return 'Stock sell';
    case 'broker_connected':
    case 'broker_disconnected':
      return 'Broker';
    case 'god_mode':
      return 'God mode';
    case 'real_money':
      return 'Real money';
    case 'chain_in':
      return 'Received';
    case 'chain_out':
      return 'Sent';
    default:
      return 'Approval';
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The clock time of an entry, in the device's time zone: "09:05". */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** What a day is called above its entries: "Today", "Yesterday", "28 Nov", or "28 Nov 2025" in another year. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

export type DayGroup<T> = { key: string; label: string; items: T[] };

/** A list, newest first, in runs of the same day (the device's time zone), keeping its order. */
export function groupByDay<T extends { at: string }>(items: readonly T[], now = new Date()): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const item of items) {
    const key = new Date(item.at).toDateString();
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.at, now), items: [item] });
  }
  return groups;
}

const SOURCE_LABEL: Record<Source, string> = {
  manual: 'By hand',
  strategy: 'Strategy',
  rule: 'Rule',
  recurring: 'Recurring buy',
  dev: 'Developer test',
};

export const sourceLabel = (source: Source) => SOURCE_LABEL[source];

/** Which pool a fill traded in: the free pool, or a strategy's share (named when the subscription is known). */
export function poolLabel(
  fill: Pick<Fill, 'subscriptionId'>,
  subscriptions: readonly Subscription[] | undefined,
  strategies: readonly Strategy[] | undefined,
): string {
  if (!fill.subscriptionId) return 'Free pool';
  const sub = subscriptions?.find((s) => s.id === fill.subscriptionId);
  if (!sub) return subscriptions ? "A strategy's share (since stopped)" : "A strategy's share";
  const name = strategies?.find((s) => s.slug === sub.strategy)?.name ?? sub.strategy;
  return `${name}'s share`;
}

/** Cash in or out of the account for an entry, with its sign ("+$100.00"), or null when it moves no money. */
export function amountText(e: Pick<ActivityEntry, 'kind' | 'amountUsd' | 'fill'>): string | null {
  if (e.amountUsd === null) return null;
  const amount = formatUsd(e.amountUsd);
  if (e.kind === 'cash_in' || e.kind === 'chain_in') return `+${amount}`;
  if (e.kind === 'cash_out' || e.kind === 'chain_out') return `−${amount}`;
  if (e.kind === 'trade' && e.fill) return e.fill.side === 'buy' ? `−${amount}` : `+${formatUsd(e.fill.usd - e.fill.fee)}`;
  return amount;
}

/** A fill's quantity in full, up to 8 significant digits: "0.02773519". */
export function exactQty(qty: number): string {
  return String(Number(qty.toPrecision(8)));
}

// Entries seen in Activity, so the details screen can show one without fetching again (there is no
// GET /activity/{id}).
const seen = new Map<string, ActivityEntry>();

export function rememberEntries(entries: readonly ActivityEntry[]): void {
  for (const e of entries) seen.set(e.id, e);
}

export function rememberedEntry(id: string): ActivityEntry | undefined {
  return seen.get(id);
}
