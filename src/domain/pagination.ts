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
