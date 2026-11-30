import { createWalletClient, custom, erc20Abi, isAddress, parseUnits, type EIP1193Provider } from 'viem';
import { baseSepolia } from 'viem/chains';

import { BASE_SEPOLIA } from '../config';

/** A wallet's EIP-1193 provider, such as Privy's embedded wallet's. */
export type EthereumProvider = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

// Reads a wallet's test ETH and test USDC on Base Sepolia with two plain JSON-RPC
// calls to the public node, and sends test USDC from the logged-in wallet (below).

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

async function rpc(method: string, params: unknown[]): Promise<string> {
  const res = await fetch(BASE_SEPOLIA.rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: string; error?: { message?: string } };
  if (typeof json.result !== 'string') throw new Error(json.error?.message ?? 'Base Sepolia did not answer');
  return json.result;
}

export async function fetchBalances(address: string): Promise<WalletBalances> {
  const [eth, usdc] = await Promise.all([
    rpc('eth_getBalance', [address, 'latest']),
    rpc('eth_call', [{ to: BASE_SEPOLIA.usdc, data: balanceOfData(address) }, 'latest']),
  ]);
  return { eth: fromUnits(eth, 18), usdc: fromUnits(usdc, 6) };
}

// ---------------------------------------------------------------------------------------------------------------
// Sending test USDC (web, logged in). The wallet is Privy's embedded wallet; Privy asks the person to approve the
// send in its own window. Base Sepolia only: the send is refused if the wallet is on any other network.

export type Hex = `0x${string}`;
export const USDC_DECIMALS = 6;
export const NOT_TESTNET = 'Your wallet is not on Base Sepolia, so nothing was sent. Osprey only sends test coins.';
export const WALLET_LOADING = 'Your wallet is still loading, so nothing was sent. Try again in a moment.';

/** The send form's state: the address and amount to send (in USDC's smallest unit), or why not yet. */
export type UsdcSendCheck = { to: Hex | null; units: bigint | null; toError: string | null; amountError: string | null };

/** Checks the send form. Empty fields are not errors yet, just not ready. `balance` is the wallet's test USDC. */
export function checkUsdcSend(input: { to: string; amount: string; from: string | null; balance: number | null }): UsdcSendCheck {
  const to = input.to.trim();
  let toOk: Hex | null = null;
  let toError: string | null = null;
  if (to !== '') {
    if (!isAddress(to)) toError = "That isn't a wallet address. It starts with 0x and has 42 characters.";
    else if (input.from && to.toLowerCase() === input.from.toLowerCase()) toError = "That's your own address.";
    else toOk = to;
  }

  const amount = input.amount.trim().replace(/,/g, '');
  let units: bigint | null = null;
  let amountError: string | null = null;
  if (amount !== '') {
    const m = /^(\d*)(?:\.(\d*))?$/.exec(amount);
    if (!m || (m[1] === '' && !m[2])) amountError = 'Enter an amount above 0.';
    else if ((m[2] ?? '').length > USDC_DECIMALS) amountError = 'Test USDC has at most 6 decimals.';
    else {
      const value = parseUnits(amount.startsWith('.') ? `0${amount}` : amount, USDC_DECIMALS);
      if (value <= 0n) amountError = 'Enter an amount above 0.';
      else if (input.balance !== null && value > parseUnits(input.balance.toFixed(USDC_DECIMALS), USDC_DECIMALS)) {
        amountError = `That's more than your ${input.balance} test USDC.`;
      } else units = value;
    }
  }
  return { to: toOk, units, toError, amountError };
}

/** "0x1234…abcd". */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** What to tell the person when a send fails: plain words, never the wallet's raw error. */
export function sendErrorMessage(e: unknown): string {
  const err = e as { code?: unknown; message?: unknown; shortMessage?: unknown; details?: unknown } | null;
  const words = [err?.shortMessage, err?.message, err?.details].filter((w) => typeof w === 'string').join(' ');
  if (words.includes(NOT_TESTNET)) return NOT_TESTNET;
  if (words.includes(WALLET_LOADING)) return WALLET_LOADING;
  if (err?.code === 4001 || /reject|denied|cancel|closed/i.test(words)) return 'You cancelled the send. Nothing was sent.';
  if (/insufficient funds|exceeds balance|gas/i.test(words)) {
    return 'Not enough test ETH to pay the network fee. Get some free from the faucet, then try again.';
  }
  return "The send didn't go through. Check the address and amount, then try again.";
}

/** Sends `units` of test USDC from the wallet behind `provider`, on Base Sepolia only. Returns the transaction hash. */
export async function sendTestUsdc(provider: EthereumProvider, from: Hex, to: Hex, units: bigint): Promise<Hex> {
  const client = createWalletClient({ account: from, chain: baseSepolia, transport: custom(provider as EIP1193Provider) });
  if ((await client.getChainId()) !== BASE_SEPOLIA.chainId) throw new Error(NOT_TESTNET);
  // writeContract checks again that the wallet's network is `chain` (Base Sepolia) before it sends.
  return client.writeContract({ address: BASE_SEPOLIA.usdc, abi: erc20Abi, functionName: 'transfer', args: [to, units] });
}
