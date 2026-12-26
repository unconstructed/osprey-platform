import { addMoneyBlocked, addMoneyRequest, type Arrival, arrivedSince, keepWaiting, pay, type Payment, paymentWords, readPayment, stillOut } from '../addMoney';
import { WRONG_WALLET } from '../realSend';

const ME = '0x1111111111111111111111111111111111111aaa';
const EARLIER: Arrival = { at: '2026-12-26T10:00:00Z', usd: 40 };
const LATER: Arrival = { at: '2026-12-29T15:30:00.5Z', usd: 23.72 };

/** A device: what it keeps, as text, and every step of a payment on it. */
function device(kept: Payment | null = null) {
  let saved = kept ? JSON.stringify(kept) : null;
  const seen: (Payment | null)[] = [];
  return {
    keep: (p: Payment | null) => {
      seen.push(p);
      saved = p ? JSON.stringify(p) : null;
    },
    /** What the page finds when it is opened again. */
    reopen: () => readPayment(saved),
    seen,
  };
}
const paying = (d: ReturnType<typeof device>, open: () => Promise<'submitted' | 'confirmed'>, received: Arrival[] = [], test = false) =>
  pay(open, { before: d.reopen(), received, test, keep: d.keep });
const fails = (message: string) => () => Promise.reject(new Error(message));

