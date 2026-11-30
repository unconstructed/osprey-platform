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
  if (kind === 'trade' || kind === 'blocked' || kind === 'dropped') return 'trades';
  if (kind === 'cash_in' || kind === 'cash_out') return 'cash';
  if (kind.startsWith('approval_')) return 'approvals';
  return 'controls';
}

export function filterEntries(entries: readonly ActivityEntry[], filter: Filter): ActivityEntry[] {
  return filter === 'all' ? [...entries] : entries.filter((e) => filterOf(e.kind) === filter);
}

export function emptyText(filter: Filter): string {
  return `No ${FILTER_NOUN[filter]} yet`;
}

const SOURCE_LABEL: Record<Source, string> = {
  manual: 'By hand',
  strategy: 'Strategy',
  rule: 'Rule',
  recurring: 'Recurring buy',
  hold_mix: 'Hold this mix',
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
  if (e.kind === 'cash_in') return `+${amount}`;
  if (e.kind === 'cash_out') return `−${amount}`;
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
