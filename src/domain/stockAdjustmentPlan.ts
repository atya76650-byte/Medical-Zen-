import type {
  BatchStatus,
  InventoryAdjustmentReason,
  StockMovementType,
} from '../types/pharmacy.ts';
import {
  doesRecordMatchBranch,
  validateInventoryAdjustmentRequest,
} from './inventoryErp.ts';

export class StockAdjustmentPlanError extends Error {
  readonly code:
    | 'invalid-argument'
    | 'permission-denied'
    | 'failed-precondition'
    | 'not-found'
    | 'already-exists'
    | 'aborted';

  constructor(
    code:
      | 'invalid-argument'
      | 'permission-denied'
      | 'failed-precondition'
      | 'not-found'
      | 'already-exists'
      | 'aborted',
    message: string
  ) {
    super(message);
    this.name = 'StockAdjustmentPlanError';
    this.code = code;
  }
}

export const ALLOWED_ADJUSTMENT_REASONS: ReadonlySet<InventoryAdjustmentReason> = new Set([
  'damage',
  'physical_count_mismatch',
  'expired_stock',
  'recalled_stock',
  'theft_or_loss',
  'supplier_return',
  'inward_correction',
]);

export const ALLOWED_BATCH_DISPOSITION_STATUSES: ReadonlySet<BatchStatus> = new Set([
  'active',
  'quarantined',
  'written_off',
  'returned',
]);

export function sanitizeAdjustmentIdPart(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80);
}

/**
 * Generates a unique, rules-compliant Firestore document ID for a stock adjustment request.
 * Format: {pharmacyId}_adjreq_{sanitizedKey}
 */
export function buildStockAdjustmentRequestId(
  pharmacyId: string,
  idempotencyKey: string
): string {
  const cleanPharmacy = sanitizeAdjustmentIdPart(pharmacyId);
  const cleanKey = sanitizeAdjustmentIdPart(idempotencyKey);
  if (!cleanPharmacy || cleanKey.length < 6) {
    throw new StockAdjustmentPlanError(
      'invalid-argument',
      'Invalid pharmacy identifier or idempotency key for stock adjustment request.'
    );
  }
  return `${cleanPharmacy}_adjreq_${cleanKey}`.slice(0, 128);
}

/**
 * Generates a deterministic internal reference code (never requiring manual user input).
 */
export function buildStockAdjustmentReferenceCode(
  seed: string,
  isoDate?: string
): string {
  const datePart =
    typeof isoDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(isoDate)
      ? isoDate.slice(0, 10).replace(/-/g, '')
      : new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const cleaned = sanitizeAdjustmentIdPart(seed).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const suffix = (cleaned.slice(-6) || '000001').padStart(6, '0');
  return `ADJ-${datePart}-${suffix}`;
}

export function resolveAdjustmentReferenceDocument(params: {
  referenceDocument?: string | null;
  seed: string;
  isoDate?: string;
}): string {
  const explicit =
    typeof params.referenceDocument === 'string' ? params.referenceDocument.trim() : '';
  if (explicit.length >= 2) {
    return explicit.slice(0, 120);
  }
  return buildStockAdjustmentReferenceCode(params.seed, params.isoDate);
}

export function assertAuthorizedAdjustmentBranch(params: {
  pharmacyId: string;
  recordPharmacyId: string;
  recordBranchId?: string | null;
  allowedBranchIds?: string[] | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  label?: string;
}): void {
  const label = params.label || 'Stock adjustment';
  if (!params.recordPharmacyId || params.recordPharmacyId !== params.pharmacyId) {
    throw new StockAdjustmentPlanError(
      'permission-denied',
      `${label} does not belong to the active pharmacy.`
    );
  }
  const normalizedBranch = params.recordBranchId || null;
  if (Array.isArray(params.allowedBranchIds) && params.allowedBranchIds.length > 0) {
    if (!normalizedBranch || !params.allowedBranchIds.includes(normalizedBranch)) {
      throw new StockAdjustmentPlanError(
        'permission-denied',
        `${label} belongs to a branch outside your authorized branch access.`
      );
    }
  }
  if (
    params.selectedBranchId &&
    params.selectedBranchId !== 'ALL' &&
    !doesRecordMatchBranch(
      normalizedBranch,
      params.selectedBranchId,
      params.defaultBranchId ?? null
    )
  ) {
    throw new StockAdjustmentPlanError(
      'permission-denied',
      `${label} belongs to another branch. Switch to its branch or All Branches to authorize it.`
    );
  }
}

