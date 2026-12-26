import { COINBASE_FEES } from '../../lib/realMoney';
import { MAX_AMOUNT_USD, type RecurringBuy, type TradeCoin } from '@osprey/shared';

import type { RecurringRequest } from '../../api/client';
import { checkAmount, formatUsd } from '../../lib/format';

// Recurring buys: their schedule in words (UTC, and the same moment in local time), and the edit form's draft.
// The API's schedule: hour = top of every hour; day = hourUtc; week = weekday (0 = Monday) at hourUtc; month = the
// 1st at hourUtc.

export type Every = RecurringBuy['every'];
export const EVERY: readonly Every[] = ['hour', 'day', 'week', 'month'];
export const EVERY_LABEL: Record<Every, string> = { hour: 'Hour', day: 'Day', week: 'Week', month: 'Month' };
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export const MIN_RECURRING_USD = 1;
export const MAX_RECURRING_USD = MAX_AMOUNT_USD;

const mod = (n: number, m: number) => ((n % m) + m) % m;

const WHEN_ASKED =
  'Auto-trade needs the auto-trading permission in Account; Approve each trade waits 30 minutes for your OK on Home.';

/** The recurring-buy screens' words: the paper account's, or real money's (swaps on Base). */
export const recurringCopy = (paper: boolean, coinbase = false) => (paper ? PAPER_COPY : coinbase ? COINBASE_COPY : REAL_COPY);
const PAPER_COPY = {
  empty: 'Buy a coin with paper money every hour, day, week or month, on its own or after your OK each time.',
  note: `Paper money. Each run is a buy at the live price with a 0.3% fee. ${WHEN_ASKED}`,
  amountHint: 'From your free paper cash, with the 0.3% fee.',
  footer: 'Paper money only. You can pause or delete it any time.',
};
const REAL_COPY = {
  empty: 'Buy a coin with your USDC every hour, day, week or month, on its own or after your OK each time.',
  note: `Each run buys from your own wallet, within your limits. Fees are inside the price; no Osprey fee. ${WHEN_ASKED}`,
  amountHint: 'From your free cash (USDC), fees included.',
  footer: 'Real money from your wallet. You can pause or delete it any time.',
};
const COINBASE_COPY = {
  empty: 'Buy a coin with your cash in Coinbase every hour, day, week or month, on its own or after your OK each time.',
  note: `Each run buys in your own Coinbase, within your limits. ${COINBASE_FEES} ${WHEN_ASKED}`,
  amountHint: 'From your free cash in Coinbase, fees included.',
  footer: 'Real money in your Coinbase. You can pause or delete it any time.',
};

/** "09:00". */
export const clock = (minutesOfDay: number) => `${String(Math.floor(minutesOfDay / 60)).padStart(2, '0')}:${String(minutesOfDay % 60).padStart(2, '0')}`;

/** Minutes local time is ahead of UTC (east positive), right now on this device. */
export const localOffsetMinutes = () => -new Date().getTimezoneOffset();

/**
 * `hourUtc` (on `weekday`, 0 = Monday, if given) in local time: the local weekday, "HH:MM", and the day shift
 * (-1 the day before, +1 the day after).
 */
export function toLocal(weekday: number | null, hourUtc: number, offsetMin: number): { weekday: number | null; time: string; dayShift: number } {
  const total = hourUtc * 60 + offsetMin;
  const dayShift = Math.floor(total / 1440);
  return { weekday: weekday === null ? null : mod(weekday + dayShift, 7), time: clock(mod(total, 1440)), dayShift };
}

/** " (10:00 your time)", or "" when local time is UTC. */
function localPart(every: Every, weekday: number | null, hourUtc: number, offsetMin: number): string {
  if (offsetMin === 0) return '';
  const l = toLocal(weekday, hourUtc, offsetMin);
  if (every === 'week' && l.weekday !== null) return ` (${WEEKDAYS[l.weekday]} ${l.time} your time)`;
  const shift = every === 'month' && l.dayShift !== 0 ? (l.dayShift > 0 ? ' on the 2nd' : ' the day before') : '';
  return ` (${l.time}${shift} your time)`;
}

/** "Every Friday at 14:00 UTC (15:00 your time)". */
export function describeSchedule(s: { every: Every; weekday: number | null; hourUtc: number | null }, offsetMin: number): string {
  if (s.every === 'hour') return 'Every hour, on the hour';
  const hour = s.hourUtc ?? 0;
  const at = `at ${clock(hour * 60)} UTC${localPart(s.every, s.weekday, hour, offsetMin)}`;
  if (s.every === 'day') return `Every day ${at}`;
  if (s.every === 'week') return `Every ${WEEKDAYS[s.weekday ?? 0]} ${at}`;
  return `On the 1st of each month ${at}`;
}

/** "$25 of BTC". */
export const describeBuy = (rb: { usd: number; coin: TradeCoin }) => `${formatUsd(rb.usd, Number.isInteger(rb.usd) ? 0 : 2)} of ${rb.coin}`;

/** The edit form. `amount` is the text typed. */
export type RecurringDraft = {
  coin: TradeCoin;
  amount: string;
  every: Every;
  weekday: number;
  hourUtc: number;
  mode: RecurringBuy['mode'];
};

/** A new buy: "$25 of BTC every Friday", at 14:00 UTC, each run waiting for your OK. */
export function newDraft(coin: TradeCoin = 'BTC'): RecurringDraft {
  return { coin, amount: '25', every: 'week', weekday: 4, hourUtc: 14, mode: 'approve' };
}

export function draftOf(rb: RecurringBuy): RecurringDraft {
  return {
    coin: rb.coin,
    amount: String(rb.usd),
    every: rb.every,
    weekday: rb.weekday ?? 4,
    hourUtc: rb.hourUtc ?? 14,
    mode: rb.mode,
  };
}

export const checkRecurringAmount = (amount: string) => checkAmount(amount, { min: MIN_RECURRING_USD, max: MAX_RECURRING_USD });

/** The request body, with the parts of the schedule that don't apply set to null. Null if the amount isn't valid. */
export function toRequest(d: RecurringDraft): RecurringRequest | null {
  const { usd } = checkRecurringAmount(d.amount);
  if (usd === null) return null;
  return {
    coin: d.coin,
    usd,
    every: d.every,
    weekday: d.every === 'week' ? d.weekday : null,
    hourUtc: d.every === 'hour' ? null : d.hourUtc,
    mode: d.mode,
  };
}
