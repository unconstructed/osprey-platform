import { accountColumns, BALANCES_NOTICE, balancedWidth, balancesNotice, balancesView, demoSince, sectionNumbers, walletMeta } from '../account';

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

  it('blames the connection, not Base Sepolia, while the device is offline', () => {
    expect(balancesView({ balances: some, failed: true, loading: false, offline: true })).toEqual({ notice: 'offline', body: 'rows' });
    expect(balancesView({ balances: null, failed: true, loading: false, offline: true })).toEqual({ notice: 'offline', body: 'none' });
    expect(balancesView({ balances: some, failed: false, loading: false, offline: true }).notice).toBe('offline');
  });

  it('never claims old balances when nothing was ever read', () => {
    expect(balancesView({ balances: null, failed: true, loading: false })).toEqual({ notice: 'unread', body: 'none' });
  });
});

describe('balancesNotice', () => {
  it('says what happened after the first failed read', () => {
    expect(balancesNotice('stale', 1)).toBe(BALANCES_NOTICE.stale);
    expect(balancesNotice('unread', 1)).toBe(BALANCES_NOTICE.unread);
  });

  it('changes its words when a second read in a row fails, so a failed retry shows', () => {
    expect(balancesNotice('stale', 2)).toBe("Balances may be out of date. Base Sepolia still isn't answering.");
    expect(balancesNotice('unread', 3)).toBe("Balances didn't load. Base Sepolia still isn't answering.");
  });

  it('never blames Base Sepolia while offline', () => {
    expect(balancesNotice('offline', 0)).toBe(BALANCES_NOTICE.offline);
    expect(balancesNotice('offline', 4)).toBe(BALANCES_NOTICE.offline);
  });
});

describe('accountColumns', () => {
  it('keeps one column in screen order on phones', () => {
    expect(accountColumns({ setup: true, money: true }, false)).toEqual([['setup', 'wallet', 'money', 'demo']]);
    expect(accountColumns({ setup: true, money: false }, false)).toEqual([['setup', 'wallet', 'demo']]);
    expect(accountColumns({ setup: false, money: true }, false)).toEqual([['wallet', 'money', 'demo']]);
    expect(accountColumns({ setup: false, money: false }, false)).toEqual([['wallet', 'demo']]);
  });

  it('pairs the sections on wide screens, so no column is left empty', () => {
    for (const setup of [true, false]) {
      for (const money of [true, false]) {
        const cols = accountColumns({ setup, money }, true);
        expect(cols).toHaveLength(2);
        expect(cols.every((c) => c.length > 0)).toBe(true);
      }
    }
    expect(accountColumns({ setup: true, money: false }, true)).toEqual([['setup'], ['wallet', 'demo']]);
    expect(accountColumns({ setup: true, money: true }, true)).toEqual([['setup', 'demo'], ['wallet', 'money']]);
  });

  it('keeps the wallet first in the same column through a login', () => {
    for (const setup of [true, false]) {
      const out = accountColumns({ setup, money: false }, true);
      const inn = accountColumns({ setup, money: true }, true);
      const col = out.findIndex((c) => c[0] === 'wallet');
      expect(col).toBeGreaterThanOrEqual(0);
      expect(inn[col][0]).toBe('wallet');
    }
  });
});

describe('sectionNumbers', () => {
  it('numbers down one column, then the next', () => {
    expect(sectionNumbers([['setup', 'demo'], ['wallet', 'money']])).toEqual({ setup: '01', demo: '02', wallet: '03', money: '04' });
  });

  it('leaves no gaps for sections that are not shown', () => {
    expect(sectionNumbers([['setup', 'wallet', 'demo']])).toEqual({ setup: '01', wallet: '02', demo: '03' });
    expect(sectionNumbers([['wallet'], ['money', 'demo']])).toEqual({ wallet: '01', money: '02', demo: '03' });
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
