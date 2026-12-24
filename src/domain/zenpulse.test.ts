import test from 'node:test';
import assert from 'node:assert/strict';
import {
  answerZenPulseQuery,
  buildZenPulseBriefing,
  classifyZenPulseIntent,
  getYesterdayIstDateString,
} from './zenpulse.ts';
import type {
  Customer,
  OperatingExpense,
  Sale,
  Supplier,
} from '../types/pharmacy.ts';

const REF_DATE = new Date('2026-12-24T10:00:00+05:30'); // 24 Dec 2026, 10:00 AM IST

function makeSale(overrides: Partial<Sale> = {}): Sale {
  return {
    saleId: 's1',
    pharmacyId: 'p1',
    invoiceNumber: 'MZ/2026-27/00001',
    financialYear: '2026-27',
    customerName: 'Secret Patient Sharma',
    customerPhone: '+919988776655',
    paymentMode: 'cash',
    paymentStatus: 'paid',
    subtotalPaise: 100000,
    discountPaise: 0,
    gstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 100000,
    collectedPaise: 100000,
    amountPaidPaise: 100000,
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
        unitPricePaise: 10000,
        costPricePaiseSnapshot: 7000,
        lineTotalPaise: 100000,
        gstPercent: 0,
        gstPaise: 0,
      },
    ],
    createdAt: '2026-12-23T11:30:00+05:30', // Yesterday IST
    updatedAt: '2026-12-23T11:30:00+05:30',
    createdByUid: 'u1',
    ...overrides,
  };
}

function makeExpense(overrides: Partial<OperatingExpense> = {}): OperatingExpense {
  return {
    expenseId: 'e1',
    pharmacyId: 'p1',
    expenseDate: '2026-12-20',
    category: 'rent',
    description: 'Shop Rent December',
    amountPaise: 200000,
    paymentMode: 'bank_transfer',
    status: 'active',
    idempotencyKey: 'ek_zp',
    createdAt: '2026-12-20T10:00:00+05:30',
    updatedAt: '2026-12-20T10:00:00+05:30',
    createdByUid: 'u1',
    ...overrides,
  };
}

test('getYesterdayIstDateString computes Asia/Kolkata previous day correctly near midnight UTC', () => {
  // 2026-12-24 00:30 AM IST == 2026-12-23 19:00 UTC
  const earlyIst = new Date('2026-12-23T19:00:00.000Z');
  assert.equal(getYesterdayIstDateString(earlyIst), '2026-12-23');
});

test('empty workspace yields clean briefing without fabricated insights or activity', () => {
  const briefing = buildZenPulseBriefing({
    ownerDisplayName: 'Ramesh Gupta',
    sales: [],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    batches: [],
    referenceDate: REF_DATE,
  });

  assert.equal(briefing.hasAnyBusinessData, false);
  assert.equal(briefing.selectedDateIst, '2026-12-23');
  assert.equal(briefing.ownerGreetingEn, 'Good morning, Ramesh');
  assert.equal(briefing.ownerGreetingHi, 'सुप्रभात, Ramesh');
  assert.equal(briefing.dayMetrics.revenuePaise, 0);
  assert.equal(briefing.dayMetrics.completedInvoicesCount, 0);
  assert.equal(briefing.dayMetrics.grossProfitPaise, null);
  assert.equal(briefing.insights[0].id, 'new_workspace');
  assert.equal(briefing.topInsights.length, 1);
});

