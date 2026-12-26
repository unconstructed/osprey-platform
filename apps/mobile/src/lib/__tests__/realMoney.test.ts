import type { ActivityEntry, RealCryptoStatus, RealMoney, RealMoneyStatus, RealSwap } from '@osprey/shared';

import realMoneyFixture from '../../../../../packages/shared/fixtures/api/real-money.json';
import realCryptoFixture from '../../../../../packages/shared/fixtures/api/real-crypto.json';
import coinbaseFixture from '../../../../../packages/shared/fixtures/api/coinbase-money.json';
import reconciledFixture from '../../../../../packages/shared/fixtures/api/real-crypto-reconciled.json';
import unavailableFixture from '../../../../../packages/shared/fixtures/api/real-money-unavailable.json';
import offBookFixture from '../../../../../packages/shared/fixtures/api/real-crypto-off-book.json';
import ownCapsFixture from '../../../../../packages/shared/fixtures/api/real-money-own-caps.json';
import {
  accountWords,
  fillCash,
  againText,
  onTheWayText,
  openOn,
  priceGuard,
  realBarDetail,
  realWaitingText,
  SIDES,
  reviewKey,
  unclearAnswer,
  capDollars,
  capField,
  capsLine,
  capsNote,
  capsText,
  coinsText,
  cryptoCapLines,
  cryptoOnProblem,
  cryptoState,
  cryptoTradeProblem,
  cryptoTurnOnText,
  formWords,
  isReal,
  latestSwap,
  realCapProblem,
  realMoneyFor,
  readCap,
  realOrderLine,
  sellLegsText,
  swapReceipt,
  swapView,
  COINBASE_FEES,
  COINBASE_PERMISSION_WARNING,
  coinbaseTurnOnText,
  CRYPTO_AT,
  turnOnText,
  txUrl,
  typedRealMoney,
  usedValue,
} from '../realMoney';

const on: RealMoneyStatus = {
  available: true,
  on: true,
  account: true,
  maxTradeUsd: 100,
  maxTotalUsd: 500,
  limitTradeUsd: 100,
  limitTotalUsd: 500,
  usedUsd: 450,
};

describe('who sees real money', () => {
  it('shows it only when the server says it is available', () => {
    expect(realMoneyFor(unavailableFixture as RealMoney)).toBeNull();
    expect(realMoneyFor(undefined)).toBeNull(); // still loading, or it failed: nothing shows
    expect(realMoneyFor(realMoneyFixture as RealMoney)).toEqual(realMoneyFixture);
  });

  it('knows the real-money account by its owner', () => {
    expect(isReal('real')).toBe(true);
    expect(isReal('own')).toBe(false);
    expect(isReal('osprey')).toBe(false);
    expect(isReal(undefined)).toBe(false);
    expect(accountWords('real')).toBe('your real-money account');
    expect(accountWords('own')).toBe('your paper account');
  });
});

describe('turning it on', () => {
  it('needs REAL MONEY typed exactly', () => {
    expect(typedRealMoney('REAL MONEY')).toBe(true);
    expect(typedRealMoney('  REAL MONEY ')).toBe(true);
    expect(typedRealMoney('real money')).toBe(false);
    expect(typedRealMoney('REAL  MONEY')).toBe(false);
    expect(typedRealMoney('')).toBe(false);
  });

  it('says the caps the server sets', () => {
    expect(capDollars(100)).toBe('$100');
    expect(capDollars(612.5)).toBe('$612.50');
    expect(capsText(on)).toBe('Up to $100 a trade and $500 in stocks.');
    expect(turnOnText(on)).toContain('up to $100 a trade and $500 in stocks');
  });

  it('says how much is used only while on', () => {
    expect(usedValue(on)).toBe('$450');
    expect(usedValue({ ...on, usedUsd: null })).toBe("Can't read it now");
    expect(usedValue({ ...on, on: false, usedUsd: null })).toBeNull();
    expect(capsLine(on)).toBe('$100 a trade, $500 in stocks. $450 in stocks now');
    expect(capsLine({ ...on, usedUsd: null })).toBe("$100 a trade, $500 in stocks. Can't read it now");
    expect(capsLine({ ...on, on: false, usedUsd: null })).toBe('$100 a trade, $500 in stocks');
  });
});

