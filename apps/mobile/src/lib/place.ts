import type { AccountMode } from '@osprey/shared';

// Where the person was (the tab, Live or Demo), kept across a page reload the app
// starts itself, so they come back to the same place. Web only; see the session.

export type Place<T extends string> = { tab: T; mode: AccountMode };

/** The stored place, if it is one: a tab from `tabs` and Live or Demo. Anything else is ignored. */
export function parsePlace<T extends string>(raw: string | null, tabs: readonly T[]): Place<T> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { tab?: unknown; mode?: unknown } | null;
    const tab = tabs.find((t) => t === v?.tab);
    const mode = v?.mode === 'live' || v?.mode === 'demo' ? v.mode : null;
    return tab !== undefined && mode !== null ? { tab, mode } : null;
  } catch {
    return null;
  }
}
