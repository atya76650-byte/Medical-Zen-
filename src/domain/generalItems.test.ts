import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Batch, GeneralItem, GeneralItemMovement, Product } from '../types/pharmacy.ts';
import {
  buildGeneralItemId,
  buildGeneralItemReturnId,
  canPerformGeneralItemAction,
  canSellGeneralItemInPos,
  canSetGeneralItemPrice,
  detectRegulatedPharmaRisk,
  generalItemMovementToStockMovementView,
  generalItemToBatchView,
  generalItemToProductView,
  getGeneralItemIdFromVirtualBatchId,
  isGeneralItem,
  isGeneralItemVirtualBatchId,
  isMedicineProduct,
  isNonExpiringBatch,
  resolveGeneralItemBranchId,
  slugifyCategoryId,
  toGeneralItemVirtualBatchId,
  validateGeneralCategoryInput,
  validateGeneralItemDraft,
  validateGeneralStockAdjustment,
} from './generalItems.ts';
import {
  buildMigratedGeneralItemId,
  findUnmigratedLegacyGeneralProducts,
  mapLegacyProductToGeneralItem,
} from './generalItemMigration.ts';

function makeBaseItem(overrides: Partial<GeneralItem> = {}): GeneralItem {
  return {
    itemId: 'gi_ph1_key1',
    idempotencyKey: 'key1',
    pharmacyId: 'ph1',
    branchId: null,
    name: 'Herbal Shampoo',
    nameLower: 'herbal shampoo',
    brand: 'Himalaya',
    categoryId: 'personal_care',
    categoryName: 'Personal Care',
    sku: 'HS-200',
    skuLower: 'hs-200',
    barcode: '8901138500016',
    unit: 'bottle',
    packSize: '200 ml',
    purchaseCostPaise: 9000,
    sellingPricePaise: 12000,
    mrpPaise: 13500,
    pricingStatus: 'configured',
    currentStockQty: 20,
    reorderLevel: 5,
    hsnCode: '3305',
    taxCategory: 'taxable',
    gstPercent: 18,
    trackBatchExpiry: false,
    batchNumber: null,
    expiryDate: null,
    supplierName: 'ABC Distributors',
    notes: null,
    status: 'active',
    createdByUid: 'uid_owner',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

// 1. Deterministic IDs & virtual batch helpers
test('buildGeneralItemId and buildGeneralItemReturnId produce rule-compliant deterministic IDs', () => {
  const id1 = buildGeneralItemId('ph_abc', 'req-123');
  const id2 = buildGeneralItemId('ph_abc', 'req-123');
  const id3 = buildGeneralItemId('ph_abc', 'req-456');
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.match(id1, /^gi_[a-zA-Z0-9_-]+$/);

  const retId = buildGeneralItemReturnId('ph_abc', 'ret-1');
  assert.match(retId, /^gir_[a-zA-Z0-9_-]+$/);

  const vBatch = toGeneralItemVirtualBatchId(id1);
  assert.equal(isGeneralItemVirtualBatchId(vBatch), true);
  assert.equal(getGeneralItemIdFromVirtualBatchId(vBatch), id1);
  assert.equal(isGeneralItemVirtualBatchId('batch_real_123'), false);
  assert.equal(getGeneralItemIdFromVirtualBatchId('batch_real_123'), null);
});

// 2. Role permissions & owner-protected pricing
test('role permissions restrict all general item actions strictly to owners', () => {
  assert.equal(canSetGeneralItemPrice('owner'), true);
  assert.equal(canSetGeneralItemPrice('pharmacist'), false);
  assert.equal(canSetGeneralItemPrice('cashier'), false);
  assert.equal(canSetGeneralItemPrice(null), false);

  assert.equal(canPerformGeneralItemAction('owner', 'create'), true);
  assert.equal(canPerformGeneralItemAction('owner', 'edit_prices'), true);
  assert.equal(canPerformGeneralItemAction('owner', 'edit_details'), true);
  assert.equal(canPerformGeneralItemAction('owner', 'deactivate'), true);
  assert.equal(canPerformGeneralItemAction('owner', 'manage_categories'), true);

  for (const legacyRole of ['pharmacist', 'cashier', null] as const) {
    assert.equal(canPerformGeneralItemAction(legacyRole, 'view'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'bill'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'create'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'add_stock'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'adjust_stock'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'edit_prices'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'edit_details'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'deactivate'), false);
    assert.equal(canPerformGeneralItemAction(legacyRole, 'manage_categories'), false);
  }
});

// 3. POS eligibility blocks pending_price, archived, and out-of-stock items
test('canSellGeneralItemInPos blocks pending_price, zero selling price, archived, and zero stock', () => {
  const sellable = makeBaseItem();
  assert.equal(canSellGeneralItemInPos(sellable).allowed, true);

  const pending = makeBaseItem({
    pricingStatus: 'pending_price',
    sellingPricePaise: null,
    mrpPaise: null,
  });
  const pendingCheck = canSellGeneralItemInPos(pending);
  assert.equal(pendingCheck.allowed, false);
  assert.match(String(pendingCheck.reason), /owner/i);

  const archived = makeBaseItem({ status: 'archived' });
  assert.equal(canSellGeneralItemInPos(archived).allowed, false);

  const outOfStock = makeBaseItem({ currentStockQty: 0 });
  assert.equal(canSellGeneralItemInPos(outOfStock).allowed, false);
});

// 4. Draft validation: owner configured pricing vs non-owner pending_price
test('validateGeneralItemDraft validates owner pricing and forces pending_price for non-owners', () => {
  const ownerValid = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Cotton Swabs',
      categoryId: 'hygiene',
      sku: 'CS-100',
      barcode: '8901138500099',
      unit: 'pack',
      packSize: '100 pcs',
      purchaseCostPaise: 2500,
      sellingPricePaise: 4000,
      mrpPaise: 4500,
      initialQuantity: 50,
      reorderLevel: 10,
      taxCategory: 'taxable',
      gstPercent: 12,
      hsnCode: '5601',
      trackBatchExpiry: false,
    },
  });
  assert.equal(ownerValid.valid, true);
  assert.ok(ownerValid.normalized);
  assert.equal(ownerValid.normalized.pricingStatus, 'configured');

  const pendingValid = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'pharmacist',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Hand Wash',
      categoryId: 'hygiene',
      unit: 'bottle',
      packSize: '250 ml',
      purchaseCostPaise: 6000,
      sellingPricePaise: 9900, // stripped for non-owner
      mrpPaise: 12000,
      initialQuantity: 15,
      reorderLevel: 5,
      taxCategory: 'taxable',
      gstPercent: 18,
      trackBatchExpiry: false,
    },
  });
  assert.equal(pendingValid.valid, true);
  assert.ok(pendingValid.normalized);
  assert.equal(pendingValid.normalized.pricingStatus, 'pending_price');
  assert.equal(pendingValid.normalized.sellingPricePaise, null);
  assert.equal(pendingValid.normalized.mrpPaise, null);

  // Selling price > MRP rejected
  const badPrice = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Soap',
      categoryId: 'personal_care',
      unit: 'piece',
      packSize: '100 g',
      purchaseCostPaise: 2000,
      sellingPricePaise: 6000,
      mrpPaise: 5000,
      initialQuantity: 10,
      reorderLevel: 2,
      taxCategory: 'taxable',
      gstPercent: 18,
      trackBatchExpiry: false,
    },
  });
  assert.equal(badPrice.valid, false);
  assert.match(String(badPrice.error), /MRP/i);
});

