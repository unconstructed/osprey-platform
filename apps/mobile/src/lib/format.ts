// Money and time formatting. Gains and losses always carry a sign, not just a colour.

const MINUS = '−';

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "$12,404.18"; `decimals = 0` gives "$100". */
export function formatUsd(value: number, decimals = 2): string {
  const [whole, cents] = Math.abs(value).toFixed(decimals).split('.');
  return `${value < 0 ? MINUS : ''}$${groupThousands(whole)}${cents ? `.${cents}` : ''}`;
}

/** "+$312.08" or "−$5.00". */
export function formatSignedUsd(value: number): string {
  const v = Math.round(value * 100) / 100;
  return `${v > 0 ? '+' : v < 0 ? MINUS : ''}${formatUsd(Math.abs(v))}`;
}

/** "+3.8%" or "−0.7%". */
export function formatSignedPct(value: number, decimals = 1): string {
  // Whatever rounds to zero shows no sign: "0.00%", not "−0.00%".
  const v = Number(value.toFixed(decimals));
  return `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(decimals)}%`;
}

/**
 * True when a figure formatted here reads as a loss: it starts with a minus. One rule for
 * the loss colour everywhere, so a change that rounds to "$0.00" or "0.00%" never shows in it.
 */
export const readsAsLoss = (formatted: string): boolean => formatted.startsWith(MINUS);

/** A coin price: cents above $1, four decimals below ("$0.1834"). */
export function formatPrice(value: number): string {
  return formatUsd(value, Math.abs(value) >= 1 ? 2 : 4);
}

/** A price someone picked, exactly as picked: "$62,000", "$0.1834", "$58,900.5" (the API's price_text). */
export function priceText(value: number): string {
  const [whole, frac] = String(value).split('.');
  return `$${groupThousands(whole)}${frac ? `.${frac}` : ''}`;
}

/** A coin amount: "0.001684", "1.2500", "1,204.50". */
export function formatQty(value: number): string {
  const a = Math.abs(value);
  if (a >= 1000) return formatUsd(value, 2).replace('$', '');
  if (a >= 1) return value.toFixed(4);
  return a === 0 ? '0' : value.toPrecision(4).replace(/(\.\d*?)0+$/, '$1');
}

/** "14:05" today ("Today 14:05" with `withDay`), else "28 Nov 14:05". In the device's time zone (see zoneNote). */
export function formatWhen(iso: string, now = new Date(), withDay = false): string {
  const d = new Date(iso);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return withDay ? `Today ${time}` : time;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${month} ${time}`;
}

/** A balance split for display: { whole: "24,816", cents: ".42" }. */
export function splitUsd(value: number): { whole: string; cents: string } {
  const [whole, cents] = Math.abs(value).toFixed(2).split('.');
  return { whole: groupThousands(whole), cents: `.${cents}` };
}

/** The device's time zone as an offset from UTC: "UTC−8", "UTC+5:30", or "UTC". */
export function zoneName(offsetMin = -new Date().getTimezoneOffset()): string {
  if (offsetMin === 0) return 'UTC';
  const a = Math.abs(offsetMin);
  const minutes = a % 60 ? `:${String(a % 60).padStart(2, '0')}` : '';
  return `UTC${offsetMin > 0 ? '+' : MINUS}${Math.floor(a / 60)}${minutes}`;
}

/** Said once on a screen of times: "Times are in your time zone (UTC−8)." */
export function zoneNote(offsetMin?: number): string {
  return `Times are in your time zone (${zoneName(offsetMin)}).`;
}

/** A wait in words: "19 s", "1 min 5 s", "3 min"; never negative. (A clock time is "at 14:05", so they don't mix.) */
export function formatWait(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  if (s < 60) return `${s} s`;
  const rest = s % 60;
  return `${Math.floor(s / 60)} min${rest ? ` ${rest} s` : ''}`;
}

/** "14:00" for 840 seconds; never negative. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** "5%", "12.5%". */
export function formatPct(value: number, decimals = 0): string {
  return `${Number(value.toFixed(decimals)).toString()}%`;
}

/** Dollars typed by the customer ("1,250.5", "$20") in cents precision, or null if it isn't a number. */
export function parseUsd(input: string): number | null {
  const cleaned = input.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(cleaned) || cleaned === '' || cleaned === '.') return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

/** An amount field's value: the dollars, or why it isn't valid yet. Empty is not an error, just no amount. */
export function checkAmount(input: string, limits: { min?: number; max?: number } = {}): { usd: number | null; error: string | null } {
  if (input.trim() === '') return { usd: null, error: null };
  const usd = parseUsd(input);
  if (usd === null || usd <= 0) return { usd: null, error: 'Enter an amount above $0.' };
  if (limits.min !== undefined && usd < limits.min) return { usd: null, error: `The smallest amount is ${formatUsd(limits.min)}.` };
  if (limits.max !== undefined && usd > limits.max) return { usd: null, error: `That's more than ${formatUsd(limits.max)}.` };
  return { usd, error: null };
}

/** One option of a setting, with its unit: "5%", "12 hours", "$100", "Off" for null. */
export function formatOption(value: string | number | null, unit = ''): string {
  if (value === null) return 'Off';
  if (typeof value === 'string') return value;
  if (unit === '%') return `${value}%`;
  if (unit === 'usd') return formatUsd(value, Number.isInteger(value) ? 0 : 2);
  if (unit === 'price') return priceText(value);
  if (!unit) return String(value);
  // "1 hour", "12 hours"; "1 coin", "3 coins".
  const word = value === 1 && unit.endsWith('s') ? unit.slice(0, -1) : unit;
  return `${value} ${word}`;
}
