import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeCancelSaleTransactionPlan,
  normalizeCancelSaleInput,
  type CancelSaleSnapshot,
} from './cancelSalePlan.ts';
import { BackendCallError } from './callableErrors.ts';

const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');
const FUTURE_SUB_MS = Date.parse('2027-06-15T10:00:00.000Z');

function baseSale(overrides?: Partial<CancelSaleSnapshot>): CancelSaleSnapshot {
  return {
    saleId: 'pharm_1_salekey123',
    pharmacyId: 'pharm_1',
    branchId: null,
    customerId: null,
    invoiceNumber: 'MZ/2026-27/00001',
    status: 'completed',
    paymentMode: 'cash',
    totalPaise: 15000,
    amountPaidPaise: 15000,
    creditDuePaise: 0,
    creditRemainingPaise: 0,
    shareRevoked: false,
    lines: [
      { productId: 'prod_1', batchId: 'batch_1', quantity: 2 },
      { productId: 'gi_pharm_1_soap', batchId: 'GI_gi_pharm_1_soap', quantity: 3 },
    ],
    ...overrides,
  };
}

function baseBatches() {
  return new Map<string, Record<string, unknown>>([
    [
      'batch_1',
      {
        batchId: 'batch_1',
        pharmacyId: 'pharm_1',
        productId: 'prod_1',
        quantityOnHand: 8,
        status: 'active',
      },
    ],
  ]);
}

function baseGeneralItems() {
  return new Map<string, Record<string, unknown>>([
    [
      'gi_pharm_1_soap',
      {
        itemId: 'gi_pharm_1_soap',
        pharmacyId: 'pharm_1',
        branchId: null,
        name: 'Hand Wash 200ml',
        currentStockQty: 5,
        status: 'active',
      },
    ],
  ]);
}

test('normalizeCancelSaleInput validates saleId, reason length, and idempotencyKey', () => {
  const ok = normalizeCancelSaleInput({
    saleId: 'pharm_1_sale123',
    reason: 'Wrong item billed',
    idempotencyKey: 'cancel_12345678',
  });
  assert.equal(ok.saleId, 'pharm_1_sale123');
  assert.equal(ok.reason, 'Wrong item billed');
  assert.equal(ok.idempotencyKey, 'cancel_12345678');

  assert.throws(
    () => normalizeCancelSaleInput({ saleId: 's1', reason: 'no' }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'invalid-argument'
  );
  assert.throws(
    () => normalizeCancelSaleInput({ saleId: 'bad/id', reason: 'valid reason' }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'invalid-argument'
  );
});

test('cancels mixed medicine + general item sale and restores both stock stores', () => {
  const plan = computeCancelSaleTransactionPlan({
    payload: {
      saleId: 'pharm_1_salekey123',
      reason: 'Customer returned unopened bag',
      idempotencyKey: 'cancel_key_12345',
    },
    actorUid: 'owner_1',
    sale: baseSale(),
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: FUTURE_SUB_MS,
      ownerUid: 'owner_1',
    },
    customer: null,
    batches: baseBatches(),
    generalItems: baseGeneralItems(),
    nowMs: NOW_MS,
  });

  assert.equal(plan.alreadyCancelled, false);
  assert.equal(plan.shareRevoked, true);
  assert.deepEqual(plan.restoredBatches, ['batch_1', 'GI_gi_pharm_1_soap']);
  assert.equal(plan.skippedBatches.length, 0);

  assert.equal(plan.batchRestores.length, 1);
  assert.equal(plan.batchRestores[0].finalBalance, 10);
  assert.equal(plan.batchRestores[0].movements[0].quantityDelta, 2);
  assert.equal(plan.batchRestores[0].movements[0].balanceAfter, 10);

  assert.equal(plan.generalItemRestores.length, 1);
  assert.equal(plan.generalItemRestores[0].itemId, 'gi_pharm_1_soap');
  assert.equal(plan.generalItemRestores[0].finalBalance, 8);
  assert.equal(plan.generalItemRestores[0].movements[0].quantityDelta, 3);
  assert.equal(plan.generalItemRestores[0].movements[0].balanceAfter, 8);
});

test('aggregates duplicate GI_ lines sequentially and skips missing/inactive/cross-tenant items', () => {
  const batches = baseBatches();
  batches.set('batch_other', {
    batchId: 'batch_other',
    pharmacyId: 'other_pharm',
    quantityOnHand: 4,
    status: 'active',
  });
  const gis = baseGeneralItems();
  gis.set('gi_archived', {
    itemId: 'gi_archived',
    pharmacyId: 'pharm_1',
    name: 'Old Soap',
    currentStockQty: 2,
    status: 'archived',
  });

  const plan = computeCancelSaleTransactionPlan({
    payload: {
      saleId: 'pharm_1_salekey123',
      reason: 'Duplicate line cancel',
    },
    actorUid: 'owner_1',
    sale: baseSale({
      lines: [
        { productId: 'gi_pharm_1_soap', batchId: 'GI_gi_pharm_1_soap', quantity: 2 },
        { productId: 'gi_pharm_1_soap', batchId: 'GI_gi_pharm_1_soap', quantity: 4 },
        { productId: 'p2', batchId: 'batch_other', quantity: 1 },
        { productId: 'gi_archived', batchId: 'GI_gi_archived', quantity: 1 },
        { productId: 'gi_missing', batchId: 'GI_gi_missing', quantity: 1 },
      ],
    }),
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_SUB_MS, ownerUid: 'owner_1' },
    customer: null,
    batches,
    generalItems: gis,
    nowMs: NOW_MS,
  });

  assert.equal(plan.generalItemRestores.length, 1);
  assert.equal(plan.generalItemRestores[0].finalBalance, 11);
  assert.deepEqual(plan.generalItemRestores[0].movements, [
    { quantityDelta: 2, balanceAfter: 7 },
    { quantityDelta: 4, balanceAfter: 11 },
  ]);
  assert.deepEqual(plan.skippedBatches, [
    { batchId: 'batch_other', reason: 'pharmacy_mismatch' },
    { batchId: 'GI_gi_archived', reason: 'general_item_archived' },
    { batchId: 'GI_gi_missing', reason: 'general_item_not_found' },
  ]);
});

