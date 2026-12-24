import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePeriodComparison,
  computeZenShieldSummary,
  resolveZenShieldDateRange,
} from './zenshield.ts';
import type {
  Batch,
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  InventoryAdjustment,
  OperatingExpense,
  ReturnRecord,
  Sale,
  StockMovement,
  Supplier,
} from '../types/pharmacy.ts';

const REF_DATE = new Date('2026-12-24T10:00:00+05:30'); // 24 Dec 2026, 10:00 AM IST

function makeSale(overrides: Partial<Sale> = {}): Sale {
  return {
    saleId: 's1',
    pharmacyId: 'p1',
    invoiceNumber: 'MZ/2026-27/00001',
    financialYear: '2026-27',
    customerName: 'Rahul',
    customerPhone: '+919876543210',
    paymentMode: 'cash',
    paymentStatus: 'paid',
    subtotalPaise: 112000,
    discountPaise: 0,
    gstPaise: 12000,
    roundOffPaise: 0,
    totalPaise: 112000,
    collectedPaise: 112000,
    amountPaidPaise: 112000,
    creditDuePaise: 0,
    changePaise: 0,
    status: 'completed',
    shareToken: 'tok1',
    shareRevoked: false,
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Amoxicillin',
        strengthSnapshot: '500mg',
        batchId: 'b1',
        batchNumberSnapshot: 'B1',
        expiryDateSnapshot: '2028-01-31',
        quantity: 10,
        unitPricePaise: 11200,
        costPricePaiseSnapshot: 7000,
        lineTotalPaise: 112000,
        gstPercent: 12,
        gstPaise: 12000,
      },
    ],
    createdAt: '2026-12-20T09:00:00+05:30',
    updatedAt: '2026-12-20T09:00:00+05:30',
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
    expiryDate: '2028-01-31T18:29:59.999Z',
    quantityOnHand: 20,
    purchasePricePaise: 7000,
    sellingPricePaise: 11200,
    supplierName: 'PharmaDist',
    purchaseId: 'pur1',
    status: 'active',
    createdAt: '2026-12-01T09:00:00+05:30',
    updatedAt: '2026-12-01T09:00:00+05:30',
    ...overrides,
  };
}

test('empty account returns clean zeros without fabricated losses or margins', () => {
  const summary = computeZenShieldSummary({
    sales: [],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    batches: [],
    referenceDate: REF_DATE,
    dateBounds: resolveZenShieldDateRange('30days', undefined, undefined, REF_DATE),
  });

  assert.equal(summary.receivablesPaise, 0);
  assert.equal(summary.overdueReceivablesPaise, 0);
  assert.equal(summary.supplierPayablesPaise, 0);
  assert.equal(summary.supplierCreditsPaise, 0);
  assert.equal(summary.revenuePaise, 0);
  assert.equal(summary.cashCollectionPaise, 0);
  assert.equal(summary.operatingExpensesPaise, 0);
  assert.equal(summary.confirmedLossesPaise, 0);
  assert.equal(summary.estimatedExposurePaise, 0);
  assert.equal(summary.grossProfitPaise, null);
  assert.equal(summary.costCoverageStatus, 'no_sales');
  assert.equal(summary.comparisons.revenue.percentChange, null);
  assert.equal(summary.attentionTasksCount, 0);
});

