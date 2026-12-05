// The navigation state, as a pure reducer: one stack of screens per tab, plus 'live' (Live mode's wallet screens).
// Generic over the route type so it can be tested without the screens.

export type Tab = 'home' | 'strategies' | 'trade' | 'activity' | 'account';
export const TABS: readonly Tab[] = ['home', 'strategies', 'trade', 'activity', 'account'];
export type StackName = Tab | 'live';

export type Entry<R> = { key: string; route: R };
export type NavState<R> = {
  tab: Tab;
  stacks: Record<StackName, Entry<R>[]>;
  /** Tabs opened so far: their screens stay mounted, so they keep their place. */
  visited: Tab[];
  seq: number;
};

export type NavAction<R> =
  | { type: 'push'; stack: StackName; route: R }
  | { type: 'back'; stack: StackName }
  /** Back to the stack's first screen, then `route` on top if given. */
  | { type: 'reset'; stack: StackName; route?: R }
  /** Show a tab; selecting the tab already shown goes back to its first screen. */
  | { type: 'select'; tab: Tab };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function initialNav<R>(roots: Record<StackName, R>, tab: Tab = 'home'): NavState<R> {
  const names = Object.keys(roots) as StackName[];
  const stacks = {} as Record<StackName, Entry<R>[]>;
  names.forEach((name, i) => (stacks[name] = [{ key: String(i), route: roots[name] }]));
  return { tab, stacks, visited: [tab], seq: names.length };
}

export function navReducer<R>(state: NavState<R>, action: NavAction<R>): NavState<R> {
  switch (action.type) {
    case 'push': {
      // A tab's own first screen (a "Pick a strategy" button on Home, say) is that tab: show it, lit in the tab
      // bar, at its start. Never a second copy inside another tab.
      const tab = TABS.find((t) => same(state.stacks[t][0].route, action.route));
      if (tab) {
        const shown = navReducer(state, { type: 'select', tab });
        return shown.stacks[tab].length > 1 ? navReducer(shown, { type: 'reset', stack: tab }) : shown;
      }
      const stack = state.stacks[action.stack];
      // A double tap pushes once.
      if (same(stack[stack.length - 1].route, action.route)) return state;
      const entry = { key: String(state.seq), route: action.route };
      return { ...state, seq: state.seq + 1, stacks: { ...state.stacks, [action.stack]: [...stack, entry] } };
    }
    case 'back': {
      const stack = state.stacks[action.stack];
      if (stack.length <= 1) return state;
      return { ...state, stacks: { ...state.stacks, [action.stack]: stack.slice(0, -1) } };
    }
    case 'reset': {
      const [root] = state.stacks[action.stack];
      const next = action.route && !same(action.route, root.route) ? [root, { key: String(state.seq), route: action.route }] : [root];
      return { ...state, seq: state.seq + 1, stacks: { ...state.stacks, [action.stack]: next } };
    }
    case 'select': {
      if (action.tab === state.tab) {
        return state.stacks[action.tab].length > 1 ? navReducer(state, { type: 'reset', stack: action.tab }) : state;
      }
      const visited = state.visited.includes(action.tab) ? state.visited : [...state.visited, action.tab];
      return { ...state, tab: action.tab, visited };
    }
  }
}
