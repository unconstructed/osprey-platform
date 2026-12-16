import type { RealMoney, RealMoneyStatus } from '@osprey/shared';

import realMoneyFixture from '../../../../../packages/shared/fixtures/api/real-money.json';
import unavailableFixture from '../../../../../packages/shared/fixtures/api/real-money-unavailable.json';
import {
  accountWords,
  capDollars,
  capsText,
  formWords,
  isReal,
  moneyWords,
  ownPaperWords,
  realCapProblem,
  realMoneyFor,
  realOrderLine,
  resetStocksText,
  turnOnText,
  typedRealMoney,
  usedValue,
} from '../realMoney';

const on: RealMoneyStatus = { available: true, on: true, maxTradeUsd: 100, maxTotalUsd: 500, usedUsd: 450 };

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