export interface CreateStockAdjustmentRequestInput {
  pharmacyId: string;
  idempotencyKey: string;
  reason: InventoryAdjustmentReason;
  requestedQuantity: number;
  notes?: string | null;
  markBatchStatus?: BatchStatus | null;
  requesterUid: string;
  requesterEmail?: string | null;
  requesterName?: string | null;
  allowedBranchIds?: string[] | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  isoNow?: string;
  batch: {
    batchId: string;
    pharmacyId: string;
    branchId?: string | null;
    productId: string;
    batchNumber: string;
    expiryDate: string;
    quantityOnHand: number;
    status: BatchStatus;
  };
  productName?: string | null;
}

export interface CreateStockAdjustmentRequestPlan {
  requestId: string;
  requestNumber: string;
  quantityDelta: number;
  movementType: StockMovementType;
  batchBranchId: string | null;
  cleanNotes: string | null;
  markBatchStatus: BatchStatus | null;
  documentData: {
    requestId: string;
    requestNumber: string;
    idempotencyKey: string;
    pharmacyId: string;
    branchId: string | null;
    productId: string;
    productNameSnapshot: string;
    batchId: string;
    batchNumberSnapshot: string;
    expiryDateSnapshot: string;
    currentQuantitySnapshot: number;
    requestedQuantity: number;
    quantityDelta: number;
    reason: InventoryAdjustmentReason;
    notes: string | null;
    markBatchStatus: BatchStatus | null;
    status: 'pending';
    requestedByUid: string;
    requestedByEmail: string | null;
    requestedByName: string | null;
    reviewedByUid: null;
    reviewedByEmail: null;
    reviewedByName: null;
    reviewedAt: null;
    rejectionReason: null;
    approvedAdjustmentId: null;
    approvedMovementId: null;
  };
}

export function computeCreateStockAdjustmentRequestPlan(
  input: CreateStockAdjustmentRequestInput
): CreateStockAdjustmentRequestPlan {
  if (!ALLOWED_ADJUSTMENT_REASONS.has(input.reason)) {
    throw new StockAdjustmentPlanError(
      'invalid-argument',
      `Unsupported inventory adjustment reason: ${input.reason}`
    );
  }
  assertAuthorizedAdjustmentBranch({
    pharmacyId: input.pharmacyId,
    recordPharmacyId: input.batch.pharmacyId,
    recordBranchId: input.batch.branchId ?? null,
    allowedBranchIds: input.allowedBranchIds,
    selectedBranchId: input.selectedBranchId,
    defaultBranchId: input.defaultBranchId,
    label: 'Batch',
  });

  if (input.batch.status === 'written_off' || input.batch.status === 'returned') {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      `Batch ${input.batch.batchNumber} is in terminal status ${input.batch.status} and cannot be adjusted.`
    );
  }

  const currentQty =
    typeof input.batch.quantityOnHand === 'number' &&
    Number.isSafeInteger(input.batch.quantityOnHand)
      ? input.batch.quantityOnHand
      : -1;

  if (
    typeof input.requestedQuantity !== 'number' ||
    !Number.isSafeInteger(input.requestedQuantity) ||
    input.requestedQuantity < 0 ||
    input.requestedQuantity > 10000000
  ) {
    throw new StockAdjustmentPlanError(
      'invalid-argument',
      'Requested quantity must be a non-negative whole number.'
    );
  }

  let validated: { quantityDelta: number; movementType: StockMovementType };
  try {
    validated = validateInventoryAdjustmentRequest({
      previousQuantity: currentQty,
      adjustedQuantity: input.requestedQuantity,
      reason: input.reason,
    });
  } catch (err) {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      err instanceof Error ? err.message : 'Invalid stock adjustment parameters.'
    );
  }

  const markStatus = input.markBatchStatus ?? null;
  if (markStatus !== null && !ALLOWED_BATCH_DISPOSITION_STATUSES.has(markStatus)) {
    throw new StockAdjustmentPlanError(
      'invalid-argument',
      `Unsupported batch disposition status: ${markStatus}`
    );
  }

  const cleanNotes =
    typeof input.notes === 'string' && input.notes.trim().length > 0
      ? input.notes.trim().slice(0, 300)
      : null;

  const requestId = buildStockAdjustmentRequestId(input.pharmacyId, input.idempotencyKey);
  const requestNumber = buildStockAdjustmentReferenceCode(input.idempotencyKey, input.isoNow);
  const cleanProductName = String(input.productName || input.batch.productId)
    .trim()
    .slice(0, 160);

  return {
    requestId,
    requestNumber,
    quantityDelta: validated.quantityDelta,
    movementType: validated.movementType,
    batchBranchId: input.batch.branchId ?? null,
    cleanNotes,
    markBatchStatus: markStatus,
    documentData: {
      requestId,
      requestNumber,
      idempotencyKey: input.idempotencyKey,
      pharmacyId: input.pharmacyId,
      branchId: input.batch.branchId ?? null,
      productId: input.batch.productId,
      productNameSnapshot: cleanProductName,
      batchId: input.batch.batchId,
      batchNumberSnapshot: String(input.batch.batchNumber).slice(0, 64),
      expiryDateSnapshot: String(input.batch.expiryDate || '').slice(0, 40),
      currentQuantitySnapshot: currentQty,
      requestedQuantity: input.requestedQuantity,
      quantityDelta: validated.quantityDelta,
      reason: input.reason,
      notes: cleanNotes,
      markBatchStatus: markStatus,
      status: 'pending',
      requestedByUid: input.requesterUid,
      requestedByEmail: input.requesterEmail?.trim() || null,
      requestedByName: input.requesterName?.trim() || null,
      reviewedByUid: null,
      reviewedByEmail: null,
      reviewedByName: null,
      reviewedAt: null,
      rejectionReason: null,
      approvedAdjustmentId: null,
      approvedMovementId: null,
    },
  };
}

