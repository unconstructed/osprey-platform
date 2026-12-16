// Types shared by the app and, later, the services.

import featured from '../coins.json';
import realCoins from '../real-coins.json';

/**
 * A coin, by its symbol on Coinbase ('BTC'). Demo trades every coin Coinbase prices in US dollars: the API learns
 * that list at runtime and serves it (GET /coins), so any symbol may come. USDC is cash.
 */
export type Coin = string;

/**
 * The featured coins (coins.json): shown first, offered by strategies and risk levels, and the built-in list when
 * the API's can't be read. The API's Python reads the same file.
 */
export const COINS: readonly Coin[] = featured.coins.map((c) => c.coin);

/** The cash coin: always worth one US dollar. */
export const CASH: Coin = featured.cash;

/** A coin that can be bought and sold for cash (any coin but the cash). */
export type TradeCoin = Coin;
/** The featured coins that can be bought and sold. */
export const TRADE_COINS: readonly TradeCoin[] = COINS.filter((c) => c !== CASH);

/** The most any one amount can be, in dollars (trade, transfer, recurring buy, rule, limit): only catches typos,
 * never a limit on how much anyone trades. The API's bound too (services/api money.py). */
export const MAX_AMOUNT_USD = 10_000_000;

/** The featured coins' names. Any other coin's name comes with the API's list (GET /coins). */
export const COIN_NAMES: Readonly<Record<Coin, string>> = Object.fromEntries(featured.coins.map((c) => [c.coin, c.name]));

/** Live: the user's own wallet. Demo: pretend money (paper trades at real prices). Real: the owner's real money (the
 * owner only, on the web): crypto on Base mainnet, and the owner's real-money stocks. */
export type AccountMode = 'live' | 'demo' | 'real';

/** One coin of real money for crypto (the owner only): its token on Base mainnet. USDC is the cash; ETH is held as
 * WETH, BTC as cbBTC, XRP as cbXRP... From real-coins.json (36 coins checked on 2026-12-16), which the API reads too. */
export type RealCoin = { coin: Coin; token: string; address: string; decimals: number };
/** Base mainnet. */
export const REAL_CHAIN_ID: number = realCoins.chainId;
export const REAL_COINS: readonly RealCoin[] = realCoins.coins.map((c) => ({
  coin: c.coin as Coin,
  token: c.token,
  address: c.address,
  decimals: c.decimals,
}));
/** The coins real money trades when the server's REAL_MONEY_CRYPTO_COINS is unset: BTC and ETH. The owner turns on
 * more of REAL_COINS once each passes the liquidity check; the server's list (GET /real-money, crypto.coins) is what
 * counts, and the app uses it when it has it. */
export const REAL_TRADE_COINS: readonly TradeCoin[] = ['BTC', 'ETH'];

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
