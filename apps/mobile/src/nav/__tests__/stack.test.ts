import { initialNav, navReducer, type NavState, type StackName } from '../stack';

type R = { name: string; id?: string };
const roots: Record<StackName, R> = {
  home: { name: 'home' },
  strategies: { name: 'strategies' },
  trade: { name: 'trade' },
  activity: { name: 'activity' },
  account: { name: 'account' },
  live: { name: 'wallet' },
};
const names = (s: NavState<R>, stack: StackName) => s.stacks[stack].map((e) => e.route.name);

describe('the nav stack', () => {
  it('starts on Home with each stack at its first screen', () => {
    const s = initialNav(roots);
    expect(s.tab).toBe('home');
    expect(s.visited).toEqual(['home']);
    expect(names(s, 'trade')).toEqual(['trade']);
    expect(names(s, 'live')).toEqual(['wallet']);
  });

  it('pushes and pops within one stack, never below its first screen', () => {
    let s = initialNav(roots);
    s = navReducer(s, { type: 'push', stack: 'strategies', route: { name: 'strategy', id: 'a' } });
    s = navReducer(s, { type: 'push', stack: 'strategies', route: { name: 'subscribe', id: 'a' } });
    expect(names(s, 'strategies')).toEqual(['strategies', 'strategy', 'subscribe']);
    expect(names(s, 'home')).toEqual(['home']);
    s = navReducer(s, { type: 'back', stack: 'strategies' });
    s = navReducer(s, { type: 'back', stack: 'strategies' });
    const atRoot = navReducer(s, { type: 'back', stack: 'strategies' });
    expect(names(atRoot, 'strategies')).toEqual(['strategies']);
    expect(atRoot).toBe(s);
  });

  it('ignores a double tap but gives each screen its own key', () => {
    let s = initialNav(roots);
    s = navReducer(s, { type: 'push', stack: 'home', route: { name: 'inbox' } });
    const again = navReducer(s, { type: 'push', stack: 'home', route: { name: 'inbox' } });
    expect(again).toBe(s);
    s = navReducer(s, { type: 'push', stack: 'home', route: { name: 'approvals' } });
    const keys = s.stacks.home.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('resets to the first screen, optionally with one screen on top', () => {
    let s = initialNav(roots);
    s = navReducer(s, { type: 'push', stack: 'trade', route: { name: 'bank' } });
    s = navReducer(s, { type: 'push', stack: 'trade', route: { name: 'deposit' } });
    expect(names(navReducer(s, { type: 'reset', stack: 'trade' }), 'trade')).toEqual(['trade']);
    expect(names(navReducer(s, { type: 'reset', stack: 'trade', route: { name: 'bank' } }), 'trade')).toEqual(['trade', 'bank']);
  });

  it("opens a tab's own first screen as that tab, lit in the tab bar, never as a copy inside another tab", () => {
    let s = initialNav(roots);
    s = navReducer(s, { type: 'push', stack: 'strategies', route: { name: 'strategy', id: 'a' } });
    s = navReducer(s, { type: 'push', stack: 'home', route: { name: 'strategies' } }); // "Pick a strategy" on Home
    expect(s.tab).toBe('strategies');
    expect(names(s, 'home')).toEqual(['home']);
    expect(names(s, 'strategies')).toEqual(['strategies']);
    expect(s.visited).toEqual(['home', 'strategies']);
  });

  it('keeps each tab its own stack, and a second tap on a tab goes back to its start', () => {
    let s = initialNav(roots);
    s = navReducer(s, { type: 'push', stack: 'home', route: { name: 'approvals' } });
    s = navReducer(s, { type: 'select', tab: 'account' });
    expect(s.tab).toBe('account');
    expect(s.visited).toEqual(['home', 'account']);
    s = navReducer(s, { type: 'select', tab: 'home' });
    expect(names(s, 'home')).toEqual(['home', 'approvals']);
    s = navReducer(s, { type: 'select', tab: 'home' });
    expect(names(s, 'home')).toEqual(['home']);
    expect(s.visited).toEqual(['home', 'account']);
  });
});
