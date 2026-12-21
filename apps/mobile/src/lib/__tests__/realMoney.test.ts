import type { ActivityEntry, RealCryptoStatus, RealMoney, RealMoneyStatus, RealSwap } from '@osprey/shared';

import realMoneyFixture from '../../../../../packages/shared/fixtures/api/real-money.json';
import realCryptoFixture from '../../../../../packages/shared/fixtures/api/real-crypto.json';
import reconciledFixture from '../../../../../packages/shared/fixtures/api/real-crypto-reconciled.json';
import unavailableFixture from '../../../../../packages/shared/fixtures/api/real-money-unavailable.json';
import offBookFixture from '../../../../../packages/shared/fixtures/api/real-crypto-off-book.json';
import ownCapsFixture from '../../../../../packages/shared/fixtures/api/real-money-own-caps.json';
import {
  accountWords,
  fillCash,
  onTheWayText,
  realWaitingText,
  reviewKey,
  unclearAnswer,
  capDollars,
  capField,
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
  modeOptions,
  moneyWords,
  ownPaperWords,
  realCapProblem,
  realMoneyFor,
  readCap,
  realOrderLine,
  resetStocksText,
  sellLegsText,
  stocksElsewhereText,
  stocksPlace,
  swapReceipt,
  swapView,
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
    expect(moneyWords('real')).toBe('Real money, real prices.');
    expect(moneyWords('own')).toBe('Pretend money, real prices.');
    expect(accountWords('real')).toBe('your real-money account');
    expect(accountWords('osprey')).toBe('your paper account');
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

  it('keeps a stock form neutral for the owner until the stock account says which it is', () => {
    const loading = { owner: undefined, ownerName: undefined, failed: false };
    expect(formWords({ ...loading, mayUseReal: true })).toEqual({ name: 'Checking where it runs…', money: '', account: 'your stock account' });
    expect(formWords({ ...loading, mayUseReal: true, failed: true }).name).toBe("Can't check where it runs right now.");
    // Everyone else sees their paper account, as before.
    expect(formWords({ ...loading, mayUseReal: false })).toEqual({
      name: 'Your paper account',
      money: 'Pretend money, real prices.',
      account: 'your paper account',
    });
    expect(formWords({ owner: 'real', ownerName: 'Your real-money account', mayUseReal: true, failed: false })).toEqual({
      name: 'Your real-money account',
      money: 'Real money, real prices.',
      account: 'your real-money account',
    });
  });

  it('never says orders go to a paper account while real money is on', () => {
    const real = ownPaperWords('real');
    for (const s of [real.connected, real.disconnected, real.disconnectBody]) expect(s).not.toMatch(/Demo|go to your own/);
    expect(real.connected).toMatch(/^Used for your stock orders when real money is off\./);
    expect(ownPaperWords('own').connected).toMatch(/^Your stock orders go to your own Alpaca paper account\./);
    expect(ownPaperWords('osprey').disconnected).toBe('Disconnected. Demo stocks use Osprey’s paper account again.');
    expect(resetStocksText('real')).not.toMatch(/paper/);
    expect(resetStocksText('osprey')).toBe("Stocks stay as they are: they're in the Alpaca paper account.");
  });
});

const crypto = (realCryptoFixture as RealCryptoStatus).crypto!;
const reconciled = (reconciledFixture as RealCryptoStatus).crypto!;
const swap = (over: Partial<RealSwap> = {}): RealSwap => ({ ...reconciled.recentSwaps[0], ...over });