test('missing cost information does not fabricate 70% cost or ₹50 write-off values', () => {
  const saleWithoutCost = makeSale({
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Mystery Item',
        strengthSnapshot: '',
        batchId: 'b_nocost',
        batchNumberSnapshot: 'NC1',
        expiryDateSnapshot: '2028-01-31',
        quantity: 2,
        unitPricePaise: 10000,
        costPricePaiseSnapshot: 0,
        lineTotalPaise: 20000,
        gstPercent: 0,
        gstPaise: 0,
      },
    ],
    totalPaise: 20000,
    subtotalPaise: 20000,
    gstPaise: 0,
    collectedPaise: 20000,
    amountPaidPaise: 20000,
  });

  const adjNoCost: InventoryAdjustment = {
    adjustmentId: 'adj_nc',
    pharmacyId: 'p1',
    productId: 'pr1',
    productNameSnapshot: 'Mystery Item',
    batchId: 'b_nocost',
    batchNumberSnapshot: 'NC1',
    previousQuantity: 10,
    adjustedQuantity: 5,
    quantityDelta: -5,
    reason: 'expired_stock',
    referenceDocument: 'EXP-NC',
    movementId: 'm1',
    adjustedByUid: 'u1',
    createdAt: '2026-12-20T10:00:00+05:30',
  };

  const summary = computeZenShieldSummary({
    sales: [saleWithoutCost],
    batches: [makeBatch({ batchId: 'b_nocost', purchasePricePaise: 0, quantityOnHand: 5 })],
    customers: [],
    suppliers: [],
    adjustments: [adjNoCost],
    movements: [],
    expenses: [],
    referenceDate: REF_DATE,
    dateBounds: resolveZenShieldDateRange('30days', undefined, undefined, REF_DATE),
  });

  assert.equal(summary.costCoverageStatus, 'unavailable');
  assert.equal(summary.grossProfitPaise, null);
  assert.equal(summary.missingCostLinesCount, 1);
  // Must NOT multiply 5 * 5000 paise!
  assert.equal(summary.writeOffsPaise, 0);
  assert.equal(summary.unvaluedWriteOffCount, 1);
  assert.equal(summary.attentionTasks.some((t) => t.id === 'missing_cost_data'), true);
});

test('partial cost data computes gross profit only on lines with reliable cost', () => {
  const sale = makeSale({
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Known Cost Med',
        strengthSnapshot: '500mg',
        batchId: 'b1',
        batchNumberSnapshot: 'B1',
        expiryDateSnapshot: '2028-01-31',
        quantity: 5,
        unitPricePaise: 10000,
        costPricePaiseSnapshot: 6000,
        lineTotalPaise: 50000,
        gstPercent: 0,
        gstPaise: 0,
      },
      {
        productId: 'pr2',
        productNameSnapshot: 'Unknown Cost Med',
        strengthSnapshot: '100mg',
        batchId: 'b2',
        batchNumberSnapshot: 'B2',
        expiryDateSnapshot: '2028-01-31',
        quantity: 5,
        unitPricePaise: 10000,
        costPricePaiseSnapshot: 0,
        lineTotalPaise: 50000,
        gstPercent: 0,
        gstPaise: 0,
      },
    ],
    totalPaise: 100000,
    subtotalPaise: 100000,
    gstPaise: 0,
    collectedPaise: 100000,
    amountPaidPaise: 100000,
  });

  const summary = computeZenShieldSummary({
    sales: [sale],
    batches: [makeBatch({ batchId: 'b1', purchasePricePaise: 6000 }), makeBatch({ batchId: 'b2', purchasePricePaise: 0 })],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    referenceDate: REF_DATE,
    dateBounds: resolveZenShieldDateRange('30days', undefined, undefined, REF_DATE),
  });

  assert.equal(summary.costCoverageStatus, 'partial');
  assert.equal(summary.missingCostLinesCount, 1);
  // Only known-cost line: 50000 rev - (5 * 6000) cost = 20000 paise
  assert.equal(summary.grossProfitPaise, 20000);
});

