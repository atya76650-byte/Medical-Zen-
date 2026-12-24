import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../firebase.ts';
import type {
  GeneralItem,
  GeneralItemMovement,
  GeneralItemPricingStatus,
  GeneralItemReturn,
  ReturnRefundMode,
  TaxCategory,
} from '../../types/pharmacy.ts';
import {
  buildGeneralItemId,
  buildGeneralItemReturnId,
  canSellGeneralItemInPos,
} from '../../domain/generalItems.ts';
import { BackendCallError } from '../functionsClient.ts';
import { subscribeQuery, type FirestoreSyncError } from './firestoreUtils.ts';

export function subscribeGeneralItems(
  pharmacyId: string,
  onData: (items: GeneralItem[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(
    collection(db, 'generalItems'),
    where('pharmacyId', '==', pharmacyId),
    limit(500)
  );
  return subscribeQuery<GeneralItem & Record<string, unknown>>(
    q,
    `generalItems?pharmacyId=${pharmacyId}`,
    'itemId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name));
      onData(sorted);
    },
    onError
  );
}

export function subscribeGeneralItemMovements(
  pharmacyId: string,
  onData: (movements: GeneralItemMovement[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(
    collection(db, 'generalItemMovements'),
    where('pharmacyId', '==', pharmacyId),
    limit(500)
  );
  return subscribeQuery<GeneralItemMovement & Record<string, unknown>>(
    q,
    `generalItemMovements?pharmacyId=${pharmacyId}`,
    'movementId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(sorted);
    },
    onError
  );
}

export function subscribeGeneralItemReturns(
  pharmacyId: string,
  onData: (returns: GeneralItemReturn[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(
    collection(db, 'generalItemReturns'),
    where('pharmacyId', '==', pharmacyId),
    limit(250)
  );
  return subscribeQuery<GeneralItemReturn & Record<string, unknown>>(
    q,
    `generalItemReturns?pharmacyId=${pharmacyId}`,
    'returnId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(sorted);
    },
    onError
  );
}

export interface CreateGeneralItemInput {
  pharmacyId: string;
  branchId: string | null;
  idempotencyKey: string;
  name: string;
  brand: string | null;
  categoryId: string;
  categoryName: string;
  sku: string | null;
  skuLower: string | null;
  barcode: string | null;
  unit: string;
  packSize: string;
  purchaseCostPaise: number;
  sellingPricePaise: number | null;
  mrpPaise: number | null;
  pricingStatus: GeneralItemPricingStatus;
  initialQuantity: number;
  reorderLevel: number;
  hsnCode: string | null;
  taxCategory: TaxCategory;
  gstPercent: 0 | 5 | 12 | 18;
  trackBatchExpiry: boolean;
  batchNumber: string | null;
  expiryDate: string | null;
  supplierName: string | null;
  notes: string | null;
}

function mapGeneralItemFirestoreError(err: unknown, fallbackMessage: string): BackendCallError {
  const code = String((err as { code?: unknown })?.code || '');
  if (code.includes('permission-denied')) {
    return new BackendCallError('permission-denied', fallbackMessage);
  }
  if (code.includes('unauthenticated')) {
    return new BackendCallError('unauthenticated', 'Please sign in with a verified email account.');
  }
  if (code.includes('unavailable') || code.includes('deadline-exceeded')) {
    return new BackendCallError('unavailable', 'Network unavailable. Please retry — duplicate items are prevented automatically.');
  }
  if (err instanceof BackendCallError) return err;
  return new BackendCallError('internal', (err as Error)?.message || fallbackMessage);
}

/**
 * Single-document, idempotent General Item creation.
 * - Writes EXACTLY ONE authoritative document to `generalItems/{itemId}`.
 * - Does NOT create batch, stockMovement, or auditLog documents on initial creation.
 * - Retrying with the same idempotencyKey safely returns the existing item without duplicating stock.
 * - Non-owner members (pharmacist/cashier) create with pricingStatus: 'pending_price' (sellingPricePaise/mrpPaise = null).
 */
export async function createGeneralItemDocRemote(
  input: CreateGeneralItemInput
): Promise<{ itemId: string; idempotentReplay: boolean }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account to add general items.');
  }

  const itemId = buildGeneralItemId(input.pharmacyId, input.idempotencyKey);
  const itemRef = doc(db, 'generalItems', itemId);

  // Idempotency check: if a retry arrives for an item already persisted, return it cleanly.
  const existingSnap = await getDoc(itemRef);
  if (existingSnap.exists()) {
    const existingData = existingSnap.data() as Record<string, unknown>;
    if (existingData.pharmacyId === input.pharmacyId) {
      return { itemId, idempotentReplay: true };
    }
    throw new BackendCallError('permission-denied', 'Identifier conflict detected.');
  }

  // Duplicate barcode check within this pharmacy
  if (input.barcode) {
    const bcSnap = await getDocs(
      query(
        collection(db, 'generalItems'),
        where('pharmacyId', '==', input.pharmacyId),
        where('barcode', '==', input.barcode),
        limit(1)
      )
    );
    if (!bcSnap.empty && bcSnap.docs[0].id !== itemId) {
      throw new BackendCallError(
        'failed-precondition',
        `Barcode ${input.barcode} is already assigned to "${String(bcSnap.docs[0].data()?.name || 'another item')}" in your pharmacy.`
      );
    }
  }

  // Duplicate SKU check within this pharmacy
  if (input.skuLower) {
    const skuSnap = await getDocs(
      query(
        collection(db, 'generalItems'),
        where('pharmacyId', '==', input.pharmacyId),
        where('skuLower', '==', input.skuLower),
        limit(1)
      )
    );
    if (!skuSnap.empty && skuSnap.docs[0].id !== itemId) {
      throw new BackendCallError(
        'failed-precondition',
        `SKU "${input.sku}" is already used by "${String(skuSnap.docs[0].data()?.name || 'another item')}" in your pharmacy.`
      );
    }
  }

  const now = serverTimestamp();
  const cleanName = input.name.trim().slice(0, 160);
  const payload: Record<string, unknown> = {
    itemId,
    idempotencyKey: input.idempotencyKey.slice(0, 64),
    pharmacyId: input.pharmacyId,
    branchId: input.branchId || null,
    name: cleanName,
    nameLower: cleanName.toLowerCase(),
    brand: input.brand ? input.brand.trim().slice(0, 120) : null,
    categoryId: input.categoryId.trim().slice(0, 64),
    categoryName: input.categoryName.trim().slice(0, 80),
    sku: input.sku ? input.sku.trim().slice(0, 64) : null,
    skuLower: input.skuLower ? input.skuLower.trim().slice(0, 64) : null,
    barcode: input.barcode || null,
    unit: input.unit.trim().toLowerCase().slice(0, 30),
    packSize: input.packSize.trim().slice(0, 80),
    purchaseCostPaise: Math.max(0, Math.trunc(input.purchaseCostPaise)),
    sellingPricePaise: input.pricingStatus === 'configured' ? input.sellingPricePaise : null,
    mrpPaise: input.pricingStatus === 'configured' ? input.mrpPaise : null,
    pricingStatus: input.pricingStatus,
    currentStockQty: Math.max(0, Math.trunc(input.initialQuantity)),
    reorderLevel: Math.max(0, Math.trunc(input.reorderLevel)),
    hsnCode: input.hsnCode || null,
    taxCategory: input.taxCategory,
    gstPercent: input.gstPercent,
    trackBatchExpiry: Boolean(input.trackBatchExpiry),
    batchNumber: input.trackBatchExpiry ? (input.batchNumber || null) : null,
    expiryDate: input.trackBatchExpiry ? (input.expiryDate || null) : null,
    supplierName: input.supplierName ? input.supplierName.trim().slice(0, 160) : null,
    notes: input.notes ? input.notes.trim().slice(0, 400) : null,
    status: 'active',
    createdByUid: user.uid,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await setDoc(itemRef, payload);
  } catch (err) {
    throw mapGeneralItemFirestoreError(
      err,
      'Unable to create general item. Confirm your account has an active pharmacy membership and branch access (non-owners must leave selling price/MRP pending for the owner).'
    );
  }

  return { itemId, idempotentReplay: false };
}

export interface UpdateGeneralItemInput {
  pharmacyId: string;
  itemId: string;
  prev: GeneralItem;
  patch: {
    name?: string;
    brand?: string | null;
    categoryId?: string;
    categoryName?: string;
    sku?: string | null;
    skuLower?: string | null;
    barcode?: string | null;
    unit?: string;
    packSize?: string;
    purchaseCostPaise?: number;
    sellingPricePaise?: number | null;
    mrpPaise?: number | null;
    pricingStatus?: GeneralItemPricingStatus;
    reorderLevel?: number;
    hsnCode?: string | null;
    taxCategory?: TaxCategory;
    gstPercent?: 0 | 5 | 12 | 18;
    trackBatchExpiry?: boolean;
    batchNumber?: string | null;
    expiryDate?: string | null;
    supplierName?: string | null;
    notes?: string | null;
    status?: 'active' | 'archived';
  };
}

/**
 * Owner-only update for General Item details, protected pricing, GST, or archive status.
 */
export async function updateGeneralItemDocRemote(input: UpdateGeneralItemInput): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account.');
  }

  if (input.patch.skuLower && input.patch.skuLower !== input.prev.skuLower) {
    const skuSnap = await getDocs(
      query(
        collection(db, 'generalItems'),
        where('pharmacyId', '==', input.pharmacyId),
        where('skuLower', '==', input.patch.skuLower),
        limit(2)
      )
    );
    const dup = skuSnap.docs.find((d) => d.id !== input.itemId);
    if (dup) {
      throw new BackendCallError(
        'failed-precondition',
        `SKU "${input.patch.sku}" is already used by "${String(dup.data()?.name || 'another item')}".`
      );
    }
  }

  if (input.patch.barcode && input.patch.barcode !== input.prev.barcode) {
    const bcSnap = await getDocs(
      query(
        collection(db, 'generalItems'),
        where('pharmacyId', '==', input.pharmacyId),
        where('barcode', '==', input.patch.barcode),
        limit(2)
      )
    );
    const dup = bcSnap.docs.find((d) => d.id !== input.itemId);
    if (dup) {
      throw new BackendCallError(
        'failed-precondition',
        `Barcode ${input.patch.barcode} is already assigned to "${String(dup.data()?.name || 'another item')}".`
      );
    }
  }

  const updateFields: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (input.patch.name !== undefined) {
    const clean = input.patch.name.trim().slice(0, 160);
    updateFields.name = clean;
    updateFields.nameLower = clean.toLowerCase();
  }
  if (input.patch.brand !== undefined) updateFields.brand = input.patch.brand;
  if (input.patch.categoryId !== undefined) updateFields.categoryId = input.patch.categoryId;
  if (input.patch.categoryName !== undefined) updateFields.categoryName = input.patch.categoryName;
  if (input.patch.sku !== undefined) updateFields.sku = input.patch.sku;
  if (input.patch.skuLower !== undefined) updateFields.skuLower = input.patch.skuLower;
  if (input.patch.barcode !== undefined) updateFields.barcode = input.patch.barcode;
  if (input.patch.unit !== undefined) updateFields.unit = input.patch.unit;
  if (input.patch.packSize !== undefined) updateFields.packSize = input.patch.packSize;
  if (input.patch.purchaseCostPaise !== undefined) updateFields.purchaseCostPaise = input.patch.purchaseCostPaise;
  if (input.patch.sellingPricePaise !== undefined) updateFields.sellingPricePaise = input.patch.sellingPricePaise;
  if (input.patch.mrpPaise !== undefined) updateFields.mrpPaise = input.patch.mrpPaise;
  if (input.patch.pricingStatus !== undefined) updateFields.pricingStatus = input.patch.pricingStatus;
  if (input.patch.reorderLevel !== undefined) updateFields.reorderLevel = input.patch.reorderLevel;
  if (input.patch.hsnCode !== undefined) updateFields.hsnCode = input.patch.hsnCode;
  if (input.patch.taxCategory !== undefined) updateFields.taxCategory = input.patch.taxCategory;
  if (input.patch.gstPercent !== undefined) updateFields.gstPercent = input.patch.gstPercent;
  if (input.patch.trackBatchExpiry !== undefined) updateFields.trackBatchExpiry = input.patch.trackBatchExpiry;
  if (input.patch.batchNumber !== undefined) updateFields.batchNumber = input.patch.batchNumber;
  if (input.patch.expiryDate !== undefined) updateFields.expiryDate = input.patch.expiryDate;
  if (input.patch.supplierName !== undefined) updateFields.supplierName = input.patch.supplierName;
  if (input.patch.notes !== undefined) updateFields.notes = input.patch.notes;
  if (input.patch.status !== undefined) updateFields.status = input.patch.status;

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'generalItems', input.itemId);
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        throw new BackendCallError('not-found', 'General item no longer exists.');
      }
      tx.update(ref, updateFields);
    });
  } catch (err) {
    throw mapGeneralItemFirestoreError(
      err,
      'Only the pharmacy owner can edit general item details or protected selling prices.'
    );
  }
}

