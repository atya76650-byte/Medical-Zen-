import test from 'node:test';
import assert from 'node:assert/strict';
import { serializeTimestampValue, normalizeDocData } from './firestoreSerialization.ts';

test('serializeTimestampValue converts Firestore Timestamp-like objects recursively', () => {
  const iso = '2026-07-15T10:00:00.000Z';
  const tsWithToDate = { toDate: () => new Date(iso) };
  const rawSeconds = { seconds: 1784109600, nanoseconds: 500_000_000 };

  assert.equal(serializeTimestampValue(tsWithToDate), iso);
  assert.equal(serializeTimestampValue(rawSeconds), '2026-07-15T10:00:00.500Z');

  const nested = serializeTimestampValue({
    name: 'Invoice',
    createdAt: tsWithToDate,
    items: [{ updatedAt: rawSeconds }],
  }) as Record<string, any>;

  assert.equal(nested.createdAt, iso);
  assert.equal(nested.items[0].updatedAt, '2026-07-15T10:00:00.500Z');
});

test('normalizeDocData populates missing idField from docId and serializes timestamps', () => {
  const normalized = normalizeDocData<{ saleId: string; createdAt: string; totalPaise: number }>(
    'sale_abc',
    {
      totalPaise: 4500,
      createdAt: { seconds: 1784109600, nanoseconds: 0 },
    },
    'saleId'
  );

  assert.equal(normalized.saleId, 'sale_abc');
  assert.equal(normalized.totalPaise, 4500);
  assert.equal(normalized.createdAt, '2026-07-15T10:00:00.000Z');
});

test('normalizeDocData overrides mismatched stored idField when forceDocId is true', () => {
  const normalized = normalizeDocData<{ id: string; pharmacyId: string; status: string }>(
    'auto_doc_id_123',
    {
      id: 'ph1_uid1',
      pharmacyId: 'ph1',
      status: 'active',
    },
    'id',
    { forceDocId: true }
  );

  assert.equal(normalized.id, 'auto_doc_id_123');
  assert.equal(normalized.pharmacyId, 'ph1');
  assert.equal(normalized.status, 'active');
});
