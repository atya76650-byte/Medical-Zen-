import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computePostSaleTransactionPlan,
  generateStrictShareToken,
  shouldUseFirestoreSaleFallback,
  type PostSaleInput,
  type PostSaleSettingsCreditConfig,
} from './postSaleComputation.ts';
import { BackendCallError } from './callableErrors.ts';

const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');
const FUTURE_EXPIRY = '2028-12-31T18:29:59.999Z';
const PAST_EXPIRY = '2024-01-31T18:29:59.999Z';
const FUTURE_SUB_MS = Date.parse('2027-06-15T10:00:00.000Z');

function makeBaseContext(overrides?: {
  payload?: Partial<PostSaleInput>;
  role?: 'owner' | 'pharmacist' | 'cashier';
  roundOffBill?: boolean;
  requireScheduleHDetails?: boolean;
  nextInvoiceSeq?: number;
  customer?: Record<string, unknown> | null;
  productOverrides?: Record<string, unknown>;
  batchOverrides?: Record<string, unknown>;
  settingsCreditConfig?: PostSaleSettingsCreditConfig | null;
  nowMs?: number;
}) {
  const payload: PostSaleInput = {
    pharmacyId: 'pharm_1',
    idempotencyKey: '11111111-2222-3333-4444-555555555555',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
    paymentMode: 'cash',
    amountPaidPaise: 20000,
    discountPaise: 0,
    ...overrides?.payload,
  };

  const products = new Map<string, Record<string, unknown>>([
    [
      'prod_1',
      {
        productId: 'prod_1',
        pharmacyId: 'pharm_1',
        name: 'Dolo 650',
        strength: '650mg',
        gstPercent: 12,
        hsnCode: '3004',
        taxCategory: 'taxable',
        isScheduleH: false,
        status: 'active',
        baseUnit: 'tablet',
        packConfigConfirmed: true,
        packagingUnits: [{ unitName: 'strip', unitsPerPackaging: 15 }],
        ...overrides?.productOverrides,
      },
    ],
  ]);

  const batches = new Map<string, Record<string, unknown>>([
    [
      'batch_1',
      {
        batchId: 'batch_1',
        pharmacyId: 'pharm_1',
        productId: 'prod_1',
        batchNumber: 'B101',
        expiryDate: FUTURE_EXPIRY,
        quantityOnHand: 10,
        purchasePricePaise: 5000,
        sellingPricePaise: 10000,
        mrpPaise: 12000,
        status: 'active',
        ...overrides?.batchOverrides,
      },
    ],
  ]);

  return {
    payload,
    member: { status: 'active', role: overrides?.role ?? 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: FUTURE_SUB_MS,
      roundOffBill: overrides?.roundOffBill ?? false,
      requireScheduleHDetails: overrides?.requireScheduleHDetails ?? true,
      invoicePrefix: 'MZ',
      nextInvoiceSeq: overrides?.nextInvoiceSeq ?? 7,
      state: 'Maharashtra',
    },
    settingsDefaultBranchId: null,
    settingsDefaultSupplyState: 'Maharashtra',
    settingsCreditConfig: overrides?.settingsCreditConfig ?? null,
    existingSale: null,
    customer: overrides?.customer ?? null,
    products,
    batches,
    nowMs: overrides?.nowMs ?? NOW_MS,
    shareToken: generateStrictShareToken(),
  };
}

test('shouldUseFirestoreSaleFallback only activates for internal/not-found/unavailable errors', () => {
  assert.equal(shouldUseFirestoreSaleFallback(new BackendCallError('internal', 'err')), true);
  assert.equal(shouldUseFirestoreSaleFallback(new BackendCallError('not-found', 'err')), true);
  assert.equal(shouldUseFirestoreSaleFallback(new BackendCallError('unavailable', 'err')), true);

  assert.equal(shouldUseFirestoreSaleFallback(new BackendCallError('permission-denied', 'err')), false);
  assert.equal(shouldUseFirestoreSaleFallback(new BackendCallError('invalid-argument', 'err')), false);
  assert.equal(shouldUseFirestoreSaleFallback(new BackendCallError('unauthenticated', 'err')), false);
  assert.equal(shouldUseFirestoreSaleFallback(new Error('random')), false);
});