// 5. Duplicate barcode & SKU rejection (tenant scoped)
test('validateGeneralItemDraft rejects duplicate barcodes and SKUs within the pharmacy', () => {
  const existing = makeBaseItem({ barcode: '8901138500016', skuLower: 'hs-200' });
  const dupBarcode = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [existing],
    isCreate: true,
    draft: {
      name: 'Other Shampoo',
      categoryId: 'personal_care',
      barcode: '8901138500016',
      unit: 'bottle',
      packSize: '200 ml',
      purchaseCostPaise: 1000,
      sellingPricePaise: 1500,
      mrpPaise: 2000,
      initialQuantity: 5,
      reorderLevel: 1,
      taxCategory: 'taxable',
      gstPercent: 18,
      trackBatchExpiry: false,
    },
  });
  assert.equal(dupBarcode.valid, false);
  assert.match(String(dupBarcode.error), /barcode/i);

  const dupSku = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [existing],
    isCreate: true,
    draft: {
      name: 'Other SKU Item',
      categoryId: 'personal_care',
      sku: 'HS-200',
      unit: 'bottle',
      packSize: '200 ml',
      purchaseCostPaise: 1000,
      sellingPricePaise: 1500,
      mrpPaise: 2000,
      initialQuantity: 5,
      reorderLevel: 1,
      taxCategory: 'taxable',
      gstPercent: 18,
      trackBatchExpiry: false,
    },
  });
  assert.equal(dupSku.valid, false);
  assert.match(String(dupSku.error), /sku/i);
});