describe('the REAL MONEY mode switch', () => {
  it("reads Real money and Demo for the owner, Live and Demo for everyone else", () => {
    expect(modeOptions(true).map((o) => [o.value, o.label])).toEqual([
      ['real', 'Real money'],
      ['demo', 'Demo'],
    ]);
    expect(modeOptions(true, true).map((o) => o.label)).toEqual(['Real', 'Demo']); // the top switch, red bar below
    expect(modeOptions(false).map((o) => [o.value, o.label])).toEqual([
      ['live', 'Live'],
      ['demo', 'Demo'],
    ]);
  });

  it('shows stocks under the mode their money is in, so the header never says Demo above real-money stocks', () => {
    const realStocks = realMoneyFixture as RealMoney;
    const paperStocks = unavailableFixture as RealMoney;
    // everyone but the owner: as before
    expect(stocksPlace({ mode: 'demo', owner: false, stocks: undefined })).toBe('here');
    expect(stocksPlace({ mode: 'live', owner: false, stocks: paperStocks })).toBe('here');
    // the owner, real-money stocks on: under Real money, never under Demo
    expect(stocksPlace({ mode: 'demo', owner: true, stocks: realStocks })).toBe('real');
    expect(stocksPlace({ mode: 'real', owner: true, stocks: realStocks })).toBe('here');
    // off: the paper stocks stay under Demo
    expect(stocksPlace({ mode: 'real', owner: true, stocks: paperStocks })).toBe('demo');
    expect(stocksPlace({ mode: 'demo', owner: true, stocks: paperStocks })).toBe('here');
    // not loaded yet: nothing shows
    expect(stocksPlace({ mode: 'demo', owner: true, stocks: undefined })).toBe('checking');
    expect(stocksPlace({ mode: 'real', owner: true, stocks: undefined })).toBe('checking');
    expect(stocksElsewhereText('real', false).go).toBe('real');
    expect(stocksElsewhereText('demo', false).go).toBe('demo');
    expect(stocksElsewhereText('checking', true).go).toBeNull();
  });
});

