import { useCallback, useState } from 'react';

import { toApiError, type ApiError } from '../../api/client';
import type { ApiQuery } from '../../api/hooks';

// Long lists, newest first (Activity, Inbox): the first page is a shared useApi() answer that refreshes after
// changes; "Load more" pages back with before=<id of the last item>. Older pages are kept here, together with the
// first page as it was, so a refreshed first page joins on without a gap.

export const PAGE = 50;

/**
 * The first page, then the older items not in it. If the two no longer overlap (more than a page of new items
 * since), the older ones are dropped, so the list never has a hole: `linked` is then false.
 */
export function mergePages<T extends { id: string }>(first: readonly T[], older: readonly T[]): { items: T[]; linked: boolean } {
  if (older.length === 0) return { items: [...first], linked: true };
  const ids = new Set(first.map((x) => x.id));
  if (!older.some((x) => ids.has(x.id))) return { items: [...first], linked: false };
  return { items: [...first, ...older.filter((x) => !ids.has(x.id))], linked: true };
}

/** The list so far with an older page after it, each item once. */
export function appendPage<T extends { id: string }>(items: readonly T[], page: readonly T[]): T[] {
  const ids = new Set(items.map((x) => x.id));
  return [...items, ...page.filter((x) => !ids.has(x.id))];
}

/** Whether "Load more" can find anything: a full first page, or older pages that haven't hit the end. */
export function canLoadMore(firstLength: number, older: { count: number; ended: boolean; linked: boolean }): boolean {
  if (older.count > 0 && older.linked) return !older.ended;
  return firstLength >= PAGE;
}

export type Paged<T> = {
  /** Undefined until the first page arrives. */
  items: T[] | undefined;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  loadingMore: boolean;
  /** The last "Load more" failed. */
  moreError: ApiError | undefined;
};

export function usePaged<T extends { id: string }>(first: ApiQuery<T[]>, fetchOlder: (before: string) => Promise<T[]>): Paged<T> {
  const [older, setOlder] = useState<{ items: T[]; ended: boolean }>({ items: [], ended: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<ApiError | undefined>(undefined);

  const merged = first.data ? mergePages(first.data, older.items) : undefined;
  const items = merged?.items;
  const hasMore =
    !!first.data && !!merged && canLoadMore(first.data.length, { count: older.items.length, ended: older.ended, linked: merged.linked });

  const last = items?.[items.length - 1]?.id;
  const loadMore = useCallback(async () => {
    if (!items || !last) return;
    setLoadingMore(true);
    setMoreError(undefined);
    try {
      const page = await fetchOlder(last);
      setOlder({ items: appendPage(items, page), ended: page.length < PAGE });
    } catch (e) {
      setMoreError(toApiError(e));
    } finally {
      setLoadingMore(false);
    }
  }, [items, last, fetchOlder]);

  return { items, hasMore, loadMore, loadingMore, moreError };
}