test('generateStrictShareToken returns unique 64-character CSPRNG hex tokens', () => {
  const a = generateStrictShareToken();
  const b = generateStrictShareToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.match(b, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
});

test('idempotent replay returns existing sale snapshot without mutating sequences or stock', () => {
  const ctx = makeBaseContext();
  const plan = computePostSaleTransactionPlan({
    ...ctx,
    existingSale: {
      invoiceNumber: 'MZ/2026-27/00007',
      totalPaise: 20000,
      shareToken: 'a'.repeat(64),
    },
  });
  assert.equal(plan.idempotentReplay, true);
  assert.equal(plan.invoiceNumber, 'MZ/2026-27/00007');
  assert.equal(plan.totalPaise, 20000);
  assert.equal(plan.shareToken, 'a'.repeat(64));
  assert.equal(plan.batchDeductions, undefined);
});

test('two-role enforcement rejects cashier and pharmacist from billing while allowing owner discounts', () => {
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({ role: 'cashier', payload: { discountPaise: 100, amountPaidPaise: 19900 } })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({ role: 'pharmacist', payload: { discountPaise: 100, amountPaidPaise: 19900 } })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );

  const ownerPlan = computePostSaleTransactionPlan(
    makeBaseContext({ role: 'owner', payload: { discountPaise: 100, amountPaidPaise: 19900 } })
  );
  assert.equal(ownerPlan.totalPaise, 19900);
  assert.equal(ownerPlan.discountPaise, 100);
});

test('aggregates duplicate batch lines and writes sequential balanceAfter movements', () => {
  const plan = computePostSaleTransactionPlan(
    makeBaseContext({
      payload: {
        lines: [
          { productId: 'prod_1', batchId: 'batch_1', quantity: 3 },
          { productId: 'prod_1', batchId: 'batch_1', quantity: 4 },
        ],
        amountPaidPaise: 70000,
      },
    })
  );
  assert.equal(plan.batchDeductions?.length, 1);
  assert.equal(plan.batchDeductions?.[0].totalRequested, 7);
  assert.equal(plan.batchDeductions?.[0].finalBalance, 3);
  assert.deepEqual(
    plan.movements?.map((m) => [m.quantityDelta, m.balanceAfter]),
    [
      [-3, 7],
      [-4, 3],
    ]
  );

  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({
          payload: {
            lines: [
              { productId: 'prod_1', batchId: 'batch_1', quantity: 6 },
              { productId: 'prod_1', batchId: 'batch_1', quantity: 5 },
            ],
            amountPaidPaise: 110000,
          },
        })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
});

