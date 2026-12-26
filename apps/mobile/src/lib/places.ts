import type { TradeCoin } from '@osprey/shared';

import type { CryptoBook } from '../api/client';
import { formatUsd } from './format';

// Where a strategy, a rule or a recurring buy runs. Each of your accounts runs its own, with its own money: the wallet
// on Base, your own Coinbase (crypto), and one stock account. Pure, for tests.

export type Place = CryptoBook | 'stocks';

export const PLACE_NAME: Record<CryptoBook, string> = { real: 'Osprey wallet', coinbase: 'Coinbase' };

/** The stock account's short name: "Osprey stocks" for the one opened through Osprey (at Alpaca), "Coinbase stocks" where
 * Coinbase alone would read as the crypto there, else its broker. */
export const stockPlaceName = (broker: string | undefined): string => (!broker ? 'Stocks' : broker === 'Alpaca' ? 'Osprey stocks' : broker === 'Coinbase' ? 'Coinbase stocks' : broker);

/** The coins in `wanted` that don't trade there; none while its list isn't read yet (undefined). */
export const lacking = (wanted: readonly TradeCoin[], there: readonly TradeCoin[] | undefined): TradeCoin[] => (there ? wanted.filter((c) => !there.includes(c)) : []);

/** The account to open a strategy in: the one shown when its coins trade there, else the first where they do; null when
 * none has them all. */
export function placeFor(coins: readonly TradeCoin[], shown: CryptoBook, there: Partial<Record<CryptoBook, readonly TradeCoin[]>>): CryptoBook | null {
  const fits = (b: CryptoBook) => there[b] !== undefined && lacking(coins, there[b]).length === 0;
  return fits(shown) ? shown : ((Object.keys(there) as CryptoBook[]).find(fits) ?? null);
}

export type PlaceFacts = {
  /** Free cash there; undefined while it loads. */
  free: number | undefined;
  /** Whether crypto is on there; undefined while it loads. */
  on: boolean | undefined;
  /** What it would trade that isn't offered there. */
  lacks: readonly TradeCoin[];
  failed: boolean;
};

/** An account's line under "Run it in": why it can't, or its free cash. */
export function placeLine(p: PlaceFacts): string {
  if (p.lacks.length) return `Doesn't trade ${some(p.lacks)}`;
  if (p.on === false) return 'Crypto is off here. Turn it on in Account first.';
  if (p.free !== undefined) return `${formatUsd(p.free)} free`;
  return p.failed ? "Can't check its cash right now" : 'Checking its cash…';
}

const some = (coins: readonly TradeCoin[]) => (coins.length > 2 ? `${coins.slice(0, 2).join(', ')} and ${coins.length - 2} more` : coins.join(' or '));

/** Why a form can't start there, or null: "Osprey wallet doesn't trade SOL. Pick another account or other coins." */
export const placeProblem = (name: string, { on, lacks }: Pick<PlaceFacts, 'on' | 'lacks'>): string | null =>
  lacks.length ? `${name} doesn't trade ${some(lacks)}. Pick another account or other coins.`
  : on === false ? `Crypto is off in ${name}. Turn it on in Account first, or pick another account.`
  : null;
