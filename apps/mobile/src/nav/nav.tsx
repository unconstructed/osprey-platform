import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type Dispatch, type ReactNode } from 'react';
import { BackHandler, Platform, StyleSheet, View } from 'react-native';

import type { Route } from './routes';
import { initialNav, navReducer, type NavAction, type NavState, type StackName, type Tab } from './stack';
import { syncWebHistory } from './webHistory';

// The in-tab stacks. Each tab keeps its own stack; useNav() pushes onto the stack of the screen that calls it.
// Android's back button and Escape on the web go back one screen (not while a sheet is open). On the web the
// browser's history follows the shown stack too (webHistory.ts), so the browser's Back goes back one screen.

type Root = { state: NavState<Route>; dispatch: Dispatch<NavAction<Route>>; active: StackName };
const RootContext = createContext<Root | null>(null);
type Place = { stack: StackName; index: number; route: Route };
const PlaceContext = createContext<Place | null>(null);

/** Open sheets and dialogs, so Escape closes them instead of going back. ConfirmSheet counts itself in. */
export const overlays = { open: 0 };

/** A page on top of a tab's first screen, or of `under`: the page it was opened from. */
export type Landing = { tab: Tab; route: Route; under?: Route };
let landing: Landing | null = null;
/** Where the next NavProvider opens, once. Switching between Crypto and Stocks starts every tab again (App.tsx); this
 * keeps you on a page that both sides have, or opens one that only the other side has. null: Home, as usual. */
export function landOn(place: Landing | null): void {
  landing = place;
}

/** The first state: every tab at its first screen, and the page asked for (landOn) open on its tab. */
export function firstNav(roots: Record<StackName, Route>, to: Landing | null = landing): NavState<Route> {
  const start = initialNav(roots, to?.tab);
  if (!to) return start;
  return [to.under, to.route].reduce((nav, route) => (route ? navReducer(nav, { type: 'push', stack: to.tab, route }) : nav), start);
}

export function NavProvider({ roots, children }: { roots: Record<StackName, Route>; children: ReactNode }) {
  const [state, dispatch] = useReducer(navReducer<Route>, roots, (r) => firstNav(r));
  useEffect(() => landOn(null), []);
  const active: StackName = state.tab;

  const latest = useRef({ state, active });
  useEffect(() => {
    latest.current = { state, active };
  });

  useEffect(() => {
    const goBack = () => {
      const { state: s, active: a } = latest.current;
      if (s.stacks[a].length <= 1) return false;
      dispatch({ type: 'back', stack: a });
      return true;
    };
    const web = Platform.OS === 'web';
    const sub = web ? null : BackHandler.addEventListener('hardwareBackPress', goBack);
    const doc = web ? (globalThis as { document?: Document }).document : undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && overlays.open === 0) goBack();
    };
    doc?.addEventListener('keydown', onKey);
    return () => {
      sub?.remove();
      doc?.removeEventListener('keydown', onKey);
    };
  }, []);

  // The browser's history: one entry per screen above the shown stack's first one.
  const depth = state.stacks[active].length - 1;
  const history = useRef<ReturnType<typeof syncWebHistory> | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const h = syncWebHistory(globalThis as unknown as Window, () => {
      const { state: s, active: a } = latest.current;
      if (s.stacks[a].length > 1) dispatch({ type: 'back', stack: a });
    });
    history.current = h;
    return () => {
      h.stop();
      history.current = null;
    };
  }, []);
  useEffect(() => {
    history.current?.follow(depth);
  }, [depth, active]);

  const value = useMemo(() => ({ state, dispatch, active }), [state, active]);
  return <RootContext.Provider value={value}>{children}</RootContext.Provider>;
}

function useRoot(): Root {
  const root = useContext(RootContext);
  if (!root) throw new Error('useNav needs a NavProvider');
  return root;
}

/** One stack's screens. Only the top one shows; the ones under it stay mounted, so going back keeps their place. */
export function StackView({ stack, render, hidden = false }: { stack: StackName; render: (route: Route) => ReactNode; hidden?: boolean }) {
  const { state } = useRoot();
  const entries = state.stacks[stack];
  return (
    <View style={[styles.fill, hidden && styles.hidden]}>
      {entries.map((entry, index) => (
        <View key={entry.key} style={[styles.fill, index < entries.length - 1 && styles.hidden]}>
          <PlaceContext.Provider value={{ stack, index, route: entry.route }}>{render(entry.route)}</PlaceContext.Provider>
        </View>
      ))}
    </View>
  );
}

export type Nav = {
  /** This screen's route. */
  route: Route;
  /** True on a pushed screen (it shows a back arrow). */
  canGoBack: boolean;
  /** Open a screen on top of this one, in this tab. Any tab can push any route. */
  push: (route: Route) => void;
  back: () => void;
  /** Back to this tab's first screen, then `route` on top if given. */
  reset: (route?: Route) => void;
  /** The tab shown. */
  tab: Tab;
  /** Show another tab (it keeps its own stack). */
  selectTab: (tab: Tab) => void;
};

export function useNav(): Nav {
  const { state, dispatch, active } = useRoot();
  const place = useContext(PlaceContext);
  const stack = place?.stack ?? active;
  const entries = state.stacks[stack];
  const index = place?.index ?? entries.length - 1;
  const push = useCallback((route: Route) => dispatch({ type: 'push', stack, route }), [dispatch, stack]);
  const back = useCallback(() => dispatch({ type: 'back', stack }), [dispatch, stack]);
  const reset = useCallback((route?: Route) => dispatch({ type: 'reset', stack, route }), [dispatch, stack]);
  const selectTab = useCallback((tab: Tab) => dispatch({ type: 'select', tab }), [dispatch]);
  return { route: place?.route ?? entries[index].route, canGoBack: index > 0, push, back, reset, tab: state.tab, selectTab };
}

/** For the app shell: which tabs have been opened (their stacks stay mounted). */
export function useVisitedTabs(): Tab[] {
  return useRoot().state.visited;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { display: 'none' },
});
