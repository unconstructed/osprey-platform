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
  return `${value > 0 ? '+' : value < 0 ? MINUS : ''}${formatUsd(Math.abs(value))}`;
}

/** "+3.8%" or "−0.7%". */
export function formatSignedPct(value: number, decimals = 1): string {
  return `${value > 0 ? '+' : value < 0 ? MINUS : ''}${Math.abs(value).toFixed(decimals)}%`;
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
