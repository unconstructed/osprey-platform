import { COIN_NAMES, type Coin, type CoinInfo } from '@osprey/shared';

// Coin names: the featured coins' from @osprey/shared, every other coin's as the API's list (GET /coins) gave it.

const names: Record<Coin, string> = { ...COIN_NAMES };

/** A coin's name ('Bitcoin'), or its symbol when the app hasn't seen one yet. */
export function coinName(coin: Coin): string {
  return names[coin] ?? coin;
}

/** Keeps the names of a coin list (each one seen stays known), so coinName() can show them. */
export function rememberNames(coins: readonly CoinInfo[]): void {
  for (const c of coins) names[c.coin] = c.name;
}