/**
 * Owner-only dedicated pricing setter for pending-price or existing items.
 */
export async function setGeneralItemPricingDocRemote(params: {
  pharmacyId: string;
  itemId: string;
  sellingPricePaise: number;
  mrpPaise: number;
  gstPercent: 0 | 5 | 12 | 18;
}): Promise<void> {
  if (!Number.isSafeInteger(params.mrpPaise) || params.mrpPaise <= 0) {
    throw new BackendCallError('invalid-argument', 'MRP must be a positive amount.');
  }
  if (
    !Number.isSafeInteger(params.sellingPricePaise) ||
    params.sellingPricePaise <= 0 ||
    params.sellingPricePaise > params.mrpPaise
  ) {
    throw new BackendCallError('invalid-argument', 'Selling price must be positive and cannot exceed MRP.');
  }

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'generalItems', params.itemId);
      const snap = await tx.get(ref);
      if (!snap.exists() || snap.data()?.pharmacyId !== params.pharmacyId) {
        throw new BackendCallError('not-found', 'General item not found in this pharmacy.');
      }
      tx.update(ref, {
        sellingPricePaise: params.sellingPricePaise,
        mrpPaise: params.mrpPaise,
        gstPercent: params.gstPercent,
        pricingStatus: 'configured',
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    throw mapGeneralItemFirestoreError(
      err,
      'Only the pharmacy owner can set or change protected selling prices and MRP.'
    );
  }
}

