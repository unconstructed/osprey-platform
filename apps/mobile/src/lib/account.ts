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
  /**
   * A banner above: the device is offline ('offline'), the balances shown may be old
   * ('stale'), or none came back at all ('unread').
   */
  notice: 'offline' | 'stale' | 'unread' | null;
  /**
   * 'loading': skeletons. 'empty': both zero, so a way to get some. 'rows': the two
   * balances. 'none': nothing read yet, so the rows show dashes (and keep their place).
   */
  body: 'loading' | 'empty' | 'rows' | 'none';
};

/** Which state the test money is in, from what useWalletBalances returns and whether the device is offline. */
export function balancesView({
  balances,
  failed,
  loading,
  offline = false,
}: {
  balances: WalletBalances | null;
  failed: boolean;
  loading: boolean;
  offline?: boolean;
}): BalancesView {
  if (loading) return { notice: null, body: 'loading' };
  // Offline, the network is the reason, whatever Base Sepolia is doing.
  const notice = offline ? 'offline' : failed ? (balances ? 'stale' : 'unread') : null;
  if (!balances) return { notice, body: 'none' };
  return { notice, body: balances.eth <= 0 && balances.usdc <= 0 ? 'empty' : 'rows' };
}

export const BALANCES_NOTICE = {
  offline: "You're offline. Balances will update when you're back.",
  stale: "Balances may be out of date. Base Sepolia isn't answering.",
  unread: "Balances didn't load. Base Sepolia isn't answering.",
} as const;

/**
 * The notice's words. From the second failed read in a row (a Try again that didn't
 * work, say), it says Base Sepolia *still* isn't answering, so a retry that fails
 * changes what's on screen instead of putting the same banner back.
 */
export function balancesNotice(notice: NonNullable<BalancesView['notice']>, failures: number): string {
  if (notice === 'offline' || failures < 2) return BALANCES_NOTICE[notice];
  return notice === 'stale'
    ? "Balances may be out of date. Base Sepolia still isn't answering."
    : "Balances didn't load. Base Sepolia still isn't answering.";
}

export type AccountSection = 'setup' | 'wallet' | 'money' | 'demo';

/**
 * The sections, column by column. One column (phones): Getting started, the wallet, its
 * test money, the Demo account. Two: stacks of about the same height, so no card sits
 * beside an empty half. The wallet keeps its place in and out of a login, so the login
 * that brings in the test money never remounts it.
 */
export function accountColumns(show: { setup: boolean; money: boolean }, two: boolean): AccountSection[][] {
  if (!two) {
    const one: AccountSection[] = ['wallet', 'demo'];
    if (show.money) one.splice(1, 0, 'money');
    if (show.setup) one.unshift('setup');
    return [one];
  }
  if (show.setup) return show.money ? [['setup', 'demo'], ['wallet', 'money']] : [['setup'], ['wallet', 'demo']];
  return show.money ? [['wallet'], ['money', 'demo']] : [['wallet'], ['demo']];
}

/** Section numbers in reading order, down one column and then the next: "01", "02", ... */
export function sectionNumbers(columns: AccountSection[][]): Partial<Record<AccountSection, string>> {
  const n: Partial<Record<AccountSection, string>> = {};
  columns.flat().forEach((key, i) => {
    n[key] = String(i + 1).padStart(2, '0');
  });
  return n;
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