describe('adding money by bank or card', () => {
  it('asks only for USDC on Base mainnet, to your own wallet, paid in dollars, with real money unless told otherwise', () => {
    const asked = {
      destination: { asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', chain: 'eip155:8453', wallet: ME },
      fiat: { source: { assets: ['usd'], defaultAsset: 'usd' }, environment: 'production', defaultAmount: '25' },
    };
    expect(addMoneyRequest(ME)).toEqual(asked);
    expect(addMoneyRequest(ME, true)).toEqual({ ...asked, fiat: { ...asked.fiat, environment: 'sandbox' } });
  });

  it("refuses a wallet the books don't follow", () => {
    expect(addMoneyBlocked(ME, ME.toUpperCase().replace('0X', '0x'))).toBeNull();
    expect(addMoneyBlocked(ME, '0x2222222222222222222222222222222222222222')).toBe(WRONG_WALLET);
    expect(addMoneyBlocked(ME, null)).toMatch(/Turn on crypto first/);
  });
});

describe('a payment', () => {
  it('is kept as Privy says it ended: sent is not confirmed, and neither has arrived', async () => {
    const d = device();
    expect(await paying(d, async () => 'submitted', [EARLIER])).toBeNull();
    expect(d.reopen()).toEqual({ status: 'submitted', after: EARLIER.at, count: 1, test: false });
    expect(paymentWords(d.reopen()!, arrivedSince(d.reopen()!, [EARLIER])).title).toBe('Payment sent, not confirmed yet');

    const e = device();
    await paying(e, async () => 'confirmed', [EARLIER]);
    const words = paymentWords(e.reopen()!, arrivedSince(e.reopen()!, [EARLIER]));
    expect(words.title).toBe('Payment confirmed');
    expect(words.body).toMatch(/on its way/);
  });

  it('is remembered when the page closes while the window is open', async () => {
    const d = device();
    void paying(d, () => new Promise(() => undefined), [EARLIER]);
    expect(d.reopen()).toEqual({ status: 'unsure', after: EARLIER.at, count: 1, test: false });
    expect(paymentWords(d.reopen()!, []).title).toBe('Did your payment go through?');
  });

  it('arrives days later, on a page opened again, and only money newer than the payment counts', async () => {
    const d = device();
    await paying(d, async () => 'submitted', [EARLIER]);
    const p = d.reopen()!;
    expect(arrivedSince(p, [EARLIER])).toEqual([]);
    expect(arrivedSince(p, [LATER, EARLIER])).toEqual([LATER]);
    expect(paymentWords(p, [LATER])).toEqual({ title: '$23.72 arrived', body: "It's in your cash." });
    // The first money ever: nothing came in before it.
    expect(arrivedSince({ ...p, after: null }, [LATER])).toEqual([LATER]);
  });

  it('goes on waiting when what arrived was something else', () => {
    const p: Payment = { status: 'confirmed', after: EARLIER.at, count: 1, test: false };
    const next = keepWaiting(p, [LATER, EARLIER]);
    expect(arrivedSince(next, [LATER, EARLIER])).toEqual([]);
    expect(keepWaiting(p, [])).toEqual(p);
  });

  it('is forgotten when you cancel or it fails, with plain words only for a failure', async () => {
    for (const [message, said] of [
      ['User exited flow', null],
      ['User cancelled funding', null],
      ['USER_EXITED', null],
      ['Transaction failed', /didn't go through/],
      ['Transaction cancelled', /didn't go through/],
      ['Checkout failed: card_declined', /didn't go through/],
      ['We could not complete your purchase. Any charge will be refunded — contact support if it does not appear within a few days.', /will be refunded/],
      ['Unsupported Stripe onramp network: eip155:1', /aren't available/],
      ['0xdead raw provider error', /aren't available/],
    ] as const) {
      const d = device();
      const told = await paying(d, fails(message));
      if (said) expect(told).toMatch(said);
      else expect(told).toBeNull();
      expect(d.reopen()).toBeNull();
    }
  });

  it('is never called failed when Privy gave up asking or the connection dropped', async () => {
    for (const message of ['Could not confirm payment status yet.', 'Unable to check payment status. Please try again.', 'Failed to fetch', 'Load failed']) {
      const d = device();
      expect(await paying(d, fails(message))).toBeNull();
      expect(d.reopen()?.status).toBe('unsure');
      expect(paymentWords(d.reopen()!, []).body).toMatch(/before you pay again/);
    }
  });

  it('stays when a second one is cancelled, or its window is already open', async () => {
    const first: Payment = { status: 'submitted', after: null, count: 1, test: false };
    for (const [message, said] of [['User exited flow', null], ['Existing funding flow in progress', 'The add money window is already open.']] as const) {
      const d = device(first);
      expect(await paying(d, fails(message), [EARLIER])).toBe(said);
      expect(d.reopen()).toEqual(first);
    }
  });

  it('is waited for together with a second one, as sure as the less sure of the two', async () => {
    const d = device({ status: 'submitted', after: EARLIER.at, count: 1, test: false });
    await paying(d, async () => 'confirmed', [EARLIER]);
    expect(d.reopen()).toEqual({ status: 'submitted', after: EARLIER.at, count: 2, test: false });
    expect(stillOut(d.reopen()!, [EARLIER])).toBe(true);
    expect(paymentWords(d.reopen()!, [LATER, { ...LATER, usd: 10 }]).title).toBe('$23.72 and $10.00 arrived');
  });

  it('that landed together with another shows as one arrival, and is not waited for by itself any longer', async () => {
    const d = device({ status: 'submitted', after: EARLIER.at, count: 2, test: false });
    const together = [{ ...LATER, usd: 47.44 }, EARLIER];
    expect(paymentWords(d.reopen()!, arrivedSince(d.reopen()!, together))).toEqual({
      title: '$47.44 arrived',
      body: "It's in your cash. You paid 2 times: if this isn't all of it, keep waiting.",
    });
    expect(stillOut(d.reopen()!, together)).toBe(false);
    // Only one of the two landed: the person keeps waiting, for one.
    const rest = keepWaiting(d.reopen()!, together);
    expect(rest).toEqual({ status: 'submitted', after: LATER.at, count: 1, test: false });
    expect(stillOut(rest, together)).toBe(true);
  });

  it('in test mode never waits for money', async () => {
    const d = device();
    await paying(d, async () => 'confirmed', [], true);
    expect(arrivedSince(d.reopen()!, [LATER])).toEqual([]);
    expect(stillOut(d.reopen()!, [])).toBe(false);
    expect(paymentWords(d.reopen()!, [])).toEqual({ title: 'Test payment confirmed', body: 'No real money moved, so nothing arrives here.' });
  });

  it("that can't be read back is no payment", () => {
    for (const bad of [null, '', '{', 'null', '1', '{"status":"paid","count":1}', '{"status":"confirmed"}']) expect(readPayment(bad)).toBeNull();
  });
});
