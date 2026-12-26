import type { BrokerLinks, LinkedAccount, LinkedHolding } from '@osprey/shared';

import { formatUsd } from '../../lib/format';
import type { RealCrypto } from '../../lib/realMoney';

/** The brokers not connected yet. */
export function brokersToAdd(d: Extract<BrokerLinks, { available: true }>) {
  return d.brokers.filter((b) => !d.links.some((l) => l.broker === b.id));
}

/** "Primary ****8443", or that its money is still on the way. */
export function accountDetail(a: LinkedAccount): string {
  const name = [a.name, a.number].filter(Boolean).join(' ');
  return a.loaded ? name : `${name}: loading`;
}

export function holdingDetail(h: LinkedHolding): string {
  const units = h.units.toLocaleString('en-US', { maximumFractionDigits: 8 });
  return h.name === h.symbol ? units : `${units} ${h.name}`;
}

export const holdingValue = (h: LinkedHolding) => (h.value === null ? 'No price' : formatUsd(h.value));

/** Whether Osprey trades crypto in their Coinbase: "Trading is on". */
export function coinbaseLine(c: Pick<RealCrypto, 'on'> | null | undefined, error?: { message: string }): string {
  return c ? `Trading is ${c.on ? 'on' : 'off'}` : (error?.message ?? 'Loading');
}

/** A connected account's line on the Account page: what Osprey does there. `crypto`: they may trade crypto there. */
export function linkedDetail(a: LinkedAccount, crypto?: { on?: boolean }): string {
  const parts = [a.tradesStocks ? 'Stocks trade here' : null, crypto ? `Crypto in Coinbase${crypto.on === undefined ? '' : `: ${crypto.on ? 'on' : 'off'}`}` : null].filter((p) => p !== null);
  return parts.join('. ') || accountDetail(a);
}
