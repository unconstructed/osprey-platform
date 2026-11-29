// Types shared by the app and, later, the services.

/** Coins in the first version, all on Base (Base Sepolia testnet in dev). */
export const COINS = ['BTC', 'ETH', 'USDC'] as const;
export type Coin = (typeof COINS)[number];

/** Live: the user's own wallet. Demo: pretend money (paper trades at real prices). */
export type AccountMode = 'live' | 'demo';

/** One decision from the engine. Fields follow docs/app/technical.md, "The signal". */
export type Signal = {
  /** Unique per decision, so the same signal is never acted on twice. */
  id: string;
  /** Strategy slug, for example "dip-buy-btc". */
  strategy: string;
  coin: Coin;
  direction: 'buy' | 'sell';
  /** Target share of the strategy's allocation held in this coin, from 0 to 1. */
  targetShare: number;
  /** Plain-English reason shown to the user, for example "BTC dropped 6% today". */
  reason: string;
  /** Last price the engine saw, in US dollars. */
  priceAtDecision: number;
  /** ISO 8601 timestamps. Late signals are dropped; expiry ends the approval window. */
  createdAt: string;
  expiresAt: string;
};

/** What the user holds of one coin, valued in US dollars. */
export type Holding = {
  coin: Coin;
  valueUsd: number;
};