// 6. Optional batch/expiry vs non-expiring items
test('validateGeneralItemDraft handles non-expiring default and tracked expiry rules', () => {
  const nonExpiring = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Bandage Scissors',
      categoryId: 'first_aid',
      unit: 'piece',
      packSize: '1 pc',
      purchaseCostPaise: 5000,
      sellingPricePaise: 8000,
      mrpPaise: 9000,
      initialQuantity: 10,
      reorderLevel: 2,
      taxCategory: 'taxable',
      gstPercent: 12,
      trackBatchExpiry: false,
      batchNumber: 'SHOULD_BE_CLEARED',
      expiryDate: '2029-12-31',
    },
  });
  assert.equal(nonExpiring.valid, true);
  assert.ok(nonExpiring.normalized);
  assert.equal(nonExpiring.normalized.batchNumber, null);
  assert.equal(nonExpiring.normalized.expiryDate, null);

  const missingBoth = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Baby Wipes',
      categoryId: 'baby_care',
      unit: 'pack',
      packSize: '80 wipes',
      purchaseCostPaise: 7000,
      sellingPricePaise: 9900,
      mrpPaise: 11000,
      initialQuantity: 20,
      reorderLevel: 5,
      taxCategory: 'taxable',
      gstPercent: 12,
      trackBatchExpiry: true,
      batchNumber: null,
      expiryDate: null,
    },
  });
  assert.equal(missingBoth.valid, false);
  assert.match(String(missingBoth.error), /batch|expiry/i);

  const batchOnly = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Baby Wipes',
      categoryId: 'baby_care',
      unit: 'pack',
      packSize: '80 wipes',
      purchaseCostPaise: 7000,
      sellingPricePaise: 9900,
      mrpPaise: 11000,
      initialQuantity: 20,
      reorderLevel: 5,
      taxCategory: 'taxable',
      gstPercent: 12,
      trackBatchExpiry: true,
      batchNumber: 'BW-1',
      expiryDate: null,
    },
  });
  assert.equal(batchOnly.valid, true);
});

// 7. Tax & HSN validation
test('validateGeneralItemDraft enforces zero GST on non-taxable items and validates HSN', () => {
  const badHsn = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Plain Cotton Roll',
      categoryId: 'first_aid',
      unit: 'pack',
      packSize: '50 g',
      purchaseCostPaise: 1500,
      sellingPricePaise: 2500,
      mrpPaise: 3000,
      initialQuantity: 12,
      reorderLevel: 2,
      taxCategory: 'exempt',
      gstPercent: 18,
      hsnCode: 'ABC',
      trackBatchExpiry: false,
    },
  });
  assert.equal(badHsn.valid, false);
  assert.match(String(badHsn.error), /hsn/i);

  const nonZeroExempt = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Plain Cotton Roll',
      categoryId: 'first_aid',
      unit: 'pack',
      packSize: '50 g',
      purchaseCostPaise: 1500,
      sellingPricePaise: 2500,
      mrpPaise: 3000,
      initialQuantity: 12,
      reorderLevel: 2,
      taxCategory: 'exempt',
      gstPercent: 18,
      hsnCode: '5201',
      trackBatchExpiry: false,
    },
  });
  assert.equal(nonZeroExempt.valid, false);
  assert.match(String(nonZeroExempt.error), /0%|exempt|tax/i);

  const validExempt = validateGeneralItemDraft({
    pharmacyId: 'ph1',
    role: 'owner',
    existingItems: [],
    isCreate: true,
    draft: {
      name: 'Plain Cotton Roll',
      categoryId: 'first_aid',
      unit: 'pack',
      packSize: '50 g',
      purchaseCostPaise: 1500,
      sellingPricePaise: 2500,
      mrpPaise: 3000,
      initialQuantity: 12,
      reorderLevel: 2,
      taxCategory: 'exempt',
      gstPercent: 0,
      hsnCode: '5201',
      trackBatchExpiry: false,
    },
  });
  assert.equal(validExempt.valid, true);
  assert.ok(validExempt.normalized);
  assert.equal(validExempt.normalized.gstPercent, 0);
});