test('briefing calculates yesterday metrics, month-over-month expenses, overdue credit, and supplier credits', () => {
  const sales: Sale[] = [
    makeSale({ saleId: 's_yest1', totalPaise: 150000, subtotalPaise: 150000, collectedPaise: 150000, amountPaidPaise: 150000 }),
    makeSale({
      saleId: 's_yest_cancelled',
      status: 'cancelled',
      totalPaise: 999999,
      collectedPaise: 0,
      amountPaidPaise: 0,
    }),
    makeSale({
      saleId: 's_overdue',
      customerId: 'c1',
      paymentMode: 'credit',
      paymentStatus: 'credit',
      totalPaise: 50000,
      subtotalPaise: 50000,
      collectedPaise: 0,
      amountPaidPaise: 0,
      creditDuePaise: 50000,
      creditRemainingPaise: 50000,
      creditDueDate: '2026-11-15',
      createdAt: '2026-10-15T10:00:00+05:30',
    }),
  ];

  const customers: Customer[] = [
    {
      customerId: 'c1',
      pharmacyId: 'p1',
      name: 'Confidential Customer Name',
      phone: '+919876543210',
      creditBalancePaise: 50000,
      totalSpentPaise: 50000,
      status: 'active',
      createdAt: '2026-10-15T10:00:00+05:30',
      updatedAt: '2026-10-15T10:00:00+05:30',
      createdByUid: 'u1',
    },
  ];

  const suppliers: Supplier[] = [
    {
      supplierId: 'sup1',
      pharmacyId: 'p1',
      name: 'Dist One',
      payableBalancePaise: -30000,
      totalPurchasedPaise: 100000,
      status: 'active',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      createdByUid: 'u1',
    },
  ];

  const expenses: OperatingExpense[] = [
    makeExpense({ expenseId: 'e_dec', expenseDate: '2026-12-10', amountPaise: 300000 }),
    makeExpense({ expenseId: 'e_nov', expenseDate: '2026-11-10', amountPaise: 200000 }),
  ];

  const briefing = buildZenPulseBriefing({
    sales,
    customers,
    suppliers,
    adjustments: [],
    movements: [],
    expenses,
    batches: [],
    referenceDate: REF_DATE,
  });

  // Yesterday excludes cancelled bill
  assert.equal(briefing.dayMetrics.revenuePaise, 150000);
  assert.equal(briefing.dayMetrics.completedInvoicesCount, 1);
  assert.equal(briefing.balances.overdueReceivablesPaise, 50000);
  assert.equal(briefing.balances.supplierCreditsPaise, 30000);

  const ids = briefing.insights.map((i) => i.id);
  assert.equal(ids.includes('overdue_receivables'), true);
  assert.equal(ids.includes('expenses_exceeded_prev_month'), true);
  assert.equal(ids.includes('supplier_credits_unreconciled'), true);

  // Sanitized AI aggregate must contain ZERO customer names, phone numbers, or line-level PII
  const serializedAi = JSON.stringify(briefing.sanitizedAiAggregate);
  assert.equal(serializedAi.includes('Confidential Customer Name'), false);
  assert.equal(serializedAi.includes('Secret Patient Sharma'), false);
  assert.equal(serializedAi.includes('9876543210'), false);
  assert.equal(serializedAi.includes('9988776655'), false);
});

test('sync failures return null values and unavailable labels instead of fabricated zeros', () => {
  const briefing = buildZenPulseBriefing({
    sales: [],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    batches: [],
    hasGlobalSyncError: true,
    collectionStates: {
      sales: 'error',
      customers: 'error',
      operatingExpenses: 'error',
    },
    referenceDate: REF_DATE,
  });

  assert.equal(briefing.hasSyncIssues, true);
  assert.equal(briefing.dayMetrics.revenuePaise, null);
  assert.equal(briefing.dayMetrics.completedInvoicesCount, null);
  const ans = answerZenPulseQuery('What was my revenue yesterday?', briefing);
  assert.equal(ans.answerEn.includes('Unavailable'), true);
  assert.equal(ans.answerHi.includes('उपलब्ध नहीं'), true);
});

