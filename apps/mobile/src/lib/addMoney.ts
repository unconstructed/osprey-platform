import { REAL_CHAIN_ID } from '@osprey/shared';

import type { Hex } from './chain';
import { REAL_USDC, WRONG_WALLET } from './realSend';

// Add money by bank or card (REAL MONEY > Account > Your wallet on Base): Privy's own window, where a licensed partner
// (Stripe, or MoonPay) checks who you are, takes the payment and sends USDC on Base to your wallet. Osprey never sees
// the bank or card. This file is the guard: always USDC, always Base mainnet, always the wallet the books follow. The
// server then books what arrives as "Received on Base", as for any USDC sent in.

export const DEFAULT_USD = '25';

/** What the app asks Privy's window for. */
export function addMoneyRequest(address: Hex) {
  return {
    destination: { asset: REAL_USDC.address, chain: `eip155:${REAL_CHAIN_ID}` as const, wallet: address },
    fiat: { source: { assets: ['usd' as const], defaultAsset: 'usd' as const }, environment: 'production' as const, defaultAmount: DEFAULT_USD },
  };
}

/** Why money can't be added from here, or null. */
export function addMoneyBlocked(loggedIn: string, bookAddress: string | null): string | null {
  if (!bookAddress) return 'Turn on real money for crypto first, so Osprey knows your wallet.';
  return loggedIn.toLowerCase() === bookAddress.toLowerCase() ? null : WRONG_WALLET;
}

/** What to say when Privy's window ends without a payment; null when you simply closed it. */
export function addMoneyErrorMessage(e: unknown): string | null {
  const words = e instanceof Error ? e.message : '';
  if (/cancel|exit|closed/i.test(words)) return null;
  if (/in progress/i.test(words)) return 'The add money window is already open.';
  return "Bank and card aren't available right now. Try again later, or send USDC to your address.";
}