// 8. Branchless & multi-branch resolution
test('resolveGeneralItemBranchId supports branchless pharmacies and strict multi-branch isolation', () => {
  // Branchless pharmacy (enableBranches=false, 0 branches)
  const branchless = resolveGeneralItemBranchId({
    requestedBranchId: null,
    branches: [],
    role: 'owner',
    enableBranches: false,
  });
  assert.equal(branchless.ok, true);
  assert.equal(branchless.branchId, null);
  assert.equal(branchless.source, 'pharmacy_wide');

  // Branch management enabled with 0 active branches -> deny
  const enabledEmpty = resolveGeneralItemBranchId({
    requestedBranchId: null,
    branches: [],
    role: 'owner',
    enableBranches: true,
  });
  assert.equal(enabledEmpty.ok, false);

  // Multi-branch pharmacy rejects non-owner legacy roles even if branch matches
  const branches = [
    { branchId: 'br_1', status: 'active', isDefault: true },
    { branchId: 'br_2', status: 'active', isDefault: false },
  ];
  const ownerBranch = resolveGeneralItemBranchId({
    requestedBranchId: 'br_2',
    branches,
    role: 'owner',
    enableBranches: true,
  });
  assert.equal(ownerBranch.ok, true);
  assert.equal(ownerBranch.branchId, 'br_2');

  const deniedCashier = resolveGeneralItemBranchId({
    requestedBranchId: 'br_1',
    branches,
    role: 'cashier',
    enableBranches: true,
    allowedBranchIds: ['br_1'],
  });
  assert.equal(deniedCashier.ok, false);
});

// 9. Regulated medicine keyword guardrail
test('detectRegulatedPharmaRisk flags obvious prescription drug keywords', () => {
  assert.ok(detectRegulatedPharmaRisk('Amoxicillin 500mg Capsule'));
  assert.ok(detectRegulatedPharmaRisk('Azithromycin Tablets'));
  assert.equal(detectRegulatedPharmaRisk('Aloe Vera Face Wash'), null);
});

