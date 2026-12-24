import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOperatingExpenseDocId,
  computeOperatingExpensePlan,
  normalizeOperatingExpenseInput,
  validateVoidOperatingExpensePlan,
} from './operatingExpensePlan.ts';

test('normalizeOperatingExpenseInput validates and produces Firestore-rule-safe ids and strings', () => {
  const normalized = normalizeOperatingExpenseInput({
    pharmacyId: 'ph_demo_123',
    branchId: null,
    expenseDate: '2026-12-23',
    category: 'rent',
    description: '  December Shop Rent  ',
    vendorName: '  Patel Properties  ',
    amountPaise: 1500000,
    paymentMode: 'upi',
    referenceNo: '  UTR998877  ',
    idempotencyKey: 'exp_12345678_abc',
  });

  assert.equal(normalized.expenseId, 'ph_demo_123_exp_12345678_abc');
  assert.equal(normalized.description, 'December Shop Rent');
  assert.equal(normalized.vendorName, 'Patel Properties');
  assert.equal(normalized.referenceNo, 'UTR998877');
  assert.equal(normalized.amountPaise, 1500000);
  assert.equal(buildOperatingExpenseDocId('ph_demo_123', 'exp_12345678_abc'), normalized.expenseId);

  assert.throws(
    () =>
      normalizeOperatingExpenseInput({
        pharmacyId: 'ph_demo_123',
        expenseDate: '23-12-2026',
        category: 'rent',
        description: 'Rent',
        amountPaise: 5000,
        paymentMode: 'cash',
        idempotencyKey: 'exp_12345678',
      }),
    /YYYY-MM-DD/
  );

  assert.throws(
    () =>
      normalizeOperatingExpenseInput({
        pharmacyId: 'ph_demo_123',
        expenseDate: '2026-12-23',
        category: 'rent',
        description: 'Rent',
        amountPaise: 0,
        paymentMode: 'cash',
        idempotencyKey: 'exp_12345678',
      }),
    /positive amount/
  );
});

test('computeOperatingExpensePlan generates Indian FY voucher numbers and bumps nextExpenseSeq', () => {
  const nowMs = Date.parse('2026-12-23T10:00:00.000Z');
  const futureIso = '2027-01-20T00:00:00.000Z';

  const first = computeOperatingExpensePlan({
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'trial',
      trialEndsAt: futureIso,
      invoicePrefix: 'mz',
      nextExpenseSeq: null,
    },
    nowMs,
  });
  assert.equal(first.voucherNumber, 'MZ/EXP/2026-27/00001');
  assert.equal(first.nextExpenseSeq, 2);

  const fifth = computeOperatingExpensePlan({
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: futureIso,
      invoicePrefix: 'MEDZ',
      nextExpenseSeq: 5,
    },
    nowMs,
  });
  assert.equal(fifth.voucherNumber, 'MEDZ/EXP/2026-27/00005');
  assert.equal(fifth.nextExpenseSeq, 6);

  assert.throws(
    () =>
      computeOperatingExpensePlan({
        member: { status: 'active', role: 'pharmacist' },
        pharmacy: {
          subscriptionStatus: 'active',
          membershipExpiresAt: futureIso,
          invoicePrefix: 'MZ',
          nextExpenseSeq: 1,
        },
        nowMs,
      }),
    /Pharmacy Owner/
  );
});

test('validateVoidOperatingExpensePlan enforces owner permission, reason length, and idempotency', () => {
  const nowMs = Date.parse('2026-12-23T10:00:00.000Z');
  const futureIso = '2027-01-20T00:00:00.000Z';

  const ok = validateVoidOperatingExpensePlan({
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: futureIso },
    expense: { pharmacyId: 'ph_1', status: 'active' },
    expectedPharmacyId: 'ph_1',
    voidReason: '  Duplicate entry  ',
    nowMs,
  });
  assert.equal(ok.cleanReason, 'Duplicate entry');
  assert.equal(ok.alreadyVoided, false);

  const replay = validateVoidOperatingExpensePlan({
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: futureIso },
    expense: { pharmacyId: 'ph_1', status: 'voided' },
    expectedPharmacyId: 'ph_1',
    voidReason: 'Duplicate entry',
    nowMs,
  });
  assert.equal(replay.alreadyVoided, true);

  assert.throws(
    () =>
      validateVoidOperatingExpensePlan({
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: futureIso },
        expense: { pharmacyId: 'ph_1', status: 'active' },
        expectedPharmacyId: 'ph_1',
        voidReason: 'ab',
        nowMs,
      }),
    /Void reason/
  );
});
