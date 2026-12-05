import type { Limits } from '@osprey/shared';

import { formatUsd } from './format';

// What an automatic buy you set up (a recurring buy, a price-drop rule) runs into: your most per trade, if you set
// one. Pure.

/** Said under the amount when it is over your most per trade: such a buy is blocked. Null when it fits, or when you
 * set no limit. */
export function overTradeLimit(usd: number | null, limits: Pick<Limits, 'maxPerTradeUsd'>): string | null {
  if (usd === null || limits.maxPerTradeUsd === null || usd <= limits.maxPerTradeUsd) return null;
  return `That's more than your limit of ${formatUsd(limits.maxPerTradeUsd, 0)} a trade, so a buy this big would be blocked. Lower it, or change your limits in Account.`;
}