test('refunds and reversed repayments reduce revenue, cash collection, and recovered amounts accurately', () => {
  const sale = makeSale({
    totalPaise: 100000,
    subtotalPaise: 100000,
    gstPaise: 0,
    collectedPaise: 60000,
    amountPaidPaise: 60000,
    creditDuePaise: 40000,
    paymentMode: 'split',
    paymentComponents: [
      { mode: 'cash', amountPaise: 60000 },
      { mode: 'credit', amountPaise: 40000 },
    ],
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Amoxicillin',
        strengthSnapshot: '500mg',
        batchId: 'b1',
        batchNumberSnapshot: 'B1',
        expiryDateSnapshot: '2028-01-31',
        quantity: 10,
        unitPricePaise: 10000,
        costPricePaiseSnapshot: 7000,
        lineTotalPaise: 100000,
        gstPercent: 0,
        gstPaise: 0,
      },
    ],
  });

  const cashRefund: ReturnRecord = {
    returnId: 'ret1',
    pharmacyId: 'p1',
    type: 'sales_return',
    referenceId: 's1',
    reason: 'Wrong pack',
    totalPaise: 20000,
    taxAdjustedPaise: 0,
    refundMode: 'cash',
    inspectionStatus: 'inspected',
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Amoxicillin',
        batchId: 'b1',
        batchNumberSnapshot: 'B1',
        quantity: 2,
        unitPricePaise: 10000,
        lineTotalPaise: 20000,
        disposition: 'restockable',
        inspectionOutcome: 'restocked',
      },
    ],
    idempotencyKey: 'rk1',
    createdAt: '2026-12-21T11:00:00+05:30',
    createdByUid: 'u1',
  };

  const creditAdjReturn: ReturnRecord = {
    returnId: 'ret2',
    pharmacyId: 'p1',
    type: 'sales_return',
    referenceId: 's1',
    reason: 'Damaged strip',
    totalPaise: 10000,
    taxAdjustedPaise: 0,
    refundMode: 'credit_adjustment',
    inspectionStatus: 'inspected',
    lines: [
      {
        productId: 'pr1',
        productNameSnapshot: 'Amoxicillin',
        batchId: 'b1',
        batchNumberSnapshot: 'B1',
        quantity: 1,
        unitPricePaise: 10000,
        lineTotalPaise: 10000,
        disposition: 'written_off',
        inspectionOutcome: 'written_off',
      },
    ],
    idempotencyKey: 'rk2',
    createdAt: '2026-12-22T11:00:00+05:30',
    createdByUid: 'u1',
  };

  const payment: CustomerPayment = {
    paymentId: 'pay1',
    pharmacyId: 'p1',
    customerId: 'c1',
    customerNameSnapshot: 'Rahul',
    amountPaise: 30000,
    paymentMode: 'upi',
    idempotencyKey: 'pk1',
    createdAt: '2026-12-22T14:00:00+05:30',
    createdByUid: 'u1',
  };

  const reversal: CustomerLedgerEntry = {
    entryId: 'rev1',
    pharmacyId: 'p1',
    customerId: 'c1',
    entryType: 'repayment_reversal',
    amountDeltaPaise: 10000,
    balanceAfterPaise: 20000,
    referenceType: 'customer_payment',
    referenceId: 'pay1',
    createdAt: '2026-12-23T14:00:00+05:30',
    createdByUid: 'u1',
  };

  const summary = computeZenShieldSummary({
    sales: [sale],
    batches: [makeBatch({ purchasePricePaise: 7000 })],
    customers: [],
    customerPayments: [payment],
    customerLedger: [reversal],
    suppliers: [],
    returns: [cashRefund, creditAdjReturn],
    adjustments: [],
    movements: [],
    expenses: [],
    referenceDate: REF_DATE,
    dateBounds: resolveZenShieldDateRange('7days', undefined, undefined, REF_DATE),
  });

  // Net revenue: 100000 - (20000 + 10000) = 70000
  assert.equal(summary.revenuePaise, 70000);
  // Net cash: 60000 upfront + 30000 receipt - 10000 reversal - 20000 cash refund = 60000
  // (credit_adjustment return of 10000 does NOT reduce cash)
  assert.equal(summary.cashCollectionPaise, 60000);
  // Net recovered Udhaar: 30000 - 10000 = 20000
  assert.equal(summary.recoveredUdhaarPaise, 20000);
  // Non-restockable written-off return adds 1 * 7000 = 7000 confirmed loss
  assert.equal(summary.confirmedLossesPaise, 7000);
  assert.equal(summary.nonRestockableReturnLossPaise, 7000);
});

