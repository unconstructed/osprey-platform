// Types shared by the app and, later, the services.

import realCoins from '../real-coins.json';

/**
 * Coins the app can show and pretend-trade, priced from Coinbase's public feed.
 * USDC is cash. Real trading (later) is limited to the lab's allowlist of tokens
 * with deep trading on Base; add a coin here and in COIN_NAMES to offer it.
 */
export const COINS = ['BTC', 'ETH', 'USDC', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX', 'LTC', 'AAVE', 'UNI', 'AERO'] as const;
export type Coin = (typeof COINS)[number];

/** The cash coin: always worth one US dollar. */
export const CASH = 'USDC' satisfies Coin;

/** Coins that can be bought and sold for cash. */
export type TradeCoin = Exclude<Coin, typeof CASH>;
export const TRADE_COINS = COINS.filter((c): c is TradeCoin => c !== CASH);

/** The most any one amount can be, in dollars (trade, transfer, recurring buy, rule, limit): only catches typos,
 * never a limit on how much anyone trades. The API's bound too (services/api money.py). */
export const MAX_AMOUNT_USD = 10_000_000;

export const COIN_NAMES: Record<Coin, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  USDC: 'USD Coin',
  SOL: 'Solana',
  XRP: 'XRP',
  DOGE: 'Dogecoin',
  ADA: 'Cardano',
  LINK: 'Chainlink',
  AVAX: 'Avalanche',
  LTC: 'Litecoin',
  AAVE: 'Aave',
  UNI: 'Uniswap',
  AERO: 'Aerodrome',
};

/** Live: the user's own wallet. Demo: pretend money (paper trades at real prices). Real: the owner's real money (the
 * owner only, on the web): crypto on Base mainnet, and the owner's real-money stocks. */
export type AccountMode = 'live' | 'demo' | 'real';

/** One coin of real money for crypto (the owner only): its token on Base mainnet. USDC is the cash; ETH is held as
 * WETH and BTC as cbBTC. From real-coins.json, which the API's realcrypto/coins.py matches (a test checks). */
export type RealCoin = { coin: Coin; token: string; address: string; decimals: number };
/** Base mainnet. */
export const REAL_CHAIN_ID: number = realCoins.chainId;
export const REAL_COINS: readonly RealCoin[] = realCoins.coins.map((c) => ({
  coin: c.coin as Coin,
  token: c.token,
  address: c.address,
  decimals: c.decimals,
}));
/** The coins real money can trade (not the cash). Nothing else is offered on real money for now. */
export const REAL_TRADE_COINS: readonly TradeCoin[] = TRADE_COINS.filter((c) => REAL_COINS.some((r) => r.coin === c));

/** One decision from the engine. Fields follow docs/app/technical.md, "The signal". */
export type Signal = {
  /** Unique per decision, so the same signal is never acted on twice. */
  id: string;
  /** Strategy slug, for example "dip-buy-btc". */
  strategy: string;
  coin: TradeCoin;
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

export * from './api';
