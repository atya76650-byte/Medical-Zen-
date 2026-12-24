import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeterministicCatalogueId,
  deduplicateCatalogueRecords,
  normalizeValidBarcodes,
  rupeesToPaiseSafe,
  transformLegacyToAuthoritativeCatalogue,
  transformSeedToAuthoritativeCatalogue,
} from './migrate-catalogue.ts';
import { INDIAN_MEDICINES_SEED } from '../src/data/indianMedicinesSeed.ts';

test('rupeesToPaiseSafe converts currency safely without floating-point drift', () => {
  assert.equal(rupeesToPaiseSafe(34.5), 3450);
  assert.equal(rupeesToPaiseSafe('₹1,210.00'), 121000);
  assert.equal(rupeesToPaiseSafe(0), 0);
  assert.equal(rupeesToPaiseSafe(-12), 0);
  assert.equal(rupeesToPaiseSafe('invalid'), 0);
});

test('normalizeValidBarcodes keeps only valid 8-14 digit barcodes without duplicates', () => {
  assert.deepEqual(
    normalizeValidBarcodes(['8901030386763', ' 8901030386763 ', '8901-0303-86764', 'ABC', '123']),
    ['8901030386763', '8901030386764']
  );
});

test('buildDeterministicCatalogueId is idempotent regardless of whitespace/casing', () => {
  const id1 = buildDeterministicCatalogueId({
    source: 'seed',
    name: 'Dolo 650',
    strength: '650 mg',
    manufacturer: 'Micro Labs Ltd',
    packSize: '15 tablets per strip',
  });
  const id2 = buildDeterministicCatalogueId({
    source: 'seed',
    name: ' dolo 650 ',
    strength: '650 MG',
    manufacturer: 'micro labs ltd',
    packSize: '15 tablets per strip',
  });
  assert.equal(id1, id2);
  assert.ok(id1.startsWith('cat_seed_'));
});

test('transformLegacyToAuthoritativeCatalogue and deduplicateCatalogueRecords merge duplicates and preserve verified entries', () => {
  const legacyA = transformLegacyToAuthoritativeCatalogue(
    {
      barcode: '8901030386763',
      linkedBarcodes: [],
      brandName: 'Dolo 650',
      genericSalt: 'Paracetamol',
      strength: '650 mg',
      dosageForm: 'tablet',
      manufacturer: 'Micro Labs Ltd',
      packSize: '15 tablets per strip',
      mrp: 34,
      category: 'Analgesic',
      source: 'csv_import',
    },
    'legacy_doc_a'
  );

  const legacyB = transformLegacyToAuthoritativeCatalogue(
    {
      barcode: '08901030386763',
      linkedBarcodes: [],
      brandName: 'Dolo 650',
      genericSalt: 'Paracetamol',
      strength: '650 mg',
      dosageForm: 'tablet',
      manufacturer: 'Micro Labs Ltd',
      packSize: '15 tablets per strip',
      mrp: 34,
      category: 'Analgesic',
      source: 'seed',
    },
    'legacy_doc_b'
  );

  assert.equal(legacyA.mrpPaise, 3400);
  assert.equal(legacyA.unitsPerPack, 15);
  assert.equal(legacyB.verified, true);

  const deduped = deduplicateCatalogueRecords([legacyA, legacyB]);
  assert.equal(deduped.deduplicated.length, 1);
  assert.equal(deduped.mergedCount, 1);
  assert.equal(deduped.deduplicated[0].verified, true);
  assert.deepEqual(deduped.deduplicated[0].barcodes, ['8901030386763', '08901030386763']);
  assert.equal(
    deduped.legacyIdToCatalogueId.get('legacy_doc_a'),
    deduped.deduplicated[0].catalogueId
  );
  assert.equal(
    deduped.legacyIdToCatalogueId.get('legacy_doc_b'),
    deduped.deduplicated[0].catalogueId
  );
});

test('All 20 starter Indian medicines transform cleanly into AuthoritativeCatalogueEntry records', () => {
  const transformed = INDIAN_MEDICINES_SEED.map((s) => transformSeedToAuthoritativeCatalogue(s));
  assert.equal(transformed.length, 20);
  for (const row of transformed) {
    assert.equal(row.verified, true);
    assert.ok(row.mrpPaise > 0);
    assert.ok(row.barcodes.length >= 1);
    assert.ok(row.searchPrefixes.length >= 3);
  }
});
