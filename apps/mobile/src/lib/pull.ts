// Pull to refresh, as plain steps: the spinner starts with the pull, stays at least a
// moment (so a quick answer doesn't flicker), then ends as soon as nothing is loading.
// It belongs to the pull, never to loading alone, so the 20-second price poll never
// shows a spinner by itself. Each pull has a number, so an earlier pull's timers can't
// end a later one.

export type Pull = { n: number; held: boolean } | null;

/** The spinner shows at least this long. */
export const PULL_MIN_MS = 600;
/** And never longer than this: every request gives up after 10 seconds. */
export const PULL_MAX_MS = 12_000;

export const startPull = (n: number): Pull => ({ n, held: true });

/** Pull `n` has shown for the minimum. */
export const minPassed = (p: Pull, n: number): Pull => (p && p.n === n ? { n, held: false } : p);

/** Pull `n` has shown for the maximum: end it, loading or not. */
export const capReached = (p: Pull, n: number): Pull => (p && p.n === n ? null : p);

/** Past the minimum with nothing loading: done. */
export const settle = (p: Pull, busy: boolean): Pull => (p && !p.held && !busy ? null : p);
