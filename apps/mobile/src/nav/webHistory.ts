// The browser's history on the web, kept in step with the shown stack: each screen pushed on top of a tab's first
// screen adds one history entry, so the browser's Back button (and the back gesture in mobile Chrome) goes back one
// screen, like the app's own back arrow, instead of leaving Osprey. A plain function over a window, for tests.

export type HistoryWindow = Pick<Window, 'history' | 'addEventListener' | 'removeEventListener'>;
type Mark = { osprey?: string; depth?: number };

export type WebHistory = {
  /** The shown stack is now `depth` screens above its first one: add or remove history entries to match. */
  follow: (depth: number) => void;
  stop: () => void;
};

/** `onBack` goes back one screen in the shown stack; it is called once for each step the browser went back. */
export function syncWebHistory(win: HistoryWindow, onBack: () => void): WebHistory {
  // Entries written by this page load carry its id: older ones (from before a reload) are left to the browser.
  const id = Math.random().toString(36).slice(2);
  let depth = 0;
  // Moves we made ourselves with history.go(), whose popstate events are not the person pressing Back.
  let ours = 0;
  const base: unknown = win.history.state;
  win.history.replaceState({ ...(typeof base === 'object' && base !== null ? base : {}), osprey: id, depth: 0 }, '');

  const onPop = (e: PopStateEvent) => {
    if (ours > 0) {
      ours--;
      return;
    }
    const mark = (e.state ?? {}) as Mark;
    if (mark.osprey !== id || typeof mark.depth !== 'number') {
      depth = 0;
      return;
    }
    if (mark.depth < depth) {
      const steps = depth - mark.depth;
      depth = mark.depth;
      for (let i = 0; i < steps; i++) onBack();
    } else if (mark.depth > depth) {
      // Forward to a screen that was closed: it can't come back, so undo the move.
      ours++;
      win.history.go(depth - mark.depth);
    }
  };
  win.addEventListener('popstate', onPop);

  return {
    follow(want) {
      if (want > depth) {
        for (let d = depth + 1; d <= want; d++) win.history.pushState({ osprey: id, depth: d }, '');
        depth = want;
      } else if (want < depth) {
        ours++;
        win.history.go(want - depth);
        depth = want;
      }
    },
    stop() {
      win.removeEventListener('popstate', onPop);
    },
  };
}
