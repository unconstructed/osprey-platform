import { firstNav, landOn } from '../nav';

const ROOTS = {
  home: { name: 'home' },
  strategies: { name: 'strategies' },
  trade: { name: 'trade' },
  activity: { name: 'activity' },
  account: { name: 'account' },
} as const;

describe('where the app opens after switching between Crypto and Stocks', () => {
  afterEach(() => landOn(null));

  it('is Home, unless a page was asked for', () => {
    expect(firstNav(ROOTS).tab).toBe('home');
  });

  it('is the page asked for, on top of its tab, so Back goes to that tab', () => {
    landOn({ tab: 'account', route: { name: 'limits' } });
    const s = firstNav(ROOTS);
    expect(s.tab).toBe('account');
    expect(s.stacks.account.map((e) => e.route)).toEqual([{ name: 'account' }, { name: 'limits' }]);
    expect(s.stacks.home).toHaveLength(1);
  });

  it('keeps the page it was opened from under it', () => {
    const from = { name: 'linkedAccount', link: 'l', account: 'a' } as const;
    landOn({ tab: 'account', route: { name: 'realWallet' }, under: from });
    expect(firstNav(ROOTS).stacks.account.map((e) => e.route)).toEqual([{ name: 'account' }, from, { name: 'realWallet' }]);
  });
});
