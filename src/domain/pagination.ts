export interface PaginatedPageResult<T, TCursor> {
  items: T[];
  nextCursor: TCursor | null;
  hasMore: boolean;
}

export interface CollectAllPagesResult<T> {
  items: T[];
  pagesFetched: number;
  complete: boolean;
  truncated: boolean;
}

export async function collectAllPages<T, TCursor>(params: {
  fetchPage: (cursor: TCursor | null, pageSize: number) => Promise<PaginatedPageResult<T, TCursor>>;
  pageSize: number;
  maxPages?: number;
  getId?: (item: T) => string;
}): Promise<CollectAllPagesResult<T>> {
  const pageSize = Math.max(1, Math.floor(params.pageSize));
  const maxPages = Math.max(1, Math.floor(params.maxPages ?? 40));

  const seenIds = new Set<string>();
  const items: T[] = [];
  let cursor: TCursor | null = null;
  let pagesFetched = 0;

  while (pagesFetched < maxPages) {
    const page = await params.fetchPage(cursor, pageSize);
    pagesFetched += 1;

    for (const row of page.items) {
      if (params.getId) {
        const id = params.getId(row);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
      }
      items.push(row);
    }

    if (!page.hasMore || page.nextCursor === null || page.items.length === 0) {
      return {
        items,
        pagesFetched,
        complete: true,
        truncated: false,
      };
    }

    cursor = page.nextCursor;
  }

  return {
    items,
    pagesFetched,
    complete: false,
    truncated: true,
  };
}

export function mergeUniqueRecords<T>(
  primary: readonly T[],
  secondary: readonly T[],
  getId: (item: T) => string
): T[] {
  const map = new Map<string, T>();
  for (const item of secondary) {
    map.set(getId(item), item);
  }
  for (const item of primary) {
    map.set(getId(item), item);
  }
  return Array.from(map.values());
}

export function compareByFieldWithIdTieBreak<T>(
  a: T,
  b: T,
  getPrimary: (item: T) => string,
  getId: (item: T) => string,
  direction: 'asc' | 'desc' = 'desc'
): number {
  const primaryDiff =
    direction === 'asc'
      ? (getPrimary(a) || '').localeCompare(getPrimary(b) || '')
      : (getPrimary(b) || '').localeCompare(getPrimary(a) || '');
  if (primaryDiff !== 0) return primaryDiff;
  return direction === 'asc'
    ? getId(a).localeCompare(getId(b))
    : getId(b).localeCompare(getId(a));
}

export interface PagedSubscriptionMeta {
  complete: boolean;
  truncated: boolean;
  fromCache: boolean;
  hasPendingWrites: boolean;
  pagesActive: number;
  syncedAt: string | null;
}

export interface PageSnapshotEvent<T, TCursor> {
  items: T[];
  lastCursor: TCursor | null;
  lastCursorId: string | null;
  hasMore: boolean;
  fromCache?: boolean;
  hasPendingWrites?: boolean;
}

/**
 * Pure bounded multi-page live subscription coordinator.
 * Keeps every page live up to maxLivePages, re-anchors tail listeners when boundary
 * inserts/deletes change a page's lastCursorId, tears down extra listeners when a
 * collection shrinks, deduplicates rows by id, and refuses to report truncated merges
 * as complete server syncs.
 */
