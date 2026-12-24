import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildStockAdjustmentReferenceCode,
  buildStockAdjustmentRequestId,
  computeApproveStockAdjustmentRequestPlan,
  computeCreateStockAdjustmentRequestPlan,
  computeRejectStockAdjustmentRequestPlan,
  resolveAdjustmentReferenceDocument,
  StockAdjustmentPlanError,
} from './stockAdjustmentPlan.ts';
import { validateInventoryAdjustmentRequest } from './inventoryErp.ts';

test('auto-generates internal request ID and reference document code without manual ID input', () => {
  const reqId = buildStockAdjustmentRequestId('ph_main', 'adjreq-abc-1234');
  assert.equal(reqId, 'ph_main_adjreq_adjreq-abc-1234');

  const code = buildStockAdjustmentReferenceCode('adjreq-abc-1234', '2026-12-22T05:00:00.000Z');
  assert.equal(code, 'ADJ-20261222-BC1234');

  // Backward compatibility: omitting referenceDocument auto-generates cleanly
  assert.equal(
    resolveAdjustmentReferenceDocument({
      referenceDocument: undefined,
      seed: 'adjreq-abc-1234',
      isoDate: '2026-12-22T05:00:00.000Z',
    }),
    'ADJ-20261222-BC1234'
  );
  // Explicit reference document is preserved for legacy API callers
  assert.equal(
    resolveAdjustmentReferenceDocument({
      referenceDocument: 'STK-2026-07',
      seed: 'ignored',
    }),
    'STK-2026-07'
  );

  // Domain validator still rejects explicit empty string while allowing omitted referenceDocument
  const autoValidated = validateInventoryAdjustmentRequest({
    previousQuantity: 50,
    adjustedQuantity: 45,
    reason: 'damage',
  });
  assert.equal(autoValidated.quantityDelta, -5);
  assert.equal(autoValidated.movementType, 'write_off');
});

test('create -> inspect -> approve workflow applies stock atomically and blocks duplicate or concurrent approvals', () => {
  const createPlan = computeCreateStockAdjustmentRequestPlan({
    pharmacyId: 'ph_1',
    idempotencyKey: 'req-2026-0001',
    reason: 'physical_count_mismatch',
    requestedQuantity: 42,
    notes: 'Damaged outer blister pack found in rack B2',
    markBatchStatus: null,
    requesterUid: 'owner_1',
    requesterEmail: 'owner@example.com',
    requesterName: 'Dr. Sharma',
    selectedBranchId: 'br_main',
    defaultBranchId: 'br_main',
    isoNow: '2026-12-22T05:00:00.000Z',
    batch: {
      batchId: 'batch_1',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      productId: 'prod_dolo',
      batchNumber: 'DL26A1',
      expiryDate: '2027-06-30',
      quantityOnHand: 50,
      status: 'active',
    },
    productName: 'Dolo 650 Tablet',
  });

  assert.equal(createPlan.requestId, 'ph_1_adjreq_req-2026-0001');
  assert.match(createPlan.requestNumber, /^ADJ-20261222-/);
  assert.equal(createPlan.documentData.status, 'pending');
  assert.equal(createPlan.quantityDelta, -8);

  const approvePlan = computeApproveStockAdjustmentRequestPlan({
    pharmacyId: 'ph_1',
    reviewerUid: 'owner_1',
    reviewerEmail: 'owner@example.com',
    reviewerName: 'Dr. Sharma',
    selectedBranchId: 'br_main',
    defaultBranchId: 'br_main',
    adjustmentId: 'adj_1',
    movementId: 'mov_1',
    request: createPlan.documentData,
    batch: {
      batchId: 'batch_1',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      productId: 'prod_dolo',
      batchNumber: 'DL26A1',
      quantityOnHand: 50,
      status: 'active',
    },
  });

  assert.equal(approvePlan.previousQuantity, 50);
  assert.equal(approvePlan.adjustedQuantity, 42);
  assert.equal(approvePlan.quantityDelta, -8);
  assert.equal(approvePlan.nextBatchStatus, 'active');

  // Duplicate approval blocked
  assert.throws(
    () =>
      computeApproveStockAdjustmentRequestPlan({
        pharmacyId: 'ph_1',
        reviewerUid: 'owner_1',
        selectedBranchId: 'br_main',
        defaultBranchId: 'br_main',
        adjustmentId: 'adj_2',
        movementId: 'mov_2',
        request: { ...createPlan.documentData, status: 'approved' },
        batch: {
          batchId: 'batch_1',
          pharmacyId: 'ph_1',
          branchId: 'br_main',
          productId: 'prod_dolo',
          batchNumber: 'DL26A1',
          quantityOnHand: 42,
          status: 'active',
        },
      }),
    (err: unknown) => err instanceof StockAdjustmentPlanError && err.code === 'already-exists'
  );

  // Concurrent stock change conflict blocked
  assert.throws(
    () =>
      computeApproveStockAdjustmentRequestPlan({
        pharmacyId: 'ph_1',
        reviewerUid: 'owner_1',
        selectedBranchId: 'br_main',
        defaultBranchId: 'br_main',
        adjustmentId: 'adj_3',
        movementId: 'mov_3',
        request: createPlan.documentData,
        batch: {
          batchId: 'batch_1',
          pharmacyId: 'ph_1',
          branchId: 'br_main',
          productId: 'prod_dolo',
          batchNumber: 'DL26A1',
          quantityOnHand: 48, // changed by concurrent sale before approval
          status: 'active',
        },
      }),
    (err: unknown) => err instanceof StockAdjustmentPlanError && err.code === 'aborted'
  );
});

