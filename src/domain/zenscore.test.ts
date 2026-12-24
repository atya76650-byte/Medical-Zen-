import test from 'node:test';
import assert from 'node:assert/strict';
import { computeZenScore } from './zenscore.ts';
import type {
  Batch,
  Customer,
  InventoryAdjustment,
  OperatingExpense,
  Pharmacy,
  Sale,
  StockMovement,
  Supplier,
} from '../types/pharmacy.ts';

const REF_DATE = new Date('2026-12-24T10:00:00+05:30');

function makePharmacy(overrides: Partial<Pharmacy> = {}): Pharmacy {
  return {
    pharmacyId: 'p1',
    ownerUid: 'u1',
    name: 'Aarogya Pharmacy',
    addressLine: '12 MG Road',
    city: 'Jaipur',
    state: 'Rajasthan',
    pincode: '302001',
    phone: '+919876543210',
    gstin: '08AAAAA0000A1Z5',
    drugLicenceNo: 'RJ-JPR-12345',
    invoicePrefix: 'AP',
    nextInvoiceSeq: 1,
    financialYearStartMonth: 4,
    roundOffBill: true,
    requireScheduleHDetails: true,
    subscriptionStatus: 'trial',
    trialEndsAt: '2027-01-24T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeSale(overrides: Partial<Sale> = {}): Sale {
  return {
    saleId: 's1',
    pharmacyId: 'p1',
    invoiceNumber: 'AP/2026-27/00001',
    financialYear: '2026-27',
    customerName: 'Walk-in',
    customerPhone: '+919876543210',
    paymentMode: 'cash',
    paymentStatus: 'paid',
    subtotalPaise: 5000,
    discountPaise: 0,
    gstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 5000,
    collectedPaise: 5000,
    amountPaidPaise: 5000,
    creditDuePaise: 0,
    changePaise: 0,
    status: 'completed',
    shareToken: 'tok1',
    shareRevoked: false,
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Dolo 650',
        strengthSnapshot: '650mg',
        batchId: 'b1',
        batchNumberSnapshot: 'B1',
        expiryDateSnapshot: '2028-06-30',
        quantity: 1,
        unitPricePaise: 5000,
        costPricePaiseSnapshot: 3000,
        lineTotalPaise: 5000,
        gstPercent: 0,
        gstPaise: 0,
      },
    ],
    createdAt: '2026-12-15T10:00:00+05:30',
    updatedAt: '2026-12-15T10:00:00+05:30',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    customerId: 'c1',
    pharmacyId: 'p1',
    name: 'Anita Verma',
    phone: '+919876543210',
    creditBalancePaise: 0,
    totalSpentPaise: 5000,
    status: 'active',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeSupplier(overrides: Partial<Supplier> = {}): Supplier {
  return {
    supplierId: 'sup1',
    pharmacyId: 'p1',
    name: 'MedLink Distributors',
    payableBalancePaise: 0,
    totalPurchasedPaise: 100000,
    status: 'active',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeBatch(overrides: Partial<Batch> = {}): Batch {
  return {
    batchId: 'b1',
    batchKey: 'B1',
    pharmacyId: 'p1',
    productId: 'pr1',
    batchNumber: 'B1',
    expiryDate: '2028-06-30T18:29:59.999Z',
    quantityOnHand: 10,
    purchasePricePaise: 3000,
    sellingPricePaise: 5000,
    supplierName: 'MedLink Distributors',
    purchaseId: 'pur1',
    status: 'active',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeMovement(overrides: Partial<StockMovement> = {}): StockMovement {
  return {
    id: 'm_init',
    pharmacyId: 'p1',
    productId: 'pr1',
    batchId: 'b1',
    type: 'purchase_in',
    quantityDelta: 10,
    balanceAfter: 10,
    referenceType: 'purchase',
    referenceId: 'pur1',
    createdAt: '2026-12-01T00:00:00Z',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeExpense(overrides: Partial<OperatingExpense> = {}): OperatingExpense {
  return {
    expenseId: 'e1',
    pharmacyId: 'p1',
    expenseDate: '2026-12-10',
    category: 'rent',
    description: 'Monthly shop rent',
    amountPaise: 5000000, // High legitimate expense — must NEVER reduce ZenScore!
    paymentMode: 'bank_transfer',
    status: 'active',
    idempotencyKey: 'ek_zs',
    createdAt: '2026-12-10T10:00:00+05:30',
    updatedAt: '2026-12-10T10:00:00+05:30',
    createdByUid: 'u1',
    ...overrides,
  };
}

test('empty pharmacy returns insufficient_data and never awards an artificial 100', () => {
  const result = computeZenScore({
    pharmacy: makePharmacy(),
    sales: [],
    customers: [],
    suppliers: [],
    batches: [],
    adjustments: [],
    movements: [],
    expenses: [],
    referenceDate: REF_DATE,
  });

  assert.equal(result.status, 'insufficient_data');
  assert.equal(result.score, null);
  assert.equal(result.band, null);
  assert.equal(
    result.insufficientDataMessageEn,
    'ZenScore will become available when sufficient business records are available.'
  );
  assert.equal(result.dataCoveragePercent, 100);
});

test('failed core collection marks ZenScore unavailable instead of scoring zero', () => {
  const result = computeZenScore({
    pharmacy: makePharmacy(),
    sales: [makeSale()],
    customers: [makeCustomer()],
    suppliers: [makeSupplier()],
    batches: [makeBatch()],
    adjustments: [],
    movements: [],
    expenses: [makeExpense()],
    collectionStates: {
      sales: 'error',
    },
    referenceDate: REF_DATE,
  });

  assert.equal(result.status, 'unavailable');
  assert.equal(result.score, null);
  assert.ok(result.dataCoveragePercent < 100);
});

test('clean small-revenue pharmacy with high legitimate expenses achieves Excellent (100/100)', () => {
  const result = computeZenScore({
    pharmacy: makePharmacy(),
    sales: [makeSale({ totalPaise: 5000, subtotalPaise: 5000 })], // tiny ₹50 revenue!
    customers: [makeCustomer()],
    suppliers: [makeSupplier()],
    batches: [makeBatch()],
    adjustments: [],
    movements: [makeMovement()],
    expenses: [makeExpense({ amountPaise: 5000000 })], // large ₹50,000 legitimate rent!
    referenceDate: REF_DATE,
  });

  assert.equal(result.status, 'ready');
  assert.equal(result.score, 100);
  assert.equal(result.band, 'excellent');
  assert.equal(result.trend.length, 4);
  assert.equal(result.checklist.length, 0);
});

test('missing cost, overdue receivables, discrepancies, incomplete expenses, and expired stock lower respective categories', () => {
  const saleMissingCost = makeSale({
    saleId: 's_miss',
    customerId: 'c1',
    paymentMode: 'credit',
    paymentStatus: 'credit',
    collectedPaise: 0,
    amountPaidPaise: 0,
    creditDuePaise: 5000,
    creditRemainingPaise: 5000,
    creditDueDate: '2026-11-01',
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Item X',
        strengthSnapshot: '',
        batchId: 'b_expired',
        batchNumberSnapshot: 'EXP1',
        expiryDateSnapshot: '2026-10-31',
        quantity: 1,
        unitPricePaise: 5000,
        costPricePaiseSnapshot: 0,
        lineTotalPaise: 5000,
        gstPercent: 0,
        gstPaise: 0,
      },
    ],
  });

  const discrepancy: InventoryAdjustment = {
    adjustmentId: 'adj1',
    pharmacyId: 'p1',
    productId: 'pr1',
    productNameSnapshot: 'Item X',
    batchId: 'b_expired',
    batchNumberSnapshot: 'EXP1',
    previousQuantity: 10,
    adjustedQuantity: 8,
    quantityDelta: -2,
    reason: 'physical_count_mismatch',
    referenceDocument: 'REC-1',
    movementId: 'm1',
    adjustedByUid: 'u1',
    createdAt: '2026-12-18T10:00:00+05:30',
  };

  const incompleteExpense = makeExpense({
    description: 'x', // too short
  });

  const result = computeZenScore({
    pharmacy: makePharmacy({ gstin: '', drugLicenceNo: '' }),
    sales: [saleMissingCost],
    customers: [makeCustomer({ creditBalancePaise: 5000, phone: '' })],
    suppliers: [makeSupplier()],
    batches: [
      makeBatch({
        batchId: 'b_expired',
        expiryDate: '2026-10-31T18:29:59.999Z',
        quantityOnHand: 5,
        purchasePricePaise: 0,
      }),
    ],
    adjustments: [discrepancy],
    movements: [],
    expenses: [incompleteExpense],
    referenceDate: REF_DATE,
  });

  assert.equal(result.status, 'ready');
  assert.ok((result.score ?? 100) < 50);
  assert.equal(result.band, 'review_recommended');

  const byId = Object.fromEntries(result.categories.map((c) => [c.id, c.score]));
  assert.equal(byId.financial_completeness, 0);
  assert.equal(byId.receivables_management, 0);
  assert.ok((byId.accounting_reconciliation ?? 20) < 20);
  assert.equal(byId.expense_completeness, 0);
  assert.ok((byId.data_consistency ?? 20) < 20);
  assert.ok(result.checklist.length >= 4);
});

test('4-month historical trend computes previous-month delta and bilingual explanation', () => {
  const result = computeZenScore({
    pharmacy: makePharmacy(),
    sales: [
      makeSale({ saleId: 's_nov', createdAt: '2026-11-12T10:00:00+05:30' }),
      makeSale({
        saleId: 's_dec',
        createdAt: '2026-12-12T10:00:00+05:30',
        lines: [
          {
            productId: 'pr1',
            productNameSnapshot: 'Dolo',
            strengthSnapshot: '',
            batchId: 'b1',
            batchNumberSnapshot: 'B1',
            expiryDateSnapshot: '2028-06-30',
            quantity: 1,
            unitPricePaise: 5000,
            costPricePaiseSnapshot: 0, // Drops Dec score vs Nov
            lineTotalPaise: 5000,
            gstPercent: 0,
            gstPaise: 0,
          },
        ],
      }),
    ],
    customers: [makeCustomer()],
    suppliers: [makeSupplier()],
    batches: [makeBatch({ purchasePricePaise: 0 })],
    adjustments: [],
    movements: [makeMovement()],
    expenses: [],
    referenceDate: REF_DATE,
  });

  assert.equal(result.trend.length, 4);
  assert.equal(result.trend[2].monthKey, '2026-11');
  assert.equal(result.trend[3].monthKey, '2026-12');
  assert.equal(result.previousMonthScore, 100);
  assert.ok((result.scoreDelta ?? 0) < 0);
  assert.equal(result.deltaExplanationEn.includes('Decreased'), true);
  assert.equal(result.deltaExplanationHi.includes('कमी'), true);
});

test('pharmacy created in Dec 2026 never receives ZenScore for prior months before creation', () => {
  const result = computeZenScore({
    pharmacy: makePharmacy({ createdAt: '2026-12-01T00:00:00Z' }),
    sales: [makeSale({ createdAt: '2026-12-15T10:00:00+05:30' })],
    customers: [makeCustomer()],
    suppliers: [makeSupplier()],
    batches: [makeBatch()],
    adjustments: [],
    movements: [makeMovement()],
    expenses: [makeExpense()],
    referenceDate: REF_DATE,
  });

  assert.equal(result.status, 'ready');
  assert.equal(result.trend[0].status, 'insufficient_data');
  assert.equal(result.trend[0].score, null);
  assert.equal(result.trend[1].status, 'insufficient_data');
  assert.equal(result.trend[1].score, null);
  assert.equal(result.trend[2].status, 'insufficient_data');
  assert.equal(result.trend[2].score, null);
  assert.equal(result.previousMonthScore, null);
  assert.equal(result.scoreDelta, null);
});