test('bilingual EN/HI/Hinglish intent classifier handles all supported queries accurately', () => {
  assert.equal(classifyZenPulseIntent('What was my revenue yesterday?'), 'revenue_yesterday');
  assert.equal(classifyZenPulseIntent('कल मेरा रेवेन्यू कितना था?'), 'revenue_yesterday');
  assert.equal(classifyZenPulseIntent('How much money is outstanding?'), 'outstanding_receivables');
  assert.equal(classifyZenPulseIntent('कुल कितना पैसा बकाया है?'), 'outstanding_receivables');
  assert.equal(classifyZenPulseIntent('kitna baki paisa hai'), 'outstanding_receivables');
  assert.equal(classifyZenPulseIntent('What were my expenses this month?'), 'expenses_month');
  assert.equal(classifyZenPulseIntent('इस महीने मेरे खर्च कितने रहे?'), 'expenses_month');
  assert.equal(classifyZenPulseIntent('How many invoices were generated this week?'), 'invoices_week');
  assert.equal(classifyZenPulseIntent('इस सप्ताह कितने बिल बने?'), 'invoices_week');
  assert.equal(classifyZenPulseIntent('How does this month compare with last month?'), 'month_comparison');
  assert.equal(classifyZenPulseIntent('इस महीने की पिछले महीने से तुलना कैसी है?'), 'month_comparison');
  assert.equal(classifyZenPulseIntent('Which financial records require reconciliation?'), 'reconciliation');
  assert.equal(classifyZenPulseIntent('किन वित्तीय रिकॉर्ड का मिलान बाकी है?'), 'reconciliation');
  assert.equal(classifyZenPulseIntent('What is my gross profit?'), 'gross_profit');
  assert.equal(classifyZenPulseIntent('supplier credit kitna hai'), 'supplier_credits');
  assert.equal(classifyZenPulseIntent('What is the weather tomorrow?'), 'unknown');
});

test('answerZenPulseQuery returns exact numbers with zero prior-month baseline guarded honestly', () => {
  const briefing = buildZenPulseBriefing({
    sales: [makeSale({ totalPaise: 250000, subtotalPaise: 250000, collectedPaise: 250000, amountPaidPaise: 250000 })],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [makeExpense({ expenseDate: '2026-12-05', amountPaise: 120000 })],
    batches: [],
    referenceDate: REF_DATE,
  });

  const rev = answerZenPulseQuery('What was my revenue yesterday?', briefing);
  assert.equal(rev.matched, true);
  assert.equal(rev.primaryValuePaise, 250000);
  assert.equal(rev.answerEn.includes('₹2,500.00'), true);
  assert.equal(rev.answerHi.includes('₹2,500.00'), true);

  const cmp = answerZenPulseQuery('How does this month compare with last month?', briefing);
  assert.equal(cmp.matched, true);
  assert.equal(cmp.answerEn.includes('no prior-month baseline'), true);
  assert.equal(cmp.answerEn.includes('Infinity'), false);
  assert.equal(cmp.answerEn.includes('NaN'), false);

  const unknown = answerZenPulseQuery('tell me a joke', briefing);
  assert.equal(unknown.matched, false);
});

test('ZenPulse distinguishes today/आज/aaj and yesterday/कल/kal from selected picker date', () => {
  const briefing = buildZenPulseBriefing({
    selectedDateIst: '2026-12-20', // Older picker date
    sales: [
      makeSale({
        saleId: 's_today',
        totalPaise: 50000,
        subtotalPaise: 50000,
        collectedPaise: 50000,
        amountPaidPaise: 50000,
        createdAt: '2026-12-24T09:00:00+05:30', // Today IST
      }),
      makeSale({
        saleId: 's_yesterday',
        totalPaise: 30000,
        subtotalPaise: 30000,
        collectedPaise: 30000,
        amountPaidPaise: 30000,
        createdAt: '2026-12-23T09:00:00+05:30', // Yesterday IST
      }),
    ],
    customers: [],
    suppliers: [],
    adjustments: [],
    movements: [],
    expenses: [],
    batches: [],
    referenceDate: REF_DATE,
  });

  const todayEn = answerZenPulseQuery('What was my revenue today?', briefing);
  assert.equal(todayEn.intent, 'revenue_today');
  assert.equal(todayEn.primaryValuePaise, 50000);
  const todayHi = answerZenPulseQuery('आज मेरी बिक्री कितनी हुई?', briefing);
  assert.equal(todayHi.intent, 'revenue_today');
  assert.equal(todayHi.primaryValuePaise, 50000);
  const todayHinglish = answerZenPulseQuery('aaj kitne bill bane', briefing);
  assert.equal(todayHinglish.intent, 'invoices_today');
  assert.equal(todayHinglish.primaryCount, 1);

  const yestEn = answerZenPulseQuery('What was my revenue yesterday?', briefing);
  assert.equal(yestEn.intent, 'revenue_yesterday');
  assert.equal(yestEn.primaryValuePaise, 30000);

  const weekAns = answerZenPulseQuery('What was my revenue this week?', briefing);
  assert.equal(weekAns.calculationHi.includes('minus'), false);
});