export interface ApproveStockAdjustmentRequestInput {
  pharmacyId: string;
  reviewerUid: string;
  reviewerEmail?: string | null;
  reviewerName?: string | null;
  allowedBranchIds?: string[] | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  adjustmentId: string;
  movementId: string;
  request: {
    requestId: string;
    requestNumber: string;
    pharmacyId: string;
    branchId?: string | null;
    productId: string;
    productNameSnapshot: string;
    batchId: string;
    batchNumberSnapshot: string;
    currentQuantitySnapshot: number;
    requestedQuantity: number;
    quantityDelta: number;
    reason: InventoryAdjustmentReason;
    notes?: string | null;
    markBatchStatus?: BatchStatus | null;
    status: string;
    approvedAdjustmentId?: string | null;
    approvedMovementId?: string | null;
  };
  batch: {
    batchId: string;
    pharmacyId: string;
    branchId?: string | null;
    productId: string;
    batchNumber: string;
    quantityOnHand: number;
    status: BatchStatus;
  };
  productName?: string | null;
}

export interface ApproveStockAdjustmentRequestPlan {
  requestId: string;
  requestNumber: string;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
  movementType: StockMovementType;
  nextBatchStatus: BatchStatus;
  movementReason: string;
  productNameSnapshot: string;
  branchId: string | null;
}