/**
 * Owner or pharmacist atomic stock restock/adjustment with append-only movement record.
 * Fails atomically — never fakes a stock movement if persistence fails.
 */
export async function updateGeneralItemStockDocRemote(params: {
  pharmacyId: string;
  itemId: string;
  mode: 'restock' | 'adjustment';
  quantity: number; // quantity to ADD for restock, or NEW physical count for adjustment
  reason: string;
  batchNumber?: string | null;
  expiryDate?: string | null;
}): Promise<{ movementId: string; previousQty: number; balanceAfter: number; delta: number }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account.');
  }

  const cleanReason = params.reason.trim().slice(0, 240);
  if (params.mode === 'adjustment' && cleanReason.length < 3) {
    throw new BackendCallError('invalid-argument', 'Provide a reason (at least 3 characters) for stock adjustment.');
  }

  const movementRef = doc(collection(db, 'generalItemMovements'));
  const itemRef = doc(db, 'generalItems', params.itemId);

  try {
    const result = await runTransaction(db, async (tx) => {
      const snap = await tx.get(itemRef);
      if (!snap.exists()) {
        throw new BackendCallError('not-found', 'General item no longer exists.');
      }
      const data = snap.data() as GeneralItem;
      if (data.pharmacyId !== params.pharmacyId) {
        throw new BackendCallError('permission-denied', 'Item does not belong to this pharmacy.');
      }
      const previousQty = Math.max(0, Number(data.currentStockQty) || 0);
      const nextQty =
        params.mode === 'restock'
          ? previousQty + Math.trunc(params.quantity)
          : Math.trunc(params.quantity);

      if (nextQty < 0 || nextQty > 1000000) {
        throw new BackendCallError('invalid-argument', 'Stock quantity must be between 0 and 1,000,000.');
      }
      const delta = nextQty - previousQty;
      if (delta === 0) {
        throw new BackendCallError('invalid-argument', 'Stock quantity did not change.');
      }

      const itemUpdate: Record<string, unknown> = {
        currentStockQty: nextQty,
        updatedAt: serverTimestamp(),
      };
      if (params.batchNumber !== undefined && data.trackBatchExpiry) {
        itemUpdate.batchNumber = params.batchNumber ? params.batchNumber.trim().slice(0, 64) : data.batchNumber;
      }
      if (params.expiryDate !== undefined && data.trackBatchExpiry) {
        itemUpdate.expiryDate = params.expiryDate ? params.expiryDate.trim().slice(0, 32) : data.expiryDate;
      }

      tx.update(itemRef, itemUpdate);
      tx.set(movementRef, {
        movementId: movementRef.id,
        pharmacyId: params.pharmacyId,
        branchId: data.branchId ?? null,
        itemId: params.itemId,
        itemNameSnapshot: String(data.name || '').slice(0, 160),
        type: params.mode === 'restock' ? 'restock' : 'adjustment',
        quantityDelta: delta,
        balanceAfter: nextQty,
        referenceId: null,
        reason: cleanReason || (params.mode === 'restock' ? 'Stock replenished' : 'Stock count adjusted'),
        createdByUid: user.uid,
        createdAt: serverTimestamp(),
      });

      return { previousQty, balanceAfter: nextQty, delta };
    });

    return { movementId: movementRef.id, ...result };
  } catch (err) {
    throw mapGeneralItemFirestoreError(
      err,
      'Only the pharmacy owner can add or adjust general item stock.'
    );
  }
}

