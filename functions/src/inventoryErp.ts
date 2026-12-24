import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as crypto from 'crypto';
import { z } from 'zod';
import { db, txStore } from './firebaseAdmin';
import {
  assertSafeNonNegInt,
  computeBatchKey,
  computeKolkataDueDateServer,
  computePurchaseSummaryServer,
  getIndianFinancialYear,
  getKolkataDateStr,
  isBatchExpiredAt,
  roundHalfUpDiv,
  type DocRefLike,
  type DocSnapLike,
  type TxStore,
} from './inventoryTransactions';
import { assertSubscriptionOperational } from './platformAdmin';
import { assertPharmacyOwnerRecord } from './authPolicy';

const FUNCTIONS_REGION = 'asia-northeast1';
const ENFORCE_APP_CHECK = process.env.FUNCTIONS_ENFORCE_APPCHECK === 'true';

function hashKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function checkRateLimit(uid: string, funcName: string, isWrite: boolean) {
  const limit = isWrite ? 30 : 60;
  const now = Date.now();
  const windowKey = `${uid}_${funcName}_${Math.floor(now / 60000)}`;
  const ref = db.collection('rateLimits').doc(windowKey);

  await db.runTransaction(async (t) => {
    const doc = await t.get(ref);
    const count = doc.exists ? doc.data()?.count || 0 : 0;
    if (count >= limit) {
      throw new HttpsError('resource-exhausted', 'Rate limit exceeded. Try again in a minute.');
    }
    t.set(ref, { count: count + 1, windowStart: Math.floor(now / 60000) * 60000 }, { merge: true });
  });
}

function assertTxMemberAndSub(
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  memSnap: DocSnapLike,
  pharmacySnap: DocSnapLike
): {
  member: {
    role: 'owner';
    email?: string;
    allowedBranchIds: null;
    defaultBranchId: string | null;
  };
  pharmacy: Record<string, any>;
} {
  const verified = assertPharmacyOwnerRecord({
    uid: caller.uid,
    email: caller.email ?? null,
    emailVerified: caller.emailVerified,
    membershipExists: memSnap.exists,
    membershipData: memSnap.data(),
    pharmacyExists: pharmacySnap.exists,
    pharmacyData: pharmacySnap.data(),
  });
  assertSubscriptionOperational(verified.pharmacy);
  return verified;
}

export function assertMemberBranchAccess(
  member: { role: string },
  _branchId: string | null | undefined
): void {
  if (member.role !== 'owner') {
    throw new HttpsError(
      'permission-denied',
      'Only the Pharmacy Owner may access branch operations.'
    );
  }
}

// ============================================================================
// Schemas
// ============================================================================

export const PackagingUnitConfigSchema = z
  .object({
    unitName: z.enum(['box', 'strip', 'tablet', 'bottle', 'pack', 'unit']),
    label: z.string().min(1).max(60),
    unitsPerPackaging: z.number().int().min(1).max(10000),
    isDefaultSaleUnit: z.boolean().optional(),
    isDefaultPurchaseUnit: z.boolean().optional(),
  })
  .strict();

export const ConfirmProductPackagingSchema = z
  .object({
    pharmacyId: z.string().min(1),
    productId: z.string().min(1),
    baseUnit: z.string().min(1).max(30),
    packagingUnits: z.array(PackagingUnitConfigSchema).min(1).max(10),
    minStockUnits: z.number().int().min(0).max(1000000).optional(),
    maxStockUnits: z.number().int().min(1).max(1000000).optional(),
  })
  .strict();

