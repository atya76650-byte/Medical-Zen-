import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectAllPages,
  compareByFieldWithIdTieBreak,
  mergeUniqueRecords,
  type PaginatedPageResult,
} from './pagination.ts';

function makeCursorFetcher<T extends { id: string }>(dataset: T[]) {
  const sorted = [...dataset].sort((a, b) => a.id.localeCompare(b.id));
  return async (
    cursor: string | null,
    pageSize: number
  ): Promise<PaginatedPageResult<T, string>> => {
    const startIdx =
      cursor === null ? 0 : sorted.findIndex((item) => item.id === cursor) + 1;
    const slice = sorted.slice(startIdx, startIdx + pageSize);
    const hasMore = startIdx + pageSize < sorted.length;
    return {
      items: slice,
      nextCursor: slice.length > 0 ? slice[slice.length - 1].id : null,
      hasMore,
    };
  };
}

test('collectAllPages returns product 501 beyond legacy 500-item limit with zero truncation', async () => {
  const products = Array.from({ length: 550 }, (_, idx) => ({
    id: `prod_${String(idx + 1).padStart(4, '0')}`,
    name: `Medicine ${idx + 1}`,
  }));

  const result = await collectAllPages<(typeof products)[number], string>({
    fetchPage: makeCursorFetcher(products),
    pageSize: 200,
    getId: (p) => p.id,
  });

  assert.equal(result.complete, true);
  assert.equal(result.truncated, false);
  assert.equal(result.pagesFetched, 3);
  assert.equal(result.items.length, 550);
  assert.ok(result.items.some((p) => p.id === 'prod_0501'));
});

test('collectAllPages returns invoice 301 beyond legacy 300-invoice limit and aggregates exact revenue', async () => {
  const invoices = Array.from({ length: 350 }, (_, idx) => ({
    id: `inv_${String(idx + 1).padStart(4, '0')}`,
    createdAt: '2026-12-01T10:00:00.000Z', // identical timestamp tests tie-breaking
    totalPaise: 10000,
  }));

  const result = await collectAllPages<(typeof invoices)[number], string>({
    fetchPage: makeCursorFetcher(invoices),
    pageSize: 150,
    getId: (i) => i.id,
  });

  assert.equal(result.complete, true);
  assert.equal(result.items.length, 350);
  assert.ok(result.items.some((i) => i.id === 'inv_0301'));
  const totalRevenuePaise = result.items.reduce((sum, inv) => sum + inv.totalPaise, 0);
  assert.equal(totalRevenuePaise, 350 * 10000);

  const ordered = [...result.items].sort((a, b) =>
    compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt, (x) => x.id, 'desc')
  );
  assert.equal(ordered[0].id, 'inv_0350');
  assert.equal(ordered[ordered.length - 1].id, 'inv_0001');
});

test('collectAllPages returns customer 501 beyond legacy 500-customer limit and sums full Udhaar', async () => {
  const customers = Array.from({ length: 525 }, (_, idx) => ({
    id: `cust_${String(idx + 1).padStart(4, '0')}`,
    creditBalancePaise: idx === 500 ? 75000 : 1000,
  }));

  const result = await collectAllPages<(typeof customers)[number], string>({
    fetchPage: makeCursorFetcher(customers),
    pageSize: 250,
    getId: (c) => c.id,
  });

  assert.equal(result.complete, true);
  assert.equal(result.items.length, 525);
  const target = result.items.find((c) => c.id === 'cust_0501');
  assert.ok(target);
  assert.equal(target.creditBalancePaise, 75000);
  const totalUdhaarPaise = result.items.reduce((sum, c) => sum + c.creditBalancePaise, 0);
  assert.equal(totalUdhaarPaise, 524 * 1000 + 75000);
});

test('collectAllPages reports truncated honestly when maxPages safety cap is reached', async () => {
  const dataset = Array.from({ length: 100 }, (_, idx) => ({
    id: `doc_${String(idx + 1).padStart(3, '0')}`,
  }));

  const result = await collectAllPages<(typeof dataset)[number], string>({
    fetchPage: makeCursorFetcher(dataset),
    pageSize: 20,
    maxPages: 3,
    getId: (d) => d.id,
  });

  assert.equal(result.complete, false);
  assert.equal(result.truncated, true);
  assert.equal(result.items.length, 60);
  assert.equal(result.pagesFetched, 3);
});

test('mergeUniqueRecords deduplicates overlapping cursor pages cleanly with primary winning', () => {
  const merged = mergeUniqueRecords(
    [
      { id: 'a', v: 2 },
      { id: 'c', v: 3 },
    ],
    [
      { id: 'a', v: 1 },
      { id: 'b', v: 1 },
    ],
    (x) => x.id
  );
  assert.deepEqual(
    merged.sort((x, y) => x.id.localeCompare(y.id)),
    [
      { id: 'a', v: 2 },
      { id: 'b', v: 1 },
      { id: 'c', v: 3 },
    ]
  );
});
