import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectDuplicateBarcode,
  MedicineCandidateInput,
  rankMedicineCandidates,
  scoreMedicineCandidate,
  validateOcrExtraction,
} from './medicineMatcher.ts';

const SAMPLE_CATALOG: MedicineCandidateInput[] = [
  {
    id: '1',
    brandName: 'Dolopar 650 Tablet',
    genericSalt: 'Paracetamol (650mg)',
    strength: '650mg',
    dosageForm: 'tablet',
    manufacturer: 'Micron Pharmaceuticals',
    packSize: '10 tablets',
    mrp: 20,
    isDiscontinued: false,
  },
  {
    id: '2',
    brandName: 'Dolo 650 Tablet',
    genericSalt: 'Paracetamol (650mg)',
    strength: '650mg',
    dosageForm: 'tablet',
    manufacturer: 'Micro Labs Ltd',
    packSize: '15 tablets',
    mrp: 34,
    isDiscontinued: false,
  },
  {
    id: '3',
    brandName: 'Dolo 500 Tablet',
    genericSalt: 'Paracetamol (500mg)',
    strength: '500mg',
    dosageForm: 'tablet',
    manufacturer: 'Micro Labs Ltd',
    packSize: '15 tablets',
    mrp: 15,
    isDiscontinued: false,
  },
  {
    id: '4',
    brandName: 'Dolo 250 Oral Suspension',
    genericSalt: 'Paracetamol (250mg/5ml)',
    strength: '250mg/5ml',
    dosageForm: 'syrup',
    manufacturer: 'Micro Labs Ltd',
    packSize: '60 ml',
    mrp: 45,
    isDiscontinued: false,
  },
  {
    id: '5',
    brandName: 'Pan-D Capsule PR',
    genericSalt: 'Pantoprazole (40mg) + Domperidone (30mg)',
    strength: '40mg / 30mg',
    dosageForm: 'capsule',
    manufacturer: 'Alkem Laboratories Ltd',
    packSize: '15 capsules',
    mrp: 210,
    isDiscontinued: false,
  },
  {
    id: '6',
    brandName: 'Pantocid DSR Capsule',
    genericSalt: 'Pantoprazole (40mg) + Domperidone (30mg)',
    strength: '40mg / 30mg',
    dosageForm: 'capsule',
    manufacturer: 'Sun Pharmaceutical',
    packSize: '15 capsules',
    mrp: 225,
    isDiscontinued: false,
  },
  {
    id: '7',
    brandName: 'Azithral 500 Tablet',
    genericSalt: 'Azithromycin (500mg)',
    strength: '500mg',
    dosageForm: 'tablet',
    manufacturer: 'Alembic Pharmaceuticals',
    packSize: '5 tablets',
    mrp: 132,
    isDiscontinued: true,
  },
  {
    id: '8',
    brandName: 'Azithral 500 Tablet',
    genericSalt: 'Azithromycin (500mg)',
    strength: '500mg',
    dosageForm: 'tablet',
    manufacturer: 'Alembic Pharmaceuticals Ltd',
    packSize: '5 tablets',
    mrp: 132,
    isDiscontinued: false,
  },
  {
    id: '9',
    brandName: 'Amoxycillin 500 Capsule',
    genericSalt: 'Amoxycillin (500mg)',
    strength: '500mg',
    dosageForm: 'capsule',
    manufacturer: 'Generic Labs',
    packSize: '10 capsules',
    mrp: 65,
    isDiscontinued: false,
  },
  {
    id: '10',
    brandName: 'Amoxycillin 500 Syrup',
    genericSalt: 'Amoxycillin (500mg)',
    strength: '500mg',
    dosageForm: 'syrup',
    manufacturer: 'Generic Labs',
    packSize: '60 ml',
    mrp: 85,
    isDiscontinued: false,
  },
];

test('Dolo 650 matches Dolo 650 Tablet #1 and NEVER resolves Dolopar 650 Tablet', () => {
  const ranked = rankMedicineCandidates('Dolo 650', SAMPLE_CATALOG, { limit: 5, minScore: 0.5 });
  assert.ok(ranked.bestMatch, 'Expected a best match for Dolo 650');
  assert.equal(ranked.bestMatch!.record.brandName, 'Dolo 650 Tablet');
  assert.ok(ranked.bestMatch!.score >= 0.9);
  assert.equal(
    ranked.candidates.some((c) => c.record.brandName === 'Dolopar 650 Tablet'),
    false,
    'Dolopar 650 Tablet must be penalized below 0.50 for Dolo 650'
  );

  // Even when only Dolopar exists, score must reject it as a brand root mismatch
  const doloparScored = scoreMedicineCandidate('Dolo 650', SAMPLE_CATALOG[0]);
  assert.ok(doloparScored.score <= 0.45);
  assert.ok(doloparScored.warnings.some((w) => w.includes('Brand root mismatch')));
});

