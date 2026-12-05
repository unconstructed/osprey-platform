import type { Limits, RiskLevel } from '@osprey/shared';

import { formatUsd } from './format';

// What an automatic buy you set up (a recurring buy, a price-drop rule) runs into: your most per trade, if you set
// one, and your risk level's cash and one-coin limits, which cut a buy down to fit (the trade then says by how
// much). Pure.

/** Said under the amount when it is over your most per trade: such a buy is blocked. Null when it fits, or when you
 * set no limit. */
export function overTradeLimit(usd: number | null, limits: Pick<Limits, 'maxPerTradeUsd'>): string | null {
  if (usd === null || limits.maxPerTradeUsd === null || usd <= limits.maxPerTradeUsd) return null;
  return `That's more than your limit of ${formatUsd(limits.maxPerTradeUsd, 0)} a trade, so a buy this big would be blocked. Lower it, or change your limits in Account.`;
}

/** How the level shapes each buy: "Each buy keeps your free money at at least 20% in cash and ...". */
export function levelCutNote(level: Pick<RiskLevel, 'name' | 'minCashPct' | 'maxCoinPct'> | undefined): string | null {
  if (!level) return null;
  const parts = [level.minCashPct > 0 ? `at least ${level.minCashPct}% in cash` : null, `at most ${level.maxCoinPct}% in one coin`];
  return `Each buy keeps your free money at ${parts.filter(Boolean).join(' and ')} (your ${level.name} level), so a buy may be cut down to fit. The trade then says by how much.`;
}
