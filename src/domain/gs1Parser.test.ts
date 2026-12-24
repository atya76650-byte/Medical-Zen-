import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGs1Barcode,
  getExpiryAlertStatus,
  fuzzyMatchCatalogByBrand,
  parseMedicineCsv,
  mapCsvRowsToCatalogItems,
} from './gs1Parser.ts';
import { validateGtinCheckDigit } from './rules.ts';
import { INDIAN_MEDICINES_SEED } from '../data/indianMedicinesSeed.ts';

test('All 20 seeded Indian medicines have valid EAN-13 check digits', () => {
  assert.equal(INDIAN_MEDICINES_SEED.length, 20);
  for (const med of INDIAN_MEDICINES_SEED) {
    assert.equal(
      validateGtinCheckDigit(med.barcode),
      true,
      `Invalid EAN-13 check digit for ${med.brandName}: ${med.barcode}`
    );
  }
});

test('parseGs1Barcode parses parenthesized GS1 DataMatrix with (01), (11) mfgDate, (10), (17)', () => {
  const parsed = parseGs1Barcode('(01)08901030386763(11)250115(10)DL26B01(17)280630');
  assert.equal(parsed.isGs1, true);
  assert.equal(parsed.gtin, '08901030386763');
  assert.equal(parsed.gtin13, '8901030386763');
  assert.equal(parsed.batchNumber, 'DL26B01');
  assert.equal(parsed.mfgDate, '2025-01-15');
  assert.equal(parsed.expiryDate, '2028-06-30');
});

test('parseGs1Barcode parses raw FNC1-delimited GS1 DataMatrix with ]d2 prefix, AI (11) & DD=00 month start/end', () => {
  const parsed = parseGs1Barcode(']d20108901117002011112403001727110010AG625X1');
  assert.equal(parsed.isGs1, true);
  assert.equal(parsed.gtin, '08901117002011');
  assert.equal(parsed.gtin13, '8901117002011');
  assert.equal(parsed.mfgDate, '2024-03-01');
  assert.equal(parsed.expiryDate, '2027-11-30');
  assert.equal(parsed.batchNumber, 'AG625X1');
});

test('parseGs1Barcode parses 1D EAN-13 barcode', () => {
  const parsed = parseGs1Barcode('8901030386763');
  assert.equal(parsed.isGs1, false);
  assert.equal(parsed.gtin, '8901030386763');
  assert.equal(parsed.batchNumber, null);
  assert.equal(parsed.expiryDate, null);
});

test('getExpiryAlertStatus flags expired and <= 30 day expiry dates in red alert state', () => {
  const ref = new Date('2026-12-01T10:00:00Z');

  const expired = getExpiryAlertStatus('2026-11-15', ref);
  assert.equal(expired.status, 'expired');
  assert.equal(expired.isAlert, true);

  const soon = getExpiryAlertStatus('2026-12-20', ref);
  assert.equal(soon.status, 'expiring_soon');
  assert.equal(soon.isAlert, true);
  assert.equal(soon.daysRemaining, 19);

  const valid = getExpiryAlertStatus('2027-06-30', ref);
  assert.equal(valid.status, 'valid');
  assert.equal(valid.isAlert, false);
});

test('fuzzyMatchCatalogByBrand matches noisy OCR names and refuses Dolopar for Dolo 650', () => {
  const catalog = INDIAN_MEDICINES_SEED.map((m, idx) => ({ ...m, id: `cat_${idx}` }));
  const m1 = fuzzyMatchCatalogByBrand('DOLO-650 TABLETS', catalog);
  assert.ok(m1);
  assert.equal(m1.item.brandName, 'Dolo 650');

  const m2 = fuzzyMatchCatalogByBrand('Augmentin 625 Duo Tab', catalog);
  assert.ok(m2);
  assert.equal(m2.item.brandName, 'Augmentin 625 Duo');

  // Verify Dolopar alone cannot hijack Dolo 650
  const onlyDolopar = [
    {
      ...INDIAN_MEDICINES_SEED[0],
      id: 'dolopar_1',
      brandName: 'Dolopar 650 Tablet',
    },
  ];
  const m3 = fuzzyMatchCatalogByBrand('Dolo 650', onlyDolopar);
  assert.equal(m3, null);
});

test('parseMedicineCsv and mapCsvRowsToCatalogItems handle quoted fields and column mapping', () => {
  const csv = [
    'Brand Name,Salt Composition,Manufacturer,Pack Size,MRP',
    '"Dolo 650","Paracetamol 650mg","Micro Labs, Ltd","15 tablets",34.50',
    '"Pan-D","Pantoprazole + Domperidone","Alkem Labs","15 capsules",210',
  ].join('\n');

  const parsed = parseMedicineCsv(csv);
  assert.equal(parsed.headers.length, 5);
  assert.equal(parsed.rows.length, 2);

  const mapped = mapCsvRowsToCatalogItems(parsed.rows, {
    brandName: 'Brand Name',
    genericSalt: 'Salt Composition',
    manufacturer: 'Manufacturer',
    packSize: 'Pack Size',
    mrp: 'MRP',
  });

  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].manufacturer, 'Micro Labs, Ltd');
  assert.equal(mapped[0].mrp, 34.5);
  assert.equal(mapped[1].dosageForm, 'capsule');
});
