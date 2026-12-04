import type { Wallet } from '../wallet/types';
import type { WalletBalances } from './chain';
import { formatSignedPct, formatSignedUsd } from './format';
import { sinceStart } from './insights';

// What the Account screen shows for the login, the test wallet's balances and the
// Demo account. Plain functions, so every state can be tested without a screen.

/** The Wallet section's status, top right: checking, logged in (lit) or logged out. */
export function walletMeta(status: Wallet['status']): { label: string; lit: boolean } {
  if (status === 'loading') return { label: 'Checking', lit: false };
  // Making the wallet comes after the login, so the person is already in.
  if (status === 'in' || status === 'creating') return { label: 'Logged in', lit: true };
  return { label: 'Logged out', lit: false };
}

export type BalancesView = {
  /** A banner above: the balances shown may be old ('stale'), or none came back at all ('unread'). */
  notice: 'stale' | 'unread' | null;
  /** 'loading': skeletons. 'empty': both zero, so a way to get some. 'rows': the two balances. 'none': nothing to show. */
  body: 'loading' | 'empty' | 'rows' | 'none';
};

/** Which state the test money is in, from what useWalletBalances returns. */
export function balancesView({
  balances,
  failed,
  loading,
}: {
  balances: WalletBalances | null;
  failed: boolean;
  loading: boolean;
}): BalancesView {
  if (loading) return { notice: null, body: 'loading' };
  const notice = failed ? (balances ? 'stale' : 'unread') : null;
  if (!balances) return { notice, body: 'none' };
  return { notice, body: balances.eth <= 0 && balances.usdc <= 0 ? 'empty' : 'rows' };
}

export const BALANCES_NOTICE = {
  stale: "Balances may be out of date. Base Sepolia isn't answering.",
  unread: "Balances didn't load. Base Sepolia isn't answering.",
} as const;

/** Section numbers in screen order, with no gaps for the ones not shown: "01", "02", ... */
export function sectionNumbers(show: { setup: boolean; money: boolean }): {
  setup: string | null;
  wallet: string;
  money: string | null;
  demo: string;
} {
  let n = 0;
  const next = () => String(++n).padStart(2, '0');
  return { setup: show.setup ? next() : null, wallet: next(), money: show.money ? next() : null, demo: next() };
}

/**
 * The Demo account against what it started with, in one line: "+$12.30 · +0.12% since
 * start". `down` follows the dollars as shown, so "$0.00" is never in the loss colour.
 */
export function demoSince(total: number, startUsd: number): { text: string; down: boolean } {
  const { changeUsd, changePct } = sinceStart(total, startUsd);
  const usd = formatSignedUsd(changeUsd);
  return { text: `${usd} · ${formatSignedPct(changePct, 2)} since start`, down: usd.startsWith('−') };
}

/**
 * The widest a wallet address may be drawn so that, when it doesn't fit on one line, it
 * wraps into even lines instead of leaving a character or two alone on the last one.
 * Undefined when it fits (or before the room is known). Monospace: every character is
 * `charWidth` wide.
 */
export function balancedWidth(chars: number, room: number, charWidth: number): number | undefined {
  if (!(room > 0) || !(charWidth > 0) || chars * charWidth <= room) return undefined;
  const perLine = Math.max(1, Math.floor(room / charWidth));
  const lines = Math.ceil(chars / perLine);
  // A little slack, so rounding in the text engine never pushes the last character down.
  return Math.ceil(chars / lines) * charWidth + 2;
}