test('Dolo 650 Tablet extracts 650 numeric strength and prioritizes exact formulation over 500/1000mg', () => {
  const ranked = rankMedicineCandidates('Dolo 650 Tablet', SAMPLE_CATALOG, { limit: 5, minScore: 0.5 });
  assert.ok(ranked.bestMatch, 'Expected best match for Dolo 650 Tablet');
  assert.equal(ranked.bestMatch!.record.brandName, 'Dolo 650 Tablet');
  assert.ok(ranked.bestMatch!.score >= 0.9);
  assert.equal(ranked.warnings.some((w) => w.toLowerCase().includes('strength unspecified')), false);
});

test('Ambiguous query "Dolo" surfaces multiple formulations and requiresConfirmation=true', () => {
  const ranked = rankMedicineCandidates('Dolo', SAMPLE_CATALOG, { limit: 10, minScore: 0.45 });
  assert.ok(ranked.candidates.length >= 2);
  assert.equal(ranked.requiresConfirmation, true);
  assert.ok(ranked.warnings.some((w) => w.toLowerCase().includes('multiple')));
});

test('Pan-D distinguishes from Pantocid DSR and ranks exact brand root #1', () => {
  const ranked = rankMedicineCandidates('Pan-D', SAMPLE_CATALOG, { limit: 5, minScore: 0.5 });
  assert.ok(ranked.bestMatch);
  assert.equal(ranked.bestMatch!.record.brandName, 'Pan-D Capsule PR');
});

test('Strength and dosage-form awareness: penalizes wrong strength and wrong dosage form', () => {
  const strengthRanked = rankMedicineCandidates('Dolo 500', SAMPLE_CATALOG, { limit: 5, minScore: 0.4 });
  assert.equal(strengthRanked.bestMatch?.record.brandName, 'Dolo 500 Tablet');

  const formRanked = rankMedicineCandidates('Amoxycillin 500 Syrup', SAMPLE_CATALOG, {
    limit: 5,
    minScore: 0.4,
  });
  assert.equal(formRanked.bestMatch?.record.brandName, 'Amoxycillin 500 Syrup');
  const capEntry = formRanked.candidates.find(
    (c) => c.record.brandName === 'Amoxycillin 500 Capsule'
  );
  if (capEntry) {
    assert.ok(capEntry.warnings.some((w) => w.includes('Dosage form mismatch')));
    assert.ok(formRanked.bestMatch!.score > capEntry.score);
  }
});

test('Discontinued formulation ranks strictly below identical active formulation', () => {
  const ranked = rankMedicineCandidates('Azithral 500', SAMPLE_CATALOG, { limit: 5, minScore: 0.5 });
  assert.ok(ranked.bestMatch);
  assert.equal(ranked.bestMatch!.record.id, '8');
  assert.equal(Boolean(ranked.bestMatch!.record.isDiscontinued), false);
});

test('Minor brand typo "Doloo 650" still finds Dolo 650 Tablet', () => {
  const ranked = rankMedicineCandidates('Doloo 650', SAMPLE_CATALOG, { limit: 5, minScore: 0.5 });
  assert.ok(ranked.bestMatch);
  assert.equal(ranked.bestMatch!.record.brandName, 'Dolo 650 Tablet');
});

test('Unknown medicine returns confidence=none and bestMatch=null', () => {
  const ranked = rankMedicineCandidates('ZyxwvuNotARealDrug 999', SAMPLE_CATALOG, {
    limit: 5,
    minScore: 0.5,
  });
  assert.equal(ranked.bestMatch, null);
  assert.equal(ranked.confidence, 'none');
  assert.equal(ranked.candidates.length, 0);
});

test('detectDuplicateBarcode detects conflicts on other products but allows current product', () => {
  const existing = [
    { productId: 'prod_1', productName: 'Dolo 650 Tablet', barcode: '8901030386763' },
    { productId: 'prod_2', productName: 'Pan-D Capsule', barcode: '8901425001025' },
  ];

  const conflict = detectDuplicateBarcode('8901030386763', existing, 'prod_2');
  assert.equal(conflict.hasConflict, true);
  assert.deepEqual(conflict.conflictingProductIds, ['prod_1']);
  assert.ok(conflict.warning?.includes('Dolo 650 Tablet'));

  const sameProd = detectDuplicateBarcode('8901030386763', existing, 'prod_1');
  assert.equal(sameProd.hasConflict, false);
});

test('validateOcrExtraction flags contradictory dates, missing strength, bad MRP, and never auto-verifies', () => {
  const validated = validateOcrExtraction({
    brandName: 'Dolo 650',
    genericSalt: 'Paracetamol',
    strength: '',
    dosageForm: 'spacecraft',
    batchNumber: 'DL26B01',
    mfgDate: '2028-06-30',
    expiryDate: '2026-01-31',
    mrpText: 'MRP -5.00',
    confidence: 0.95,
  });

  assert.equal(validated.verified, false);
  assert.equal(validated.dosageForm, 'other');
  assert.equal(validated.mrp, null);
  assert.equal(validated.requiresConfirmation, true);
  assert.ok(validated.warnings.some((w) => w.includes('after expiry date')));
  assert.ok(validated.warnings.some((w) => w.toLowerCase().includes('strength')));
});
