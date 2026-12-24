import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyValueReport,
  exportMonthlyValueReportCsv,
} from './monthlyValueReport.ts';
import type {
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  InventoryAdjustment,
  OperatingExpense,
  Sale,
} from '../types/pharmacy.ts';

const REF_DATE = new Date('2026-12-24T10:00:00+05:30');

test('monthly value report separates recovered, losses, exposure, and never fabricates avoided costs', () => {
  const customers: Customer[] = [
    {
      customerId: 'c1',
      pharmacyId: 'p1',
      name: 'Customer One',
      phone: '+919876543210',
      creditBalancePaise: 40000,
      totalSpentPaise: 100000,
      status: 'active',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
      createdByUid: 'u1',
    },
  ];

  const ledger: CustomerLedgerEntry[] = [
    {
      entryId: 'le_open',
      pharmacyId: 'p1',
      customerId: 'c1',
      entryType: 'sale_credit',
      amountDeltaPaise: 70000,
      balanceAfterPaise: 70000,
      referenceType: 'sale',
      referenceId: 's_nov',
      createdAt: '2026-11-20T10:00:00+05:30',
      createdByUid: 'u1',
    },
    {
      entryId: 'le_dec_pay',
      pharmacyId: 'p1',
      customerId: 'c1',
      entryType: 'payment',
      amountDeltaPaise: -30000,
      balanceAfterPaise: 40000,
      referenceType: 'customer_payment',
      referenceId: 'pay1',
      createdAt: '2026-12-10T10:00:00+05:30',
      createdByUid: 'u1',
    },
  ];

  const payments: CustomerPayment[] = [
    {
      paymentId: 'pay1',
      pharmacyId: 'p1',
      customerId: 'c1',
      customerNameSnapshot: 'Customer One',
      amountPaise: 30000,
      paymentMode: 'upi',
      idempotencyKey: 'k1',
      createdAt: '2026-12-10T10:00:00+05:30',
      createdByUid: 'u1',
    },
  ];

  const sales: Sale[] = [
    {
      saleId: 's_dec',
      pharmacyId: 'p1',
      invoiceNumber: 'MZ/2026-27/00010',
      financialYear: '2026-27',
      customerName: 'Walk-in',
      customerPhone: '+919876543210',
      paymentMode: 'cash',
      paymentStatus: 'paid',
      subtotalPaise: 200000,
      discountPaise: 0,
      gstPaise: 0,
      roundOffPaise: 0,
      totalPaise: 200000,
      collectedPaise: 200000,
      amountPaidPaise: 200000,
      creditDuePaise: 0,
      changePaise: 0,
      status: 'completed',
      shareToken: 'tok',
      shareRevoked: false,
      lines: [
        {
          productId: 'pr1',
          productNameSnapshot: 'Med A',
          strengthSnapshot: '',
          batchId: 'b1',
          batchNumberSnapshot: 'B1',
          expiryDateSnapshot: '2028-01-31',
          quantity: 2,
          unitPricePaise: 100000,
          costPricePaiseSnapshot: 60000,
          lineTotalPaise: 200000,
          gstPercent: 0,
          gstPaise: 0,
        },
      ],
      createdAt: '2026-12-15T10:00:00+05:30',
      updatedAt: '2026-12-15T10:00:00+05:30',
      createdByUid: 'u1',
    },
  ];

  const expenses: OperatingExpense[] = [
    {
      expenseId: 'e1',
      pharmacyId: 'p1',
      expenseDate: '2026-12-05',
      category: 'utilities',
      description: 'Electricity Bill',
      amountPaise: 15000,
      paymentMode: 'upi',
      status: 'active',
      idempotencyKey: 'ek1',
      createdAt: '2026-12-05T10:00:00+05:30',
      updatedAt: '2026-12-05T10:00:00+05:30',
      createdByUid: 'u1',
    },
  ];

  const adjustments: InventoryAdjustment[] = [
    {
      adjustmentId: 'adj1',
      pharmacyId: 'p1',
      productId: 'pr1',
      productNameSnapshot: 'Med A',
      batchId: 'b1',
      batchNumberSnapshot: 'B1',
      previousQuantity: 5,
      adjustedQuantity: 4,
      quantityDelta: -1,
      reason: 'damage',
      referenceDocument: 'DMG-1',
      movementId: 'm1',
      adjustedByUid: 'u1',
      createdAt: '2026-12-18T10:00:00+05:30',
    },
  ];

  const report = buildMonthlyValueReport({
    monthKey: '2026-12',
    sales,
    customers,
    customerLedger: ledger,
    customerPayments: payments,
    suppliers: [],
    adjustments,
    movements: [],
    expenses,
    batches: [
      {
        batchId: 'b1',
        batchKey: 'B1',
        pharmacyId: 'p1',
        productId: 'pr1',
        batchNumber: 'B1',
        expiryDate: '2028-01-31T18:29:59.999Z',
        quantityOnHand: 4,
        purchasePricePaise: 60000,
        sellingPricePaise: 100000,
        supplierName: 'Dist',
        purchaseId: 'pur1',
        status: 'active',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    completedAdminTaskCount: 3,
    resolvedDiscrepancyCount: 2,
    referenceDate: REF_DATE,
  });

  // Opening receivables derived accurately from ledger before 2026-12-01
  assert.equal(report.openingReceivablesPaise, 70000);
  assert.equal(report.closingReceivablesPaise, 40000);
  assert.equal(report.customerOutstandingCollectedPaise, 30000);
  assert.equal(report.actualRecoveredPaise, 30000);
  // Credit repayment MUST NOT inflate gross profit (200000 - 120000 = 80000)
  assert.equal(report.grossProfitPaise, 80000);
  // Confirmed loss is recorded write-off (1 * 60000)
  assert.equal(report.confirmedLossesPaise, 60000);
  // Avoided costs must remain explicitly null
  assert.equal(report.estimatedAvoidedCostsPaise, null);
  assert.equal(report.adminTasksCompletedCount, 3);
  assert.equal(report.discrepanciesResolvedCount, 2);
});

test('monthly report CSV export neutralizes formulas and supports English and Hindi with UTF-8 BOM', () => {
  const report = buildMonthlyValueReport({
    monthKey: '2026-12',
    sales: [],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    referenceDate: REF_DATE,
  });

  const csvEn = exportMonthlyValueReportCsv(report, 'en', '=SUM(A1:A5) Pharmacy');
  assert.equal(csvEn.startsWith('\uFEFF'), true);
  assert.equal(csvEn.includes("'=SUM(A1:A5) Pharmacy"), true);
  assert.equal(csvEn.includes('Not claimed'), true);

  const csvHi = exportMonthlyValueReportCsv(report, 'hi', 'आरोग्य मेडिकल');
  assert.equal(csvHi.startsWith('\uFEFF'), true);
  assert.equal(csvHi.includes('दिसंबर 2026'), true);
  assert.equal(csvHi.includes('आरोग्य मेडिकल'), true);
  assert.equal(csvHi.includes('दावा नहीं किया गया'), true);
});