// 10. Stock adjustment validation
test('validateGeneralStockAdjustment prevents negative stock, zero delta, and blank reasons', () => {
  assert.equal(
    validateGeneralStockAdjustment({ currentQuantity: 10, adjustedQuantity: -1, reason: 'Shrinkage' }).valid,
    false
  );
  assert.equal(
    validateGeneralStockAdjustment({ currentQuantity: 10, adjustedQuantity: 10, reason: 'Recount' }).valid,
    false
  );
  assert.equal(
    validateGeneralStockAdjustment({ currentQuantity: 10, adjustedQuantity: 8, reason: ' ' }).valid,
    false
  );
  const ok = validateGeneralStockAdjustment({
    currentQuantity: 10,
    adjustedQuantity: 14,
    reason: 'Found unopened box',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.delta, 4);
});

// 11. Read-only POS / Dashboard / Reports adapters
test('generalItem adapters project authoritative records without duplicating storage', () => {
  const item = makeBaseItem({ currentStockQty: 25, trackBatchExpiry: false });
  const prodView = generalItemToProductView(item);
  const batchView = generalItemToBatchView(item);

  assert.equal(isGeneralItem(prodView), true);
  assert.equal(isMedicineProduct(prodView), false);
  assert.equal(prodView.productId, item.itemId);
  assert.equal(prodView.sellingPricePaise, 12000);
  assert.equal(batchView.batchId, toGeneralItemVirtualBatchId(item.itemId));
  assert.equal(batchView.quantityOnHand, 25);
  assert.equal(isNonExpiringBatch(batchView), true);

  const mv: GeneralItemMovement = {
    movementId: 'mv_1',
    pharmacyId: 'ph1',
    branchId: null,
    itemId: item.itemId,
    itemNameSnapshot: item.name,
    type: 'sales_return_in',
    quantityDelta: 2,
    balanceAfter: 27,
    referenceId: 'gir_1',
    reason: 'Customer return',
    createdByUid: 'uid_owner',
    createdAt: '2026-01-02T00:00:00.000Z',
  };
  const mvView = generalItemMovementToStockMovementView(mv);
  assert.equal(mvView.type, 'sales_return_in');
  assert.equal(mvView.quantityDelta, 2);
  assert.equal(mvView.batchId, toGeneralItemVirtualBatchId(item.itemId));
});

// 12. Idempotent, non-destructive legacy migration
test('legacy general product migration is deterministic, idempotent, and schema-safe', () => {
  const legacyProd = {
    productId: 'old_gen_1',
    pharmacyId: 'ph1',
    branchId: null,
    productType: 'general',
    categoryId: 'oral_care',
    categoryName: 'Oral Care',
    name: 'A', // short name must be padded to satisfy >=2 char rule
    genericName: 'General Retail',
    strength: 'Oral',
    dosageForm: 'other',
    manufacturer: 'Brand',
    packSize: '1 tube',
    unitsPerPack: 1,
    baseUnit: 'tube',
    packagingUnits: [],
    packConfigConfirmed: true,
    sellingPricePaise: 5500,
    mrpPaise: 6000,
    gstPercent: 18,
    taxCategory: 'exempt', // non-taxable with GST=18 must sanitize to 0
    isScheduleH: false,
    barcodes: ['8901234567890'],
    lowStockThreshold: 4,
    status: 'active',
    source: 'pharmacy_entered',
    verified: true,
    verifiedByUid: 'uid_old',
    verifiedAt: '2025-10-01T00:00:00.000Z',
    createdAt: '2025-10-01T00:00:00.000Z',
    updatedAt: '2025-10-01T00:00:00.000Z',
    createdByUid: 'uid_old',
  } as Product;

  const legacyBatch = {
    batchId: 'b_old_1',
    batchKey: 'GENERAL',
    pharmacyId: 'ph1',
    productId: 'old_gen_1',
    batchNumber: 'GENERAL',
    expiryDate: '2099-12-31T23:59:59.999Z',
    isNonExpiring: true,
    quantityOnHand: 18,
    purchasePricePaise: 4000,
    sellingPricePaise: 5500,
    mrpPaise: 6000,
    supplierName: 'Old Sup',
    purchaseId: null,
    status: 'active',
    createdAt: '2025-10-01T00:00:00.000Z',
    updatedAt: '2025-10-01T00:00:00.000Z',
  } as Batch;

  const pendingBefore = findUnmigratedLegacyGeneralProducts([legacyProd], []);
  assert.equal(pendingBefore.length, 1);

  const mapped = mapLegacyProductToGeneralItem({
    legacyProduct: legacyProd,
    batches: [legacyBatch],
    migratedByUid: 'uid_owner',
  });
  assert.equal(mapped.itemId, buildMigratedGeneralItemId('old_gen_1'));
  assert.equal(mapped.currentStockQty, 18);
  assert.equal(mapped.gstPercent, 0);
  assert.ok(mapped.name.length >= 2);
  assert.equal(mapped.pricingStatus, 'configured');

  // Re-checking skips already-migrated record even when legacyProductId is omitted (as in Firestore)
  const { legacyProductId: _omit, ...persistedWithoutLegacyField } = mapped;
  const pendingAfter = findUnmigratedLegacyGeneralProducts([legacyProd], [persistedWithoutLegacyField]);
  assert.equal(pendingAfter.length, 0);
});

// 13. Category validation
test('category helpers slugify cleanly and prevent duplicate names', () => {
  assert.equal(slugifyCategoryId('Baby & Mother Care!'), 'baby_mother_care');
  const existing = [
    { categoryId: 'personal_care', name: 'Personal Care', isDefault: true, status: 'active' as const, sortOrder: 1 },
  ];
  assert.equal(validateGeneralCategoryInput('personal care', existing).valid, false);
  assert.equal(validateGeneralCategoryInput('Skin Care', existing).valid, true);
});

// 14. Static Firestore Security Rules assertions
test('firestore.rules defines rebuilt General Items collections with zero let bindings and strict isolation', () => {
  const rulesPath = path.resolve(import.meta.dirname, '../../firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  // Zero `let ` variable declarations (invalid in Firestore Rules CEL)
  assert.equal(/^\s*let\s+/m.test(rules), false, 'firestore.rules must not contain `let` declarations');

  // New independent collections present with append-only / no-delete protection
  assert.match(rules, /match \/generalItems\/\{itemId\}/);
  assert.match(rules, /match \/generalItemMovements\/\{movementId\}/);
  assert.match(rules, /match \/generalItemReturns\/\{returnId\}/);
  assert.match(rules, /incoming\(\)\.pricingStatus == 'pending_price'/);
  assert.match(rules, /isActiveOwnerMembershipData\(getMembership\(incoming\(\)\.pharmacyId\)\)/);
  assert.match(rules, /isBranchValidForPharmacySettings/);

  // Obsolete coupled General Item write paths removed
  assert.equal(rules.includes('canCreateMovementForGeneralProductData'), false);
  assert.equal(rules.includes('canCreateAuditForGeneralProductData'), false);
  assert.equal(rules.includes('isValidProductGeneralUpdate'), false);
  assert.equal(rules.includes('isValidBatchGeneralStockUpdate'), false);
  assert.equal(rules.includes("productType == 'general'"), false);
});
