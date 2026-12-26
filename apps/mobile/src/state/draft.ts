import { useEffect, useState } from 'react';

// What was typed in a form, kept while the app switches to another account (which starts every screen again): the same
// form there opens with it. Only the form that opens next can read it, once.

let kept: { key: string; value: unknown } | null = null;

export function keepDraft(key: string, value: unknown): void {
  kept = { key, value };
}

export function readDraft<T>(key: string): T | undefined {
  return kept?.key === key ? (kept.value as T) : undefined;
}

/** The draft kept for this form, or undefined. It is forgotten once the form shows. */
export function useKeptDraft<T>(key: string): T | undefined {
  const [draft] = useState(() => readDraft<T>(key));
  useEffect(() => {
    kept = null;
  }, []);
  return draft;
}
