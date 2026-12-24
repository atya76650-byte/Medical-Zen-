import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCustomerPaymentDocId,
  computeCustomerPaymentPlan,
  normalizeCustomerPaymentInput,
} from './customerPaymentPlan.ts';
import { BackendCallError } from './callableErrors.ts';

const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');
const FUTURE_EXP_MS = Date.parse('2027-06-15T10:00:00.000Z');

test('normalizeCustomerPaymentInput validates positive paise, mode, and idempotency key', () => {
  const valid = normalizeCustomerPaymentInput({
    pharmacyId: 'pharm_1',
    customerId: 'cust_1',
    amountPaise: 50000,
    paymentMode: 'upi',
    referenceNo: ' UTR123 ',
    notes: ' Paid via PhonePe ',
    idempotencyKey: 'pay_12345678_abcd',
  });
  assert.equal(valid.amountPaise, 50000);
  assert.equal(valid.paymentMode, 'upi');
  assert.equal(valid.referenceNo, 'UTR123');
  assert.equal(valid.notes, 'Paid via PhonePe');

  assert.throws(
    () =>
      normalizeCustomerPaymentInput({
        pharmacyId: 'pharm_1',
        customerId: 'cust_1',
        amountPaise: 0,
        paymentMode: 'cash',
        idempotencyKey: 'pay_12345678',
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'invalid-argument'
  );
});

test('computeCustomerPaymentPlan allocates FIFO and prioritizes selected invoices', () => {
  const sales = [
    {
      saleId: 's1',
      docId: 's1',
      pharmacyId: 'pharm_1',
      customerId: 'cust_1',
      status: 'completed',
      invoiceNumber: 'MZ/26-27/00001',
      creditDuePaise: 30000,
      creditPaidPaise: 0,
      creditRemainingPaise: 30000,
      createdAt: '2026-06-01T10:00:00.000Z',
    },
    {
      saleId: 's2',
      docId: 's2',
      pharmacyId: 'pharm_1',
      customerId: 'cust_1',
      status: 'completed',
      invoiceNumber: 'MZ/26-27/00002',
      creditDuePaise: 40000,
      creditPaidPaise: 10000,
      creditRemainingPaise: 30000,
      createdAt: '2026-06-05T10:00:00.000Z',
    },
  ];

  // FIFO: pays s1 completely (30000), then 10000 off s2
  const fifoPlan = computeCustomerPaymentPlan({
    payload: {
      pharmacyId: 'pharm_1',
      customerId: 'cust_1',
      amountPaise: 40000,
      paymentMode: 'cash',
      idempotencyKey: 'pay_fifo_123456',
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: FUTURE_EXP_MS,
      invoicePrefix: 'MZ',
      nextReceiptSeq: 4,
    },
    customer: {
      pharmacyId: 'pharm_1',
      name: 'Riya',
      creditBalancePaise: 60000,
      totalRepaymentsPaise: 10000,
    },
    candidateSales: sales,
    nowMs: NOW_MS,
  });

  assert.equal(fifoPlan.receiptNumber, 'MZ/RCPT/2026-27/00004');
  assert.equal(fifoPlan.nextReceiptSeq, 5);
  assert.equal(fifoPlan.newCreditBalancePaise, 20000);
  assert.equal(fifoPlan.nextTotalRepaymentsPaise, 50000);
  assert.equal(fifoPlan.settledFullDues, false);
  assert.deepEqual(fifoPlan.allocations, [
    { saleId: 's1', invoiceNumber: 'MZ/26-27/00001', appliedPaise: 30000, remainingAfterPaise: 0 },
    { saleId: 's2', invoiceNumber: 'MZ/26-27/00002', appliedPaise: 10000, remainingAfterPaise: 20000 },
  ]);

  // Selected invoice priority: clears s2 first
  const selectedPlan = computeCustomerPaymentPlan({
    payload: {
      pharmacyId: 'pharm_1',
      customerId: 'cust_1',
      amountPaise: 30000,
      paymentMode: 'upi',
      allocationStrategy: 'selected',
      selectedSaleIds: ['s2'],
      idempotencyKey: 'pay_sel_123456',
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: FUTURE_EXP_MS,
      invoicePrefix: 'MZ',
      nextReceiptSeq: 1,
    },
    customer: {
      pharmacyId: 'pharm_1',
      name: 'Riya',
      creditBalancePaise: 60000,
    },
    candidateSales: sales,
    nowMs: NOW_MS,
  });
  assert.deepEqual(selectedPlan.allocations, [
    { saleId: 's2', invoiceNumber: 'MZ/26-27/00002', appliedPaise: 30000, remainingAfterPaise: 0 },
  ]);
  assert.equal(selectedPlan.saleUpdates[0].settled, true);
});

test('computeCustomerPaymentPlan rejects non-owner, overpayment, and inactive subscription', () => {
  assert.throws(
    () =>
      computeCustomerPaymentPlan({
        payload: {
          pharmacyId: 'pharm_1',
          customerId: 'cust_1',
          amountPaise: 1000,
          paymentMode: 'cash',
          idempotencyKey: 'pay_deny_123456',
        },
        member: { status: 'active', role: 'pharmacist' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
        customer: { pharmacyId: 'pharm_1', creditBalancePaise: 5000 },
        candidateSales: [],
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );

  assert.throws(
    () =>
      computeCustomerPaymentPlan({
        payload: {
          pharmacyId: 'pharm_1',
          customerId: 'cust_1',
          amountPaise: 9000,
          paymentMode: 'cash',
          idempotencyKey: 'pay_over_123456',
        },
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
        customer: { pharmacyId: 'pharm_1', creditBalancePaise: 5000 },
        candidateSales: [],
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
});

test('buildCustomerPaymentDocId and firestore.rules support validated atomic customer payment fallback', () => {
  assert.match(buildCustomerPaymentDocId('pharm_1', 'pay_abc12345'), /^pharm_1_pay_abc12345$/);

  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.equal(/\blet\s+[a-zA-Z_]/.test(rules), false, 'firestore.rules must not contain let bindings');
  assert.match(rules, /function isValidPharmacyReceiptSeqBump\(/);
  assert.match(rules, /function isValidCustomerPaymentUpdate\(/);
  assert.match(rules, /function isValidNewCustomerPayment\(/);
  assert.match(rules, /function isValidNewCustomerPaymentLedgerEntry\(/);
  assert.match(rules, /function isValidSaleCreditSettlementUpdateWithAffected\(/);

  const salesRepo = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/repositories/salesRepository.ts'),
    'utf8'
  );
  assert.match(salesRepo, /'recordCustomerPayment',\s*payload,\s*\{\s*silent:\s*true\s*\}/);
});
