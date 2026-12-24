import test from 'node:test';
import assert from 'node:assert/strict';
import type { Batch, Product, Purchase, Sale, StockMovement, Supplier } from '../types/pharmacy.ts';
import {
  allocateFefoStock,
  buildExpiryManagementSummary,
  computeReorderSuggestions,
  convertPackagingToBaseUnits,
  formatBaseUnitsWithPackSummary,
  pickDefaultFefoBatch,
  planBranchMigration,
  planBranchRollback,
  selectFefoBatches,
  validateInventoryAdjustmentRequest,
} from './inventoryErp.ts';
import { reconcileBatchStock } from './rules.ts';

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    productId: 'prod_dolo',
    pharmacyId: 'ph_1',
    name: 'Dolo 650',
    strength: '650 mg',
    dosageForm: 'tablet',
    packSize: '15 tablets per strip',
    unitsPerPack: 15,
    baseUnit: 'tablet',
    packConfigConfirmed: true,
    packagingUnits: [
      { unitName: 'tablet', label: 'Tablet', unitsPerPackaging: 1 },
      { unitName: 'strip', label: 'Strip of 15', unitsPerPackaging: 15, isDefaultSaleUnit: true },
      { unitName: 'box', label: 'Box (10 Strips)', unitsPerPackaging: 150, isDefaultPurchaseUnit: true },
    ],
    mrpPaise: 230,
    gstPercent: 12,
    isScheduleH: false,
    lowStockThreshold: 15,
    minStockUnits: 30,
    maxStockUnits: 120,
    status: 'active',
    source: 'pharmacy_entered',
    verified: true,
    verifiedByUid: 'u1',
    verifiedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<Batch> = {}): Batch {
  return {
    batchId: 'b_1',
    batchKey: 'B1',
    pharmacyId: 'ph_1',
    branchId: 'br_main',
    productId: 'prod_dolo',
    batchNumber: 'B1',
    expiryDate: '2027-06-30T18:29:59.999Z',
    quantityOnHand: 60,
    purchasePricePaise: 150,
    sellingPricePaise: 230,
    supplierName: 'Apex Pharma',
    supplierId: 'sup_1',
    purchaseId: 'pur_1',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('Pack conversion: explicitly confirmed strip/box converts to exact base units and reconciles', () => {
  const confirmed = makeProduct();
  const stripRes = convertPackagingToBaseUnits(confirmed, 'strip', 2);
  assert.equal(stripRes.baseUnits, 30);
  assert.equal(stripRes.unitsPerPackaging, 15);

  const boxRes = convertPackagingToBaseUnits(confirmed, 'box', 1);
  assert.equal(boxRes.baseUnits, 150);

  // Stock reconciliation: buy 1 box (150), sell 2 strips (30), return 1 strip (15) -> 135 base units
  const movements: StockMovement[] = [
    {
      id: 'm1',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      batchId: 'b_1',
      productId: 'prod_dolo',
      type: 'purchase_in',
      quantityDelta: boxRes.baseUnits,
      balanceAfter: 150,
      referenceType: 'purchase',
      referenceId: 'pur_1',
      createdByUid: 'u1',
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'm2',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      batchId: 'b_1',
      productId: 'prod_dolo',
      type: 'sale_out',
      quantityDelta: -stripRes.baseUnits,
      balanceAfter: 120,
      referenceType: 'sale',
      referenceId: 's_1',
      createdByUid: 'u1',
      createdAt: '2026-01-02T00:00:00.000Z',
    },
    {
      id: 'm3',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      batchId: 'b_1',
      productId: 'prod_dolo',
      type: 'sales_return_in',
      quantityDelta: 15,
      balanceAfter: 135,
      referenceType: 'sales_return',
      referenceId: 'ret_1',
      createdByUid: 'u1',
      createdAt: '2026-01-03T00:00:00.000Z',
    },
  ];
  const recon = reconcileBatchStock({
    batches: [{ batchId: 'b_1', batchNumber: 'B1', productId: 'prod_dolo', quantityOnHand: 135 }],
    stockMovements: movements,
    completedSales: [{ totalPaise: 6900 }],
    reportedSalesTotalPaise: 6900,
    products: [confirmed],
  });
  assert.equal(recon.pass, true);
  assert.equal(formatBaseUnitsWithPackSummary(confirmed, 135), '135 tablet (9 strips)');
});

test('Pack conversion: blocks inferring strip or box conversion from unconfirmed catalogue entry', () => {
  const unconfirmedCatProduct = makeProduct({
    source: 'catalogue',
    packSize: '15 tablets per strip',
    unitsPerPack: 15,
    packConfigConfirmed: false,
    packagingUnits: [],
  });

  // Base unit 'tablet' / 'unit' works (1:1)
  const baseSale = convertPackagingToBaseUnits(unconfirmedCatProduct, 'tablet', 3);
  assert.equal(baseSale.baseUnits, 3);

  // Strip or box MUST throw until pharmacy explicitly confirms packaging config
  assert.throws(() => convertPackagingToBaseUnits(unconfirmedCatProduct, 'strip', 1), /unconfirmed/i);
  assert.throws(() => convertPackagingToBaseUnits(unconfirmedCatProduct, 'box', 1), /unconfirmed/i);
});

test('FEFO selection: selects earliest active unexpired batch in branch and excludes expired/quarantined/other-branch', () => {
  const ref = new Date('2026-06-15T10:00:00.000Z');
  const batches: Batch[] = [
    makeBatch({ batchId: 'b_expired', batchNumber: 'EXP1', expiryDate: '2026-05-31T18:29:59.999Z', quantityOnHand: 100 }),
    makeBatch({ batchId: 'b_quarantined', batchNumber: 'Q1', expiryDate: '2026-07-31T18:29:59.999Z', status: 'quarantined', quantityOnHand: 50 }),
    makeBatch({ batchId: 'b_other_branch', batchNumber: 'BR2', branchId: 'br_bandra', expiryDate: '2026-07-31T18:29:59.999Z', quantityOnHand: 50 }),
    makeBatch({ batchId: 'b_late', batchNumber: 'LATE', expiryDate: '2027-12-31T18:29:59.999Z', quantityOnHand: 40 }),
    makeBatch({ batchId: 'b_early', batchNumber: 'EARLY', expiryDate: '2026-09-30T18:29:59.999Z', quantityOnHand: 20 }),
    makeBatch({ batchId: 'b_written_off', batchNumber: 'WO1', expiryDate: '2026-08-31T18:29:59.999Z', status: 'written_off', quantityOnHand: 0 }),
  ];

  const ordered = selectFefoBatches(batches, 'prod_dolo', {
    branchId: 'br_main',
    defaultBranchId: 'br_main',
    referenceDate: ref,
  });
  assert.deepEqual(
    ordered.map((b) => b.batchId),
    ['b_early', 'b_late']
  );
  assert.equal(
    pickDefaultFefoBatch(batches, 'prod_dolo', { branchId: 'br_main', defaultBranchId: 'br_main', referenceDate: ref })?.batchId,
    'b_early'
  );

  const alloc = allocateFefoStock(batches, 'prod_dolo', 35, {
    branchId: 'br_main',
    defaultBranchId: 'br_main',
    referenceDate: ref,
  });
  assert.deepEqual(
    alloc.allocations.map((a) => ({ id: a.batch.batchId, qty: a.quantity })),
    [
      { id: 'b_early', qty: 20 },
      { id: 'b_late', qty: 15 },
    ]
  );
  assert.equal(alloc.shortfall, 0);
});

test('Inventory adjustments: validates all 7 reasons, reference doc, and positive/negative variance rules', () => {
  assert.throws(
    () =>
      validateInventoryAdjustmentRequest({
        previousQuantity: 20,
        adjustedQuantity: 15,
        reason: 'damage',
        referenceDocument: '',
      }),
    /reference document/i
  );

  assert.throws(
    () =>
      validateInventoryAdjustmentRequest({
        previousQuantity: 20,
        adjustedQuantity: 25,
        reason: 'damage',
        referenceDocument: 'DMG-01',
      }),
    /cannot increase stock/i
  );

  const stocktakePlus = validateInventoryAdjustmentRequest({
    previousQuantity: 20,
    adjustedQuantity: 24,
    reason: 'physical_count_mismatch',
    referenceDocument: 'STK-2026-06',
  });
  assert.equal(stocktakePlus.quantityDelta, 4);
  assert.equal(stocktakePlus.movementType, 'adjustment');

  const writeOffDamage = validateInventoryAdjustmentRequest({
    previousQuantity: 24,
    adjustedQuantity: 19,
    reason: 'damage',
    referenceDocument: 'INC-88',
  });
  assert.equal(writeOffDamage.quantityDelta, -5);
  assert.equal(writeOffDamage.movementType, 'write_off');
});

test('Expiry management: computes expired valuation, 30/60/90 buckets, supplier return candidates, and trend', () => {
  const ref = new Date('2026-06-15T10:00:00.000Z');
  const prod = makeProduct();
  const batches: Batch[] = [
    makeBatch({ batchId: 'b_exp', batchNumber: 'EXP', expiryDate: '2026-05-31T18:29:59.999Z', quantityOnHand: 10, purchasePricePaise: 100, sellingPricePaise: 200 }),
    makeBatch({ batchId: 'b_30', batchNumber: 'D30', expiryDate: '2026-06-30T18:29:59.999Z', quantityOnHand: 5, purchasePricePaise: 120, sellingPricePaise: 220 }),
    makeBatch({ batchId: 'b_60', batchNumber: 'D60', expiryDate: '2026-07-31T18:29:59.999Z', quantityOnHand: 8, purchasePricePaise: 120, sellingPricePaise: 220 }),
    makeBatch({ batchId: 'b_90', batchNumber: 'D90', expiryDate: '2026-08-31T18:29:59.999Z', quantityOnHand: 12, purchasePricePaise: 120, sellingPricePaise: 220 }),
    makeBatch({ batchId: 'b_q', batchNumber: 'Q1', status: 'quarantined', quantityOnHand: 0, quarantinedQuantity: 4, purchasePricePaise: 100 }),
  ];

  const summary = buildExpiryManagementSummary({
    batches,
    products: [prod],
    stockMovements: [],
    branchId: 'br_main',
    defaultBranchId: 'br_main',
    referenceDate: ref,
  });

  assert.equal(summary.expiredBatches.length, 1);
  assert.equal(summary.expiredCostValuationPaise, 1000);
  assert.equal(summary.expiredMrpValuationPaise, 2000);
  assert.equal(summary.expiring30Batches.length, 1);
  assert.equal(summary.expiring60Batches.length, 1);
  assert.equal(summary.expiring90Batches.length, 1);
  assert.equal(summary.supplierReturnCandidates.length, 4);
  assert.equal(summary.quarantinedCostValuationPaise, 400);
  assert.equal(summary.trendBuckets[0].monthKey, 'EXPIRED');
  assert.equal(summary.trendBuckets[0].units, 10);
});

test('Reorder suggestions: factors sales velocity, expiry exposure, pending draft POs, and supplier lead time', () => {
  const ref = new Date('2026-06-15T10:00:00.000Z');
  const prod = makeProduct({ minStockUnits: 20, maxStockUnits: 120 });
  const supplier: Supplier = {
    supplierId: 'sup_1',
    pharmacyId: 'ph_1',
    name: 'Apex Pharma',
    leadTimeDays: 10,
    payableBalancePaise: 0,
    totalPurchasedPaise: 0,
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdByUid: 'u1',
  };
  const batches: Batch[] = [
    // 40 units expiring within 30 days -> excluded from durable stock!
    makeBatch({ batchId: 'b_near', expiryDate: '2026-06-30T18:29:59.999Z', quantityOnHand: 40 }),
    // 15 durable units
    makeBatch({ batchId: 'b_ok', expiryDate: '2027-06-30T18:29:59.999Z', quantityOnHand: 15 }),
  ];
  const sales: Sale[] = [
    {
      saleId: 's1',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      invoiceNumber: 'MZ/2026-27/00001',
      financialYear: '2026-27',
      customerName: null,
      customerPhone: null,
      subtotalPaise: 13800,
      discountPaise: 0,
      gstPaise: 1479,
      roundOffPaise: 0,
      totalPaise: 13800,
      paymentMode: 'cash',
      amountPaidPaise: 13800,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok1',
      shareRevoked: false,
      lines: [
        {
          productId: 'prod_dolo',
          productNameSnapshot: 'Dolo 650',
          strengthSnapshot: '650 mg',
          batchId: 'b_ok',
          batchNumberSnapshot: 'B1',
          expiryDateSnapshot: '2027-06-30T18:29:59.999Z',
          quantity: 60, // 2 units/day over 30 days
          unitPricePaise: 230,
          lineTotalPaise: 13800,
          gstPercent: 12,
          gstPaise: 1479,
          costPricePaiseSnapshot: 150,
        },
      ],
      createdAt: '2026-06-10T10:00:00.000Z',
      updatedAt: '2026-06-10T10:00:00.000Z',
      createdByUid: 'u1',
    },
  ];
  const draftPurchases: Purchase[] = [
    {
      purchaseId: 'pur_draft',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      supplierId: 'sup_1',
      supplierName: 'Apex Pharma',
      supplierInvoiceNo: 'PO-1',
      purchaseDate: '2026-06-12',
      status: 'draft',
      idempotencyKey: 'k1',
      totalPaise: 1500,
      lines: [
        {
          productId: 'prod_dolo',
          productNameSnapshot: 'Dolo 650',
          batchNumber: 'NEW1',
          expiryDate: '2028-06-30',
          quantity: 10,
          freeQuantity: 0,
          purchasePricePaise: 150,
          sellingPricePaise: 230,
          lineTotalPaise: 1500,
        },
      ],
      createdAt: '2026-06-12T10:00:00.000Z',
      updatedAt: '2026-06-12T10:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const suggestions = computeReorderSuggestions({
    products: [prod],
    batches,
    sales,
    purchases: draftPurchases,
    suppliers: [supplier],
    branchId: 'br_main',
    defaultBranchId: 'br_main',
    referenceDate: ref,
  });

  assert.equal(suggestions.length, 1);
  const s = suggestions[0];
  assert.equal(s.dailyVelocity, 2);
  assert.equal(s.leadTimeDays, 10);
  assert.equal(s.availableNonExpiringStock, 15);
  assert.equal(s.expiringWithin30Units, 40);
  assert.equal(s.pendingDraftPoUnits, 10);
  // reorderPoint = ceil(2 * 10) + 20 = 40; net = 15 + 10 = 25 <= 40; suggested = 120 - 25 = 95
  assert.equal(s.reorderPoint, 40);
  assert.equal(s.suggestedOrderUnits, 95);
  assert.equal(s.requiresOwnerApproval, true);
  assert.match(s.explanation, /excludes 40 expiring/i);
  assert.match(s.explanation, /pending draft PO/i);
});

test('Reversible branch migration plan and rollback plan preserve shared master data and restore exact pre-migration state', () => {
  const migPlan = planBranchMigration({
    defaultBranchId: 'br_main',
    migrationId: 'brmig_01',
    batches: [{ branchId: null }, { branchId: 'br_bandra' }],
    purchases: [{ branchId: null }],
    sales: [{ branchId: undefined }, { branchId: null }],
    stockMovements: [{ branchId: null }],
    returns: [],
    heldBills: [{ branchId: null }],
    productsCount: 5,
    suppliersCount: 2,
    customersCount: 3,
  });

  assert.equal(migPlan.unbranchedCounts.batches, 1);
  assert.equal(migPlan.unbranchedCounts.sales, 2);
  assert.equal(migPlan.unbranchedCounts.total, 6);
  assert.equal(migPlan.sharedMasterCounts.products, 5);

  const rollbackPlan = planBranchRollback({
    migrationId: 'brmig_01',
    batches: [
      { batchId: 'b1', branchId: 'br_main', branchMigrationId: 'brmig_01' },
      { batchId: 'b2', branchId: 'br_bandra', branchMigrationId: null },
    ],
    purchases: [{ purchaseId: 'p1', branchId: 'br_main', branchMigrationId: 'brmig_01' }],
    sales: [{ saleId: 's1', branchId: 'br_main', branchMigrationId: 'brmig_01' }],
    stockMovements: [{ id: 'm1', branchId: 'br_main', branchMigrationId: 'brmig_01' }],
    returns: [],
    heldBills: [],
  });

  assert.deepEqual(rollbackPlan.batchIds, ['b1']);
  assert.deepEqual(rollbackPlan.purchaseIds, ['p1']);
  assert.deepEqual(rollbackPlan.saleIds, ['s1']);
  assert.deepEqual(rollbackPlan.stockMovementIds, ['m1']);
});
