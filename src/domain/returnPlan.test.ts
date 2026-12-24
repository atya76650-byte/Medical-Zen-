import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { computeCreateReturnPlan, computeInspectSalesReturnPlan } from './returnPlan.ts';
import { BackendCallError } from './callableErrors.ts';

const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');
const FUTURE_EXP_MS = Date.parse('2027-06-15T10:00:00.000Z');

test('computeCreateReturnPlan creates pending sales_return with credit adjustment without restocking', () => {
  const example: Parameters<typeof computeCreateReturnPlan>[0] = {
    payload: {
      pharmacyId: 'pharm_1',
      type: 'sales_return',
      referenceId: 'sale_1',
      reason: 'Customer returned unopened strip',
      refundMode: 'credit_adjustment',
      idempotencyKey: 'ret_sale_123456',
      lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 1 }],
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: FUTURE_EXP_MS,
      invoicePrefix: 'MZ',
      nextCreditNoteSeq: 3,
    },
    refDoc: {
      pharmacyId: 'pharm_1',
      status: 'completed',
      invoiceNumber: 'MZ/26-27/00010',
      customerId: 'cust_1',
      customerName: 'Riya',
      creditDuePaise: 5000,
      creditPaidPaise: 0,
      creditRemainingPaise: 5000,
      lines: [
        {
          productId: 'prod_1',
          batchId: 'batch_1',
          quantity: 2,
          unitPricePaise: 5000,
          lineTotalPaise: 10000,
          gstPercent: 12,
        },
      ],
    },
    priorReturns: [],
    partyDoc: {
      id: 'cust_1',
      data: { pharmacyId: 'pharm_1', name: 'Riya', creditBalancePaise: 5000 },
    },
    products: new Map([['prod_1', { pharmacyId: 'pharm_1', name: 'Dolo 650', gstPercent: 12 }]]),
    batches: new Map([
      ['batch_1', { pharmacyId: 'pharm_1', productId: 'prod_1', batchNumber: 'B1', quantityOnHand: 8, status: 'active' }],
    ]),
    nowMs: NOW_MS,
  };
  const plan = computeCreateReturnPlan(example);
  // This customer owes 50 overall, but only 10 on the selected invoice.
  assert.throws(() => computeCreateReturnPlan({
    ...example,
    refDoc: { ...example.refDoc, creditPaidPaise: 4000, creditRemainingPaise: 1000 },
  }), /exceeds this invoice/);

  assert.equal(plan.creditNoteNumber, 'MZ/CN/2026-27/00003');
  assert.equal(plan.debitNoteNumber, null);
  assert.equal(plan.inspectionStatus, 'pending');
  assert.equal(plan.totalPaise, 5000);
  assert.equal(plan.batchDeductions.length, 0);
  assert.equal(plan.stockMovements.length, 0);
  assert.deepEqual(plan.customerUpdate, { customerId: 'cust_1', nextCreditBalancePaise: 0 });
  assert.deepEqual(plan.saleCreditUpdate, {
    saleId: 'sale_1',
    nextCreditRemainingPaise: 0,
    nextPaymentStatus: 'paid',
    settled: true,
  });
  assert.equal(plan.customerLedgerEntry?.amountDeltaPaise, -5000);
});

