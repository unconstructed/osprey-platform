import { REAL_COINS, type RealCoin } from '@osprey/shared';
import { formatUnits, isAddress, parseUnits, zeroAddress } from 'viem';

import type { Hex } from './chain';
import { formatUsd } from './format';

// Cash out: send USDC on Base out of your own wallet (Account > Your wallet on Base), to Coinbase, say, which pays it
// into your bank. Only you can: your own Privy login signs it, and Osprey's key can't send. Privy takes Base's network
// fee out of the same USDC, so the wallet never needs ETH. This file is the guard: the form's checks, and the one
// transfer the app may ask Privy for, USDC on Base. Pure, for tests.

/** USDC on Base mainnet (real-coins.json). */
export const REAL_USDC: RealCoin = REAL_COINS.find((c) => c.coin === 'USDC') ?? { coin: 'USDC', token: 'USDC', address: zeroAddress, decimals: 6 };
export const WRONG_WALLET = "This isn't the wallet Osprey's books follow, so nothing can be sent from here.";
/** Stays in the wallet for the network fee (usually about a cent), in dollars. */
export const FEE_ROOM_USD = 0.1;

const toUnits = (usd: number) => parseUnits(usd.toFixed(REAL_USDC.decimals), REAL_USDC.decimals);

/** The most that can go: all but the room for the network fee. "49.90", as the amount field takes it. */
export function mostToSend(balance: number | null): string {
  const units = balance === null ? 0n : toUnits(balance) - toUnits(FEE_ROOM_USD);
  return units > 0n ? formatUnits(units, REAL_USDC.decimals) : '0';
}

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
  else if (!i.bookAddress) blocked = 'Turn on crypto first, so Osprey knows your wallet.';
  else if (i.from.toLowerCase() !== i.bookAddress.toLowerCase()) blocked = WRONG_WALLET;
  else if (i.swapsOnTheirWay > 0) blocked = 'Wait for the trades on their way to finish, then send.';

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
      const most = mostToSend(i.balance);
      if (value <= 0n) amountError = 'Enter an amount above 0.';
      else if (i.balance === null) amountError = "Osprey hasn't read your wallet yet.";
      else if (most === '0') amountError = `There's ${formatUsd(i.balance)} of USDC in your wallet, too little to send. Sell a coin first.`;
      else if (value > parseUnits(most, REAL_USDC.decimals)) {
        amountError = `The most you can send is ${formatUsd(Math.floor(Number(most) * 100) / 100)}. ${formatUsd(FEE_ROOM_USD)} stays for the network fee.`;
      } else {
        units = value;
        if (i.freeCash !== null && Number(amount) > i.freeCash + 0.005) {
          warning = `That's more than your free cash (${formatUsd(i.freeCash)}). Your strategies would be short, so automatic trading pauses until the wallet matches the books again.`;
        }
      }
    }
  }
  return { to: toOk, units, toError, amountError, blocked, warning };
}

/** The only transfer this app asks Privy for: `units` of USDC to `to`, on Base. Throws for anything else. `nonce`: a
 * fresh one per send, so the same signed request can't be used twice. */
export function realTransfer(to: string, units: bigint, nonce: string) {
  if (!isAddress(to) || to.toLowerCase() === zeroAddress) throw new Error('That address is not a wallet.');
  if (units <= 0n) throw new Error('Enter an amount above 0.');
  return {
    source: { asset: 'usdc', chain: 'base' as const, amount: formatUnits(units, REAL_USDC.decimals) },
    destination: { address: to },
    nonce,
  };
}

type Action = { id: string; status: 'pending' | 'succeeded' | 'rejected' | 'failed' };
/** Privy's two calls a send needs (its useTransfer and useWalletActions). */
export type PrivySends = {
  transfer: (walletId: string, request: ReturnType<typeof realTransfer>) => Promise<Action>;
  getAction: (walletId: string, actionId: string) => Promise<Action>;
};
const LOOKS = 20;
const LOOK_EVERY_MS = 3000;
/** Privy took the send, and it then failed on Base: the USDC never left. */
export const SEND_FAILED = "The send didn't go through on Base. Your USDC is still in your wallet.";

/** Sends `units` of USDC and waits up to a minute for Base. landed: it is there; false: still on its way. */
export async function sendRealUsdc(
  privy: PrivySends,
  o: { walletId: string; to: Hex; units: bigint; nonce: string },
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<{ landed: boolean }> {
  let action = await privy.transfer(o.walletId, realTransfer(o.to, o.units, o.nonce));
  for (let i = 0; action.status === 'pending' && i < LOOKS; i++) {
    await wait(LOOK_EVERY_MS);
    const now = action;
    action = await privy.getAction(o.walletId, now.id).catch(() => now); // looking failed, not the send
  }
  if (action.status === 'failed' || action.status === 'rejected') throw new Error(SEND_FAILED);
  return { landed: action.status === 'succeeded' };
}

/** What to say when a send fails: plain words, never the raw error. Only a clear refusal says nothing was sent: after a
 * lost answer it may still go. */
export function realSendErrorMessage(e: unknown): string {
  const err = e as { code?: unknown; status?: unknown; message?: unknown } | null;
  const words = typeof err?.message === 'string' ? err.message : '';
  if (words === SEND_FAILED) return SEND_FAILED;
  const status = typeof err?.status === 'number' ? err.status : null;
  if (/insufficient|no balance|exceeds balance/i.test(words)) return "There isn't enough USDC in your wallet for this and the network fee, so nothing was sent.";
  if (err?.code === 4001 || (status === null && /reject|denied|cancel|closed/i.test(words))) return 'You cancelled the send. Nothing was sent.';
  if (status !== null && status >= 400 && status < 500) return "Privy didn't take the send, so nothing was sent. Check the address and amount, then try again.";
  return 'No clear answer came back, so it may still go. Check your balance in a few minutes before you send again.';
}
