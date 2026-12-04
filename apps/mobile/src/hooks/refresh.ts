import { useCallback, useEffect, useRef, useState } from 'react';

import { haptics } from '../lib/haptics';
import { capReached, minPassed, PULL_MAX_MS, PULL_MIN_MS, settle, startPull, type Pull } from '../lib/pull';

/**
 * Pull to refresh on phones: `run` asks for fresh data, and the spinner stays until
 * `busy` (that data loading) is false again, at least a moment and at most 12 seconds.
 * See lib/pull.ts for the steps.
 */
export function usePullToRefresh(run: () => void, busy: boolean): { refreshing: boolean; onRefresh: () => void } {
  const [pull, setPull] = useState<Pull>(null);
  const count = useRef(0);
  const onRefresh = useCallback(() => {
    haptics.select();
    count.current += 1;
    setPull(startPull(count.current));
    run();
  }, [run]);

  const n = pull?.n;
  useEffect(() => {
    if (n === undefined) return;
    const min = setTimeout(() => setPull((p) => minPassed(p, n)), PULL_MIN_MS);
    const max = setTimeout(() => setPull((p) => capReached(p, n)), PULL_MAX_MS);
    return () => {
      clearTimeout(min);
      clearTimeout(max);
    };
  }, [n]);

  // Ended during render, the moment it's done, so a later poll can't bring it back.
  const next = settle(pull, busy);
  if (next !== pull) setPull(next);
  return { refreshing: next !== null, onRefresh };
}