/**
 * Atomic, idempotent return for General Items.
 * - Restores `currentStockQty` on `generalItems/{itemId}`.
 * - Writes append-only `generalItemReturns/{returnId}` and `generalItemMovements/{movementId}`.
 * - Never alters historical invoices.
 */
export async function createGeneralItemReturnDocRemote(params: {
  pharmacyId: string;
  branchId: string | null;
  idempotencyKey: string;
  saleId: string | null;
  reason: string;
  refundMode: ReturnRefundMode;
  lines: Array<{ itemId: string; quantity: number }>;
}): Promise<{ returnId: string; totalPaise: number; idempotentReplay: boolean }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account.');
  }
  if (!params.lines.length) {
    throw new BackendCallError('invalid-argument', 'Select at least one item to return.');
  }
  const cleanReason = params.reason.trim().slice(0, 240);
  if (cleanReason.length < 3) {
    throw new BackendCallError('invalid-argument', 'Enter a return reason (at least 3 characters).');
  }

  const returnId = buildGeneralItemReturnId(params.pharmacyId, params.idempotencyKey);
  const returnRef = doc(db, 'generalItemReturns', returnId);

  try {
    return await runTransaction(db, async (tx) => {
      const existingRet = await tx.get(returnRef);
      if (existingRet.exists()) {
        const d = existingRet.data() as Record<string, unknown>;
        return {
          returnId,
          totalPaise: Number(d.totalPaise) || 0,
          idempotentReplay: true,
        };
      }

      const itemSnaps = new Map<string, GeneralItem>();
      for (const line of params.lines) {
        if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
          throw new BackendCallError('invalid-argument', 'Return quantity must be a positive whole number.');
        }
        if (!itemSnaps.has(line.itemId)) {
          const snap = await tx.get(doc(db, 'generalItems', line.itemId));
          if (!snap.exists()) {
            throw new BackendCallError('not-found', `General item ${line.itemId} not found.`);
          }
          const data = snap.data() as GeneralItem;
          if (data.pharmacyId !== params.pharmacyId) {
            throw new BackendCallError('permission-denied', 'Cannot return items from another pharmacy.');
          }
          itemSnaps.set(line.itemId, data);
        }
      }

      const now = serverTimestamp();
      let totalPaise = 0;
      const returnLines = [];

      for (const line of params.lines) {
        const item = itemSnaps.get(line.itemId)!;
        const unitPricePaise = item.sellingPricePaise ?? 0;
        const lineTotalPaise = unitPricePaise * line.quantity;
        totalPaise += lineTotalPaise;
        const nextQty = Math.min(1000000, Math.max(0, Number(item.currentStockQty) || 0) + line.quantity);
        tx.update(doc(db, 'generalItems', line.itemId), {
          currentStockQty: nextQty,
          updatedAt: now,
        });
        const mvRef = doc(collection(db, 'generalItemMovements'));
        tx.set(mvRef, {
          movementId: mvRef.id,
          pharmacyId: params.pharmacyId,
          branchId: item.branchId ?? params.branchId ?? null,
          itemId: line.itemId,
          itemNameSnapshot: String(item.name || '').slice(0, 160),
          type: 'sales_return_in',
          quantityDelta: line.quantity,
          balanceAfter: nextQty,
          referenceId: returnId,
          reason: cleanReason,
          createdByUid: user.uid,
          createdAt: now,
        });
        returnLines.push({
          itemId: line.itemId,
          itemNameSnapshot: String(item.name || '').slice(0, 160),
          quantity: line.quantity,
          unitPricePaise,
          lineTotalPaise,
        });
      }

      tx.set(returnRef, {
        returnId,
        idempotencyKey: params.idempotencyKey.slice(0, 64),
        pharmacyId: params.pharmacyId,
        branchId: params.branchId ?? null,
        saleId: params.saleId ?? null,
        reason: cleanReason,
        refundMode: params.refundMode,
        totalPaise,
        lines: returnLines,
        createdByUid: user.uid,
        createdAt: now,
      });

      return { returnId, totalPaise, idempotentReplay: false };
    });
  } catch (err) {
    throw mapGeneralItemFirestoreError(err, 'Unable to record return for this general item.');
  }
}

