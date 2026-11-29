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

/** "14:05" today, else "28 Nov 14:05". */
export function formatWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return time;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  return `${d.getDate()} ${month} ${time}`;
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