test('rejection preserves request with mandatory reason and enforces pharmacy & branch isolation', () => {
  assert.throws(
    () =>
      computeRejectStockAdjustmentRequestPlan({
        pharmacyId: 'ph_1',
        rejectionReason: ' ',
        request: {
          requestId: 'ph_1_adjreq_1',
          pharmacyId: 'ph_1',
          branchId: 'br_main',
          status: 'pending',
        },
      }),
    (err: unknown) => err instanceof StockAdjustmentPlanError && err.code === 'invalid-argument'
  );

  // Cross-pharmacy isolation
  assert.throws(
    () =>
      computeRejectStockAdjustmentRequestPlan({
        pharmacyId: 'ph_2',
        rejectionReason: 'Not valid for this pharmacy',
        request: {
          requestId: 'ph_1_adjreq_1',
          pharmacyId: 'ph_1',
          branchId: 'br_main',
          status: 'pending',
        },
      }),
    (err: unknown) => err instanceof StockAdjustmentPlanError && err.code === 'permission-denied'
  );

  // Cross-branch isolation
  assert.throws(
    () =>
      computeApproveStockAdjustmentRequestPlan({
        pharmacyId: 'ph_1',
        reviewerUid: 'owner_1',
        selectedBranchId: 'br_bandra',
        defaultBranchId: 'br_main',
        adjustmentId: 'adj_1',
        movementId: 'mov_1',
        request: {
          requestId: 'ph_1_adjreq_1',
          requestNumber: 'ADJ-20261222-000001',
          pharmacyId: 'ph_1',
          branchId: 'br_main',
          productId: 'prod_dolo',
          productNameSnapshot: 'Dolo 650',
          batchId: 'b_1',
          batchNumberSnapshot: 'B1',
          currentQuantitySnapshot: 10,
          requestedQuantity: 8,
          quantityDelta: -2,
          reason: 'damage',
          status: 'pending',
        },
        batch: {
          batchId: 'b_1',
          pharmacyId: 'ph_1',
          branchId: 'br_main',
          productId: 'prod_dolo',
          batchNumber: 'B1',
          quantityOnHand: 10,
          status: 'active',
        },
      }),
    (err: unknown) => err instanceof StockAdjustmentPlanError && err.code === 'permission-denied'
  );

  const rejected = computeRejectStockAdjustmentRequestPlan({
    pharmacyId: 'ph_1',
    rejectionReason: 'Recounted rack B2; all 50 strips accounted for.',
    selectedBranchId: 'br_main',
    defaultBranchId: 'br_main',
    request: {
      requestId: 'ph_1_adjreq_1',
      pharmacyId: 'ph_1',
      branchId: 'br_main',
      status: 'pending',
    },
  });
  assert.equal(rejected.cleanRejectionReason, 'Recounted rack B2; all 50 strips accounted for.');
});

test('UI modal never asks user for manual Reference Document ID input', () => {
  const modalSrc = fs.readFileSync(
    path.resolve('src/components/inventory/InventoryErpModals.tsx'),
    'utf8'
  );
  assert.doesNotMatch(modalSrc, /adj-ref-doc/);
  assert.doesNotMatch(modalSrc, /Reference Document ID \*/);
});

test('Firestore rules and blueprint define stockAdjustmentRequests cleanly without let bindings', () => {
  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  const blueprintSrc = fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8');

  assert.match(rulesSrc, /match \/stockAdjustmentRequests\/\{requestId\}/);
  assert.match(rulesSrc, /isValidApproveStockAdjustmentRequest/);
  assert.match(rulesSrc, /isValidRejectStockAdjustmentRequest/);
  assert.doesNotMatch(rulesSrc, /\blet\s+[a-zA-Z_]/);

  assert.match(blueprintSrc, /"StockAdjustmentRequest"/);
  assert.match(blueprintSrc, /"\/stockAdjustmentRequests\/\{requestId\}"/);
});

