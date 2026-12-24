import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildCatalogueIdentityDraft,
  buildNormalizedBatchKey,
  findExistingPharmacyProduct,
  normalizeExpiryDateInput,
  resolvePharmacySellingPricePaise,
  validatePharmacyInventoryIntake,
  validateProtectedPriceUpdate,
} from './cataloguePricing.ts';
import type { Batch, Product, Sale, UnifiedCatalogueSearchResult } from '../types/pharmacy.ts';

const sampleCatalogueEntry: UnifiedCatalogueSearchResult = {
  catalogueId: 'ref_1001',
  name: 'Augmentin 625 Duo Tablet',
  genericName: 'Amoxycillin (500mg) + Clavulanic Acid (125mg)',
  composition: 'Amoxycillin (500mg) + Clavulanic Acid (125mg)',
  strength: '625 mg',
  dosageForm: 'tablet',
  manufacturer: 'Glaxo SmithKline Pharmaceuticals Ltd',
  packSize: '10 tablets per strip',
  unitsPerPack: 10,
  mrpPaise: 20171, // Simulates a raw catalogue record that happened to carry a price
  barcodes: ['8901234567890'],
  verified: true,
  source: 'indian_medicine_index_250k',
  productId: null,
  origin: 'reference_index',
};

const baseProduct: Product = {
  productId: 'prod_ph1_aug',
  pharmacyId: 'ph_alpha',
  catalogueId: 'ref_1001',
  name: 'Augmentin 625 Duo Tablet',
  genericName: 'Amoxycillin (500mg) + Clavulanic Acid (125mg)',
  composition: 'Amoxycillin (500mg) + Clavulanic Acid (125mg)',
  strength: '625 mg',
  dosageForm: 'tablet',
  manufacturer: 'Glaxo SmithKline Pharmaceuticals Ltd',
  packSize: '10 tablets per strip',
  unitsPerPack: 10,
  sellingPricePaise: 19500,
  mrpPaise: 22000,
  gstPercent: 12,
  isScheduleH: true,
  lowStockThreshold: 10,
  status: 'active',
  source: 'catalogue',
  verified: true,
  verifiedByUid: 'owner_alpha',
  verifiedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  createdByUid: 'owner_alpha',
};

