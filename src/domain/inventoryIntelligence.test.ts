import assert from 'node:assert/strict';
import test from 'node:test';
import type { Batch, Product, Purchase, Sale, Supplier } from '../types/pharmacy.ts';
import {
  buildBusinessInsightsReport,
  computeSmartReorderSuggestions,
  computeSupplierDelayMetrics,
  evaluateProductCompleteness,
} from './inventoryIntelligence.ts';

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    productId: 'prod_1',
    pharmacyId: 'ph_1',
    name: 'Dolo 650',
    genericName: 'Paracetamol',
    strength: '650 mg',
    dosageForm: 'tablet',
    manufacturer: 'Micro Labs',
    packSize: '15 tablets per strip',
    unitsPerPack: 15,
    baseUnit: 'tablet',
    packConfigConfirmed: true,
    mrpPaise: 3400,
    gstPercent: 12,
    hsnCode: '30049099',
    taxCategory: 'taxable',
    isScheduleH: false,
    lowStockThreshold: 15,
    minStockUnits: 20,
    maxStockUnits: 150,
    status: 'active',
    source: 'pharmacy_entered',
    verified: true,
    verifiedByUid: 'uid_owner',
    verifiedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    createdByUid: 'uid_owner',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<Batch> = {}): Batch {
  return {
    batchId: 'batch_1',
    batchKey: 'B1',
    pharmacyId: 'ph_1',
    branchId: 'br_1',
    productId: 'prod_1',
    batchNumber: 'B001',
    expiryDate: '2027-06-30T18:29:59.999Z',
    quantityOnHand: 10,
    purchasePricePaise: 200,
    sellingPricePaise: 250,
    supplierName: 'MedDist',
    supplierId: 'sup_1',
    purchaseId: 'pur_1',
    status: 'active',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  };
}

test('evaluateProductCompleteness flags missing fields accurately', () => {
  const incomplete = makeProduct({
    genericName: '',
    strength: 'Standard',
    manufacturer: '',
    packConfigConfirmed: false,
    hsnCode: null,
  });
  const audit = evaluateProductCompleteness(incomplete, []);
  const keys = audit.missingFields.map((m) => m.key);
  assert.ok(keys.includes('genericName'));
  assert.ok(keys.includes('strength'));
  assert.ok(keys.includes('packConfigConfirmed'));
  assert.ok(keys.includes('barcode'));
  assert.equal(audit.isIncomplete, true);

  const complete = makeProduct();
  const auditOk = evaluateProductCompleteness(complete, [
    { productId: 'prod_1', barcode: '8901234567890' },
  ]);
  assert.equal(auditOk.isIncomplete, false);
  assert.equal(auditOk.completenessPercent, 100);
});

test('computeSupplierDelayMetrics detects recurring delays only with >= 2 dated GRNs', () => {
  const suppliers: Supplier[] = [
    {
      supplierId: 'sup_1',
      pharmacyId: 'ph_1',
      name: 'MedDist',
      leadTimeDays: 3,
      payableBalancePaise: 0,
      totalPurchasedPaise: 0,
      status: 'active',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdByUid: 'u1',
    },
  ];
  const purchases: Purchase[] = [
    {
      purchaseId: 'p1',
      pharmacyId: 'ph_1',
      branchId: 'br_1',
      supplierId: 'sup_1',
      supplierName: 'MedDist',
      supplierInvoiceNo: 'INV1',
      purchaseDate: '2026-11-01',
      receivedDate: '2026-11-08', // 7 days vs 3d SLA
      status: 'posted',
      idempotencyKey: 'k1',
      totalPaise: 1000,
      lines: [],
      createdAt: '2026-11-08T10:00:00.000Z',
      updatedAt: '2026-11-08T10:00:00.000Z',
      createdByUid: 'u1',
    },
    {
      purchaseId: 'p2',
      pharmacyId: 'ph_1',
      branchId: 'br_1',
      supplierId: 'sup_1',
      supplierName: 'MedDist',
      supplierInvoiceNo: 'INV2',
      purchaseDate: '2026-12-01',
      receivedDate: '2026-12-09', // 8 days vs 3d SLA
      status: 'posted',
      idempotencyKey: 'k2',
      totalPaise: 1000,
      lines: [],
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const report = computeSupplierDelayMetrics({ purchases, suppliers, branchId: 'br_1' });
  assert.equal(report.hasSufficientData, true);
  assert.equal(report.metrics[0].isRecurringDelay, true);
  assert.equal(report.metrics[0].delayedGrnCount, 2);
});

test('computeSmartReorderSuggestions gates seasonal weighting on >= 90d data and requires Owner approval', () => {
  const refDate = new Date('2026-12-18T12:00:00.000Z');
  const prod = makeProduct({ minStockUnits: 15, maxStockUnits: 120 });
  const batch = makeBatch({ quantityOnHand: 5 });

  // Short-history scenario (< 90d) should say insufficient_data
  const shortSales: Sale[] = [
    {
      saleId: 's1',
      pharmacyId: 'ph_1',
      branchId: 'br_1',
      invoiceNumber: 'MZ/26-27/1',
      financialYear: '2026-27',
      customerName: null,
      customerPhone: null,
      subtotalPaise: 5000,
      discountPaise: 0,
      gstPaise: 536,
      roundOffPaise: 0,
      totalPaise: 5000,
      paymentMode: 'cash',
      amountPaidPaise: 5000,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok1',
      shareRevoked: false,
      lines: [
        {
          productId: 'prod_1',
          productNameSnapshot: 'Dolo 650',
          strengthSnapshot: '650 mg',
          batchId: 'batch_1',
          batchNumberSnapshot: 'B001',
          expiryDateSnapshot: '2027-06-30',
          quantity: 20,
          unitPricePaise: 250,
          lineTotalPaise: 5000,
          gstPercent: 12,
          gstPaise: 536,
          costPricePaiseSnapshot: 200,
        },
      ],
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      createdByUid: 'u1',
    },
  ];

  const shortResult = computeSmartReorderSuggestions({
    products: [prod],
    batches: [batch],
    sales: shortSales,
    purchases: [],
    suppliers: [],
    branchId: 'br_1',
    referenceDate: refDate,
  });

  assert.equal(shortResult.length, 1);
  assert.equal(shortResult[0].seasonalStatus, 'insufficient_data');
  assert.equal(shortResult[0].requiresOwnerApproval, true);
  assert.ok(shortResult[0].evidence.length >= 5);

  const insights = buildBusinessInsightsReport({
    branchLabel: 'Main Branch',
    rangeLabel: 'This Month',
    products: [prod],
    batches: [batch],
    sales: shortSales,
    purchases: [],
    suppliers: [],
    todaySalesPaise: 0,
    periodNetSalesInclTaxPaise: 5000,
    grossMarginPercent: 20,
    branchId: 'br_1',
    referenceDate: refDate,
  });

  assert.equal(insights.cards.length, 6);
  const delayCard = insights.cards.find((c) => c.category === 'supplier_delays');
  assert.equal(delayCard?.dataStatus, 'insufficient_data');
  assert.equal((insights.sanitizedAiPayload as any).customerName, undefined);
});