export const AdjustInventoryStockSchema = z
  .object({
    pharmacyId: z.string().min(1),
    batchId: z.string().min(1),
    adjustedQuantity: z.number().int().min(0).max(10000000),
    expectedPreviousQuantity: z.number().int().min(0).optional(),
    reason: z.enum([
      'damage',
      'physical_count_mismatch',
      'expired_stock',
      'recalled_stock',
      'theft_or_loss',
      'supplier_return',
      'inward_correction',
    ]),
    referenceDocument: z.string().min(2).max(120).optional(),
    notes: z.string().max(300).nullable().optional(),
    markBatchStatus: z.enum(['active', 'quarantined', 'written_off', 'returned']).optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const CreateStockAdjustmentRequestSchema = z
  .object({
    pharmacyId: z.string().min(1),
    batchId: z.string().min(1),
    requestedQuantity: z.number().int().min(0).max(10000000),
    reason: z.enum([
      'damage',
      'physical_count_mismatch',
      'expired_stock',
      'recalled_stock',
      'theft_or_loss',
      'supplier_return',
      'inward_correction',
    ]),
    notes: z.string().max(300).nullable().optional(),
    markBatchStatus: z.enum(['active', 'quarantined', 'written_off', 'returned']).nullable().optional(),
    selectedBranchId: z.string().max(128).nullable().optional(),
    defaultBranchId: z.string().max(128).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const ApproveStockAdjustmentRequestSchema = z
  .object({
    pharmacyId: z.string().min(1),
    requestId: z.string().min(1).max(128),
    selectedBranchId: z.string().max(128).nullable().optional(),
    defaultBranchId: z.string().max(128).nullable().optional(),
  })
  .strict();

export const RejectStockAdjustmentRequestSchema = z
  .object({
    pharmacyId: z.string().min(1),
    requestId: z.string().min(1).max(128),
    rejectionReason: z.string().trim().min(2).max(300),
    selectedBranchId: z.string().max(128).nullable().optional(),
    defaultBranchId: z.string().max(128).nullable().optional(),
  })
  .strict();

export const DispatchStockTransferSchema = z
  .object({
    pharmacyId: z.string().min(1),
    sourceBranchId: z.string().min(1),
    destBranchId: z.string().min(1),
    dispatchNotes: z.string().max(300).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
    lines: z
      .array(
        z.object({
          productId: z.string().min(1),
          sourceBatchId: z.string().min(1),
          quantity: z.number().int().positive(),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export const ReceiveStockTransferSchema = z
  .object({
    pharmacyId: z.string().min(1),
    transferId: z.string().min(1),
    receiveNotes: z.string().max(300).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const CancelStockTransferSchema = z
  .object({
    pharmacyId: z.string().min(1),
    transferId: z.string().min(1),
    cancelReason: z.string().min(3).max(240),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const ApproveReorderDraftPosSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
    items: z
      .array(
        z.object({
          productId: z.string().min(1),
          supplierId: z.string().min(1).nullable().optional(),
          supplierName: z.string().min(1).max(150).optional(),
          quantity: z.number().int().positive(),
          purchasePricePaise: z.number().int().nonnegative(),
          notes: z.string().max(240).optional(),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export const RunBranchMigrationSchema = z
  .object({
    pharmacyId: z.string().min(1),
    action: z.enum(['plan', 'apply', 'rollback']),
    defaultBranchId: z.string().min(1).optional(),
    migrationId: z.string().min(3).max(80).optional(),
  })
  .strict();

// ============================================================================
// 1. executeConfirmProductPackagingTx
// ============================================================================

export async function executeConfirmProductPackagingTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; productId: string; packConfigConfirmed: true }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = ConfirmProductPackagingSchema.parse(rawData);

  const unitNames = new Set<string>();
  for (const u of parsed.packagingUnits) {
    if (unitNames.has(u.unitName)) {
      throw new HttpsError('invalid-argument', `Duplicate packaging unit "${u.unitName}".`);
    }
    unitNames.add(u.unitName);
  }

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const prodRef = store.collection('products').doc(parsed.productId);
    const prodSnap = await tx.getDoc(prodRef);

    assertTxMemberAndSub(caller, memSnap, pharmacySnap);
    if (!prodSnap.exists || !prodSnap.data()) {
      throw new HttpsError('not-found', 'Product not found.');
    }
    const prod = prodSnap.data()!;
    if (prod.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
    }

    if (
      parsed.minStockUnits !== undefined &&
      parsed.maxStockUnits !== undefined &&
      parsed.maxStockUnits < parsed.minStockUnits
    ) {
      throw new HttpsError('invalid-argument', 'Maximum stock must be >= minimum stock.');
    }

    const defaultSaleUnit =
      parsed.packagingUnits.find((u) => u.isDefaultSaleUnit) || parsed.packagingUnits[0];
    const nowFs = store.serverTimestamp();

    const updatePayload: Record<string, any> = {
      baseUnit: parsed.baseUnit.trim().toLowerCase(),
      packagingUnits: parsed.packagingUnits.map((u) => ({
        ...u,
        label: u.label.trim(),
      })),
      unitsPerPack: defaultSaleUnit ? defaultSaleUnit.unitsPerPackaging : (prod.unitsPerPack || 1),
      packConfigConfirmed: true,
      packConfirmedByUid: caller.uid,
      packConfirmedAt: nowFs,
      updatedAt: nowFs,
    };
    if (parsed.minStockUnits !== undefined) {
      updatePayload.minStockUnits = parsed.minStockUnits;
      updatePayload.lowStockThreshold = parsed.minStockUnits;
    }
    if (parsed.maxStockUnits !== undefined) {
      updatePayload.maxStockUnits = parsed.maxStockUnits;
    }

    tx.update(prodRef, updatePayload);
    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'confirm_product_packaging',
      entityType: 'product',
      entityId: parsed.productId,
      before: {
        baseUnit: prod.baseUnit ?? null,
        packConfigConfirmed: Boolean(prod.packConfigConfirmed),
        packagingUnits: prod.packagingUnits ?? null,
      },
      after: {
        baseUnit: updatePayload.baseUnit,
        packConfigConfirmed: true,
        packagingUnits: updatePayload.packagingUnits,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      productId: parsed.productId,
      packConfigConfirmed: true,
    };
  });
}

// ============================================================================
// 2. executeAdjustInventoryStockTx (Authorized, Audited, Non-Silent)
// ============================================================================

const DECREASE_ONLY_REASONS = new Set([
  'damage',
  'expired_stock',
  'recalled_stock',
  'theft_or_loss',
  'supplier_return',
]);

export async function executeAdjustInventoryStockTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = AdjustInventoryStockSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_invadj_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const batchRef = store.collection('batches').doc(parsed.batchId);
    const batchSnap = await tx.getDoc(batchRef);
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const batchData = batchSnap.exists ? batchSnap.data() : undefined;
    const prodSnap = batchData?.productId
      ? await tx.getDoc(store.collection('products').doc(String(batchData.productId)))
      : null;

    const { member } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      if (rec.batchId === parsed.batchId) {
        return {
          success: true,
          adjustmentId: rec.adjustmentId,
          movementId: rec.movementId,
          previousQuantity: rec.previousQuantity,
          adjustedQuantity: rec.adjustedQuantity,
          quantityDelta: rec.quantityDelta,
          idempotentReplay: true,
        };
      }
      throw new HttpsError(
        'failed-precondition',
        'Idempotency key already used for a different inventory adjustment.'
      );
    }

    if (!batchData) {
      throw new HttpsError('not-found', 'Batch not found.');
    }
    if (batchData.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Batch does not belong to this pharmacy.');
    }
    assertMemberBranchAccess(member, batchData.branchId || null);

    if (batchData.status === 'written_off' || batchData.status === 'returned') {
      throw new HttpsError(
        'failed-precondition',
        `Batch ${batchData.batchNumber} is in terminal status ${batchData.status} and cannot be adjusted.`
      );
    }

    const previousQuantity =
      typeof batchData.quantityOnHand === 'number' && Number.isSafeInteger(batchData.quantityOnHand)
        ? batchData.quantityOnHand
        : 0;

    if (
      parsed.expectedPreviousQuantity !== undefined &&
      parsed.expectedPreviousQuantity !== previousQuantity
    ) {
      throw new HttpsError(
        'aborted',
        `Stock changed concurrently (expected ${parsed.expectedPreviousQuantity}, actual ${previousQuantity}). Refresh and retry.`
      );
    }

    const quantityDelta = parsed.adjustedQuantity - previousQuantity;
    if (quantityDelta === 0) {
      throw new HttpsError(
        'failed-precondition',
        'Adjusted quantity matches current quantity on hand.'
      );
    }

    if (DECREASE_ONLY_REASONS.has(parsed.reason) && quantityDelta > 0) {
      throw new HttpsError(
        'failed-precondition',
        `Adjustment reason "${parsed.reason}" cannot increase stock quantity.`
      );
    }

    const movementType =
      parsed.reason === 'supplier_return'
        ? 'return_out'
        : DECREASE_ONLY_REASONS.has(parsed.reason)
          ? 'write_off'
          : 'adjustment';

    const nextBatchStatus =
      parsed.markBatchStatus ||
      (parsed.adjustedQuantity === 0 && parsed.reason === 'expired_stock'
        ? 'written_off'
        : parsed.adjustedQuantity === 0 && parsed.reason === 'supplier_return'
          ? 'returned'
          : batchData.status || 'active');

    const nowFs = store.serverTimestamp();
    const adjRef = store.collection('inventoryAdjustments').doc();
    const movRef = store.collection('stockMovements').doc();
    const prodName = prodSnap?.exists ? String(prodSnap.data()?.name || batchData.productId) : String(batchData.productId);
    const cleanRefDoc =
      parsed.referenceDocument?.trim() ||
      `ADJ-${getKolkataDateStr(store.nowMs()).replace(/-/g, '')}-${hashKey(parsed.idempotencyKey).slice(0, 6).toUpperCase()}`;

    tx.update(batchRef, {
      quantityOnHand: parsed.adjustedQuantity,
      status: nextBatchStatus,
      updatedAt: nowFs,
    });

    tx.set(movRef, {
      id: movRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: batchData.branchId || null,
      batchId: parsed.batchId,
      productId: batchData.productId,
      type: movementType,
      quantityDelta,
      previousQuantity,
      balanceAfter: parsed.adjustedQuantity,
      referenceType: 'inventory_adjustment',
      referenceId: adjRef.id,
      referenceDocument: cleanRefDoc,
      reason: `${parsed.reason}${parsed.notes ? `: ${parsed.notes.trim()}` : ''}`,
      createdByUid: caller.uid,
      createdAt: nowFs,
    });

    tx.set(adjRef, {
      adjustmentId: adjRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: batchData.branchId || null,
      productId: batchData.productId,
      productNameSnapshot: prodName,
      batchId: parsed.batchId,
      batchNumberSnapshot: batchData.batchNumber,
      previousQuantity,
      adjustedQuantity: parsed.adjustedQuantity,
      quantityDelta,
      reason: parsed.reason,
      referenceDocument: cleanRefDoc,
      notes: parsed.notes?.trim() || null,
      movementId: movRef.id,
      adjustedByUid: caller.uid,
      createdAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'inventory_adjustment',
      adjustmentId: adjRef.id,
      movementId: movRef.id,
      batchId: parsed.batchId,
      previousQuantity,
      adjustedQuantity: parsed.adjustedQuantity,
      quantityDelta,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'inventory_adjustment',
      entityType: 'batch',
      entityId: parsed.batchId,
      before: { quantityOnHand: previousQuantity, status: batchData.status },
      after: { quantityOnHand: parsed.adjustedQuantity, status: nextBatchStatus },
      reason: `${parsed.reason} (Ref: ${cleanRefDoc})`,
      createdAt: nowFs,
    });

    return {
      success: true,
      adjustmentId: adjRef.id,
      movementId: movRef.id,
      previousQuantity,
      adjustedQuantity: parsed.adjustedQuantity,
      quantityDelta,
    };
  });
}

// ============================================================================
// 2B. Stock Adjustment Requests & Authorization Queue (Create / Approve / Reject)
// ============================================================================

function sanitizeRequestKeyPart(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80);
}

function assertTxBranchIsolation(params: {
  pharmacyId: string;
  recordBranchId: string | null;
  branchSnap: DocSnapLike | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  label: string;
}): void {
  const { pharmacyId, recordBranchId, branchSnap, selectedBranchId, defaultBranchId, label } =
    params;
  if (recordBranchId) {
    if (!branchSnap || !branchSnap.exists) {
      throw new HttpsError(
        'failed-precondition',
        `${label} references an unknown branch (${recordBranchId}).`
      );
    }
    const brData = branchSnap.data() || {};
    if (brData.pharmacyId !== pharmacyId) {
      throw new HttpsError(
        'permission-denied',
        `${label} branch does not belong to this pharmacy.`
      );
    }
    if (brData.status !== 'active') {
      throw new HttpsError(
        'failed-precondition',
        `${label} branch is archived and cannot be modified.`
      );
    }
  }
  if (selectedBranchId && selectedBranchId !== 'ALL') {
    const matches = recordBranchId
      ? recordBranchId === selectedBranchId
      : !defaultBranchId || selectedBranchId === defaultBranchId;
    if (!matches) {
      throw new HttpsError(
        'permission-denied',
        `${label} belongs to a different branch. Switch to its branch to authorize.`
      );
    }
  }
}

export async function executeCreateStockAdjustmentRequestTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; name?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  requestId: string;
  requestNumber: string;
  currentQuantitySnapshot: number;
  requestedQuantity: number;
  quantityDelta: number;
  status: 'pending';
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = CreateStockAdjustmentRequestSchema.parse(rawData);
  const cleanKey = sanitizeRequestKeyPart(parsed.idempotencyKey);
  if (cleanKey.length < 8) {
    throw new HttpsError('invalid-argument', 'Valid idempotencyKey is required.');
  }
  const requestId = `${parsed.pharmacyId}_adjreq_${cleanKey}`.slice(0, 128);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const batchRef = store.collection('batches').doc(parsed.batchId);
    const batchSnap = await tx.getDoc(batchRef);
    const reqRef = store.collection('stockAdjustmentRequests').doc(requestId);
    const reqSnap = await tx.getDoc(reqRef);

    const batchData = batchSnap.exists ? batchSnap.data() : undefined;
    const prodSnap = batchData?.productId
      ? await tx.getDoc(store.collection('products').doc(String(batchData.productId)))
      : null;
    const recordBranchId = (batchData?.branchId as string | null | undefined) || null;
    const branchSnap = recordBranchId
      ? await tx.getDoc(store.collection('branches').doc(recordBranchId))
      : null;

    const { member } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);
    assertMemberBranchAccess(member, recordBranchId);

    if (reqSnap.exists && reqSnap.data()) {
      const existing = reqSnap.data()!;
      if (existing.pharmacyId === parsed.pharmacyId && existing.batchId === parsed.batchId) {
        return {
          success: true,
          requestId,
          requestNumber: String(existing.requestNumber || requestId),
          currentQuantitySnapshot: Number(existing.currentQuantitySnapshot ?? 0),
          requestedQuantity: Number(existing.requestedQuantity ?? parsed.requestedQuantity),
          quantityDelta: Number(existing.quantityDelta ?? 0),
          status: 'pending',
          idempotentReplay: true,
        };
      }
      throw new HttpsError(
        'failed-precondition',
        'Idempotency key already used for a different stock adjustment request.'
      );
    }

    if (!batchData) {
      throw new HttpsError('not-found', 'Batch not found.');
    }
    if (batchData.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Batch does not belong to this pharmacy.');
    }
    assertTxBranchIsolation({
      pharmacyId: parsed.pharmacyId,
      recordBranchId,
      branchSnap,
      selectedBranchId: parsed.selectedBranchId ?? null,
      defaultBranchId: parsed.defaultBranchId ?? member.defaultBranchId ?? null,
      label: 'Target batch',
    });

    if (batchData.status === 'written_off' || batchData.status === 'returned') {
      throw new HttpsError(
        'failed-precondition',
        `Batch ${batchData.batchNumber} is in terminal status ${batchData.status} and cannot be adjusted.`
      );
    }

    const currentQuantitySnapshot =
      typeof batchData.quantityOnHand === 'number' && Number.isSafeInteger(batchData.quantityOnHand)
        ? batchData.quantityOnHand
        : 0;

    const quantityDelta = parsed.requestedQuantity - currentQuantitySnapshot;
    if (quantityDelta === 0) {
      throw new HttpsError(
        'failed-precondition',
        'Requested quantity equals current stock on hand; no adjustment needed.'
      );
    }

    if (DECREASE_ONLY_REASONS.has(parsed.reason) && quantityDelta > 0) {
      throw new HttpsError(
        'failed-precondition',
        `Adjustment reason "${parsed.reason}" cannot increase stock quantity.`
      );
    }

    const nowFs = store.serverTimestamp();
    const requestNumber = `ADJ-${getKolkataDateStr(store.nowMs()).replace(/-/g, '')}-${hashKey(requestId)
      .slice(0, 6)
      .toUpperCase()}`;
    const productNameSnapshot = prodSnap?.exists
      ? String(prodSnap.data()?.name || batchData.productId).slice(0, 160)
      : String(batchData.productId).slice(0, 160);
    const requesterName =
      caller.name?.trim() ||
      (memSnap.data()?.name ? String(memSnap.data()!.name).trim() : null) ||
      caller.email ||
      caller.uid;

    tx.set(reqRef, {
      requestId,
      requestNumber,
      idempotencyKey: parsed.idempotencyKey,
      pharmacyId: parsed.pharmacyId,
      branchId: recordBranchId,
      productId: String(batchData.productId),
      productNameSnapshot,
      batchId: parsed.batchId,
      batchNumberSnapshot: String(batchData.batchNumber || ''),
      expiryDateSnapshot: String(batchData.expiryDate || ''),
      currentQuantitySnapshot,
      requestedQuantity: parsed.requestedQuantity,
      quantityDelta,
      reason: parsed.reason,
      notes: parsed.notes?.trim() || null,
      markBatchStatus: parsed.markBatchStatus ?? null,
      status: 'pending',
      requestedByUid: caller.uid,
      requestedByEmail: caller.email || null,
      requestedByName: requesterName,
      reviewedByUid: null,
      reviewedByEmail: null,
      reviewedByName: null,
      reviewedAt: null,
      rejectionReason: null,
      approvedAdjustmentId: null,
      approvedMovementId: null,
      createdAt: nowFs,
      updatedAt: nowFs,
    });

    return {
      success: true,
      requestId,
      requestNumber,
      currentQuantitySnapshot,
      requestedQuantity: parsed.requestedQuantity,
      quantityDelta,
      status: 'pending',
    };
  });
}

export async function executeApproveStockAdjustmentRequestTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; name?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  requestId: string;
  requestNumber: string;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = ApproveStockAdjustmentRequestSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const reqRef = store.collection('stockAdjustmentRequests').doc(parsed.requestId);
    const reqSnap = await tx.getDoc(reqRef);
    const reqData = reqSnap.exists ? reqSnap.data() : undefined;

    const batchRef = reqData?.batchId
      ? store.collection('batches').doc(String(reqData.batchId))
      : null;
    const batchSnap = batchRef ? await tx.getDoc(batchRef) : null;
    const batchData = batchSnap?.exists ? batchSnap.data() : undefined;
    const prodSnap = batchData?.productId
      ? await tx.getDoc(store.collection('products').doc(String(batchData.productId)))
      : null;
    const recordBranchId = (reqData?.branchId as string | null | undefined) || null;
    const branchSnap = recordBranchId
      ? await tx.getDoc(store.collection('branches').doc(recordBranchId))
      : null;

    const { member } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);

    if (!reqData) {
      throw new HttpsError('not-found', 'Stock adjustment request not found.');
    }
    if (reqData.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError(
        'permission-denied',
        'Stock adjustment request does not belong to this pharmacy.'
      );
    }
    assertMemberBranchAccess(member, recordBranchId);
    assertTxBranchIsolation({
      pharmacyId: parsed.pharmacyId,
      recordBranchId,
      branchSnap,
      selectedBranchId: parsed.selectedBranchId ?? null,
      defaultBranchId: parsed.defaultBranchId ?? member.defaultBranchId ?? null,
      label: 'Stock adjustment request',
    });

    if (reqData.status === 'approved') {
      throw new HttpsError(
        'already-exists',
        'This stock adjustment request has already been approved.'
      );
    }
    if (reqData.status === 'rejected') {
      throw new HttpsError(
        'failed-precondition',
        'Rejected stock adjustment requests cannot be approved.'
      );
    }
    if (reqData.status !== 'pending') {
      throw new HttpsError(
        'failed-precondition',
        `Cannot approve request with status "${String(reqData.status)}".`
      );
    }

    if (!batchRef || !batchData) {
      throw new HttpsError('not-found', 'Target batch not found.');
    }
    if (batchData.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Target batch does not belong to this pharmacy.');
    }
    if ((batchData.branchId || null) !== recordBranchId) {
      throw new HttpsError('permission-denied', 'Target batch branch mismatch.');
    }
    if (batchData.status === 'written_off' || batchData.status === 'returned') {
      throw new HttpsError(
        'failed-precondition',
        `Batch ${batchData.batchNumber} is in terminal status ${batchData.status} and cannot be adjusted.`
      );
    }

    const previousQuantity =
      typeof batchData.quantityOnHand === 'number' && Number.isSafeInteger(batchData.quantityOnHand)
        ? batchData.quantityOnHand
        : 0;
    const snapshotQty = Number(reqData.currentQuantitySnapshot ?? 0);
    if (previousQuantity !== snapshotQty) {
      throw new HttpsError(
        'aborted',
        `Stock changed concurrently from ${snapshotQty} to ${previousQuantity} since request creation. Reject this request and submit a new one.`
      );
    }

    const requestedQuantity = Number(reqData.requestedQuantity);
    if (!Number.isSafeInteger(requestedQuantity) || requestedQuantity < 0) {
      throw new HttpsError('failed-precondition', 'Invalid requested quantity on request record.');
    }
    const quantityDelta = requestedQuantity - previousQuantity;
    if (quantityDelta === 0) {
      throw new HttpsError(
        'failed-precondition',
        'Requested quantity equals current stock on hand.'
      );
    }
    const reason = String(reqData.reason);
    if (DECREASE_ONLY_REASONS.has(reason) && quantityDelta > 0) {
      throw new HttpsError(
        'failed-precondition',
        `Adjustment reason "${reason}" cannot increase stock quantity.`
      );
    }

    const movementType =
      reason === 'supplier_return'
        ? 'return_out'
        : DECREASE_ONLY_REASONS.has(reason)
          ? 'write_off'
          : 'adjustment';

    const nextBatchStatus =
      reqData.markBatchStatus ||
      (requestedQuantity === 0 && reason === 'expired_stock'
        ? 'written_off'
        : requestedQuantity === 0 && reason === 'supplier_return'
          ? 'returned'
          : batchData.status || 'active');

    const nowFs = store.serverTimestamp();
    const adjRef = store.collection('inventoryAdjustments').doc();
    const movRef = store.collection('stockMovements').doc();
    const requestNumber = String(reqData.requestNumber || parsed.requestId);
    const prodName = prodSnap?.exists
      ? String(prodSnap.data()?.name || reqData.productNameSnapshot || batchData.productId)
      : String(reqData.productNameSnapshot || batchData.productId);
    const reviewerName =
      caller.name?.trim() ||
      (memSnap.data()?.name ? String(memSnap.data()!.name).trim() : null) ||
      caller.email ||
      caller.uid;

    tx.update(batchRef, {
      quantityOnHand: requestedQuantity,
      status: nextBatchStatus,
      updatedAt: nowFs,
    });

    tx.set(movRef, {
      id: movRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: recordBranchId,
      batchId: String(reqData.batchId),
      productId: String(batchData.productId),
      type: movementType,
      quantityDelta,
      previousQuantity,
      balanceAfter: requestedQuantity,
      referenceType: 'inventory_adjustment',
      referenceId: adjRef.id,
      referenceDocument: requestNumber,
      reason: `${reason}${reqData.notes ? `: ${String(reqData.notes).trim()}` : ''}`,
      createdByUid: caller.uid,
      createdAt: nowFs,
    });

    tx.set(adjRef, {
      adjustmentId: adjRef.id,
      requestId: parsed.requestId,
      pharmacyId: parsed.pharmacyId,
      branchId: recordBranchId,
      productId: String(batchData.productId),
      productNameSnapshot: prodName,
      batchId: String(reqData.batchId),
      batchNumberSnapshot: String(batchData.batchNumber || reqData.batchNumberSnapshot || ''),
      previousQuantity,
      adjustedQuantity: requestedQuantity,
      quantityDelta,
      reason,
      referenceDocument: requestNumber,
      notes: reqData.notes ? String(reqData.notes).trim() : null,
      movementId: movRef.id,
      adjustedByUid: caller.uid,
      createdAt: nowFs,
    });

    tx.update(reqRef, {
      status: 'approved',
      reviewedByUid: caller.uid,
      reviewedByEmail: caller.email || null,
      reviewedByName: reviewerName,
      reviewedAt: nowFs,
      rejectionReason: null,
      approvedAdjustmentId: adjRef.id,
      approvedMovementId: movRef.id,
      updatedAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'inventory_adjustment_approved',
      entityType: 'adjustment_request',
      entityId: parsed.requestId,
      before: { status: 'pending', quantityOnHand: previousQuantity, batchStatus: batchData.status },
      after: { status: 'approved', quantityOnHand: requestedQuantity, batchStatus: nextBatchStatus },
      details: {
        requestNumber,
        batchId: String(reqData.batchId),
        adjustmentId: adjRef.id,
        movementId: movRef.id,
        reason,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      requestId: parsed.requestId,
      requestNumber,
      adjustmentId: adjRef.id,
      movementId: movRef.id,
      previousQuantity,
      adjustedQuantity: requestedQuantity,
      quantityDelta,
    };
  });
}

export async function executeRejectStockAdjustmentRequestTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; name?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  requestId: string;
  status: 'rejected';
  rejectionReason: string;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = RejectStockAdjustmentRequestSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const reqRef = store.collection('stockAdjustmentRequests').doc(parsed.requestId);
    const reqSnap = await tx.getDoc(reqRef);
    const reqData = reqSnap.exists ? reqSnap.data() : undefined;
    const recordBranchId = (reqData?.branchId as string | null | undefined) || null;
    const branchSnap = recordBranchId
      ? await tx.getDoc(store.collection('branches').doc(recordBranchId))
      : null;

    const { member } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);

    if (!reqData) {
      throw new HttpsError('not-found', 'Stock adjustment request not found.');
    }
    if (reqData.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError(
        'permission-denied',
        'Stock adjustment request does not belong to this pharmacy.'
      );
    }
    assertMemberBranchAccess(member, recordBranchId);
    assertTxBranchIsolation({
      pharmacyId: parsed.pharmacyId,
      recordBranchId,
      branchSnap,
      selectedBranchId: parsed.selectedBranchId ?? null,
      defaultBranchId: parsed.defaultBranchId ?? member.defaultBranchId ?? null,
      label: 'Stock adjustment request',
    });

    if (reqData.status === 'approved') {
      throw new HttpsError(
        'failed-precondition',
        'Approved stock adjustment requests cannot be rejected.'
      );
    }
    if (reqData.status === 'rejected') {
      throw new HttpsError(
        'already-exists',
        'This stock adjustment request has already been rejected.'
      );
    }
    if (reqData.status !== 'pending') {
      throw new HttpsError(
        'failed-precondition',
        `Cannot reject request with status "${String(reqData.status)}".`
      );
    }

    const cleanReason = parsed.rejectionReason.trim();
    const nowFs = store.serverTimestamp();
    const reviewerName =
      caller.name?.trim() ||
      (memSnap.data()?.name ? String(memSnap.data()!.name).trim() : null) ||
      caller.email ||
      caller.uid;

    tx.update(reqRef, {
      status: 'rejected',
      rejectionReason: cleanReason,
      reviewedByUid: caller.uid,
      reviewedByEmail: caller.email || null,
      reviewedByName: reviewerName,
      reviewedAt: nowFs,
      updatedAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'inventory_adjustment_rejected',
      entityType: 'adjustment_request',
      entityId: parsed.requestId,
      before: { status: 'pending' },
      after: { status: 'rejected', rejectionReason: cleanReason },
      details: {
        requestNumber: String(reqData.requestNumber || parsed.requestId),
        batchId: String(reqData.batchId || ''),
        reason: String(reqData.reason || ''),
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      requestId: parsed.requestId,
      status: 'rejected',
      rejectionReason: cleanReason,
    };
  });
}