test('blocks expired batches, cross-tenant records, and missing Schedule H details', () => {
  assert.throws(
    () => computePostSaleTransactionPlan(makeBaseContext({ batchOverrides: { expiryDate: PAST_EXPIRY } })),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
  assert.throws(
    () => computePostSaleTransactionPlan(makeBaseContext({ batchOverrides: { pharmacyId: 'other_pharm' } })),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({
          productOverrides: { isScheduleH: true },
          requireScheduleHDetails: true,
          payload: { scheduleH: null },
        })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
});

test('reconciles split tenders, GST split, credit limit, and allows cash sale on over-limit customer', () => {
  const splitPlan = computePostSaleTransactionPlan(
    makeBaseContext({
      customer: {
        customerId: 'cust_1',
        pharmacyId: 'pharm_1',
        name: 'Asha Rao',
        creditBalancePaise: 1000,
        creditLimitPaise: 20000,
        totalSpentPaise: 5000,
        totalInvoicesCount: 2,
      },
      payload: {
        customerId: 'cust_1',
        supplyType: 'inter_state',
        paymentMode: 'split',
        paymentComponents: [
          { mode: 'upi', amountPaise: 12000, reference: 'UPI123' },
          { mode: 'credit', amountPaise: 8000 },
        ],
        amountPaidPaise: 12000,
      },
    })
  );
  assert.equal(splitPlan.paymentMode, 'split');
  assert.equal(splitPlan.paymentStatus, 'partial');
  assert.equal(splitPlan.collectedPaise, 12000);
  assert.equal(splitPlan.creditDuePaise, 8000);
  assert.equal(splitPlan.lines?.[0].igstPaise, splitPlan.gstPaise);
  assert.equal(splitPlan.lines?.[0].cgstPaise, 0);
  assert.equal(splitPlan.customerUpdate?.creditBalancePaise, 9000);
  assert.equal(splitPlan.customerUpdate?.ledgerDeltaPaise, 8000);
  assert.equal(splitPlan.invoiceNumber, 'MZ/2026-27/00007');
  assert.equal(splitPlan.nextInvoiceSeq, 8);

  // Exceeding credit limit fails
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({
          customer: {
            customerId: 'cust_1',
            pharmacyId: 'pharm_1',
            creditBalancePaise: 15000,
            creditLimitPaise: 20000,
          },
          payload: {
            customerId: 'cust_1',
            paymentMode: 'credit',
            amountPaidPaise: 0,
          },
        })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );

  // Cash sale for already-over-limit customer succeeds because creditDuePaise === 0
  const cashPlan = computePostSaleTransactionPlan(
    makeBaseContext({
      customer: {
        customerId: 'cust_1',
        pharmacyId: 'pharm_1',
        creditBalancePaise: 25000,
        creditLimitPaise: 20000,
      },
      payload: {
        customerId: 'cust_1',
        paymentMode: 'cash',
        amountPaidPaise: 20000,
      },
    })
  );
  assert.equal(cashPlan.creditDuePaise, 0);
  assert.equal(cashPlan.customerUpdate?.creditBalancePaise, 25000);

  // Customer with Udhaar disabled cannot take credit, but cash sale still works
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({
          customer: {
            customerId: 'cust_1',
            pharmacyId: 'pharm_1',
            udhaarEnabled: false,
            creditBalancePaise: 0,
            creditLimitPaise: 20000,
          },
          payload: {
            customerId: 'cust_1',
            paymentMode: 'credit',
            amountPaidPaise: 0,
          },
        })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
  const cashDisabledUdhaar = computePostSaleTransactionPlan(
    makeBaseContext({
      customer: {
        customerId: 'cust_1',
        pharmacyId: 'pharm_1',
        udhaarEnabled: false,
        creditBalancePaise: 0,
        creditLimitPaise: 20000,
      },
      payload: {
        customerId: 'cust_1',
        paymentMode: 'cash',
        amountPaidPaise: 20000,
      },
    })
  );
  assert.equal(cashDisabledUdhaar.creditDuePaise, 0);
});

test('firestore.rules enforces postSale invariants and keeps shareTokens and catalogue locked', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  assert.equal(/\blet\s+[a-zA-Z_]/.test(rules), false, 'firestore.rules must not contain let bindings');
  for (const fnName of [
    'isValidPharmacyInvoiceSeqBump',
    'isValidBatchSaleDeduction',
    'isValidNewSale',
    'isValidNewSaleOutMovement',
    'isValidCustomerSaleUpdate',
    'isValidNewSaleCreditLedgerEntry',
  ]) {
    assert.match(rules, new RegExp(`function ${fnName}\\(`));
  }
  assert.match(rules, /\(incoming\(\)\.discountPaise == 0 \|\| isOwner\(incoming\(\)\.pharmacyId\)\)/);
  assert.match(rules, /match \/sales\/\{saleId\}[\s\S]*?allow get:[\s\S]*?resource == null/);
  assert.match(rules, /match \/sales\/\{saleId\}[\s\S]*?allow list: if isSignedIn\(\) && isMember\(resource\.data\.pharmacyId\);/);
  assert.match(rules, /match \/shareTokens\/\{token\}\s*\{\s*allow read, write: if false;/);
  assert.match(rules, /match \/medicineCatalogue\/\{catalogueId\}\s*\{\s*allow read, write: if false;/);

  const salesRepoPath = path.resolve(process.cwd(), 'src/services/repositories/salesRepository.ts');
  const salesRepo = fs.readFileSync(salesRepoPath, 'utf8');
  assert.match(salesRepo, /'postSale',\s*payload,\s*\{\s*silent:\s*true\s*\}/);
});

test('postSaleComputation enforces settings credit policy and computes IST due date fields', () => {
  // Disabled in Pharmacy Settings
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({
          settingsCreditConfig: { udhaarEnabled: false },
          customer: { customerId: 'cust_1', pharmacyId: 'pharm_1', creditBalancePaise: 0 },
          payload: { customerId: 'cust_1', paymentMode: 'credit', amountPaidPaise: 0 },
        })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );

  // Default credit limit enforced when customer has no custom limit
  assert.throws(
    () =>
      computePostSaleTransactionPlan(
        makeBaseContext({
          settingsCreditConfig: { udhaarEnabled: true, allowNewCreditSales: true, defaultCreditLimitPaise: 15000 },
          customer: { customerId: 'cust_1', pharmacyId: 'pharm_1', creditBalancePaise: 0 },
          payload: { customerId: 'cust_1', paymentMode: 'credit', amountPaidPaise: 0 },
        })
      ),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );

  // 0-day terms compute same-day IST due date and populate credit lifecycle fields
  const zeroDayPlan = computePostSaleTransactionPlan(
    makeBaseContext({
      nowMs: Date.parse('2026-12-23T19:00:00.000Z'), // 2026-12-24 00:30 IST
      settingsCreditConfig: { udhaarEnabled: true, allowNewCreditSales: true, defaultCreditPeriodDays: 0 },
      customer: { customerId: 'cust_1', pharmacyId: 'pharm_1', creditBalancePaise: 0 },
      payload: { customerId: 'cust_1', paymentMode: 'credit', amountPaidPaise: 0 },
    })
  );
  assert.equal(zeroDayPlan.creditPaidPaise, 0);
  assert.equal(zeroDayPlan.creditRemainingPaise, zeroDayPlan.creditDuePaise);
  assert.equal(zeroDayPlan.creditDueDate, '2026-12-24');
  assert.equal(zeroDayPlan.creditSettledAt, null);
});
