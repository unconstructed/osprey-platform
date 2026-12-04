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

/** A coin amount: "0.001684", "1.2500", "1,204.50". */
export function formatQty(value: number): string {
  const a = Math.abs(value);
  if (a >= 1000) return formatUsd(value, 2).replace('$', '');
  if (a >= 1) return value.toFixed(4);
  return a === 0 ? '0' : value.toPrecision(4).replace(/(\.\d*?)0+$/, '$1');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
/** "28 Nov", with the year when it isn't this year: "28 Nov 2025". */
const dayMonth = (d: Date, now: Date) =>
  `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? '' : ` ${d.getFullYear()}`}`;

/** "14:05" today, else "28 Nov 14:05". */
export function formatWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return hhmm(d);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hhmm(d)}`;
}

/** A day heading: "Today", "Yesterday" or "28 Nov" ("28 Nov 2025" in another year). */
export function formatDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (sameDay(d, now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return 'Yesterday';
  return dayMonth(d, now);
}

/** How long ago `ms` (a timestamp) was: "just now", "12s ago", "3 min ago", "2 h ago", "4 d ago". */
export function formatAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

/** "Started today 05:00" or "Started 28 Nov". */
export function formatStarted(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return sameDay(d, now) ? `Started today ${hhmm(d)}` : `Started ${dayMonth(d, now)}`;
}

/** A balance split for display: { whole: "24,816", cents: ".42" }. */
export function splitUsd(value: number): { whole: string; cents: string } {
  const [whole, cents] = Math.abs(value).toFixed(2).split('.');
  return { whole: groupThousands(whole), cents: `.${cents}` };
}

/** "14:00" for 840 seconds; never negative. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
