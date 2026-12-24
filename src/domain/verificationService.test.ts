import test from 'node:test';
import assert from 'node:assert/strict';
import type { Batch, Product } from '../types/pharmacy.ts';
import { parseScanPayload } from './scanPayloadParser.ts';
import {
  VerificationServiceRegistry,
  buildSafePayloadPreview,
  compareScannedWithCatalogue,
  verifyMedicinePayload,
} from './verificationService.ts';

function makeSampleProduct(): Product {
  return {
    productId: 'prod_dolo_650',
    pharmacyId: 'pharm_demo',
    name: 'Dolo 650 Tablet',
    genericName: 'Paracetamol 650mg',
    strength: '650 mg',
    dosageForm: 'tablet',
    manufacturer: 'Micro Labs Ltd',
    packSize: '15 tablets per strip',
    unitsPerPack: 15,
    mrpPaise: 3400,
    gstPercent: 12,
    isScheduleH: false,
    lowStockThreshold: 30,
    status: 'active',
    source: 'catalogue',
    verified: true,
    verifiedByUid: 'uid_owner',
    verifiedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdByUid: 'uid_owner',
  };
}

function makeSampleBatches(): Batch[] {
  return [
    {
      batchId: 'batch_dl26',
      batchKey: 'DL26B01',
      pharmacyId: 'pharm_demo',
      branchId: 'br_main',
      productId: 'prod_dolo_650',
      batchNumber: 'DL26B01',
      mfgDate: '2025-01-15',
      expiryDate: '2028-06-30T18:29:59.999Z',
      quantityOnHand: 45,
      purchasePricePaise: 2400,
      sellingPricePaise: 3400,
      supplierName: 'Demo Pharma Distributors',
      purchaseId: 'pur_demo_1',
      status: 'active',
      createdAt: '2025-02-01T00:00:00.000Z',
      updatedAt: '2025-02-01T00:00:00.000Z',
    },
  ];
}

test('Unconfigured official regulatory verification honestly reports unavailable without faking compliance', async () => {
  const parsed = parseScanPayload('(01)08901030386763(11)250115(10)DL26B01(17)280630', {
    symbology: 'DATA_MATRIX',
  });

  const unmatchedEvidence = await verifyMedicinePayload({ parsed });
  assert.equal(unmatchedEvidence.status, 'verification_unavailable');
  assert.equal(unmatchedEvidence.isOfficiallyVerified, false);
  assert.equal(unmatchedEvidence.isCatalogueMatched, false);
  assert.equal(unmatchedEvidence.providerId, 'none_configured');

  const matchedEvidence = await verifyMedicinePayload({
    parsed,
    matchedProduct: makeSampleProduct(),
    existingBatches: makeSampleBatches(),
  });
  assert.equal(matchedEvidence.status, 'catalogue_matched');
  assert.equal(matchedEvidence.isOfficiallyVerified, false);
  assert.equal(matchedEvidence.isCatalogueMatched, true);
  assert.ok(matchedEvidence.summary.includes('No official manufacturer/regulator API'));
});

test('Pluggable VerificationServiceRegistry supports official adapter & falls back cleanly on network error', async () => {
  const registry = new VerificationServiceRegistry();
  const parsed = parseScanPayload('8901030386763', { symbology: 'EAN_13' });

  registry.registerProvider({
    id: 'offline_regulator',
    displayName: 'Mock Offline Official Registry',
    isOfficialRegistry: true,
    async verify() {
      throw new Error('ECONNREFUSED');
    },
  });

  const fallbackRes = await registry.verifyPayload({ parsed });
  assert.equal(fallbackRes.status, 'verification_unavailable');
  assert.equal(fallbackRes.isOfficiallyVerified, false);

  registry.registerProvider({
    id: 'gs1_verified_adapter',
    displayName: 'GS1 Verified by GS1 Registry',
    isOfficialRegistry: true,
    async verify() {
      return {
        status: 'verified_by_source',
        statusLabel: 'Verified by GS1 Registry',
        providerId: 'gs1_verified_adapter',
        providerName: 'GS1 Verified by GS1 Registry',
        isOfficiallyVerified: true,
        isCatalogueMatched: true,
        summary: 'GTIN verified by external registry.',
        discrepancies: [],
        checkedAt: '2026-12-18T00:00:00.000Z',
      };
    },
  });

  const verifiedRes = await registry.verifyPayload({ parsed });
  assert.equal(verifiedRes.status, 'verified_by_source');
  assert.equal(verifiedRes.isOfficiallyVerified, true);
});

test('compareScannedWithCatalogue flags check-digit error, batch expiry conflict, expired pack, discontinued item & MRP delta', () => {
  const badCheck = parseScanPayload('(01)08901030386760(10)DL26B01(17)280630');
  const badComp = compareScannedWithCatalogue({
    parsed: badCheck,
    matchedProduct: makeSampleProduct(),
    existingBatches: makeSampleBatches(),
    referenceDate: new Date('2026-12-01T00:00:00Z'),
  });
  assert.equal(badComp.hasBlockingMismatch, true);
  assert.ok(badComp.discrepancies.some((d) => d.field === 'GTIN Check Digit' && d.severity === 'error'));

  const conflictExpiry = parseScanPayload('(01)08901030386763(10)DL26B01(17)291231');
  const conflictComp = compareScannedWithCatalogue({
    parsed: conflictExpiry,
    matchedProduct: makeSampleProduct(),
    existingBatches: makeSampleBatches(),
    matchedCatalogueMrpRupees: 38,
    isDiscontinuedReference: true,
    referenceDate: new Date('2026-12-01T00:00:00Z'),
  });
  assert.equal(conflictComp.hasBlockingMismatch, true);
  assert.equal(conflictComp.matchedBatch?.batchId, 'batch_dl26');
  assert.ok(conflictComp.discrepancies.some((d) => d.field === 'Batch Expiry' && d.severity === 'error'));
  assert.ok(conflictComp.discrepancies.some((d) => d.field === 'Catalogue Status' && d.severity === 'warning'));
  assert.ok(conflictComp.discrepancies.some((d) => d.field === 'MRP' && d.severity === 'info'));

  const expiredPack = parseScanPayload('(01)08901030386763(10)NEWLOT(17)250131');
  const expiredComp = compareScannedWithCatalogue({
    parsed: expiredPack,
    matchedProduct: makeSampleProduct(),
    existingBatches: makeSampleBatches(),
    referenceDate: new Date('2026-12-01T00:00:00Z'),
  });
  assert.equal(expiredComp.hasBlockingMismatch, true);
  assert.ok(expiredComp.discrepancies.some((d) => d.field === 'Expiry Date' && d.severity === 'error'));
  assert.ok(expiredComp.discrepancies.some((d) => d.field === 'Batch Number' && d.severity === 'info'));
});

test('buildSafePayloadPreview hashes payload and redacts embedded URL credentials', () => {
  const res = buildSafePayloadPreview('https://pharmacist:supersecret@example.org/pack/123?token=abc');
  assert.equal(res.payloadHashSha256.length, 64);
  assert.ok(!res.sanitizedPreview.includes('supersecret'));
  assert.ok(res.sanitizedPreview.includes('[redacted]@example.org'));
});