describe('your own caps', () => {
  it('says the most Osprey allows, and when yours are lower', () => {
    expect(capsNote(on)).toMatch(/^Osprey allows at most \$100 a trade and \$500 in stocks\. In stocks:/);
    const own = ownCapsFixture as RealMoneyStatus;
    expect(capsNote(own)).toMatch(/^Osprey allows at most \$100 a trade and \$500 in stocks; you set yours lower\./);
    expect(capsText(own)).toBe('Up to $20 a trade and $50 in stocks.');
  });

  it('reads a typed cap: dollars above 0, at most Osprey’s, empty for Osprey’s own', () => {
    expect(readCap('', 100, 'a trade')).toEqual({ usd: null, problem: null });
    expect(readCap('  ', 100, 'a trade')).toEqual({ usd: null, problem: null });
    expect(readCap('50', 100, 'a trade')).toEqual({ usd: 50, problem: null });
    expect(readCap('$1,000.505', 5000, 'in stocks')).toEqual({ usd: 1000.51, problem: null });
    expect(readCap('100', 100, 'a trade')).toEqual({ usd: 100, problem: null });
    expect(readCap('100.01', 100, 'a trade')).toEqual({ usd: null, problem: 'The most you can set is $100 a trade.' });
    expect(readCap('600', 500, 'in stocks')).toEqual({ usd: null, problem: 'The most you can set is $500 in stocks.' });
    for (const bad of ['0', '-5', 'abc', '1e3', '0.001', '5.', 'NaN']) {
      expect(readCap(bad, 100, 'a trade').problem).toBe('Type an amount in dollars, like 50.');
    }
  });

  it('shows a cap to edit, empty while it is Osprey’s own', () => {
    expect(capField(100, 100)).toBe('');
    expect(capField(20, 100)).toBe('20');
    expect(capField(612.5, 1000)).toBe('612.5');
  });
});

describe('the caps on a hand order', () => {
  it('refuses a buy over the cap a trade, in the server’s words', () => {
    expect(realCapProblem({ side: 'buy', usd: 120, status: { ...on, usedUsd: 0 } })).toBe('Real money is capped at $100 a trade.');
    expect(realCapProblem({ side: 'buy', usd: 100, status: { ...on, usedUsd: 0 } })).toBeNull();
  });

  it('refuses a buy that would go past the total', () => {
    expect(realCapProblem({ side: 'buy', usd: 62.5, status: on })).toBe('Real money is capped at $500 in stocks: this buy would take it to $512.50.');
    expect(realCapProblem({ side: 'buy', usd: 50, status: on })).toBeNull();
    // Unknown use: the server checks it.
    expect(realCapProblem({ side: 'buy', usd: 90, status: { ...on, usedUsd: null } })).toBeNull();
  });

  it('never caps a sell, and says nothing while off or for anyone else', () => {
    expect(realCapProblem({ side: 'sell', usd: 400, status: on })).toBeNull();
    expect(realCapProblem({ side: 'buy', usd: 400, status: { ...on, on: false } })).toBeNull();
    expect(realCapProblem({ side: 'buy', usd: 400, status: null })).toBeNull();
  });

  it('names the real money an order spends', () => {
    expect(realOrderLine(50)).toBe('This uses real money: $50.00.');
  });

  it('keeps a stock form neutral until the stock account says which it is', () => {
    const loading = { owner: undefined, ownerName: undefined, failed: false };
    expect(formWords(loading)).toEqual({ name: 'Checking where it runs…', money: '', account: 'your stock account' });
    expect(formWords({ ...loading, failed: true }).name).toBe("Can't check where it runs right now.");
    expect(formWords({ owner: 'real', ownerName: 'Your real-money account', failed: false })).toEqual({
      name: 'Your real-money account',
      money: 'Real money, real prices.',
      account: 'your real-money account',
    });
  });
});

const crypto = (realCryptoFixture as RealCryptoStatus).crypto!;
const reconciled = (reconciledFixture as RealCryptoStatus).crypto!;
const swap = (over: Partial<RealSwap> = {}): RealSwap => ({ ...reconciled.recentSwaps[0], ...over });

