import { useEffect, type RefObject } from 'react';

import { isReducedMotion } from './motion';

// Tapping the tab you're already on, at its first screen, scrolls that screen back to the
// top. Each tab's first screen registers its scroll view here under its route's name.

type Scrollable = { scrollTo: (opts: { y: number; animated?: boolean }) => void } | null;

const tops = new Map<string, RefObject<Scrollable>>();

/** Register `ref` as the scroll view of the first screen called `name`, while `enabled`. */
export function useScrollToTop(name: string, ref: RefObject<Scrollable>, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    tops.set(name, ref);
    return () => {
      if (tops.get(name) === ref) tops.delete(name);
    };
  }, [name, ref, enabled]);
}

/** Scroll the first screen called `name` back to the top. False if none is registered. */
export function scrollToTop(name: string): boolean {
  const view = tops.get(name)?.current;
  if (!view) return false;
  view.scrollTo({ y: 0, animated: !isReducedMotion() });
  return true;
}
