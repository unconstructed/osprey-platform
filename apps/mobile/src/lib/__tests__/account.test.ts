import { balancedWidth, balancesView, demoSince, sectionNumbers, walletMeta } from '../account';

describe('walletMeta', () => {
  it('says Checking, unlit, while the login is being checked', () => {
    expect(walletMeta('loading')).toEqual({ label: 'Checking', lit: false });
  });

  it('is lit once logged in, also while the wallet is being made', () => {
    expect(walletMeta('in')).toEqual({ label: 'Logged in', lit: true });
    expect(walletMeta('creating')).toEqual({ label: 'Logged in', lit: true });
  });

  it('says Logged out when out, or when login is not here yet', () => {
    expect(walletMeta('out')).toEqual({ label: 'Logged out', lit: false });
    expect(walletMeta('unavailable')).toEqual({ label: 'Logged out', lit: false });
  });
});

describe('balancesView', () => {
  const some = { eth: 0.05, usdc: 0 };
  const none = { eth: 0, usdc: 0 };

  it('shows skeletons until the first read comes back', () => {
    expect(balancesView({ balances: null, failed: false, loading: true })).toEqual({ notice: null, body: 'loading' });
  });

  it('shows the balances when any coin is above zero', () => {
    expect(balancesView({ balances: some, failed: false, loading: false })).toEqual({ notice: null, body: 'rows' });
    expect(balancesView({ balances: { eth: 0, usdc: 1 }, failed: false, loading: false }).body).toBe('rows');
  });

  it('offers the faucets when both are zero', () => {
    expect(balancesView({ balances: none, failed: false, loading: false })).toEqual({ notice: null, body: 'empty' });
  });

  it('keeps the last balances under a stale notice when a later read fails', () => {
    expect(balancesView({ balances: some, failed: true, loading: false })).toEqual({ notice: 'stale', body: 'rows' });
    expect(balancesView({ balances: none, failed: true, loading: false })).toEqual({ notice: 'stale', body: 'empty' });
  });

  it('never claims old balances when nothing was ever read', () => {
    expect(balancesView({ balances: null, failed: true, loading: false })).toEqual({ notice: 'unread', body: 'none' });
  });
});

describe('sectionNumbers', () => {
  it('numbers every section when all show', () => {
    expect(sectionNumbers({ setup: true, money: true })).toEqual({ setup: '01', wallet: '02', money: '03', demo: '04' });
  });

  it('leaves no gaps for sections that are not shown', () => {
    expect(sectionNumbers({ setup: true, money: false })).toEqual({ setup: '01', wallet: '02', money: null, demo: '03' });
    expect(sectionNumbers({ setup: false, money: true })).toEqual({ setup: null, wallet: '01', money: '02', demo: '03' });
    expect(sectionNumbers({ setup: false, money: false })).toEqual({ setup: null, wallet: '01', money: null, demo: '02' });
  });
});

describe('demoSince', () => {
  it('signs a gain and keeps it out of the loss colour', () => {
    expect(demoSince(10_012.3, 10_000)).toEqual({ text: '+$12.30 · +0.12% since start', down: false });
  });

  it('signs a loss and marks it down', () => {
    expect(demoSince(9_950, 10_000)).toEqual({ text: '−$50.00 · −0.50% since start', down: true });
  });

  it('shows no change without a sign or the loss colour', () => {
    expect(demoSince(10_000, 10_000)).toEqual({ text: '$0.00 · 0.00% since start', down: false });
    // Less than half a cent down rounds to nothing.
    expect(demoSince(9_999.996, 10_000).down).toBe(false);
  });
});

describe('balancedWidth', () => {
  // A wallet address is 42 characters; DM Mono at 13 pt is 7.8 wide a character.
  it('leaves an address alone when it fits on one line', () => {
    expect(balancedWidth(42, 476, 7.8)).toBeUndefined();
    expect(balancedWidth(42, 42 * 7.8, 7.8)).toBeUndefined();
  });

  it('splits an address that just misses into two even lines', () => {
    // 41 fit on a line: 21 and 21, not 41 and 1.
    expect(balancedWidth(42, 324, 7.8)).toBeCloseTo(21 * 7.8 + 2);
  });

  it('evens out three lines on a very narrow card', () => {
    // 18 fit on a line, so three lines of 14.
    expect(balancedWidth(42, 145, 7.8)).toBeCloseTo(14 * 7.8 + 2);
  });

  it('waits until the room is known', () => {
    expect(balancedWidth(42, 0, 7.8)).toBeUndefined();
  });
});