// ============================================================================
// 3. Inter-Branch Stock Transfers (Dispatch -> Receive / Cancel)
// ============================================================================

export async function executeDispatchStockTransferTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  transferId: string;
  transferNumber: string;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = DispatchStockTransferSchema.parse(rawData);
  if (parsed.sourceBranchId === parsed.destBranchId) {
    throw new HttpsError('invalid-argument', 'Source and destination branches must be different.');
  }
  const idempDocId = `${parsed.pharmacyId}_trdisp_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const settingsSnap = await tx.getDoc(store.collection('settings').doc(parsed.pharmacyId));
    const sourceBranchSnap = await tx.getDoc(store.collection('branches').doc(parsed.sourceBranchId));
    const destBranchSnap = await tx.getDoc(store.collection('branches').doc(parsed.destBranchId));
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const uniqueProductIds = Array.from(new Set(parsed.lines.map((l) => l.productId))).sort();
    const uniqueBatchIds = Array.from(new Set(parsed.lines.map((l) => l.sourceBatchId))).sort();

    const productMap = new Map<string, Record<string, any>>();
    for (const pid of uniqueProductIds) {
      const pSnap = await tx.getDoc(store.collection('products').doc(pid));
      if (pSnap.exists && pSnap.data()) productMap.set(pid, pSnap.data()!);
    }

    const batchMap = new Map<string, Record<string, any>>();
    for (const bid of uniqueBatchIds) {
      const bSnap = await tx.getDoc(store.collection('batches').doc(bid));
      if (bSnap.exists && bSnap.data()) batchMap.set(bid, bSnap.data()!);
    }

    // Validate
    const { member, pharmacy } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);
    assertMemberBranchAccess(member, parsed.sourceBranchId);

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        transferId: rec.transferId,
        transferNumber: rec.transferNumber,
        idempotentReplay: true,
      };
    }

    if (!sourceBranchSnap.exists || sourceBranchSnap.data()?.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('not-found', 'Source branch not found.');
    }
    if (sourceBranchSnap.data()?.status !== 'active') {
      throw new HttpsError('failed-precondition', 'Source branch is inactive.');
    }
    if (!destBranchSnap.exists || destBranchSnap.data()?.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('not-found', 'Destination branch not found.');
    }
    if (destBranchSnap.data()?.status !== 'active') {
      throw new HttpsError('failed-precondition', 'Destination branch is inactive.');
    }

    const defaultBranchId = settingsSnap.exists ? settingsSnap.data()?.defaultBranchId || null : null;
    const nowMs = store.nowMs();
    const requestedByBatch = new Map<string, number>();

    for (const line of parsed.lines) {
      const prod = productMap.get(line.productId);
      if (!prod || prod.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('not-found', `Product ${line.productId} not found.`);
      }
      const batch = batchMap.get(line.sourceBatchId);
      if (!batch || batch.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('not-found', `Source batch ${line.sourceBatchId} not found.`);
      }
      if (batch.productId !== line.productId) {
        throw new HttpsError('failed-precondition', `Batch ${batch.batchNumber} does not belong to ${prod.name}.`);
      }
      const effectiveBatchBranch = batch.branchId || defaultBranchId;
      if (effectiveBatchBranch && effectiveBatchBranch !== parsed.sourceBranchId) {
        throw new HttpsError(
          'failed-precondition',
          `Batch ${batch.batchNumber} belongs to another branch and cannot be dispatched from ${sourceBranchSnap.data()!.name}.`
        );
      }
      if (batch.status !== 'active') {
        throw new HttpsError('failed-precondition', `Batch ${batch.batchNumber} is ${batch.status}.`);
      }
      if (isBatchExpiredAt(batch.expiryDate, nowMs)) {
        throw new HttpsError('failed-precondition', `Expired batch ${batch.batchNumber} cannot be transferred.`);
      }
      requestedByBatch.set(
        line.sourceBatchId,
        (requestedByBatch.get(line.sourceBatchId) || 0) + line.quantity
      );
    }

    for (const [batchId, qty] of requestedByBatch.entries()) {
      const batch = batchMap.get(batchId)!;
      if (typeof batch.quantityOnHand !== 'number' || batch.quantityOnHand < qty) {
        throw new HttpsError(
          'failed-precondition',
          `Insufficient stock in batch ${batch.batchNumber} (available ${batch.quantityOnHand}, requested ${qty}).`
        );
      }
    }

    // Writes
    const nowFs = store.serverTimestamp();
    const seq = typeof pharmacy.nextTransferSeq === 'number' && pharmacy.nextTransferSeq >= 1
      ? pharmacy.nextTransferSeq
      : 1;
    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    const transferNumber = `${prefix}/TRF/${finYear}/${seq.toString().padStart(5, '0')}`;
    const transferRef = store.collection('stockTransfers').doc();

    tx.update(pharmacyRef, {
      nextTransferSeq: seq + 1,
      updatedAt: nowFs,
    });

    const runningBal = new Map<string, number>();
    for (const [batchId, totalQty] of requestedByBatch.entries()) {
      const batch = batchMap.get(batchId)!;
      const startQ: number = batch.quantityOnHand;
      runningBal.set(batchId, startQ);
      tx.update(store.collection('batches').doc(batchId), {
        quantityOnHand: startQ - totalQty,
        updatedAt: nowFs,
      });
    }

    const transferLines = parsed.lines.map((line) => {
      const prod = productMap.get(line.productId)!;
      const batch = batchMap.get(line.sourceBatchId)!;
      const prevBal = runningBal.get(line.sourceBatchId)!;
      const nextBal = prevBal - line.quantity;
      runningBal.set(line.sourceBatchId, nextBal);

      const mRef = store.collection('stockMovements').doc();
      tx.set(mRef, {
        id: mRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: parsed.sourceBranchId,
        batchId: line.sourceBatchId,
        productId: line.productId,
        type: 'transfer_out',
        quantityDelta: -line.quantity,
        previousQuantity: prevBal,
        balanceAfter: nextBal,
        referenceType: 'stock_transfer',
        referenceId: transferRef.id,
        referenceDocument: transferNumber,
        reason: `Dispatched to ${destBranchSnap.data()!.name}`,
        createdByUid: caller.uid,
        createdAt: nowFs,
      });

      return {
        productId: line.productId,
        productNameSnapshot: prod.name,
        strengthSnapshot: prod.strength || '',
        sourceBatchId: line.sourceBatchId,
        destBatchId: null,
        batchNumber: batch.batchNumber,
        expiryDate: batch.expiryDate,
        mfgDate: batch.mfgDate || null,
        quantity: line.quantity,
        purchasePricePaise: batch.purchasePricePaise,
        sellingPricePaise: batch.sellingPricePaise,
        supplierName: batch.supplierName || '',
      };
    });

    tx.set(transferRef, {
      transferId: transferRef.id,
      pharmacyId: parsed.pharmacyId,
      transferNumber,
      sourceBranchId: parsed.sourceBranchId,
      sourceBranchName: sourceBranchSnap.data()!.name,
      destBranchId: parsed.destBranchId,
      destBranchName: destBranchSnap.data()!.name,
      status: 'in_transit',
      dispatchNotes: parsed.dispatchNotes?.trim() || null,
      receiveNotes: null,
      cancelReason: null,
      lines: transferLines,
      dispatchedByUid: caller.uid,
      dispatchedAt: nowFs,
      receivedByUid: null,
      receivedAt: null,
      cancelledByUid: null,
      cancelledAt: null,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'stock_transfer_dispatch',
      transferId: transferRef.id,
      transferNumber,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'dispatch_stock_transfer',
      entityType: 'stockTransfer',
      entityId: transferRef.id,
      after: {
        transferNumber,
        sourceBranchId: parsed.sourceBranchId,
        destBranchId: parsed.destBranchId,
        lineCount: transferLines.length,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      transferId: transferRef.id,
      transferNumber,
    };
  });
}

export async function executeReceiveStockTransferTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  transferId: string;
  status: 'received';
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = ReceiveStockTransferSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_trrecv_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const transferRef = store.collection('stockTransfers').doc(parsed.transferId);
    const tSnap = await tx.getDoc(transferRef);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    if (!tSnap.exists || !tSnap.data()) {
      throw new HttpsError('not-found', 'Stock transfer not found.');
    }
    const transfer = tSnap.data()!;
    if (transfer.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Transfer does not belong to this pharmacy.');
    }

    const lines: Array<Record<string, any>> = Array.isArray(transfer.lines) ? transfer.lines : [];
    const candidateIds = new Set<string>();
    const lineMeta = lines.map((line) => {
      const batchKey = computeBatchKey(String(line.batchNumber || ''));
      const isolatedId = `${parsed.pharmacyId}_${transfer.destBranchId}_${line.productId}_${batchKey}`;
      const legacyId = `${parsed.pharmacyId}_${line.productId}_${batchKey}`;
      candidateIds.add(isolatedId);
      candidateIds.add(legacyId);
      return { line, batchKey, isolatedId, legacyId };
    });

    const batchSnapMap = new Map<string, Record<string, any>>();
    for (const bid of Array.from(candidateIds).sort()) {
      const bSnap = await tx.getDoc(store.collection('batches').doc(bid));
      if (bSnap.exists && bSnap.data()) batchSnapMap.set(bid, bSnap.data()!);
    }

    const { member } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);
    assertMemberBranchAccess(member, transfer.destBranchId);

    if (idempSnap.exists && idempSnap.data()) {
      return {
        success: true,
        transferId: parsed.transferId,
        status: 'received',
        idempotentReplay: true,
      };
    }
    if (transfer.status === 'received') {
      throw new HttpsError('failed-precondition', 'Stock transfer is already received.');
    }
    if (transfer.status === 'cancelled') {
      throw new HttpsError('failed-precondition', 'Cancelled stock transfer cannot be received.');
    }

    const nowFs = store.serverTimestamp();
    const resolvedDestBatchByLine = lineMeta.map((m) => {
      const isolated = batchSnapMap.get(m.isolatedId);
      const legacy = batchSnapMap.get(m.legacyId);
      // Only reuse legacy un-prefixed batchId if it already belongs to destBranchId
      const targetBatchId =
        !isolated && legacy && legacy.branchId === transfer.destBranchId
          ? m.legacyId
          : m.isolatedId;
      return { ...m, targetBatchId };
    });

    // Aggregate incoming per dest batchId
    const incomingByBatch = new Map<
      string,
      {
        batchId: string;
        batchKey: string;
        productId: string;
        batchNumber: string;
        expiryDate: string;
        mfgDate: string | null;
        sellingPricePaise: number;
        supplierName: string;
        addedQty: number;
        addedCostPaise: number;
        lines: Array<{ qty: number }>;
      }
    >();

    for (const item of resolvedDestBatchByLine) {
      const qty = Number(item.line.quantity || 0);
      const costPaise = Number(item.line.purchasePricePaise || 0);
      const prev = incomingByBatch.get(item.targetBatchId);
      if (prev) {
        prev.addedQty += qty;
        prev.addedCostPaise += qty * costPaise;
        prev.lines.push({ qty });
      } else {
        incomingByBatch.set(item.targetBatchId, {
          batchId: item.targetBatchId,
          batchKey: item.batchKey,
          productId: item.line.productId,
          batchNumber: item.line.batchNumber,
          expiryDate: item.line.expiryDate,
          mfgDate: item.line.mfgDate || null,
          sellingPricePaise: Number(item.line.sellingPricePaise || 0),
          supplierName: String(item.line.supplierName || ''),
          addedQty: qty,
          addedCostPaise: qty * costPaise,
          lines: [{ qty }],
        });
      }
    }

    for (const grp of incomingByBatch.values()) {
      const existing = batchSnapMap.get(grp.batchId);
      const startQ = existing && typeof existing.quantityOnHand === 'number' ? existing.quantityOnHand : 0;
      const finalQ = startQ + grp.addedQty;
      const existingVal =
        existing && typeof existing.purchasePricePaise === 'number' && startQ > 0
          ? startQ * existing.purchasePricePaise
          : 0;
      const weightedCost = finalQ > 0 ? roundHalfUpDiv(existingVal + grp.addedCostPaise, finalQ) : 0;

      tx.set(store.collection('batches').doc(grp.batchId), {
        batchId: grp.batchId,
        batchKey: grp.batchKey,
        pharmacyId: parsed.pharmacyId,
        branchId: transfer.destBranchId,
        productId: grp.productId,
        batchNumber: grp.batchNumber,
        mfgDate: grp.mfgDate || existing?.mfgDate || null,
        expiryDate: grp.expiryDate,
        quantityOnHand: finalQ,
        purchasePricePaise: weightedCost,
        sellingPricePaise: grp.sellingPricePaise,
        supplierName: grp.supplierName || existing?.supplierName || '',
        supplierId: existing?.supplierId || null,
        purchaseId: existing?.purchaseId || null,
        status: 'active',
        createdAt: existing ? existing.createdAt : nowFs,
        updatedAt: nowFs,
      });

      let runningBal = startQ;
      for (const l of grp.lines) {
        const prevBal = runningBal;
        runningBal += l.qty;
        const mRef = store.collection('stockMovements').doc();
        tx.set(mRef, {
          id: mRef.id,
          pharmacyId: parsed.pharmacyId,
          branchId: transfer.destBranchId,
          batchId: grp.batchId,
          productId: grp.productId,
          type: 'transfer_in',
          quantityDelta: l.qty,
          previousQuantity: prevBal,
          balanceAfter: runningBal,
          referenceType: 'stock_transfer',
          referenceId: parsed.transferId,
          referenceDocument: transfer.transferNumber,
          reason: `Received from ${transfer.sourceBranchName}`,
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      }
    }

    const updatedLines = resolvedDestBatchByLine.map((item) => ({
      ...item.line,
      destBatchId: item.targetBatchId,
    }));

    tx.update(transferRef, {
      status: 'received',
      receiveNotes: parsed.receiveNotes?.trim() || null,
      lines: updatedLines,
      receivedByUid: caller.uid,
      receivedAt: nowFs,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'stock_transfer_receive',
      transferId: parsed.transferId,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'receive_stock_transfer',
      entityType: 'stockTransfer',
      entityId: parsed.transferId,
      after: {
        transferNumber: transfer.transferNumber,
        destBranchId: transfer.destBranchId,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      transferId: parsed.transferId,
      status: 'received',
    };
  });
}

export async function executeCancelStockTransferTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  transferId: string;
  status: 'cancelled';
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = CancelStockTransferSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_trcanc_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const transferRef = store.collection('stockTransfers').doc(parsed.transferId);
    const tSnap = await tx.getDoc(transferRef);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    if (!tSnap.exists || !tSnap.data()) {
      throw new HttpsError('not-found', 'Stock transfer not found.');
    }
    const transfer = tSnap.data()!;
    if (transfer.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Transfer does not belong to this pharmacy.');
    }

    const lines: Array<Record<string, any>> = Array.isArray(transfer.lines) ? transfer.lines : [];
    const sourceBatchIds = Array.from(new Set(lines.map((l) => String(l.sourceBatchId || '')).filter(Boolean))).sort();
    const sourceBatchMap = new Map<string, Record<string, any>>();
    for (const bid of sourceBatchIds) {
      const bSnap = await tx.getDoc(store.collection('batches').doc(bid));
      if (bSnap.exists && bSnap.data()) sourceBatchMap.set(bid, bSnap.data()!);
    }

    const { member } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);
    assertMemberBranchAccess(member, transfer.sourceBranchId);

    if (idempSnap.exists && idempSnap.data()) {
      return {
        success: true,
        transferId: parsed.transferId,
        status: 'cancelled',
        idempotentReplay: true,
      };
    }
    if (transfer.status === 'received') {
      throw new HttpsError('failed-precondition', 'Received stock transfers cannot be cancelled.');
    }
    if (transfer.status === 'cancelled') {
      throw new HttpsError('failed-precondition', 'Stock transfer is already cancelled.');
    }

    const restoreByBatch = new Map<string, number>();
    for (const line of lines) {
      restoreByBatch.set(
        line.sourceBatchId,
        (restoreByBatch.get(line.sourceBatchId) || 0) + Number(line.quantity || 0)
      );
    }

    const nowFs = store.serverTimestamp();
    const runningBal = new Map<string, number>();
    for (const [batchId, restoreQty] of restoreByBatch.entries()) {
      const batch = sourceBatchMap.get(batchId);
      if (!batch) {
        throw new HttpsError('not-found', `Original source batch ${batchId} not found for restoration.`);
      }
      const startQ = typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0;
      runningBal.set(batchId, startQ);
      tx.update(store.collection('batches').doc(batchId), {
        quantityOnHand: startQ + restoreQty,
        updatedAt: nowFs,
      });
    }

    for (const line of lines) {
      const prevBal = runningBal.get(line.sourceBatchId)!;
      const qty = Number(line.quantity || 0);
      const nextBal = prevBal + qty;
      runningBal.set(line.sourceBatchId, nextBal);

      const mRef = store.collection('stockMovements').doc();
      tx.set(mRef, {
        id: mRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: transfer.sourceBranchId,
        batchId: line.sourceBatchId,
        productId: line.productId,
        type: 'transfer_in',
        quantityDelta: qty,
        previousQuantity: prevBal,
        balanceAfter: nextBal,
        referenceType: 'stock_transfer',
        referenceId: parsed.transferId,
        referenceDocument: transfer.transferNumber,
        reason: `Transfer cancelled: ${parsed.cancelReason.trim()}`,
        createdByUid: caller.uid,
        createdAt: nowFs,
      });
    }

    tx.update(transferRef, {
      status: 'cancelled',
      cancelReason: parsed.cancelReason.trim(),
      cancelledByUid: caller.uid,
      cancelledAt: nowFs,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'stock_transfer_cancel',
      transferId: parsed.transferId,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'cancel_stock_transfer',
      entityType: 'stockTransfer',
      entityId: parsed.transferId,
      reason: parsed.cancelReason.trim(),
      createdAt: nowFs,
    });

    return {
      success: true,
      transferId: parsed.transferId,
      status: 'cancelled',
    };
  });
}

// ============================================================================
// 4. executeApproveReorderDraftPosTx (Owner-Only Approval -> Draft POs Only)
// ============================================================================

export async function executeApproveReorderDraftPosTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  createdPurchaseIds: string[];
  poNumbers: string[];
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = ApproveReorderDraftPosSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_reorder_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const uniqueProductIds = Array.from(new Set(parsed.items.map((i) => i.productId))).sort();
    const uniqueSupplierIds = Array.from(
      new Set(parsed.items.map((i) => i.supplierId).filter((s): s is string => Boolean(s)))
    ).sort();

    const productMap = new Map<string, Record<string, any>>();
    for (const pid of uniqueProductIds) {
      const pSnap = await tx.getDoc(store.collection('products').doc(pid));
      if (pSnap.exists && pSnap.data()) productMap.set(pid, pSnap.data()!);
    }

    const supplierMap = new Map<string, Record<string, any>>();
    for (const sid of uniqueSupplierIds) {
      const sSnap = await tx.getDoc(store.collection('suppliers').doc(sid));
      if (sSnap.exists && sSnap.data()) supplierMap.set(sid, sSnap.data()!);
    }

    const { pharmacy } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        createdPurchaseIds: rec.createdPurchaseIds || [],
        poNumbers: rec.poNumbers || [],
        idempotentReplay: true,
      };
    }

    const groups = new Map<
      string,
      {
        supplierId: string | null;
        supplierName: string;
        supplierGstin: string | null;
        paymentTermsDays: number;
        items: typeof parsed.items;
      }
    >();

    for (const item of parsed.items) {
      const prod = productMap.get(item.productId);
      if (!prod || prod.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('not-found', `Product ${item.productId} not found.`);
      }
      const sup = item.supplierId ? supplierMap.get(item.supplierId) : undefined;
      if (item.supplierId && (!sup || sup.pharmacyId !== parsed.pharmacyId)) {
        throw new HttpsError('not-found', `Supplier ${item.supplierId} not found.`);
      }

      const key = item.supplierId || `unassigned_${(item.supplierName || 'Preferred').toLowerCase()}`;
      const existingGroup = groups.get(key);
      if (existingGroup) {
        existingGroup.items.push(item);
      } else {
        groups.set(key, {
          supplierId: item.supplierId || null,
          supplierName: sup?.name || item.supplierName || 'Preferred Supplier (To Confirm)',
          supplierGstin: sup?.gstin || null,
          paymentTermsDays: typeof sup?.paymentTermsDays === 'number' ? sup.paymentTermsDays : 30,
          items: [item],
        });
      }
    }

    const nowMs = store.nowMs();
    const nowFs = store.serverTimestamp();
    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    let poSeq =
      typeof pharmacy.nextPurchaseOrderSeq === 'number' && pharmacy.nextPurchaseOrderSeq >= 1
        ? pharmacy.nextPurchaseOrderSeq
        : 1;
    const todayStr = getKolkataDateStr(nowMs);
    // Placeholder future expiry (+24 months) for draft PO only — confirmed upon GRN inward
    const futureExpDate = new Date(nowMs + 730 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const createdPurchaseIds: string[] = [];
    const poNumbers: string[] = [];

    for (const grp of groups.values()) {
      const purRef = store.collection('purchases').doc();
      const poNumber = `${prefix}/PO/${finYear}/${poSeq.toString().padStart(5, '0')}`;
      poSeq += 1;

      const summary = computePurchaseSummaryServer({
        lines: grp.items.map((item) => {
          const prod = productMap.get(item.productId)!;
          return {
            quantity: item.quantity,
            freeQuantity: 0,
            purchasePricePaise: item.purchasePricePaise,
            discountPaise: 0,
            gstPercent: typeof prod.gstPercent === 'number' ? prod.gstPercent : 12,
            taxMode: 'exclusive',
          };
        }),
        invoiceDiscountPaise: 0,
        supplyType: 'intra_state',
        hasSupplierGstin: Boolean(grp.supplierGstin),
      });

      const poLines = grp.items.map((item, idx) => {
        const prod = productMap.get(item.productId)!;
        const calc = summary.lines[idx];
        return {
          productId: item.productId,
          productNameSnapshot: prod.name,
          batchNumber: 'PENDING',
          mfgDate: null,
          expiryDate: futureExpDate,
          quantity: item.quantity,
          freeQuantity: 0,
          purchasePricePaise: item.purchasePricePaise,
          sellingPricePaise: prod.mrpPaise,
          discountPaise: 0,
          gstPercent: calc.gstPercent,
          taxMode: 'exclusive',
          taxablePaise: calc.taxablePaise,
          gstPaise: calc.gstPaise,
          cgstPaise: calc.cgstPaise,
          sgstPaise: calc.sgstPaise,
          igstPaise: calc.igstPaise,
          effectiveUnitCostPaise: calc.effectiveUnitCostPaise,
          lineTotalPaise: calc.lineTotalPaise,
        };
      });

      tx.set(purRef, {
        purchaseId: purRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: parsed.branchId || null,
        supplierId: grp.supplierId,
        supplierName: grp.supplierName,
        supplierGstin: grp.supplierGstin,
        poNumber,
        grnNumber: null,
        supplierInvoiceNo: 'PO-PENDING-INV',
        purchaseDate: todayStr,
        dueDate: computeKolkataDueDateServer(todayStr, grp.paymentTermsDays, nowMs),
        paymentTermsDays: grp.paymentTermsDays,
        supplyType: 'intra_state',
        taxMode: 'exclusive',
        taxablePaise: summary.taxablePaise,
        discountPaise: 0,
        invoiceDiscountPaise: 0,
        gstPaise: summary.gstPaise,
        cgstPaise: summary.cgstPaise,
        sgstPaise: summary.sgstPaise,
        igstPaise: summary.igstPaise,
        itcEligibility: summary.itcEligibility,
        itcEligiblePaise: summary.itcEligiblePaise,
        notes: 'Owner-approved reorder suggestion (Draft PO — stock unchanged until GRN)',
        status: 'draft',
        idempotencyKey: `${parsed.idempotencyKey}_${purRef.id}`,
        totalPaise: summary.totalPaise,
        lines: poLines,
        createdAt: nowFs,
        updatedAt: nowFs,
        createdByUid: caller.uid,
      });

      createdPurchaseIds.push(purRef.id);
      poNumbers.push(poNumber);
    }

    tx.update(pharmacyRef, {
      nextPurchaseOrderSeq: poSeq,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'reorder_approve',
      createdPurchaseIds,
      poNumbers,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'owner_approve_reorder_po',
      entityType: 'purchase',
      entityId: createdPurchaseIds[0] || parsed.pharmacyId,
      after: { createdPurchaseIds, poNumbers },
      createdAt: nowFs,
    });

    return {
      success: true,
      createdPurchaseIds,
      poNumbers,
    };
  });
}

// ============================================================================
// 5. executeRunBranchMigrationTx (Owner-Only Reversible Schema Migration)
// ============================================================================

const MIGRATION_COLLECTIONS = [
  'batches',
  'purchases',
  'sales',
  'stockMovements',
  'returns',
  'heldBills',
] as const;

export async function executeRunBranchMigrationTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  action: 'plan' | 'apply' | 'rollback';
  migrationId: string;
  defaultBranchId: string | null;
  counts: Record<string, number>;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = RunBranchMigrationSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const settingsRef = store.collection('settings').doc(parsed.pharmacyId);
    const settingsSnap = await tx.getDoc(settingsRef);
    const branchesSnap = await tx.getQuery(
      store.collection('branches').where('pharmacyId', '==', parsed.pharmacyId).limit(50)
    );

    const collectionSnaps = new Map<string, DocSnapLike[]>();
    for (const colName of MIGRATION_COLLECTIONS) {
      const qSnap = await tx.getQuery(
        store.collection(colName).where('pharmacyId', '==', parsed.pharmacyId).limit(400)
      );
      collectionSnaps.set(colName, qSnap.docs);
    }

    const { pharmacy } = assertTxMemberAndSub(caller, memSnap, pharmacySnap);

    const existingBranches = branchesSnap.docs;
    const settingsData = settingsSnap.exists ? settingsSnap.data() || {} : {};
    const resolvedDefaultBranchDoc =
      existingBranches.find((b) => b.id === parsed.defaultBranchId) ||
      existingBranches.find((b) => b.data()?.isDefault) ||
      existingBranches[0] ||
      null;

    const nowMs = store.nowMs();
    const nowFs = store.serverTimestamp();
    const targetMigrationId =
      parsed.migrationId?.trim() ||
      (parsed.action === 'rollback'
        ? String(settingsData.lastBranchMigrationId || '')
        : `brmig_${nowMs}`);

    if (parsed.action === 'rollback' && !targetMigrationId) {
      throw new HttpsError('failed-precondition', 'No prior branch migrationId found to roll back.');
    }

    const counts: Record<string, number> = {};

    if (parsed.action === 'plan') {
      for (const colName of MIGRATION_COLLECTIONS) {
        const docs = collectionSnaps.get(colName) || [];
        counts[colName] = docs.filter((d) => !d.data()?.branchId).length;
      }
      return {
        success: true,
        action: 'plan',
        migrationId: targetMigrationId,
        defaultBranchId: resolvedDefaultBranchDoc?.id || settingsData.defaultBranchId || null,
        counts,
      };
    }

    if (parsed.action === 'apply') {
      let defaultBranchId = resolvedDefaultBranchDoc?.id || settingsData.defaultBranchId || null;
      if (!defaultBranchId) {
        const newBrRef: DocRefLike = store.collection('branches').doc();
        defaultBranchId = newBrRef.id;
        tx.set(newBrRef, {
          branchId: defaultBranchId,
          pharmacyId: parsed.pharmacyId,
          name: `${pharmacy.name} Main`,
          code: 'MAIN',
          addressLine: pharmacy.addressLine || '',
          city: pharmacy.city || '',
          state: pharmacy.state || '',
          pincode: pharmacy.pincode || '',
          phone: pharmacy.phone || '',
          drugLicenceNo: pharmacy.drugLicenceNo || null,
          gstin: pharmacy.gstin || null,
          isDefault: true,
          status: 'active',
          createdAt: nowFs,
          updatedAt: nowFs,
          createdByUid: caller.uid,
        });
      }

      for (const colName of MIGRATION_COLLECTIONS) {
        const docs = collectionSnaps.get(colName) || [];
        let updated = 0;
        for (const docSnap of docs) {
          const data = docSnap.data() || {};
          if (!data.branchId) {
            tx.update(store.collection(colName).doc(docSnap.id), {
              branchId: defaultBranchId,
              branchMigrationId: targetMigrationId,
              updatedAt: nowFs,
            });
            updated += 1;
          }
        }
        counts[colName] = updated;
      }

      tx.set(
        settingsRef,
        {
          pharmacyId: parsed.pharmacyId,
          enableBranches: true,
          defaultBranchId,
          lastBranchMigrationId: targetMigrationId,
          updatedAt: nowFs,
          updatedByUid: caller.uid,
        },
        { merge: true }
      );

      tx.set(store.collection('auditLogs').doc(), {
        pharmacyId: parsed.pharmacyId,
        actorUid: caller.uid,
        action: 'branch_migration_apply',
        entityType: 'settings',
        entityId: parsed.pharmacyId,
        after: { migrationId: targetMigrationId, defaultBranchId, counts },
        createdAt: nowFs,
      });

      return {
        success: true,
        action: 'apply',
        migrationId: targetMigrationId,
        defaultBranchId,
        counts,
      };
    }

    // Rollback
    for (const colName of MIGRATION_COLLECTIONS) {
      const docs = collectionSnaps.get(colName) || [];
      let reverted = 0;
      for (const docSnap of docs) {
        const data = docSnap.data() || {};
        if (data.branchMigrationId === targetMigrationId) {
          tx.update(store.collection(colName).doc(docSnap.id), {
            branchId: null,
            branchMigrationId: null,
            updatedAt: nowFs,
          });
          reverted += 1;
        }
      }
      counts[colName] = reverted;
    }

    if (settingsData.lastBranchMigrationId === targetMigrationId) {
      tx.set(
        settingsRef,
        {
          pharmacyId: parsed.pharmacyId,
          lastBranchMigrationId: null,
          updatedAt: nowFs,
          updatedByUid: caller.uid,
        },
        { merge: true }
      );
    }

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'branch_migration_rollback',
      entityType: 'settings',
      entityId: parsed.pharmacyId,
      after: { migrationId: targetMigrationId, counts },
      createdAt: nowFs,
    });

    return {
      success: true,
      action: 'rollback',
      migrationId: targetMigrationId,
      defaultBranchId: resolvedDefaultBranchDoc?.id || settingsData.defaultBranchId || null,
      counts,
    };
  });
}

// ============================================================================
// Callable Endpoints (asia-northeast1)
// ============================================================================

export const confirmProductPackaging = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'confirmProductPackaging', true);
    const parsed = ConfirmProductPackagingSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid packaging config.');
    }
    return executeConfirmProductPackagingTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const adjustInventoryStock = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'adjustInventoryStock', true);
    const parsed = AdjustInventoryStockSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid adjustment request.');
    }
    return executeAdjustInventoryStockTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const createStockAdjustmentRequest = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'createStockAdjustmentRequest', true);
    const parsed = CreateStockAdjustmentRequestSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        parsed.error.issues[0]?.message || 'Invalid stock adjustment request.'
      );
    }
    return executeCreateStockAdjustmentRequestTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        name: (request.auth.token.name as string | undefined) || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const approveStockAdjustmentRequest = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'approveStockAdjustmentRequest', true);
    const parsed = ApproveStockAdjustmentRequestSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        parsed.error.issues[0]?.message || 'Invalid stock adjustment approval payload.'
      );
    }
    return executeApproveStockAdjustmentRequestTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        name: (request.auth.token.name as string | undefined) || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const rejectStockAdjustmentRequest = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'rejectStockAdjustmentRequest', true);
    const parsed = RejectStockAdjustmentRequestSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        parsed.error.issues[0]?.message || 'Invalid stock adjustment rejection payload.'
      );
    }
    return executeRejectStockAdjustmentRequestTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        name: (request.auth.token.name as string | undefined) || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const dispatchStockTransfer = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'dispatchStockTransfer', true);
    const parsed = DispatchStockTransferSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid transfer dispatch.');
    }
    return executeDispatchStockTransferTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const receiveStockTransfer = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'receiveStockTransfer', true);
    const parsed = ReceiveStockTransferSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid transfer receipt.');
    }
    return executeReceiveStockTransferTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const cancelStockTransfer = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'cancelStockTransfer', true);
    const parsed = CancelStockTransferSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid transfer cancellation.');
    }
    return executeCancelStockTransferTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const approveReorderDraftPos = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'approveReorderDraftPos', true);
    const parsed = ApproveReorderDraftPosSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid reorder approval request.');
    }
    return executeApproveReorderDraftPosTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);

export const runBranchMigration = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    await checkRateLimit(request.auth.uid, 'runBranchMigration', true);
    const parsed = RunBranchMigrationSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid branch migration request.');
    }
    return executeRunBranchMigrationTx(
      txStore,
      {
        uid: request.auth.uid,
        email: request.auth.token.email || null,
        emailVerified: request.auth.token.email_verified === true,
      },
      parsed.data
    );
  }
);