test('reverses customer Udhaar capped at creditRemainingPaise and current balance', () => {
  const plan = computeCancelSaleTransactionPlan({
    payload: { saleId: 'pharm_1_salekey123', reason: 'Cancel credit bill' },
    actorUid: 'owner_1',
    sale: baseSale({
      customerId: 'cust_1',
      paymentMode: 'credit',
      totalPaise: 10000,
      amountPaidPaise: 0,
      creditDuePaise: 10000,
      creditRemainingPaise: 6000,
    }),
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_SUB_MS, ownerUid: 'owner_1' },
    customer: {
      pharmacyId: 'pharm_1',
      totalSpentPaise: 25000,
      creditBalancePaise: 7500,
    },
    batches: baseBatches(),
    generalItems: baseGeneralItems(),
    nowMs: NOW_MS,
  });

  assert.deepEqual(plan.customerUpdate, {
    customerId: 'cust_1',
    totalSpentPaise: 15000,
    creditBalancePaise: 1500,
    creditReversalPaise: 6000,
  });
  assert.equal(plan.ledgerEntry?.amountDeltaPaise, -6000);
  assert.equal(plan.ledgerEntry?.balanceAfterPaise, 1500);
  assert.equal(plan.ledgerEntry?.referenceNumber, 'MZ/2026-27/00001');
});

test('enforces idempotent replay, rejects duplicate cancel, non-owner, and expired subscription', () => {
  const cancelledSale = baseSale({
    status: 'cancelled',
    cancelIdempotencyKey: 'cancel_same_key',
    shareRevoked: true,
    cancelRestoredBatches: ['batch_1'],
    cancelSkippedBatches: [],
  });

  const replay = computeCancelSaleTransactionPlan({
    payload: {
      saleId: 'pharm_1_salekey123',
      reason: 'Retry cancel',
      idempotencyKey: 'cancel_same_key',
    },
    actorUid: 'owner_1',
    sale: cancelledSale,
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_SUB_MS, ownerUid: 'owner_1' },
    customer: null,
    batches: baseBatches(),
    generalItems: baseGeneralItems(),
    nowMs: NOW_MS,
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.alreadyCancelled, true);
  assert.deepEqual(replay.restoredBatches, ['batch_1']);

  assert.throws(
    () =>
      computeCancelSaleTransactionPlan({
        payload: {
          saleId: 'pharm_1_salekey123',
          reason: 'Another cancel',
          idempotencyKey: 'cancel_other_key',
        },
        actorUid: 'owner_1',
        sale: cancelledSale,
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_SUB_MS, ownerUid: 'owner_1' },
        customer: null,
        batches: baseBatches(),
        generalItems: baseGeneralItems(),
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );

  assert.throws(
    () =>
      computeCancelSaleTransactionPlan({
        payload: { saleId: 'pharm_1_salekey123', reason: 'Cashier cancel' },
        actorUid: 'cashier_1',
        sale: baseSale(),
        member: { status: 'active', role: 'cashier' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_SUB_MS, ownerUid: 'owner_1' },
        customer: null,
        batches: baseBatches(),
        generalItems: baseGeneralItems(),
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );

  assert.throws(
    () =>
      computeCancelSaleTransactionPlan({
        payload: { saleId: 'pharm_1_salekey123', reason: 'Expired cancel' },
        actorUid: 'owner_1',
        sale: baseSale(),
        member: { status: 'active', role: 'owner' },
        pharmacy: {
          subscriptionStatus: 'active',
          membershipExpiresAt: NOW_MS - 1000,
          ownerUid: 'owner_1',
        },
        customer: null,
        batches: baseBatches(),
        generalItems: baseGeneralItems(),
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'subscription_inactive'
  );
});

test('firestore.rules includes owner-only sale cancel invariants without let bindings', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.equal(/\blet\s+[a-zA-Z_]/.test(rules), false);
  for (const fnName of [
    'isValidSaleCancelUpdateWithAffected',
    'isValidBatchSaleCancelRestore',
    'isValidNewSaleCancelInMovement',
    'isValidCustomerSaleCancelUpdate',
    'isValidNewSaleCancelReversalLedgerEntry',
  ]) {
    assert.match(rules, new RegExp(`function ${fnName}\\(`));
  }
  assert.match(rules, /'sale_cancel_in'/);
  assert.match(rules, /'cancel_sale'/);
});