export function computeApproveStockAdjustmentRequestPlan(
  input: ApproveStockAdjustmentRequestInput
): ApproveStockAdjustmentRequestPlan {
  const { request, batch } = input;

  assertAuthorizedAdjustmentBranch({
    pharmacyId: input.pharmacyId,
    recordPharmacyId: request.pharmacyId,
    recordBranchId: request.branchId ?? null,
    allowedBranchIds: input.allowedBranchIds,
    selectedBranchId: input.selectedBranchId,
    defaultBranchId: input.defaultBranchId,
    label: 'Stock adjustment request',
  });

  assertAuthorizedAdjustmentBranch({
    pharmacyId: input.pharmacyId,
    recordPharmacyId: batch.pharmacyId,
    recordBranchId: batch.branchId ?? null,
    allowedBranchIds: input.allowedBranchIds,
    selectedBranchId: input.selectedBranchId,
    defaultBranchId: input.defaultBranchId,
    label: 'Target batch',
  });

  if (batch.batchId !== request.batchId) {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      'Request batch reference does not match the target batch.'
    );
  }

  if (request.status === 'approved') {
    throw new StockAdjustmentPlanError(
      'already-exists',
      'This stock adjustment request has already been approved and cannot be applied twice.'
    );
  }
  if (request.status === 'rejected') {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      'This stock adjustment request was rejected and cannot be approved.'
    );
  }
  if (request.status !== 'pending') {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      `Stock adjustment request has unexpected status "${request.status}".`
    );
  }

  if (batch.status === 'written_off' || batch.status === 'returned') {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      `Batch ${batch.batchNumber} is in terminal status ${batch.status} and cannot be adjusted.`
    );
  }

  const previousQuantity =
    typeof batch.quantityOnHand === 'number' && Number.isSafeInteger(batch.quantityOnHand)
      ? batch.quantityOnHand
      : 0;

  if (previousQuantity !== request.currentQuantitySnapshot) {
    throw new StockAdjustmentPlanError(
      'aborted',
      `Batch stock changed concurrently from ${request.currentQuantitySnapshot} to ${previousQuantity} since this request was created. Reject this request and create a new request using the live stock count.`
    );
  }

  let validated: { quantityDelta: number; movementType: StockMovementType };
  try {
    validated = validateInventoryAdjustmentRequest({
      previousQuantity,
      adjustedQuantity: request.requestedQuantity,
      reason: request.reason,
      referenceDocument: request.requestNumber,
    });
  } catch (err) {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      err instanceof Error ? err.message : 'Stock adjustment validation failed during approval.'
    );
  }

  if (validated.quantityDelta !== request.quantityDelta) {
    throw new StockAdjustmentPlanError(
      'aborted',
      'Requested variance no longer matches current stock balance.'
    );
  }

  const nextBatchStatus: BatchStatus =
    request.markBatchStatus ||
    (request.requestedQuantity === 0 && request.reason === 'expired_stock'
      ? 'written_off'
      : request.requestedQuantity === 0 && request.reason === 'supplier_return'
        ? 'returned'
        : batch.status || 'active');

  const productNameSnapshot = String(
    input.productName || request.productNameSnapshot || batch.productId
  )
    .trim()
    .slice(0, 160);

  const notesStr =
    typeof request.notes === 'string' && request.notes.trim().length > 0
      ? request.notes.trim()
      : null;

  const movementReason = `${request.reason}${notesStr ? `: ${notesStr}` : ''}`.slice(0, 240);

  return {
    requestId: request.requestId,
    requestNumber: request.requestNumber,
    adjustmentId: input.adjustmentId,
    movementId: input.movementId,
    previousQuantity,
    adjustedQuantity: request.requestedQuantity,
    quantityDelta: validated.quantityDelta,
    movementType: validated.movementType,
    nextBatchStatus,
    movementReason,
    productNameSnapshot,
    branchId: batch.branchId ?? null,
  };
}

export interface RejectStockAdjustmentRequestInput {
  pharmacyId: string;
  rejectionReason: string;
  allowedBranchIds?: string[] | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  request: {
    requestId: string;
    pharmacyId: string;
    branchId?: string | null;
    status: string;
  };
}

export function computeRejectStockAdjustmentRequestPlan(
  input: RejectStockAdjustmentRequestInput
): { requestId: string; cleanRejectionReason: string } {
  const { request } = input;

  assertAuthorizedAdjustmentBranch({
    pharmacyId: input.pharmacyId,
    recordPharmacyId: request.pharmacyId,
    recordBranchId: request.branchId ?? null,
    allowedBranchIds: input.allowedBranchIds,
    selectedBranchId: input.selectedBranchId,
    defaultBranchId: input.defaultBranchId,
    label: 'Stock adjustment request',
  });

  if (request.status === 'approved') {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      'Approved stock adjustment requests cannot be rejected.'
    );
  }
  if (request.status === 'rejected') {
    throw new StockAdjustmentPlanError(
      'already-exists',
      'This stock adjustment request has already been rejected.'
    );
  }
  if (request.status !== 'pending') {
    throw new StockAdjustmentPlanError(
      'failed-precondition',
      `Stock adjustment request has unexpected status "${request.status}".`
    );
  }

  const cleanRejectionReason = String(input.rejectionReason || '').trim().slice(0, 300);
  if (cleanRejectionReason.length < 2) {
    throw new StockAdjustmentPlanError(
      'invalid-argument',
      'Please enter a rejection reason (at least 2 characters).'
    );
  }

  return {
    requestId: request.requestId,
    cleanRejectionReason,
  };
}
