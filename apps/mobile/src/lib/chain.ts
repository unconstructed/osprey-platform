import { BASE_SEPOLIA } from '../config';

// Reads a wallet's test ETH and test USDC on Base Sepolia with two plain JSON-RPC
// calls to the public node. Read-only: nothing is signed or sent.

export type WalletBalances = { eth: number; usdc: number };

/** A hex amount in the coin's smallest unit, as a decimal number of coins. */
export function fromUnits(hex: string, decimals: number): number {
  const raw = BigInt(hex === '0x' ? '0x0' : hex);
  const base = 10n ** BigInt(decimals);
  return Number(raw / base) + Number(raw % base) / Number(base);
}

/** Call data for ERC-20 balanceOf(address). */
export function balanceOfData(address: string): string {
  return `0x70a08231${address.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`;
}

/** A read that hasn't answered in this long is given up, so a stalled node can't leave the balances loading for ever. */
export const RPC_TIMEOUT_MS = 10_000;

/**
 * One JSON-RPC call. Rejects after `timeoutMs` even if the node never answers: the
 * request is aborted, and the race covers any fetch that ignores the abort.
 */
async function rpc(method: string, params: unknown[], timeoutMs: number): Promise<string> {
  const abort = typeof AbortController === 'undefined' ? null : new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      abort?.abort();
      reject(new Error('Base Sepolia took too long to answer'));
    }, timeoutMs);
  });
  const request = (async () => {
    const res = await fetch(BASE_SEPOLIA.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      ...(abort ? { signal: abort.signal } : null),
    });
    const json = (await res.json()) as { result?: string; error?: { message?: string } };
    if (typeof json.result !== 'string') throw new Error(json.error?.message ?? 'Base Sepolia did not answer');
    return json.result;
  })();
  // The loser of the race may reject later; nobody is listening by then.
  request.catch(() => undefined);
  try {
    return await Promise.race([request, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchBalances(address: string, timeoutMs = RPC_TIMEOUT_MS): Promise<WalletBalances> {
  const [eth, usdc] = await Promise.all([
    rpc('eth_getBalance', [address, 'latest'], timeoutMs),
    rpc('eth_call', [{ to: BASE_SEPOLIA.usdc, data: balanceOfData(address) }, 'latest'], timeoutMs),
  ]);
  return { eth: fromUnits(eth, 18), usdc: fromUnits(usdc, 6) };
}
