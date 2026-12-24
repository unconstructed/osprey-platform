/** A wallet's EIP-1193 provider, such as Privy's embedded wallet's. */
export type EthereumProvider = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

export type Hex = `0x${string}`;
export const WALLET_LOADING = 'Your wallet is still loading, so nothing was sent. Try again in a moment.';

/** "0x1234…abcd". */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
