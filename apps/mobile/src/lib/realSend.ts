import { REAL_CHAIN_ID, REAL_COINS, type RealCoin } from '@osprey/shared';
import { createWalletClient, custom, erc20Abi, isAddress, parseUnits, zeroAddress, type EIP1193Provider } from 'viem';
import { base } from 'viem/chains';

import type { EthereumProvider, Hex } from './chain';
import { formatUsd } from './format';

// Send USDC out of the owner's own wallet on Base mainnet (REAL MONEY > Account > Your wallet on Base). The owner
// signs it in Privy's own window; Osprey's key can't send. This file is the guard: the form's checks, and the one
// transfer the app may ask the wallet for, on chain 8453 to the USDC contract only. Everything else is refused before
// Privy is asked.

/** USDC on Base mainnet (real-coins.json). */
export const REAL_USDC: RealCoin = REAL_COINS.find((c) => c.coin === 'USDC') ?? { coin: 'USDC', token: 'USDC', address: zeroAddress, decimals: 6 };
export const NOT_MAINNET = 'Your wallet is not on Base, so nothing was sent.';
export const WRONG_WALLET = "This isn't the wallet Osprey's books follow, so nothing can be sent from here.";

export type RealSendInput = {
  to: string;
  amount: string;
  /** The wallet you're logged in with (Privy). */
  from: string | null;
  /** The wallet Osprey's books follow (GET /real-money); null before the first turn-on. */
  bookAddress: string | null;
  /** USDC in the wallet, as last read by the server. */
  balance: number | null;
  /** Free cash on the real book: what can go without leaving strategies short. */
  freeCash: number | null;
  /** Swaps on their way: a send now could leave one short. */
  swapsOnTheirWay: number;
};

/** The form's state: the address and amount (in USDC's smallest unit), or why not; `blocked` stops the send outright;
 * `warning` is said before it goes. Empty fields are not errors yet. */
export type RealSendCheck = { to: Hex | null; units: bigint | null; toError: string | null; amountError: string | null; blocked: string | null; warning: string | null };

export function checkRealSend(i: RealSendInput): RealSendCheck {
  let blocked: string | null = null;
  if (!i.from) blocked = 'Your wallet is still loading.';
  else if (!i.bookAddress) blocked = 'Turn on real money for crypto first, so Osprey knows your wallet.';
  else if (i.from.toLowerCase() !== i.bookAddress.toLowerCase()) blocked = WRONG_WALLET;
  else if (i.swapsOnTheirWay > 0) blocked = 'Wait for the swaps on their way to finish, then send.';

  const to = i.to.trim();
  let toOk: Hex | null = null;
  let toError: string | null = null;
  if (to !== '') {
    if (!isAddress(to)) toError = "That isn't a wallet address. It starts with 0x and has 42 characters.";
    else if (to.toLowerCase() === zeroAddress) toError = 'Coins sent to that address are lost.';
    else if (REAL_COINS.some((c) => c.address.toLowerCase() === to.toLowerCase())) toError = "That's a coin's contract, not a wallet: coins sent there are lost.";
    else if (i.from && to.toLowerCase() === i.from.toLowerCase()) toError = "That's your own address.";
    else toOk = to;
  }

  const amount = i.amount.trim().replace(/,/g, '');
  let units: bigint | null = null;
  let amountError: string | null = null;
  let warning: string | null = null;
  if (amount !== '') {
    const m = /^(\d*)(?:\.(\d*))?$/.exec(amount);
    if (!m || (m[1] === '' && !m[2])) amountError = 'Enter an amount above 0.';
    else if ((m[2] ?? '').length > REAL_USDC.decimals) amountError = `USDC has at most ${REAL_USDC.decimals} decimals.`;
    else {
      const value = parseUnits(amount.startsWith('.') ? `0${amount}` : amount, REAL_USDC.decimals);
      if (value <= 0n) amountError = 'Enter an amount above 0.';
      else if (i.balance === null) amountError = "Osprey hasn't read your wallet yet.";
      else if (value > parseUnits(i.balance.toFixed(REAL_USDC.decimals), REAL_USDC.decimals)) amountError = `That's more than the ${formatUsd(i.balance)} of USDC in your wallet.`;
      else {
        units = value;
        if (i.freeCash !== null && Number(amount) > i.freeCash + 0.005) {
          warning = `That's more than your free cash (${formatUsd(i.freeCash)}). Your strategies would be short, so automatic trading pauses until the wallet matches the books again.`;
        }
      }
    }
  }
  return { to: toOk, units, toError, amountError, blocked, warning };
}

/** The only transfer this app asks the wallet to sign on Base mainnet: USDC to `to`. Throws for anything else. */
export function guardRealTransfer(t: { chainId: number; token: string; to: string; units: bigint }): void {
  if (t.chainId !== REAL_CHAIN_ID || base.id !== REAL_CHAIN_ID) throw new Error(NOT_MAINNET);
  if (t.token.toLowerCase() !== REAL_USDC.address.toLowerCase()) throw new Error('Only USDC can be sent from here.');
  if (!isAddress(t.to) || t.to.toLowerCase() === zeroAddress) throw new Error('That address is not a wallet.');
  if (t.units <= 0n) throw new Error('Enter an amount above 0.');
}

/** Sends `units` of USDC from the wallet behind `provider` on Base mainnet; Privy asks the owner to approve it. The
 * wallet must already be on chain 8453 (the caller switches it); it is checked here and again by viem. */
export async function sendRealUsdc(provider: EthereumProvider, from: Hex, to: Hex, units: bigint): Promise<Hex> {
  const client = createWalletClient({ account: from, chain: base, transport: custom(provider as EIP1193Provider) });
  guardRealTransfer({ chainId: await client.getChainId(), token: REAL_USDC.address, to, units });
  return client.writeContract({ address: REAL_USDC.address as Hex, abi: erc20Abi, functionName: 'transfer', args: [to, units] });
}

/** What to tell the owner when a send fails: plain words, never the wallet's raw error. */
export function realSendErrorMessage(e: unknown): string {
  const err = e as { code?: unknown; message?: unknown; shortMessage?: unknown; details?: unknown } | null;
  const words = [err?.shortMessage, err?.message, err?.details].filter((w) => typeof w === 'string').join(' ');
  if (words.includes(NOT_MAINNET)) return NOT_MAINNET;
  if (err?.code === 4001 || /reject|denied|cancel|closed/i.test(words)) return 'You cancelled the send. Nothing was sent.';
  if (/insufficient funds|exceeds balance|gas/i.test(words)) return 'Not enough ETH on Base for the network fee, so nothing was sent.';
  return "The send didn't go through. Check the address and amount, then try again.";
}