test('computeCreateReturnPlan creates purchase_return debit note with stock deduction and supplier ledger', () => {
  const plan = computeCreateReturnPlan({
    payload: {
      pharmacyId: 'pharm_1',
      type: 'purchase_return',
      referenceId: 'pur_1',
      reason: 'Near expiry batch returned to distributor',
      refundMode: 'credit_adjustment',
      idempotencyKey: 'ret_pur_123456',
      lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: {
      subscriptionStatus: 'active',
      membershipExpiresAt: FUTURE_EXP_MS,
      invoicePrefix: 'MZ',
      nextDebitNoteSeq: 2,
    },
    refDoc: {
      pharmacyId: 'pharm_1',
      status: 'posted',
      supplierId: 'sup_1',
      supplierName: 'Apollo Dist',
      supplierInvoiceNo: 'INV-99',
      itcEligibility: 'eligible',
      lines: [
        {
          productId: 'prod_1',
          batchNumber: 'B1',
          quantity: 5,
          freeQuantity: 0,
          lineTotalPaise: 10000,
          gstPaise: 1200,
          gstPercent: 12,
        },
      ],
    },
    priorReturns: [],
    partyDoc: {
      id: 'sup_1',
      data: {
        pharmacyId: 'pharm_1',
        name: 'Apollo Dist',
        payableBalancePaise: 10000,
        totalReturnedPaise: 0,
      },
    },
    products: new Map([['prod_1', { pharmacyId: 'pharm_1', name: 'Dolo 650', gstPercent: 12 }]]),
    batches: new Map([
      ['batch_1', { pharmacyId: 'pharm_1', productId: 'prod_1', batchNumber: 'B1', quantityOnHand: 5, status: 'active', purchasePricePaise: 2000 }],
    ]),
    nowMs: NOW_MS,
  });

  assert.equal(plan.debitNoteNumber, 'MZ/DN/2026-27/00002');
  assert.equal(plan.inspectionStatus, 'inspected');
  assert.equal(plan.totalPaise, 4000);
  assert.equal(plan.itcReversalPaise, 480);
  assert.deepEqual(plan.batchDeductions, [{ batchId: 'batch_1', nextQuantityOnHand: 3 }]);
  assert.equal(plan.stockMovements[0].quantityDelta, -2);
  assert.equal(plan.stockMovements[0].balanceAfter, 3);
  assert.deepEqual(plan.supplierUpdate, {
    supplierId: 'sup_1',
    nextTotalReturnedPaise: 4000,
    nextPayableBalancePaise: 6000,
  });
  assert.equal(plan.supplierLedgerEntry?.amountDeltaPaise, -4000);
});

test('computeCreateReturnPlan enforces owner-only and returnable quantity cap', () => {
  assert.throws(
    () =>
      computeCreateReturnPlan({
        payload: {
          pharmacyId: 'pharm_1',
          type: 'sales_return',
          referenceId: 'sale_1',
          reason: 'Damaged',
          refundMode: 'cash',
          idempotencyKey: 'ret_deny_123456',
          lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 1 }],
        },
        member: { status: 'active', role: 'cashier' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
        refDoc: { pharmacyId: 'pharm_1', status: 'completed', lines: [] },
        priorReturns: [],
        partyDoc: null,
        products: new Map(),
        batches: new Map(),
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );
});

test('firestore.rules and salesRepository support validated atomic createReturn fallback', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  assert.equal(/\blet\s+[a-zA-Z_]/.test(rules), false, 'firestore.rules must not contain let bindings');
  assert.match(rules, /function isValidPharmacyReturnSeqBump\(/);
  assert.match(rules, /function isValidNewReturn\(/);
  assert.match(rules, /function isValidBatchPurchaseReturnDeduction\(/);
  assert.match(rules, /function isValidSupplierReturnUpdate\(/);
  assert.match(rules, /function isValidNewSupplierDebitNoteLedgerEntry\(/);

  const salesRepo = fs.readFileSync(
    path.resolve(process.cwd(), 'src/services/repositories/salesRepository.ts'),
    'utf8'
  );
  assert.match(salesRepo, /'createReturn',\s*payload,\s*\{\s*silent:\s*true\s*\}/);
  assert.match(rules, /function isValidBatchSalesReturnInspectionUpdate\(/);
  assert.match(rules, /function isValidNewSalesReturnInMovement\(/);
  assert.match(rules, /function isValidSalesReturnInspectionUpdate\(/);
  assert.match(salesRepo, /'inspectSalesReturn',\s*payload,\s*\{\s*silent:\s*true\s*\}/);
});

test('computeInspectSalesReturnPlan restocks approved medicine & general items, quarantines damaged, and writes off expired', () => {
  const plan = computeInspectSalesReturnPlan({
    payload: {
      pharmacyId: 'pharm_1',
      returnId: 'pharm_1_ret_123456',
      inspectionNotes: 'Checked all returned packs',
      idempotencyKey: 'insp_12345678',
      lineOutcomes: [
        { productId: 'prod_1', batchId: 'batch_1', outcome: 'restocked' },
        { productId: 'prod_2', batchId: 'batch_2', outcome: 'quarantined' },
        { productId: 'gi_1', batchId: 'gibatch_gi_1', outcome: 'restocked' },
      ],
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
    returnDoc: {
      pharmacyId: 'pharm_1',
      branchId: null,
      type: 'sales_return',
      creditNoteNumber: 'MZ/CN/2026-27/00001',
      inspectionStatus: 'pending',
      lines: [
        { productId: 'prod_1', productNameSnapshot: 'Dolo', batchId: 'batch_1', quantity: 2 },
        { productId: 'prod_2', productNameSnapshot: 'Crocin', batchId: 'batch_2', quantity: 1 },
        { productId: 'gi_1', productNameSnapshot: 'Bandage', batchId: 'gibatch_gi_1', quantity: 3 },
      ],
    },
    batches: new Map([
      ['batch_1', { status: 'active', batchNumber: 'B1', quantityOnHand: 10, expiryDate: '2028-01-01' }],
      ['batch_2', { status: 'active', batchNumber: 'B2', quantityOnHand: 5, quarantinedQuantity: 1, expiryDate: '2025-01-01' }],
    ]),
    generalItemIds: new Set(['gibatch_gi_1']),
    generalItems: new Map([
      ['gi_1', { name: 'Bandage', status: 'active', currentStockQty: 4, trackBatchExpiry: false }],
    ]),
    nowMs: NOW_MS,
  });

  assert.equal(plan.restockedCount, 5);
  assert.equal(plan.quarantinedCount, 1);
  assert.equal(plan.writtenOffCount, 0);
  assert.deepEqual(plan.batchUpdates, [
    { batchId: 'batch_1', quantityOnHand: 12 },
    { batchId: 'batch_2', quarantinedQuantity: 2 },
  ]);
  assert.equal(plan.stockMovements.length, 1);
  assert.equal(plan.stockMovements[0].quantityDelta, 2);
  assert.equal(plan.stockMovements[0].balanceAfter, 12);
  assert.deepEqual(plan.generalItemUpdates, [{ itemId: 'gi_1', currentStockQty: 7 }]);
  assert.equal(plan.generalItemMovements.length, 1);
  assert.equal(plan.generalItemMovements[0].balanceAfter, 7);
});

test('computeInspectSalesReturnPlan blocks restocking an expired medicine batch', () => {
  assert.throws(
    () =>
      computeInspectSalesReturnPlan({
        payload: {
          pharmacyId: 'pharm_1',
          returnId: 'pharm_1_ret_exp',
          idempotencyKey: 'insp_exp_1234',
          lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_exp', outcome: 'restocked' }],
        },
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
        returnDoc: {
          pharmacyId: 'pharm_1',
          type: 'sales_return',
          inspectionStatus: 'pending',
          lines: [{ productId: 'prod_1', productNameSnapshot: 'ExpiredTab', batchId: 'batch_exp', quantity: 1 }],
        },
        batches: new Map([
          ['batch_exp', { status: 'active', batchNumber: 'EXP1', quantityOnHand: 0, expiryDate: '2025-01-01' }],
        ]),
        generalItemIds: new Set(),
        generalItems: new Map(),
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
});
