import type { BrokerLinks, LinkedAccount, LinkedHolding } from '@osprey/shared';

import { formatUsd } from '../../lib/format';

/** The brokers not connected yet. */
export function brokersToAdd(d: Extract<BrokerLinks, { available: true }>) {
  return d.brokers.filter((b) => !d.links.some((l) => l.broker === b.id));
}

export const moneyText = (usd: number) => formatUsd(usd);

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