test('prevents double counting across receivables, confirmed losses, exposure, and operating expenses', () => {
  const overdueSale = makeSale({
    saleId: 's_old',
    customerId: 'c1',
    paymentMode: 'credit',
    paymentStatus: 'credit',
    totalPaise: 50000,
    subtotalPaise: 50000,
    gstPaise: 0,
    collectedPaise: 0,
    amountPaidPaise: 0,
    creditDuePaise: 50000,
    creditRemainingPaise: 50000,
    creditDueDate: '2026-11-10',
    createdAt: '2026-10-10T10:00:00+05:30',
  });

  const customer: Customer = {
    customerId: 'c1',
    pharmacyId: 'p1',
    name: 'Overdue Amit',
    phone: '+919876543210',
    creditBalancePaise: 50000,
    totalSpentPaise: 50000,
    status: 'active',
    createdAt: '2026-10-10T10:00:00+05:30',
    updatedAt: '2026-10-10T10:00:00+05:30',
    createdByUid: 'u1',
  };

  const suppliers: Supplier[] = [
    {
      supplierId: 'sup1',
      pharmacyId: 'p1',
      name: 'Creditor Dist',
      payableBalancePaise: 40000,
      totalPurchasedPaise: 40000,
      status: 'active',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      createdByUid: 'u1',
    },
    {
      supplierId: 'sup2',
      pharmacyId: 'p1',
      name: 'Advance Credit Dist',
      payableBalancePaise: -15000,
      totalPurchasedPaise: 25000,
      status: 'active',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      createdByUid: 'u1',
    },
  ];

  const writeOffAdj: InventoryAdjustment = {
    adjustmentId: 'adj1',
    pharmacyId: 'p1',
    productId: 'pr1',
    productNameSnapshot: 'Amoxicillin',
    batchId: 'b1',
    batchNumberSnapshot: 'B1',
    previousQuantity: 20,
    adjustedQuantity: 18,
    quantityDelta: -2,
    reason: 'damage',
    referenceDocument: 'DMG-1',
    movementId: 'm1',
    adjustedByUid: 'u1',
    createdAt: '2026-12-20T10:00:00+05:30',
  };

  const expiredBatch = makeBatch({
    batchId: 'b_exp',
    expiryDate: '2026-11-30T18:29:59.999Z', // already expired on 24 Dec 2026
    quantityOnHand: 4,
    purchasePricePaise: 5000,
    status: 'active',
  });

  const rentExpense: OperatingExpense = {
    expenseId: 'exp1',
    pharmacyId: 'p1',
    expenseDate: '2026-12-15',
    category: 'rent',
    description: 'Shop Rent',
    amountPaise: 2000000,
    paymentMode: 'bank_transfer',
    status: 'active',
    idempotencyKey: 'ek1',
    createdAt: '2026-12-15T10:00:00+05:30',
    updatedAt: '2026-12-15T10:00:00+05:30',
    createdByUid: 'u1',
  };

  const voidedExpense: OperatingExpense = {
    ...rentExpense,
    expenseId: 'exp_void',
    amountPaise: 999999,
    status: 'voided',
  };

  const summary = computeZenShieldSummary({
    sales: [overdueSale],
    batches: [makeBatch({ batchId: 'b1', purchasePricePaise: 7000 }), expiredBatch],
    customers: [customer],
    suppliers,
    adjustments: [writeOffAdj],
    movements: [],
    expenses: [rentExpense, voidedExpense],
    referenceDate: REF_DATE,
    dateBounds: resolveZenShieldDateRange('30days', undefined, undefined, REF_DATE),
  });

  assert.equal(summary.receivablesPaise, 50000);
  assert.equal(summary.overdueReceivablesPaise, 50000);
  assert.equal(summary.supplierPayablesPaise, 40000);
  assert.equal(summary.supplierCreditsPaise, 15000);
  // Confirmed loss is strictly the 2 damaged units * 7000 = 14000 (NOT rent, NOT overdue receivable!)
  assert.equal(summary.confirmedLossesPaise, 14000);
  // Estimated exposure is strictly the 4 expired active units on hand * 5000 = 20000 (NOT overdue receivable!)
  assert.equal(summary.estimatedExposurePaise, 20000);
  assert.equal(summary.operatingExpensesPaise, 2000000);
});

