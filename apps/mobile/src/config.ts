// Public app settings. Nothing here is secret: the Privy App ID is meant to ship
// inside the app. The Privy App Secret never goes in the app or in this repo.

/** Privy dev app (Base Sepolia, test money). Prod gets its own Privy app. */
export const PRIVY_APP_ID = 'cmwxs7uxv00ak0hjmsif7wkin';

/** Base Sepolia: Base's test network. Its coins have no value. */
export const BASE_SEPOLIA = {
  chainId: 84532,
  rpcUrl: 'https://sepolia.base.org',
  explorer: 'https://sepolia.basescan.org',
  /** Circle's test USDC (6 decimals). */
  usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  /** Free test money. */
  usdcFaucet: 'https://faucet.circle.com',
  ethFaucet: 'https://portal.cdp.coinbase.com/products/faucet',
} as const;
