import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MedicineReferenceIndex,
  getDefaultDatasetPath,
  inferIndexedDosageForm,
  parseCompositionAndStrength,
} from './medicineIndex.ts';

test('parseCompositionAndStrength combines active salts and strengths', () => {
  const res = parseCompositionAndStrength('Amoxycillin (500mg)', 'Clavulanic Acid (125mg)');
  assert.equal(res.genericSalt, 'Amoxycillin (500mg) + Clavulanic Acid (125mg)');
  assert.equal(res.strength, '500mg / 125mg');
});

test('inferIndexedDosageForm detects Indian medicine dosage forms', () => {
  assert.equal(inferIndexedDosageForm('Augmentin 625 Duo Tablet', 'strip of 10 tablets'), 'tablet');
  assert.equal(inferIndexedDosageForm('Ascoril LS Syrup', 'bottle of 100 ml Syrup'), 'syrup');
  assert.equal(inferIndexedDosageForm('Pan-D Capsule PR', 'strip of 15 capsules'), 'capsule');
  assert.equal(inferIndexedDosageForm('Volini Gel', 'tube of 75 gm Gel'), 'cream');
});

test('2.5L+ gzipped Indian medicine dataset loads and resolves search & brand matches', async () => {
  const index = new MedicineReferenceIndex();
  await index.loadFromGzipCsv(getDefaultDatasetPath());
  const stats = index.getStats();

  assert.equal(stats.ready, true);
  assert.equal(stats.totalCount, 253973, `Expected 253,973 medicines, got ${stats.totalCount}`);

  const searchHits = index.search('Dolo 650', 10);
  assert.ok(searchHits.length > 0);
  assert.equal(searchHits[0].brandName, 'Dolo 650 Tablet');

  const rankedDolo650 = index.searchRanked('Dolo 650', { limit: 10 });
  assert.ok(rankedDolo650.bestMatch);
  assert.equal(rankedDolo650.bestMatch!.record.brandName, 'Dolo 650 Tablet');
  assert.notEqual(rankedDolo650.bestMatch!.record.brandName, 'Dolopar 650 Tablet');

  const ambiguousDolo = index.searchRanked('Dolo', { limit: 10 });
  assert.ok(ambiguousDolo.candidates.length >= 2);
  assert.equal(ambiguousDolo.requiresConfirmation, true);

  // Composition / active ingredient search
  const compositionHits = index.search('Clavulanic Acid', 10);
  assert.ok(compositionHits.length > 0, 'Expected matches for active ingredient Clavulanic Acid');
  assert.ok(
    compositionHits.some((h) => h.genericSalt.toLowerCase().includes('clavulanic')),
    'Composition search should return medicines containing Clavulanic Acid'
  );

  // Manufacturer search
  const manufacturerHits = index.search('Micro Labs', 10);
  assert.ok(manufacturerHits.length > 0, 'Expected matches for manufacturer Micro Labs');
  assert.ok(
    manufacturerHits.some((h) => h.manufacturer.toLowerCase().includes('micro labs')),
    'Manufacturer search should return medicines manufactured by Micro Labs'
  );

  // Dosage form search
  const syrupHits = index.search('syrup', 10);
  assert.ok(syrupHits.length > 0, 'Expected matches for dosage form syrup');
  assert.ok(
    syrupHits.some((h) => h.dosageForm === 'syrup'),
    'Dosage form search should return syrup entries'
  );

  const matchDolo650 = index.matchBrand({ brandName: 'Dolo 650' });
  assert.ok(matchDolo650);
  assert.equal(matchDolo650.record.brandName, 'Dolo 650 Tablet');
  assert.ok(matchDolo650.score >= 0.9);

  const matchAug = index.matchBrand('Augmentin 625 Duo Tablet');
  assert.ok(matchAug);
  assert.ok(matchAug.score >= 0.9);
  assert.ok(matchAug.record.genericSalt.toLowerCase().includes('amoxycillin'));

  const fuzzyPan = index.matchBrand('Pan D Capsule');
  assert.ok(fuzzyPan);
  assert.ok(fuzzyPan.record.brandName.toLowerCase().includes('pan'));

  const unknownRanked = index.searchRanked('ZyxwvuNoSuchDrug999', { limit: 10 });
  assert.equal(unknownRanked.bestMatch, null);
  assert.equal(unknownRanked.confidence, 'none');
  assert.equal(unknownRanked.candidates.length, 0);
});
