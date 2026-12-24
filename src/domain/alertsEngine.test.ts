import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Batch,
  Branch,
  GeneralItem,
  PharmacySettings,
  Product,
} from '../types/pharmacy.ts';
import {
  computeNavigationAlertCount,
  computeUnifiedAlertsSummary,
  matchesAlertSearch,
  normalizeAlertTimestamp,
} from './alertsEngine.ts';
import { buildDashboardSummary } from './dashboardSummary.ts';
import { generalItemToBatchView, generalItemToProductView } from './generalItems.ts';

const REF_DATE = new Date('2026-06-15T10:00:00.000Z'); // 15:30 IST

const BRANCHES: Branch[] = [
  {
    branchId: 'br_main',
    pharmacyId: 'ph_1',
    name: 'Main Counter',
    code: 'MAIN',
    addressLine: 'MG Road',
    city: 'Mumbai',
    state: 'Maharashtra',
    pincode: '400001',
    phone: '9820000001',
    isDefault: true,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdByUid: 'owner_1',
  },
  {
    branchId: 'br_2',
    pharmacyId: 'ph_1',
    name: 'Bandra Annex',
    code: 'BND',
    addressLine: 'Pali Hill',
    city: 'Mumbai',
    state: 'Maharashtra',
    pincode: '400050',
    phone: '9820000002',
    isDefault: false,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdByUid: 'owner_1',
  },
];

const SETTINGS: PharmacySettings = {
  pharmacyId: 'ph_1',
  invoicePrefix: 'MZ',
  roundOffBill: true,
  requireScheduleHDetails: true,
  lowStockDefaultThreshold: 10,
  expiryAlertDays: 60,
  enableBranches: true,
  defaultBranchId: 'br_main',
  retentionNote: '8 years',
  updatedAt: '2026-01-01T00:00:00Z',
  updatedByUid: 'owner_1',
};