test('permission errors return null instead of misleading zero values', () => {
  const summary = computeZenShieldSummary({
    sales: [],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    batches: [],
    collectionStates: {
      sales: 'permission_denied',
      customers: 'permission_denied',
      suppliers: 'loaded',
      operatingExpenses: 'error',
      batches: 'loaded',
      returns: 'loaded',
      customerPayments: 'loaded',
      inventoryAdjustments: 'loaded',
      stockMovements: 'loaded',
    },
    referenceDate: REF_DATE,
    dateBounds: resolveZenShieldDateRange('30days', undefined, undefined, REF_DATE),
  });

  assert.equal(summary.revenuePaise, null);
  assert.equal(summary.receivablesPaise, null);
  assert.equal(summary.overdueReceivablesPaise, null);
  assert.equal(summary.operatingExpensesPaise, null);
  assert.equal(summary.cashCollectionPaise, null);
  assert.equal(summary.grossProfitPaise, null);
  // Unaffected collection remains available
  assert.equal(summary.supplierPayablesPaise, 0);
});

test('Asia/Kolkata date boundaries classify late-night UTC timestamps accurately', () => {
  // 2026-12-23T19:00:00Z is 2026-12-24T00:30:00+05:30 (24 Dec in IST!)
  const lateNightIstSale = makeSale({
    saleId: 's_ist',
    createdAt: '2026-12-23T19:00:00.000Z',
    totalPaise: 50000,
    subtotalPaise: 50000,
    gstPaise: 0,
    collectedPaise: 50000,
    amountPaidPaise: 50000,
  });

  // 2026-12-23T18:00:00Z is 2026-12-23T23:30:00+05:30 (23 Dec in IST!)
  const prevDayIstSale = makeSale({
    saleId: 's_prev',
    createdAt: '2026-12-23T18:00:00.000Z',
    totalPaise: 25000,
    subtotalPaise: 25000,
    gstPaise: 0,
    collectedPaise: 25000,
    amountPaidPaise: 25000,
  });

  const bounds = resolveZenShieldDateRange('custom', '2026-12-24', '2026-12-24', REF_DATE);
  const summary = computeZenShieldSummary({
    sales: [lateNightIstSale, prevDayIstSale],
    batches: [makeBatch()],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    referenceDate: REF_DATE,
    dateBounds: bounds,
  });

  // Current period (24 Dec IST) gets 50000; previous period (23 Dec IST) gets 25000 -> +100%
  assert.equal(summary.revenuePaise, 50000);
  assert.equal(summary.comparisons.revenue.previousValue, 25000);
  assert.equal(summary.comparisons.revenue.percentChange, 100);
});

test('computePeriodComparison handles zero and negative baselines safely', () => {
  const fromZero = computePeriodComparison(5000, 0);
  assert.equal(fromZero.deltaValue, 5000);
  assert.equal(fromZero.percentChange, null);
  assert.equal(fromZero.direction, 'up');

  const decrease = computePeriodComparison(7500, 10000);
  assert.equal(decrease.percentChange, -25);
  assert.equal(decrease.direction, 'down');

  const unavailable = computePeriodComparison(null, 10000);
  assert.equal(unavailable.percentChange, null);
  assert.equal(unavailable.direction, 'unavailable');
});
