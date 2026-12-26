import { REAL_CHAIN_ID } from '@osprey/shared';

import type { Hex } from './chain';
import { formatUsd } from './format';
import { REAL_USDC, WRONG_WALLET } from './realSend';

// Add money by bank or card (Account > Osprey > Crypto > Deposit): Privy's own window, where a licensed partner
// (Stripe, or MoonPay) checks who you are, takes the payment and sends USDC on Base to your wallet. Osprey never sees
// the bank or card. This file is the guard: always USDC, always Base mainnet, always the wallet the books follow. The
// server then books what arrives as "Received on Base", as for any USDC sent in.
//
// A payment can take days, and Privy can't be asked about it later. So the app keeps the last one on this device
// (state/payment.ts) from the moment the window opens, until its money arrives or you say you're done with it: what
// Privy said about it, and what has arrived on Base since. Paying again while one is out asks first.

export const DEFAULT_USD = '25';

/** What the app asks Privy's window for. `test`: the partner's test mode, where no real money moves. */
export function addMoneyRequest(address: Hex, test = false) {
  return {
    destination: { asset: REAL_USDC.address, chain: `eip155:${REAL_CHAIN_ID}` as const, wallet: address },
    fiat: {
      source: { assets: ['usd' as const], defaultAsset: 'usd' as const },
      environment: test ? ('sandbox' as const) : ('production' as const),
      defaultAmount: DEFAULT_USD,
    },
  };
}

/** Why money can't be added from here, or null. */
export function addMoneyBlocked(loggedIn: string, bookAddress: string | null): string | null {
  if (!bookAddress) return 'Turn on crypto first, so Osprey knows your wallet.';
  return loggedIn.toLowerCase() === bookAddress.toLowerCase() ? null : WRONG_WALLET;
}

/** How a payment ended, as Privy says it: `submitted`, the window closed before the partner confirmed it; `confirmed`,
 * the partner has it. Neither means the USDC has reached Base. */
export type PaidStatus = 'submitted' | 'confirmed';
/** USDC the server saw come in (GET /real-money's wallet.received), newest first. It books what the wallet gained since
 * its last look (every 5 minutes), so two payments that land together are one of these. */
export type Arrival = { at: string; usd: number };
/** The payment (or payments) being waited for. */
export type Payment = {
  /** `unsure`: the window opened and nobody said how it ended (the page was reloaded, or Privy gave up asking). */
  status: PaidStatus | 'unsure';
  /** The newest arrival when it began, by the server's clock. Anything newer has come in since. */
  after: string | null;
  /** How many payments were made while this one was out, itself included. */
  count: number;
  test: boolean;
};

const HOW_SURE = ['unsure', 'submitted', 'confirmed'] as const;

/** What was kept on the device, or null when it can't be read. */
export function readPayment(kept: string | null): Payment | null {
  try {
    const p = JSON.parse(kept ?? 'null') as Partial<Payment> | null;
    if (!p || !HOW_SURE.includes(p.status as Payment['status']) || typeof p.count !== 'number') return null;
    return { status: p.status as Payment['status'], after: typeof p.after === 'string' ? p.after : null, count: p.count, test: p.test === true };
  } catch {
    return null;
  }
}

/** What has come in since the payment began, newest first. */
export const arrivedSince = (p: Payment, received: readonly Arrival[]): Arrival[] =>
  p.test ? [] : received.filter((r) => p.after === null || Date.parse(r.at) > Date.parse(p.after));

/** Real money is out and nothing has come in since: paying again asks first. Once something has, the person says whether
 * that was all of it, because how many payments it was can't be told. */
export const stillOut = (p: Payment, received: readonly Arrival[]): boolean => !p.test && arrivedSince(p, received).length === 0;

/** Still waited for: what came in so far was something else, or not all of it. */
export const keepWaiting = (p: Payment, received: readonly Arrival[]): Payment => ({
  ...p,
  after: received[0]?.at ?? p.after,
  count: Math.max(1, p.count - 1),
});

/** Privy's words when the payment may have gone through all the same: it stops asking the partner after 10 minutes, and
 * the connection can drop right after you pay. (From its web SDK 3.52: check them when it is updated.) */
const NOBODY_KNOWS = /(confirm|check) payment status|failed to fetch|load failed|network ?error|no response/i;

/**
 * Opens Privy's window (`open`) and keeps (`keep`) what is known of the payment at every step, so closing or reloading
 * the page loses nothing. A payment already out (`before`) stays: the two are then waited for together, as sure as the
 * less sure one. Returns what to tell the person now, or null when nothing needs saying.
 */
export async function pay(
  open: () => Promise<PaidStatus>,
  { before, received, test, keep }: { before: Payment | null; received: readonly Arrival[]; test: boolean; keep: (p: Payment | null) => void },
): Promise<string | null> {
  const as = (status: Payment['status']): Payment => ({
    status: before && HOW_SURE.indexOf(before.status) < HOW_SURE.indexOf(status) ? before.status : status,
    after: before ? before.after : (received[0]?.at ?? null),
    count: (before?.count ?? 0) + 1,
    test,
  });
  keep(as('unsure'));
  try {
    keep(as(await open()));
    return null;
  } catch (e) {
    const words = e instanceof Error ? e.message : '';
    if (NOBODY_KNOWS.test(words)) return null;
    keep(before);
    if (/in progress/i.test(words)) return 'The add money window is already open.';
    if (/refunded/i.test(words)) return "The payment didn't go through. If you were charged, it will be refunded.";
    if (/(transaction|checkout) (failed|cancell?ed)/i.test(words)) return "The payment didn't go through. Check your bank or card before you pay again.";
    if (/cancel|exit|closed/i.test(words)) return null;
    return "Bank and card aren't available right now. Try again later, or send USDC to your address.";
  }
}

/** What the Deposit page says about the payment. `arrived`: money has come in since. */
export function paymentWords(p: Payment, arrived: readonly Arrival[]): { title: string; body: string } {
  if (p.test) {
    const title = { unsure: "Test payment: we don't know how it ended", submitted: 'Test payment sent, not confirmed', confirmed: 'Test payment confirmed' }[p.status];
    return { title, body: 'No real money moved, so nothing arrives here.' };
  }
  if (arrived.length > 0) {
    return {
      title: `${arrived.map((a) => formatUsd(a.usd)).join(' and ')} arrived`,
      body: p.count > 1 ? `It's in your cash. You paid ${p.count} times: if this isn't all of it, keep waiting.` : "It's in your cash.",
    };
  }
  switch (p.status) {
    case 'confirmed':
      return { title: 'Payment confirmed', body: 'Your USDC is on its way. It shows here within about 5 minutes of reaching your wallet.' };
    case 'submitted':
      return { title: 'Payment sent, not confirmed yet', body: "A bank payment can take a few days. If nothing arrives, check your bank or card before you pay again." };
    default:
      return { title: 'Did your payment go through?', body: "We couldn't tell. Check your bank or card before you pay again." };
  }
}