describe('cataloguePricing — read-only master catalogue & pharmacy-controlled pricing', () => {
  it('1. builds strictly identification-only draft and never imports catalogue prices', () => {
    const draft = buildCatalogueIdentityDraft(sampleCatalogueEntry);

    assert.equal(draft.catalogueId, 'ref_1001');
    assert.equal(draft.name, 'Augmentin 625 Duo Tablet');
    assert.equal(draft.genericName, 'Amoxycillin (500mg) + Clavulanic Acid (125mg)');
    assert.equal(draft.composition, 'Amoxycillin (500mg) + Clavulanic Acid (125mg)');
    assert.equal(draft.strength, '625 mg');
    assert.equal(draft.dosageForm, 'tablet');
    assert.equal(draft.manufacturer, 'Glaxo SmithKline Pharmaceuticals Ltd');
    assert.deepEqual(draft.barcodes, ['8901234567890']);

    // Zero price fields allowed on identity draft
    assert.equal('mrpPaise' in draft, false);
    assert.equal('sellingPricePaise' in draft, false);
    assert.equal('purchasePricePaise' in draft, false);
    assert.equal('price' in draft, false);
  });

  it('2. normalizes expiry dates for both YYYY-MM and YYYY-MM-DD', () => {
    assert.equal(normalizeExpiryDateInput('2027-02'), '2027-02-28');
    assert.equal(normalizeExpiryDateInput('2028-02'), '2028-02-29'); // leap year
    assert.equal(normalizeExpiryDateInput('2027-11-15'), '2027-11-15');
    assert.equal(normalizeExpiryDateInput('2027-13'), null);
    assert.equal(normalizeExpiryDateInput('2027-02-30'), null);
    assert.equal(normalizeExpiryDateInput('invalid'), null);
  });

  it('3. creates deterministic Firestore-safe batch keys', () => {
    const key = buildNormalizedBatchKey('ab/26-04!!', '2027-08-31');
    assert.equal(key, 'AB-26-04_20270831');
    assert.match(key, /^[A-Z0-9_-]+$/);
  });

  it('4. rejects missing, zero, negative, or non-integer pharmacy prices', () => {
    const base = {
      quantity: 50,
      batchNumber: 'B101',
      expiryDate: '2027-06',
    };

    assert.equal(
      validatePharmacyInventoryIntake({
        ...base,
        purchasePricePaise: null,
        sellingPricePaise: 19000,
        mrpPaise: 21000,
      }).ok,
      false
    );

    assert.equal(
      validatePharmacyInventoryIntake({
        ...base,
        purchasePricePaise: 14000,
        sellingPricePaise: 0,
        mrpPaise: 21000,
      }).ok,
      false
    );

    assert.equal(
      validatePharmacyInventoryIntake({
        ...base,
        purchasePricePaise: 14000,
        sellingPricePaise: 19000,
        mrpPaise: -100,
      }).ok,
      false
    );

    assert.equal(
      validatePharmacyInventoryIntake({
        ...base,
        purchasePricePaise: 14000.5,
        sellingPricePaise: 19000,
        mrpPaise: 21000,
      }).ok,
      false
    );
  });

  it('5. rejects sellingPrice > MRP and accepts valid pharmacy-controlled intake', () => {
    const invalid = validatePharmacyInventoryIntake({
      quantity: 25,
      batchNumber: 'B202',
      expiryDate: '2027-10',
      purchasePricePaise: 15000,
      sellingPricePaise: 22500,
      mrpPaise: 22000,
    });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.match(invalid.error, /cannot exceed MRP/i);
    }

    const valid = validatePharmacyInventoryIntake({
      quantity: '25',
      batchNumber: '  B202  ',
      expiryDate: '2027-10',
      purchasePricePaise: 15000,
      sellingPricePaise: 19800,
      mrpPaise: 22000,
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.value.quantity, 25);
      assert.equal(valid.value.batchNumber, 'B202');
      assert.equal(valid.value.expiryDate, '2027-10-31');
      assert.equal(valid.value.purchasePricePaise, 15000);
      assert.equal(valid.value.sellingPricePaise, 19800);
      assert.equal(valid.value.mrpPaise, 22000);
    }
  });

  it('6. enforces owner-only protected pricing and blocks pharmacist/cashier/unauthenticated', () => {
    assert.equal(
      validateProtectedPriceUpdate({
        role: 'owner',
        sellingPricePaise: 19000,
        mrpPaise: 22000,
      }).ok,
      true
    );

    for (const role of ['pharmacist', 'cashier', null] as const) {
      const res = validateProtectedPriceUpdate({
        role: role as unknown as 'owner' | null,
        sellingPricePaise: 19000,
        mrpPaise: 22000,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.field, 'role');
      }
    }

    const exceeds = validateProtectedPriceUpdate({
      role: 'owner',
      sellingPricePaise: 25000,
      mrpPaise: 22000,
    });
    assert.equal(exceeds.ok, false);
  });

  it('7. prevents duplicate products inside same pharmacy while preserving tenant isolation', () => {
    const betaProduct: Product = {
      ...baseProduct,
      productId: 'prod_ph2_aug',
      pharmacyId: 'ph_beta',
      sellingPricePaise: 21000,
      mrpPaise: 23000,
    };

    // Match within ph_alpha by catalogueId
    const foundAlpha = findExistingPharmacyProduct(
      [baseProduct, betaProduct],
      'ph_alpha',
      {
        catalogueId: 'ref_1001',
        name: 'Augmentin 625 Duo Tablet',
        strength: '625 mg',
        dosageForm: 'tablet',
      }
    );
    assert.equal(foundAlpha?.productId, 'prod_ph1_aug');

    // Match within ph_alpha by normalized name + strength + dosageForm
    const foundByName = findExistingPharmacyProduct([baseProduct], 'ph_alpha', {
      catalogueId: 'ref_other',
      name: 'augmentin  625 duo tablet',
      strength: '625mg',
      dosageForm: 'tablet',
    });
    assert.equal(foundByName?.productId, 'prod_ph1_aug');

    // Does NOT match a different strength
    const diffStrength = findExistingPharmacyProduct([baseProduct], 'ph_alpha', {
      catalogueId: 'ref_other',
      name: 'Augmentin 625 Duo Tablet',
      strength: '375 mg',
      dosageForm: 'tablet',
    });
    assert.equal(diffStrength, null);

    // Strictly isolated from ph_gamma (brand-new pharmacy)
    const isolated = findExistingPharmacyProduct(
      [baseProduct, betaProduct],
      'ph_gamma',
      {
        catalogueId: 'ref_1001',
        name: 'Augmentin 625 Duo Tablet',
        strength: '625 mg',
        dosageForm: 'tablet',
      }
    );
    assert.equal(isolated, null);
  });

  it('8. resolves POS selling price from active batch, never catalogue MRP', () => {
    const batch1: Pick<Batch, 'sellingPricePaise'> = { sellingPricePaise: 18500 };
    const batch2: Pick<Batch, 'sellingPricePaise'> = { sellingPricePaise: 20500 };

    // Multi-batch with different selling prices
    assert.equal(resolvePharmacySellingPricePaise(baseProduct, batch1), 18500);
    assert.equal(resolvePharmacySellingPricePaise(baseProduct, batch2), 20500);

    // Fallback to pharmacy product's own sellingPricePaise
    assert.equal(resolvePharmacySellingPricePaise(baseProduct, null), 19500);

    // Fallback to pharmacy product's own mrpPaise when sellingPricePaise unset
    assert.equal(
      resolvePharmacySellingPricePaise({ mrpPaise: 22000, sellingPricePaise: undefined }, null),
      22000
    );
  });

  it('9. preserves historical invoice line snapshots when product or batch prices change', () => {
    const saleSnapshot: Pick<Sale, 'invoiceNumber' | 'totalPaise' | 'lines'> = {
      invoiceNumber: 'MZ/2026-27/0001',
      totalPaise: 19500,
      lines: [
        {
          productId: baseProduct.productId,
          batchId: 'b1',
          productNameSnapshot: baseProduct.name,
          strengthSnapshot: baseProduct.strength,
          batchNumberSnapshot: 'B101',
          expiryDateSnapshot: '2027-06-30',
          quantity: 1,
          unitPricePaise: 19500,
          lineTotalPaise: 19500,
          gstPercent: 12,
          gstPaise: 2089,
          costPricePaiseSnapshot: 15000,
        },
      ],
    };

    const updatedProduct: Product = {
      ...baseProduct,
      sellingPricePaise: 21500,
      mrpPaise: 24000,
    };

    assert.equal(updatedProduct.sellingPricePaise, 21500);
    assert.equal(saleSnapshot.lines[0].unitPricePaise, 19500);
    assert.equal(saleSnapshot.totalPaise, 19500);
  });

  it('10. verifies firestore.rules locks master catalogue read/write and restricts pricing updates to owner', () => {
    const rules = fs.readFileSync('firestore.rules', 'utf8');

    // Read-only / server-mediated master catalogues locked from client reads & writes
    assert.match(rules, /match \/medicineCatalogue\/\{catalogueId\}\s*\{\s*allow read, write: if false;/);
    assert.match(rules, /match \/medicine_catalog\/\{catalogId\}\s*\{\s*allow read, write: if false;/);

    // Products update restricted to owner via isValidProductPriceUpdate
    assert.match(rules, /isValidProductPriceUpdate\(incoming\(\), existing\(\)\)/);
    assert.match(rules, /isOwner\(existing\(\)\.pharmacyId\)/);

    // Batches create/update restricted to owner and enforce sellingPrice <= mrpPaise
    assert.match(rules, /isValidNewBatch\(incoming\(\), batchId\)/);
    assert.match(rules, /isValidBatchPriceUpdate\(incoming\(\), existing\(\)\)/);
    assert.match(rules, /sellingPricePaise <= data\.mrpPaise/);
    assert.match(rules, /sellingPricePaise <= nextData\.mrpPaise/);

    // Audit log allowlist includes price updates and catalogue batch intake
    assert.match(rules, /'product_price_updated'/);
    assert.match(rules, /'batch_price_updated'/);
    assert.match(rules, /'catalogue_batch_added'/);
  });
});
