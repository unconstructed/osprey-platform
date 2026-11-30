import { MAX_AMOUNT_USD, type Transfer } from '@osprey/shared';

import { formatSignedUsd, formatWait, formatWhen } from '../../lib/format';

// The pretend bank: transfers in words. No real money moves; real ones come later through Coinbase or MoonPay.

export const PRETEND_BANK_NOTE = 'A pretend bank: no real money moves. Real banks come later, through Coinbase or MoonPay.';
export const MAX_TRANSFER_USD = MAX_AMOUNT_USD;
export const MIN_TRANSFER_USD = 1;

const KIND: Record<Transfer['kind'], string> = { deposit: 'Added from bank', withdrawal: 'Cash out to bank', card: 'Added with a card' };

/** "Added from bank". */
export const transferTitle = (t: Transfer) => KIND[t.kind];

/** "+$500.00" in, "−$300.00" out. */
export const transferAmount = (t: Transfer) => formatSignedUsd(t.kind === 'withdrawal' ? -t.usd : t.usd);

/** "Arrives in 14 s", "Arriving any moment" (the server finishes transfers every 30 seconds), or "Arrived at 12:00". */
export function transferStatus(t: Transfer, nowMs: number): string {
  if (t.status === 'completed') return `${t.kind === 'withdrawal' ? 'Arrived at bank' : 'Arrived'} at ${formatWhen(t.completedAt ?? t.completesAt, new Date(nowMs))}`;
  const left = (Date.parse(t.completesAt) - nowMs) / 1000;
  return left > 0 ? `Arrives in ${formatWait(left)}` : 'Arriving any moment';
}

/** Four made-up digits, as the API wants, or why not. */
export const last4Problem = (last4: string) => (/^\d{4}$/.test(last4) ? null : 'Four digits, made up.');

/** True while any transfer is still on its way. */
export const anyPending = (transfers: Transfer[]) => transfers.some((t) => t.status === 'pending');