describe('real money for crypto', () => {
  it('names the real coins and the caps the server set', () => {
    expect(coinsText(crypto)).toBe('ETH (held as WETH) and BTC (as cbBTC)');
    expect(cryptoTurnOnText(crypto)).toContain('up to $100 a swap, $500 in coins and $1,000 traded a day');
    expect(cryptoTurnOnText(crypto)).not.toMatch(/demo|pretend|paper|test money/i);
    expect(cryptoCapLines(reconciled).map((l) => l.value)).toEqual(['$100', '$49.95 of $500', '$50 of $1,000']);
  });

  it('says what state the switch is in', () => {
    expect(cryptoState(crypto)).toMatchObject({ title: 'On', on: true });
    expect(cryptoState({ ...crypto, dryRun: true })).toMatchObject({ title: 'On, dry run', on: true });
    expect(cryptoState({ ...crypto, on: false })).toMatchObject({ title: 'Off', on: false });
    const notSetUp = cryptoState({ ...crypto, ready: false, reasons: [{ code: 'config_missing', message: 'Missing: BASE_MAINNET_RPC_URL.' }] });
    expect(notSetUp).toMatchObject({ title: 'Not set up on the server', on: false, detail: 'Missing: BASE_MAINNET_RPC_URL.' });
  });

  it("can't be turned on before the server and the wallet are ready", () => {
    expect(cryptoOnProblem(crypto, '0xabab')).toBeNull();
    expect(cryptoOnProblem({ ...crypto, ready: false }, '0xabab')).toMatch(/not set up/);
    expect(cryptoOnProblem({ ...crypto, signer: null }, '0xabab')).toMatch(/Osprey's key/);
    expect(cryptoOnProblem(crypto, null)).toMatch(/still loading/);
  });

  it('refuses hand buys over a cap, and never caps a sell', () => {
    const on = { ...crypto, usedTotalUsd: 450, usedTodayUsd: 950 };
    expect(cryptoTradeProblem({ side: 'buy', usd: 50, crypto: null })).toMatch(/Checking/);
    expect(cryptoTradeProblem({ side: 'sell', usd: 50, crypto: { ...on, on: false } })).toMatch(/off/);
    expect(cryptoTradeProblem({ side: 'buy', usd: 100.01, crypto: { ...crypto } })).toMatch(/\$100 a swap/);
    expect(cryptoTradeProblem({ side: 'buy', usd: 60, crypto: on })).toMatch(/\$500 in coins: this buy would take it to \$510/);
    expect(cryptoTradeProblem({ side: 'buy', usd: 50, crypto: on })).toBeNull();
    expect(cryptoTradeProblem({ side: 'buy', usd: 50, crypto: { ...on, usedTotalUsd: 0, usedTodayUsd: 960 } })).toMatch(/\$1,000 traded a day/);
    expect(cryptoTradeProblem({ side: 'sell', usd: 5000, crypto: on })).toBeNull();
    expect(sellLegsText(350, 100)).toMatch(/4 swaps of at most \$100/);
    expect(sellLegsText(100, 100)).toBeNull();
  });

  it('follows a swap to Done or why not, with its BaseScan link', () => {
    expect(swapView(swap({ status: 'queued', fillIds: [] }))).toMatchObject({ title: 'Waiting its turn', done: false });
    expect(swapView(swap({ status: 'working', fillIds: [] }))).toMatchObject({ title: 'Sending', done: false });
    expect(swapView(swap())).toMatchObject({ title: 'Done', done: true, ok: true });
    expect(swapView(swap({ status: 'failed', reason: 'The price moved too far.', fillIds: [] }))).toMatchObject({
      title: 'Failed',
      body: 'The price moved too far. Nothing was swapped.',
      ok: false,
    });
    expect(swapView(swap({ status: 'failed', reason: null, fillIds: ['a', 'b'] })).body).toMatch(/2 swaps went through/);
    expect(swapView(swap({ status: 'dry_run', fillIds: [] }))).toMatchObject({ title: 'Dry run', ok: false });
    expect(txUrl(swap().txHash!)).toBe(`https://basescan.org/tx/${swap().txHash}`);

    const sent = swap({ status: 'working', fillIds: [] });
    expect(latestSwap(sent.id, { activeSwaps: [], recentSwaps: [swap()] }, sent).status).toBe('confirmed');
    expect(latestSwap(sent.id, null, sent)).toBe(sent);
  });

  it("reads what a swap got from its fills, only once they're all in", () => {
    const fill = (id: string, qty: number, usd: number, fee: number) =>
      ({ id: `e-${id}`, at: '', kind: 'trade', title: '', detail: '', why: null, amountUsd: null, fill: { id, qty, usd, fee } }) as unknown as ActivityEntry;
    const w = swap({ fillIds: ['f1', 'f2'] });
    expect(swapReceipt(w, [fill('f1', 0.001, 50, 0.02)])).toBeNull();
    expect(swapReceipt(w, [fill('f1', 0.001, 50, 0.02), fill('f2', 0.001, 50, 0.03), fill('x', 9, 9, 9)])).toEqual({
      qty: 0.002,
      usd: 100,
      fee: 0.05,
      price: 50000,
    });
  });
});

describe('real money: what the review fixed', () => {
  it('says what waits on the real book while Demo shows, from the server answer', () => {
    expect(realWaitingText((offBookFixture as RealCryptoStatus).realBook)).toBeNull(); // nothing waits
    expect(realWaitingText(undefined)).toBeNull(); // not the owner
    expect(realWaitingText({ unread: 2, approvals: 1 })).toBe('2 unread, 1 to approve');
    expect(realWaitingText({ unread: 0, approvals: 3 })).toBe('3 to approve');
  });

  it('shows the cash a real fill moved, the network fee apart, and never the 0.3% fee', () => {
    const sell = fillCash({ side: 'sell', usd: 100, fee: 0.03 }, true);
    expect(sell).toMatchObject({ label: 'Cash received', usd: 100, feeLabel: 'Network fee (paid in ETH)' });
    expect(sell.note).not.toMatch(/0\.3%|comes out of|pretend/i);
    expect(fillCash({ side: 'buy', usd: 50, fee: 0.02 }, true).usd).toBe(50);
    // Demo keeps today's words: the fee comes out of the sale.
    expect(fillCash({ side: 'sell', usd: 100, fee: 0.3 }, false)).toMatchObject({ label: 'Cash received', usd: 99.7, feeLabel: 'Fee' });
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
    expect(onTheWayText(swaps, 'BTC')).toBe('On its way: Buy $100.00 of BTC, sending.');
    expect(onTheWayText(swaps, 'ETH')).toBe('On its way: Sell $50.00 of ETH, waiting its turn.');
    expect(onTheWayText([], 'BTC')).toBeNull();
    expect([0, 500, 504].map(unclearAnswer)).toEqual([true, true, true]);
    expect([400, 403, 409].map(unclearAnswer)).toEqual([false, false, false]);
  });
});