export function createPagedSubscriptionController<T, TCursor>(params: {
  pageSize: number;
  maxLivePages: number;
  maxPages: number;
  getId: (item: T) => string;
  subscribePage: (
    pageIndex: number,
    anchorCursor: TCursor | null,
    pageSize: number,
    onSnapshot: (event: PageSnapshotEvent<T, TCursor>) => void,
    onError: (err: unknown) => void
  ) => () => void;
  fetchOverflowPages?: (
    anchorCursor: TCursor,
    pageSize: number,
    remainingPages: number
  ) => Promise<CollectAllPagesResult<T>>;
  onData: (items: T[], meta: PagedSubscriptionMeta) => void;
  onTruncated?: (partialCount: number, meta: PagedSubscriptionMeta) => void;
  onError: (err: unknown) => void;
  nowIso?: () => string;
}): () => void {
  const pageSize = Math.max(1, Math.floor(params.pageSize));
  const maxLivePages = Math.max(1, Math.floor(params.maxLivePages));
  const maxPages = Math.max(maxLivePages, Math.floor(params.maxPages));
  const nowIso = params.nowIso ?? (() => new Date().toISOString());

  interface PageState {
    anchorId: string | null;
    items: T[];
    settled: boolean;
    hasMore: boolean;
    fromCache: boolean;
    hasPendingWrites: boolean;
    unsub: () => void;
  }

  let cancelled = false;
  let overflowSeq = 0;
  const pages: PageState[] = [];

  const teardownFrom = (startIndex: number) => {
    while (pages.length > startIndex) {
      const removed = pages.pop();
      if (removed) {
        try {
          removed.unsub();
        } catch {
          // ignore cleanup errors
        }
      }
    }
  };

  const mergePages = (overflowItems: readonly T[] = []): T[] => {
    const map = new Map<string, T>();
    for (const page of pages) {
      for (const item of page.items) {
        map.set(params.getId(item), item);
      }
    }
    for (const item of overflowItems) {
      const id = params.getId(item);
      if (!map.has(id)) {
        map.set(id, item);
      }
    }
    return Array.from(map.values());
  };

  const emitIfSettled = (extra?: {
    overflowItems?: T[];
    truncated?: boolean;
    fromCache?: boolean;
    hasPendingWrites?: boolean;
  }) => {
    if (cancelled) return;
    const allSettled = pages.length > 0 && pages.every((p) => p.settled);
    if (!allSettled) return;

    const lastPage = pages[pages.length - 1];
    if (lastPage.hasMore && !extra?.overflowItems && extra?.truncated === undefined) {
      // Wait for next page listener or overflow fetch to settle before publishing.
      return;
    }

    const truncated = Boolean(extra?.truncated);
    const fromCache = Boolean(
      extra?.fromCache || pages.some((p) => p.fromCache)
    );
    const hasPendingWrites = Boolean(
      extra?.hasPendingWrites || pages.some((p) => p.hasPendingWrites)
    );
    const complete = !truncated;
    const meta: PagedSubscriptionMeta = {
      complete,
      truncated,
      fromCache,
      hasPendingWrites,
      pagesActive: pages.length,
      syncedAt: !truncated && !fromCache ? nowIso() : null,
    };

    const merged = mergePages(extra?.overflowItems);
    if (truncated) {
      if (params.onTruncated) {
        params.onTruncated(merged.length, meta);
      }
      return;
    }
    params.onData(merged, meta);
  };

  const openPage = (pageIndex: number, anchorCursor: TCursor | null, anchorId: string | null) => {
    if (cancelled) return;
    const state: PageState = {
      anchorId,
      items: [],
      settled: false,
      hasMore: false,
      fromCache: false,
      hasPendingWrites: false,
      unsub: () => {},
    };
    pages[pageIndex] = state;

    const unsub = params.subscribePage(
      pageIndex,
      anchorCursor,
      pageSize,
      (event) => {
        if (cancelled || pages[pageIndex] !== state) return;
        state.items = event.items;
        state.settled = true;
        state.hasMore = Boolean(event.hasMore && event.lastCursor !== null && event.lastCursorId !== null);
        state.fromCache = Boolean(event.fromCache);
        state.hasPendingWrites = Boolean(event.hasPendingWrites);

        // If this page is no longer full, drop all subsequent page listeners and emit.
        if (!state.hasMore) {
          overflowSeq += 1;
          teardownFrom(pageIndex + 1);
          emitIfSettled();
          return;
        }

        const nextIndex = pageIndex + 1;
        const nextAnchorId = event.lastCursorId!;

        // If we are still within bounded live pages, keep the next page live too.
        if (nextIndex < maxLivePages) {
          overflowSeq += 1;
          const existingNext = pages[nextIndex];
          if (!existingNext || existingNext.anchorId !== nextAnchorId) {
            teardownFrom(nextIndex);
            openPage(nextIndex, event.lastCursor!, nextAnchorId);
            return;
          }
          emitIfSettled();
          return;
        }

        // We hit maxLivePages with more documents remaining.
        const remainingPages = maxPages - maxLivePages;
        if (remainingPages <= 0 || !params.fetchOverflowPages) {
          const meta: PagedSubscriptionMeta = {
            complete: false,
            truncated: true,
            fromCache: pages.some((p) => p.fromCache),
            hasPendingWrites: pages.some((p) => p.hasPendingWrites),
            pagesActive: pages.length,
            syncedAt: null,
          };
          const merged = mergePages();
          if (params.onTruncated) {
            params.onTruncated(merged.length, meta);
          }
          return;
        }

        const seq = ++overflowSeq;
        void params
          .fetchOverflowPages(event.lastCursor!, pageSize, remainingPages)
          .then((overflow) => {
            if (cancelled || seq !== overflowSeq || pages[pageIndex] !== state) return;
            emitIfSettled({
              overflowItems: overflow.items,
              truncated: overflow.truncated,
            });
          })
          .catch((err) => {
            if (cancelled || seq !== overflowSeq || pages[pageIndex] !== state) return;
            params.onError(err);
          });
      },
      (err) => {
        if (cancelled || pages[pageIndex] !== state) return;
        params.onError(err);
      }
    );

    if (cancelled) {
      unsub();
      return;
    }
    state.unsub = unsub;
  };

  openPage(0, null, null);

  return () => {
    cancelled = true;
    overflowSeq += 1;
    teardownFrom(0);
  };
}