function makeProduct(overrides: Partial<Product>): Product {
  return {
    productId: 'prod_1',
    pharmacyId: 'ph_1',
    name: 'Dolo 650',
    genericName: 'Paracetamol',
    strength: '650 mg',
    dosageForm: 'tablet',
    packSize: '15 tablets',
    unitsPerPack: 15,
    mrpPaise: 3000,
    gstPercent: 12,
    lowStockThreshold: 20,
    isScheduleH: false,
    source: 'pharmacy_entered',
    verified: true,
    verifiedByUid: 'owner_1',
    verifiedAt: '2026-01-01T00:00:00Z',
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdByUid: 'owner_1',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<Batch>): Batch {
  return {
    batchId: 'batch_1',
    pharmacyId: 'ph_1',
    branchId: 'br_main',
    productId: 'prod_1',
    batchNumber: 'DL26A1',
    batchKey: 'dl26a1',
    expiryDate: '2027-12-31T18:29:59.999Z',
    quantityOnHand: 50,
    purchasePricePaise: 2000,
    sellingPricePaise: 3000,
    mrpPaise: 3000,
    supplierName: 'Apex Pharma',
    purchaseId: null,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeGeneralItem(overrides: Partial<GeneralItem>): GeneralItem {
  return {
    itemId: 'gi_1',
    idempotencyKey: 'idem_gi_1',
    pharmacyId: 'ph_1',
    branchId: 'br_main',
    name: 'Dettol Antiseptic 250ml',
    nameLower: 'dettol antiseptic 250ml',
    brand: 'Dettol',
    categoryId: 'hygiene_sanitation',
    categoryName: 'Hygiene and Sanitation',
    sku: 'DET-250',
    skuLower: 'det-250',
    barcode: '8901396320111',
    unit: 'bottle',
    packSize: '250 ml',
    purchaseCostPaise: 9000,
    sellingPricePaise: 12000,
    mrpPaise: 12500,
    pricingStatus: 'configured',
    currentStockQty: 12,
    reorderLevel: 5,
    taxCategory: 'taxable',
    gstPercent: 18,
    trackBatchExpiry: false,
    batchNumber: null,
    expiryDate: null,
    hsnCode: null,
    supplierName: null,
    notes: null,
    status: 'active',
    createdByUid: 'owner_1',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

test('low stock triggers at/below threshold without duplicating out-of-stock, and excludes non-sellable stock', () => {
  const products = [
    makeProduct({ productId: 'p_equal', name: 'Equal Threshold Tab', lowStockThreshold: 10 }),
    makeProduct({ productId: 'p_low', name: 'Low Stock Cap', lowStockThreshold: 20 }),
    makeProduct({ productId: 'p_oos_expired', name: 'Expired Only Syrup', lowStockThreshold: 15 }),
  ];

  const batches = [
    makeBatch({ batchId: 'b_eq', productId: 'p_equal', batchNumber: 'EQ01', quantityOnHand: 10 }),
    makeBatch({ batchId: 'b_low', productId: 'p_low', batchNumber: 'LW01', quantityOnHand: 4 }),
    makeBatch({ batchId: 'b_quar', productId: 'p_low', batchNumber: 'LW_Q', status: 'quarantined', quantityOnHand: 0, quarantinedQuantity: 50 }),
    // 100 expired units + 20 written_off -> 0 sellable!
    makeBatch({ batchId: 'b_exp', productId: 'p_oos_expired', batchNumber: 'EXP01', quantityOnHand: 100, expiryDate: '2026-05-31T18:29:59.999Z' }),
    makeBatch({ batchId: 'b_wo', productId: 'p_oos_expired', batchNumber: 'WO01', status: 'written_off', quantityOnHand: 0 }),
  ];

  const res = computeUnifiedAlertsSummary({
    products,
    batches,
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });

  assert.equal(res.counts.lowStock, 2);
  assert.equal(res.counts.outOfStock, 1);
  assert.equal(res.counts.expired, 1);

  const eqAlert = res.lowStockAlerts.find((a) => a.productId === 'p_equal');
  assert.ok(eqAlert);
  assert.equal(eqAlert.currentStock, 10);
  assert.equal(eqAlert.deficitUnits, 0);

  const lowAlert = res.lowStockAlerts.find((a) => a.productId === 'p_low');
  assert.ok(lowAlert);
  assert.equal(lowAlert.currentStock, 4); // quarantined batch excluded
  assert.equal(lowAlert.deficitUnits, 16);

  const oosAlert = res.outOfStockAlerts.find((a) => a.productId === 'p_oos_expired');
  assert.ok(oosAlert);
  assert.equal(oosAlert.currentStock, 0);
  assert.equal(oosAlert.expiredUnits, 100);
  // Out of stock must NOT appear inside lowStockAlerts
  assert.equal(res.lowStockAlerts.some((a) => a.productId === 'p_oos_expired'), false);
});

test('configured expiryAlertDays filters expiring soon batches cleanly and keeps expired separate', () => {
  const products = [makeProduct({ productId: 'p1', lowStockThreshold: 5 })];
  const batches = [
    makeBatch({ batchId: 'b_exp', productId: 'p1', batchNumber: 'BEXP', expiryDate: '2026-05-31T18:29:59.999Z', quantityOnHand: 10 }),
    makeBatch({ batchId: 'b_15d', productId: 'p1', batchNumber: 'B15', expiryDate: '2026-06-30T18:29:59.999Z', quantityOnHand: 10 }),
    makeBatch({ batchId: 'b_45d', productId: 'p1', batchNumber: 'B45', expiryDate: '2026-07-31T18:29:59.999Z', quantityOnHand: 10 }),
    // Beyond 60d window configured in SETTINGS.expiryAlertDays = 60
    makeBatch({ batchId: 'b_75d', productId: 'p1', batchNumber: 'B75', expiryDate: '2026-08-31T18:29:59.999Z', quantityOnHand: 10 }),
  ];

  const res60 = computeUnifiedAlertsSummary({
    products,
    batches,
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: { ...SETTINGS, expiryAlertDays: 60 },
    referenceDate: REF_DATE,
  });

  assert.equal(res60.counts.expired, 1);
  assert.equal(res60.counts.expiringSoon, 2);
  assert.equal(res60.counts.expiring30, 1);
  assert.equal(res60.counts.expiring60, 1);
  assert.equal(res60.counts.expiring90, 0);

  const res90 = computeUnifiedAlertsSummary({
    products,
    batches,
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: { ...SETTINGS, expiryAlertDays: 90 },
    referenceDate: REF_DATE,
  });
  assert.equal(res90.counts.expiringSoon, 3);
  assert.equal(res90.counts.expiring90, 1);
});

test('general items participate in low stock, out of stock, and tracked expiry without false non-expiring alerts', () => {
  const generalItems: GeneralItem[] = [
    makeGeneralItem({
      itemId: 'gi_low',
      name: 'Cotton Roll 500g',
      sku: 'COT-500',
      currentStockQty: 3,
      reorderLevel: 5,
      trackBatchExpiry: false,
    }),
    makeGeneralItem({
      itemId: 'gi_tracked_exp',
      name: 'Baby Cereal 400g',
      sku: 'BBC-400',
      currentStockQty: 15,
      reorderLevel: 5,
      trackBatchExpiry: true,
      batchNumber: 'BC2606',
      expiryDate: '2026-06-30',
    }),
  ];

  const res = computeUnifiedAlertsSummary({
    products: [],
    batches: [],
    generalItems,
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });

  assert.equal(res.counts.lowStock, 1);
  assert.equal(res.lowStockAlerts[0].itemKind, 'general');
  assert.equal(res.lowStockAlerts[0].sku, 'COT-500');
  assert.equal(res.counts.expiringSoon, 1);
  assert.equal(res.expiringSoonAlerts[0].generalItemId, 'gi_tracked_exp');
  assert.equal(res.counts.expired, 0);
});

test('inventory lifecycle updates (restock, POS sale, return, adjustment, quarantine, deactivation) resolve or trigger alerts', () => {
  const prod = makeProduct({ productId: 'p_life', name: 'Amoxyclav 625', lowStockThreshold: 10 });
  const healthyBatch = makeBatch({
    batchId: 'b_life',
    productId: 'p_life',
    quantityOnHand: 15,
    expiryDate: '2027-06-30T18:29:59.999Z',
  });

  // Initial: healthy
  let count = computeNavigationAlertCount({
    products: [prod],
    batches: [healthyBatch],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });
  assert.equal(count, 0);

  // POS Sale deducts 7 -> 8 remaining (<= 10 threshold) -> Low stock triggers
  const afterSale = { ...healthyBatch, quantityOnHand: 8 };
  count = computeNavigationAlertCount({
    products: [prod],
    batches: [afterSale],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });
  assert.equal(count, 1);

  // Customer Return or Restock adds back 5 -> 13 remaining -> Alert clears!
  const afterReturn = { ...afterSale, quantityOnHand: 13 };
  count = computeNavigationAlertCount({
    products: [prod],
    batches: [afterReturn],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });
  assert.equal(count, 0);

  // Stock adjustment / quarantine -> 0 sellable -> Out of Stock triggers
  const afterQuarantine = { ...afterReturn, status: 'quarantined' as const, quantityOnHand: 0, quarantinedQuantity: 13 };
  count = computeNavigationAlertCount({
    products: [prod],
    batches: [afterQuarantine],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });
  assert.equal(count, 1);

  // Product deactivation -> archived SKU clears active alerts immediately
  const archivedProd = { ...prod, status: 'archived' as const };
  count = computeNavigationAlertCount({
    products: [archivedProd],
    batches: [afterQuarantine],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });
  assert.equal(count, 0);
});

test('branch isolation, search matching, dismissal fingerprinting, and Dashboard parity all reconcile', () => {
  const prod = makeProduct({
    productId: 'p1',
    name: 'Pan D Capsule',
    sku: 'PAND-15',
    barcodes: ['8901234567890'],
    lowStockThreshold: 10,
  });
  const giBranch2 = makeGeneralItem({
    itemId: 'gi_br2',
    branchId: 'br_2',
    name: 'Bandage Roll Bandra',
    currentStockQty: 0,
    reorderLevel: 5,
  });
  const batchMain = makeBatch({
    batchId: 'b_main',
    productId: 'p1',
    branchId: 'br_main',
    batchNumber: 'PD26X',
    quantityOnHand: 6,
  });
  const batchBr2 = makeBatch({
    batchId: 'b_br2',
    productId: 'p1',
    branchId: 'br_2',
    batchNumber: 'PD26Y',
    quantityOnHand: 40,
  });

  const mainAlerts = computeUnifiedAlertsSummary({
    products: [prod],
    batches: [batchMain, batchBr2],
    generalItems: [giBranch2],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
  });

  assert.equal(mainAlerts.counts.lowStock, 1);
  assert.equal(mainAlerts.counts.outOfStock, 0); // br_2 general item isolated!
  assert.equal(matchesAlertSearch(mainAlerts.lowStockAlerts[0], '8901234567890'), true);
  assert.equal(matchesAlertSearch(mainAlerts.lowStockAlerts[0], 'PAND-15'), true);
  assert.equal(matchesAlertSearch(mainAlerts.lowStockAlerts[0], 'PD26X'), true);

  // Dashboard parity on same inputs
  const dash = buildDashboardSummary({
    products: [prod, generalItemToProductView(giBranch2)],
    batches: [batchMain, batchBr2, generalItemToBatchView(giBranch2)],
    sales: [],
    customers: [],
    suppliers: [],
    branchId: 'br_main',
    defaultBranchId: 'br_main',
    lowStockDefaultThreshold: SETTINGS.lowStockDefaultThreshold,
    expiryAlertDays: 30,
    referenceDate: REF_DATE,
  });
  assert.equal(dash.lowStockCount, mainAlerts.counts.lowStock + mainAlerts.counts.outOfStock);

  // Dismissal hides matching fingerprint, but reopens automatically if stock drops
  const alert = mainAlerts.lowStockAlerts[0];
  const dismissedMap = { [alert.id]: alert.fingerprint };
  const afterDismiss = computeUnifiedAlertsSummary({
    products: [prod],
    batches: [batchMain, batchBr2],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
    dismissedFingerprints: dismissedMap,
  });
  assert.equal(afterDismiss.counts.activeVisibleCount, 0);

  const afterWorsen = computeUnifiedAlertsSummary({
    products: [prod],
    batches: [{ ...batchMain, quantityOnHand: 2 }, batchBr2],
    branches: BRANCHES,
    branchId: 'br_main',
    pharmacySettings: SETTINGS,
    referenceDate: REF_DATE,
    dismissedFingerprints: dismissedMap,
  });
  assert.equal(afterWorsen.counts.activeVisibleCount, 1);

  // Timestamp normalization check
  assert.equal(
    normalizeAlertTimestamp({ seconds: 1781517600, nanoseconds: 0 }),
    '2026-06-15T10:00:00.000Z'
  );
  assert.equal(
    normalizeAlertTimestamp({ toDate: () => new Date('2026-06-30T18:29:59.999Z') }),
    '2026-06-30T18:29:59.999Z'
  );
});

test('AlertsPage, DesktopSidebar, and BottomNav share unified alerts engine with real error/loading/deep-link handling', () => {
  const alertsSrc = fs.readFileSync(path.resolve('src/pages/AlertsPage.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.resolve('src/components/layout/DesktopSidebar.tsx'), 'utf8');
  const bottomNavSrc = fs.readFileSync(path.resolve('src/components/layout/BottomNav.tsx'), 'utf8');

  assert.match(alertsSrc, /computeUnifiedAlertsSummary/);
  assert.match(alertsSrc, /syncError/);
  assert.match(alertsSrc, /retrySync/);
  assert.match(alertsSrc, /dataLoading/);
  assert.match(alertsSrc, /\/inventory\?tab=batches&batchId=/);
  assert.match(alertsSrc, /\/purchases\?productId=/);

  assert.match(sidebarSrc, /computeNavigationAlertCount/);
  assert.match(bottomNavSrc, /computeNavigationAlertCount/);
});