describe('the two sides', () => {
  it('say where the money is', () => {
    expect(SIDES.map((o) => o.label)).toEqual(['Crypto', 'Stocks']);
    expect(realBarDetail('crypto')).toBe('Your Osprey wallet');
    expect(realBarDetail('stocks')).toBe('Your stock account');
  });
});

describe('real money for crypto', () => {
  it('names the real coins and the caps the server set', () => {
    expect(coinsText(crypto)).toBe('ETH and BTC');
    const many = ['USDC', 'BTC', 'ETH', 'SOL', 'XRP', 'DOGE'].map((coin) => ({ coin, token: coin, address: '0x' }));
    expect(coinsText({ coins: many })).toBe('BTC, ETH, SOL and 2 more');
    expect(coinsText({ coins: many.slice(0, 5) })).toBe('BTC, ETH, SOL and XRP');
    expect(coinsText({ coins: many.slice(0, 1) })).toBe('no coins');
    expect(cryptoTurnOnText(crypto)).toContain('up to $100 a trade, $500 in coins and $1,000 traded a day');
    expect(priceGuard(crypto)).toContain('more than 1.5% worse than Coinbase');
    expect(cryptoTurnOnText(crypto)).not.toMatch(/demo|pretend|paper|test money/i);
    expect(cryptoCapLines(reconciled).map((l) => l.value)).toEqual(['$100', '$49.86 of $500', '$50 of $1,000']);
  });

  it('says what state the switch is in', () => {
    expect(cryptoState(crypto)).toMatchObject({ title: 'On', on: true });
    expect(cryptoState({ ...crypto, dryRun: true })).toMatchObject({ title: 'On, practice run', on: true });
    expect(cryptoState({ ...crypto, on: false })).toMatchObject({ title: 'Off', on: false });
    const notSetUp = cryptoState({ ...crypto, ready: false, reasons: [{ code: 'config_missing', message: 'Missing: BASE_MAINNET_RPC_URL.' }] });
    expect(notSetUp).toMatchObject({ title: 'Not ready yet', on: false, detail: 'Missing: BASE_MAINNET_RPC_URL.' });
  });

  it("can't be turned on before the server and the wallet are ready", () => {
    expect(cryptoOnProblem(crypto, '0xabab')).toBeNull();
    expect(cryptoOnProblem({ ...crypto, ready: false }, '0xabab')).toMatch(/isn't set up/);
    expect(cryptoOnProblem({ ...crypto, signer: null }, '0xabab')).toMatch(/isn't set up/);
    expect(cryptoOnProblem(crypto, null)).toMatch(/still loading/);
  });

  it('refuses hand buys over a cap, and never caps a sell', () => {
    const on = { ...crypto, usedTotalUsd: 450, usedTodayUsd: 950 };
    expect(cryptoTradeProblem({ side: 'buy', usd: 50, crypto: null })).toMatch(/Checking/);
    expect(cryptoTradeProblem({ side: 'sell', usd: 50, crypto: { ...on, on: false } })).toMatch(/off/);
    expect(cryptoTradeProblem({ side: 'buy', usd: 100.01, crypto: { ...crypto } })).toMatch(/\$100 a trade/);
    expect(cryptoTradeProblem({ side: 'buy', usd: 60, crypto: on })).toMatch(/\$500 in coins: this buy would take it to \$510/);
    expect(cryptoTradeProblem({ side: 'buy', usd: 50, crypto: on })).toBeNull();
    expect(cryptoTradeProblem({ side: 'buy', usd: 50, crypto: { ...on, usedTotalUsd: 0, usedTodayUsd: 960 } })).toMatch(/\$1,000 traded a day/);
    expect(cryptoTradeProblem({ side: 'sell', usd: 5000, crypto: on })).toBeNull();
    expect(sellLegsText(350, 100)).toMatch(/4 parts of at most \$100/);
    expect(sellLegsText(100, 100)).toBeNull();
  });

  it('follows a swap to Done or why not, with its BaseScan link', () => {
    expect(swapView(swap({ status: 'queued', fillIds: [] }))).toMatchObject({ title: 'Waiting its turn', done: false });
    expect(swapView(swap({ status: 'working', step: 'approve', fillIds: [] }))).toMatchObject({ title: 'Setting up', done: false });
    expect(swapView(swap({ status: 'working', step: 'swap', fillIds: [] }))).toMatchObject({ title: 'Finding the best price', done: false });
    expect(swapView(swap())).toMatchObject({ title: 'Done', done: true, ok: true });
    expect(swapView(swap({ status: 'failed', reason: 'The price moved too far.', fillIds: [] }))).toMatchObject({
      title: 'Failed',
      body: 'The price moved too far. Nothing was swapped.',
      ok: false,
    });
    expect(swapView(swap({ status: 'failed', reason: null, fillIds: ['a', 'b'] })).body).toMatch(/2 swaps went through/);
    expect(swapView(swap({ status: 'dry_run', fillIds: [] }))).toMatchObject({ title: 'Practice run', ok: false });
    expect(txUrl(swap().txHash!)).toBe(`https://basescan.org/tx/${swap().txHash}`);

    const sent = swap({ status: 'working', fillIds: [] });
    expect(latestSwap(sent.id, { activeSwaps: [], recentSwaps: [swap()] }, sent).status).toBe('confirmed');
    expect(latestSwap(sent.id, null, sent)).toBe(sent);
  });

  it("reads what a swap got from its fills, only once they're all in", () => {
    const fill = (id: string, qty: number, usd: number, fee: number) =>
      ({ id: `e-${id}`, at: '', kind: 'trade', title: '', detail: '', why: null, amountUsd: null, fill: { id, qty, usd, fee } }) as unknown as ActivityEntry;
    const w = swap({ side: 'sell', fillIds: ['f1', 'f2'] });
    const fills = [fill('f1', 0.001, 50, 0.5), fill('f2', 0.001, 50, 0.5), fill('x', 9, 9, 9)];
    expect(swapReceipt(w, fills.slice(0, 1))).toBeNull();
    expect(swapReceipt(w, fills)).toEqual({ qty: 0.002, usd: 100, fee: 1, price: 50000 });
    // A buy's dollars include the fees, so its price is what was left over the coins.
    expect(swapReceipt({ ...w, side: 'buy' }, fills)?.price).toBeCloseTo(49500, 6);
  });
});

describe('real money: what the review fixed', () => {
  it('says what waits on the crypto side while Stocks shows, from the server answer', () => {
    expect(realWaitingText((offBookFixture as RealCryptoStatus).realBook)).toBeNull(); // nothing waits
    expect(realWaitingText(undefined)).toBeNull(); // not the owner
    expect(realWaitingText({ unread: 2, approvals: 1 })).toBe('2 unread, 1 to approve');
    expect(realWaitingText({ unread: 0, approvals: 3 })).toBe('3 to approve');
  });

  it('shows the cash a fill moved: fees inside what a buy spent, out of what a sell got', () => {
    const sell = fillCash({ side: 'sell', usd: 100, fee: 0.3 });
    expect(sell).toMatchObject({ label: 'Cash received', usd: 99.7, feeLabel: 'Fees' });
    expect(sell.note).not.toMatch(/0\.3%|ETH|pretend/i);
    expect(fillCash({ side: 'buy', usd: 50, fee: 0.15 }).usd).toBe(50);
    expect(fillCash({ side: 'sell', usd: 100, fee: 0.3 }, true)).toMatchObject({ feeLabel: 'Fee', usd: 99.7 });
    expect(fillCash({ side: 'buy', usd: 50, fee: 0.15 }, true).usd).toBe(50);
  });

  it('keeps the key of a Review whose answer was lost, for the same trade only', () => {
    const fresh = jest.fn(() => 'new-key');
    const unclear = { key: 'lost-key', coin: 'BTC', side: 'buy' as const, usd: 100, all: false };
    expect(reviewKey(unclear, { coin: 'BTC', side: 'buy', usd: 100, all: false }, fresh)).toBe('lost-key');
    expect(reviewKey(unclear, { coin: 'BTC', side: 'buy', usd: 90, all: false }, fresh)).toBe('new-key');
    expect(reviewKey(unclear, { coin: 'ETH', side: 'buy', usd: 100, all: false }, fresh)).toBe('new-key');
    expect(reviewKey(null, { coin: 'BTC', side: 'buy', usd: 100, all: false }, fresh)).toBe('new-key');
    const sellAll = { key: 'all-key', coin: 'ETH', side: 'sell' as const, usd: 301.2, all: true };
    expect(reviewKey(sellAll, { coin: 'ETH', side: 'sell', usd: 299.8, all: true }, fresh)).toBe('all-key'); // the price moved
  });

  it('lists the coin\'s swaps on their way, and reads an unclear answer as unclear', () => {
    const swaps = [
      { coin: 'BTC' as const, side: 'buy' as const, usd: 100, status: 'working' as const },
      { coin: 'ETH' as const, side: 'sell' as const, usd: 50, status: 'queued' as const },
    ];
    expect(onTheWayText(swaps, 'BTC')).toBe('On its way: Buy $100.00 of BTC, trading now.');
    expect(onTheWayText(swaps, 'ETH')).toBe('On its way: Sell $50.00 of ETH, waiting its turn.');
    expect(onTheWayText([], 'BTC')).toBeNull();
    expect(againText(swaps, 'BTC', 'buy')).toBe('A $100.00 buy of BTC is already on its way. This would be another one.');
    expect(againText([...swaps, ...swaps], 'ETH', 'sell')).toBe('2 sells of ETH are already on their way. This would be another one.');
    expect([againText(swaps, 'BTC', 'sell'), againText(swaps, 'SOL', 'buy'), againText([], 'BTC', 'buy')]).toEqual([null, null, null]);
    expect([0, 500, 504].map(unclearAnswer)).toEqual([true, true, true]);
    expect([400, 403, 409].map(unclearAnswer)).toEqual([false, false, false]);
  });
});

describe('the book a login opens on', () => {
  it('is paper until there is a real-money account, then real money: crypto once they turned it on, else stocks', () => {
    const opens = (allowed: boolean, started: boolean, cryptoStarted: boolean) => openOn({ realMoney: { allowed, started, cryptoStarted } });
    expect(opens(false, false, false)).toBe('paper');
    expect(opens(true, false, false)).toBe('paper');
    expect(opens(true, true, true)).toBe('real');
    expect(opens(true, true, false)).toBe('own'); // stocks only so far
    expect(opens(false, true, true)).toBe('own'); // no longer invited
  });

  it('is their Coinbase when crypto was last traded there and it is still connected', () => {
    const me = (coinbase: boolean) => ({ realMoney: { allowed: true, started: true, cryptoStarted: false, coinbase } });
    expect(openOn(me(true), 'coinbase')).toBe('coinbase');
    expect(openOn(me(true))).toBe('own');
    expect(openOn(me(false), 'coinbase')).toBe('own');
  });
});

describe('crypto in their own Coinbase', () => {
  const c = (coinbaseFixture as RealCryptoStatus).crypto!;

  it("says Coinbase's fee and price, never CoW's or Base's", () => {
    expect(c).toMatchObject({ venue: 'coinbase', on: true, wallet: null, signer: null });
    const words = [COINBASE_FEES, COINBASE_PERMISSION_WARNING, priceGuard(c), coinbaseTurnOnText(c), cryptoState(c).detail, ...Object.values(CRYPTO_AT.coinbase).map(String)].join(' ');
    expect(words).not.toMatch(/CoW|on Base|BaseScan|wallet|swap/i);
    expect(COINBASE_FEES).toContain('0.9%');
    expect(fillCash({ side: 'sell', usd: 100, fee: 0.9 }, false, 'coinbase')).toMatchObject({ usd: 99.1, note: expect.stringContaining("Coinbase's fee comes out") });
    expect(realBarDetail('crypto', 'coinbase')).toBe('Your Coinbase');
  });

  it('follows an order in its own words', () => {
    expect(swapView(swap({ status: 'working', step: 'swap', fillIds: [] }), 'coinbase').title).toBe('Sent to Coinbase');
    const failed = swapView(swap({ status: 'failed', reason: "Coinbase didn't take this order.", fillIds: ['a'] }), 'coinbase');
    expect(failed.body).toBe("Coinbase didn't take this order. Part of it went through before it stopped; it’s in Activity.");
  });
});