/**
 * Explicit, owner-only, idempotent migration helper.
 * Preserves legacy `products` (productType === 'general') and never deletes old records.
 */
export async function migrateLegacyGeneralItemsDocRemote(
  items: GeneralItem[]
): Promise<{ migrated: number; skipped: number }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified owner account.');
  }

  let migrated = 0;
  let skipped = 0;
  for (const item of items) {
    const ref = doc(db, 'generalItems', item.itemId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      skipped += 1;
      continue;
    }
    const now = serverTimestamp();
    const { legacyProductId: _omitLegacyId, ...cleanDoc } = item;
    try {
      await setDoc(ref, {
        ...cleanDoc,
        nameLower: cleanDoc.name.toLowerCase(),
        status: 'active',
        createdByUid: user.uid,
        createdAt: now,
        updatedAt: now,
      });
      migrated += 1;
    } catch (err) {
      throw mapGeneralItemFirestoreError(
        err,
        'Migration requires active owner membership and operational pharmacy subscription.'
      );
    }
  }
  return { migrated, skipped };
}

/**
 * Helper used by `salesRepository.ts` to validate a General Item before sale checkout.
 */
export function assertGeneralItemSellable(item: GeneralItem): void {
  const check = canSellGeneralItemInPos(item);
  if (!check.allowed) {
    throw new BackendCallError('failed-precondition', `${item.name}: ${check.reason}`);
  }
}
