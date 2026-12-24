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
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../firebase.ts';
import type {
  Batch,
  BatchStatus,
  InventoryAdjustment,
  InventoryAdjustmentReason,
  PackagingUnitConfig,
  Product,
  ProductBarcode,
  ScanAuditEventPayload,
  StockAdjustmentRequest,
  StockMovement,
  StockTransfer,
  TaxCategory,
} from '../../types/pharmacy.ts';
import {
  buildNormalizedBatchKey,
  type CatalogueIdentityDraft,
  type ValidatedInventoryIntake,
} from '../../domain/cataloguePricing.ts';
import {
  computeApproveStockAdjustmentRequestPlan,
  computeCreateStockAdjustmentRequestPlan,
  computeRejectStockAdjustmentRequestPlan,
  resolveAdjustmentReferenceDocument,
  StockAdjustmentPlanError,
} from '../../domain/stockAdjustmentPlan.ts';
import { shouldUseFirestoreSaleFallback } from '../../domain/postSaleComputation.ts';
import {
  assertOperationalMembershipAndSubscription,
  type MembershipRecordCandidate,
  type PharmacyOwnerCandidate,
} from '../../domain/accessControl.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import { subscribeAllByPharmacy, type FirestoreSyncError } from './firestoreUtils.ts';
import { compareByFieldWithIdTieBreak } from '../../domain/pagination.ts';

export interface UpsertProductPayload {
  pharmacyId: string;
  productId?: string;
  branchId?: string | null;
  catalogueId?: string;
  name: string;
  genericName?: string;
  composition?: string;
  strength: string;
  dosageForm: Product['dosageForm'];
  manufacturer?: string;
  packSize: string;
  unitsPerPack: number;
  baseUnit?: string;
  packagingUnits?: PackagingUnitConfig[];
  packConfigConfirmed?: boolean;
  minStockUnits?: number;
  maxStockUnits?: number;
  sellingPricePaise?: number;
  mrpPaise: number;
  gstPercent: 0 | 5 | 12 | 18;
  hsnCode?: string | null;
  taxCategory?: TaxCategory;
  isScheduleH: boolean;
  lowStockThreshold: number;
  notes?: string;
  status: 'active' | 'archived';
  source: Product['source'];
}

export function subscribeProducts(
  pharmacyId: string,
  onData: (products: Product[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<Product & Record<string, unknown>>(
    'products',
    pharmacyId,
    'productId',
    onData,
    onError,
    {
      pageSize: 500,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.name || '', (x) => x.productId, 'asc')
        ),
    }
  );
}

export function subscribeProductBarcodes(
  pharmacyId: string,
  onData: (barcodes: ProductBarcode[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<ProductBarcode & Record<string, unknown>>(
    'productBarcodes',
    pharmacyId,
    'id',
    onData,
    onError,
    { pageSize: 500 }
  );
}

export function subscribeBatches(
  pharmacyId: string,
  onData: (batches: Batch[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<Batch & Record<string, unknown>>(
    'batches',
    pharmacyId,
    'batchId',
    onData,
    onError,
    {
      pageSize: 500,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.expiryDate || '', (x) => x.batchId, 'asc')
        ),
    }
  );
}

export function subscribeStockMovements(
  pharmacyId: string,
  onData: (movements: StockMovement[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<StockMovement & Record<string, unknown>>(
    'stockMovements',
    pharmacyId,
    'id',
    onData,
    onError,
    {
      pageSize: 500,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.id, 'desc')
        ),
    }
  );
}

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

const ALLOWED_PRODUCT_DOSAGE_FORMS = new Set<Product['dosageForm']>([
  'tablet',
  'capsule',
  'syrup',
  'injection',
  'cream',
  'drops',
  'other',
]);

const ALLOWED_PRODUCT_SOURCES = new Set([
  'pharmacy_entered',
  'catalogue',
  'imported',
  'pharmacist_confirmed_photo',
]);

const ALLOWED_GST_RATES = new Set<0 | 5 | 12 | 18>([0, 5, 12, 18]);

export async function upsertProductRemote(
  payload: UpsertProductPayload
): Promise<{ productId: string; success: boolean }> {
  try {
    return await callBackend<UpsertProductPayload, { productId: string; success: boolean }>(
      'upsertProduct',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (!shouldUseFirestoreSaleFallback(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user) {
      throw new BackendCallError('unauthenticated', 'Please sign in to save medicine products.');
    }
    if (!user.emailVerified) {
      throw new BackendCallError('permission-denied', 'Verified email is required to save medicine products.');
    }

    const cleanMrp = Math.round(Number(payload.mrpPaise));
    if (!Number.isSafeInteger(cleanMrp) || cleanMrp <= 0 || cleanMrp > 100000000) {
      throw new BackendCallError('invalid-argument', 'MRP must be greater than zero.');
    }
    const cleanSelling =
      payload.sellingPricePaise !== undefined && payload.sellingPricePaise !== null
        ? Math.round(Number(payload.sellingPricePaise))
        : cleanMrp;
    if (!Number.isSafeInteger(cleanSelling) || cleanSelling <= 0 || cleanSelling > cleanMrp) {
      throw new BackendCallError('invalid-argument', 'Selling price must be between 1 paisa and MRP.');
    }
    const rawGst = Number(payload.gstPercent);
    if (!ALLOWED_GST_RATES.has(rawGst as 0 | 5 | 12 | 18)) {
      throw new BackendCallError('invalid-argument', 'GST rate must be 0%, 5%, 12%, or 18%.');
    }
    const cleanGst = rawGst as 0 | 5 | 12 | 18;

    if (payload.productId) {
      const prodRef = doc(db, 'products', payload.productId);
      const prodSnap = await getDoc(prodRef);
      if (!prodSnap.exists()) {
        throw new BackendCallError('not-found', 'Medicine product not found.');
      }
      const existing = prodSnap.data() as Record<string, unknown>;
      if (existing.pharmacyId !== payload.pharmacyId) {
        throw new BackendCallError('permission-denied', 'Product does not belong to this pharmacy.');
      }

      const sameNonPrice =
        payload.name.trim().slice(0, 160) === String(existing.name || '').trim() &&
        (payload.genericName?.trim() || 'Not specified').slice(0, 200) ===
          String(existing.genericName || 'Not specified').trim() &&
        (payload.strength?.trim() || 'Standard').slice(0, 80) ===
          String(existing.strength || 'Standard').trim() &&
        payload.dosageForm === existing.dosageForm &&
        (payload.manufacturer?.trim() || 'Standard').slice(0, 160) ===
          String(existing.manufacturer || 'Standard').trim() &&
        (payload.packSize?.trim() || '1 strip').slice(0, 80) ===
          String(existing.packSize || '1 strip').trim() &&
        Math.min(10000, Math.max(1, Math.round(payload.unitsPerPack || 1))) ===
          Number(existing.unitsPerPack || 1) &&
        Math.min(1000000, Math.max(0, Math.round(payload.lowStockThreshold || 0))) ===
          Number(existing.lowStockThreshold ?? 0) &&
        Boolean(payload.isScheduleH) === Boolean(existing.isScheduleH) &&
        payload.status === existing.status;

      if (sameNonPrice) {
        await updateProductPricesRemote({
          pharmacyId: payload.pharmacyId,
          productId: payload.productId,
          prev: {
            mrpPaise: Number(existing.mrpPaise ?? cleanMrp),
            sellingPricePaise:
              typeof existing.sellingPricePaise === 'number'
                ? existing.sellingPricePaise
                : undefined,
            gstPercent: Number(existing.gstPercent ?? cleanGst),
          },
          next: {
            mrpPaise: cleanMrp,
            sellingPricePaise: cleanSelling,
            gstPercent: cleanGst,
          },
        });
        return { productId: payload.productId, success: true };
      }

      throw new BackendCallError(
        'unavailable',
        'Editing existing medicine details or archiving products requires the deployed Cloud Functions backend on this Starter Tier environment. You can still update MRP, selling price, GST rate, or packaging settings.'
      );
    }

    const cleanName = String(payload.name || '').trim().slice(0, 160);
    if (!cleanName) {
      throw new BackendCallError('invalid-argument', 'Medicine name is required.');
    }
    const cleanGeneric = (payload.genericName?.trim() || 'Not specified').slice(0, 200);
    const cleanComposition = payload.composition?.trim().slice(0, 240);
    const cleanStrength = (payload.strength?.trim() || 'Standard').slice(0, 80);
    const cleanDosageForm = ALLOWED_PRODUCT_DOSAGE_FORMS.has(payload.dosageForm)
      ? payload.dosageForm
      : 'other';
    const cleanManufacturer = (payload.manufacturer?.trim() || 'Standard').slice(0, 160);
    const cleanPackSize = (payload.packSize?.trim() || '1 strip').slice(0, 80);
    const cleanUnits = Math.min(10000, Math.max(1, Math.round(payload.unitsPerPack || 1)));
    const cleanLowStock = Math.min(1000000, Math.max(0, Math.round(payload.lowStockThreshold || 0)));
    const cleanHsn = payload.hsnCode ? String(payload.hsnCode).trim() : '';
    const cleanSource = ALLOWED_PRODUCT_SOURCES.has(String(payload.source || ''))
      ? payload.source
      : 'pharmacy_entered';
    const cleanNotes = payload.notes?.trim().slice(0, 400);

    const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
    const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
    const newProductRef = doc(collection(db, 'products'));

    try {
      await runTransaction(db, async (tx) => {
        const [memSnap, pharmacySnap] = await Promise.all([
          tx.get(memRef),
          tx.get(pharmacyRef),
        ]);
        assertOperationalMembershipAndSubscription({
          member: memSnap.exists() ? (memSnap.data() as MembershipRecordCandidate) : undefined,
          pharmacy: pharmacySnap.exists()
            ? (pharmacySnap.data() as PharmacyOwnerCandidate)
            : undefined,
          actorUid: user.uid,
          actorEmail: user.email ?? null,
          ownerRequiredMessage: 'Only the verified Pharmacy Owner can create medicine products.',
          actionLabel: 'create medicine products',
        });

        const now = serverTimestamp();
        const docData: Record<string, unknown> = {
          productId: newProductRef.id,
          pharmacyId: payload.pharmacyId,
          ...(payload.catalogueId?.trim()
            ? { catalogueId: payload.catalogueId.trim().slice(0, 120) }
            : {}),
          name: cleanName,
          nameLower: cleanName.toLowerCase(),
          genericName: cleanGeneric,
          genericNameLower: cleanGeneric.toLowerCase(),
          ...(cleanComposition ? { composition: cleanComposition } : {}),
          strength: cleanStrength,
          dosageForm: cleanDosageForm,
          manufacturer: cleanManufacturer,
          packSize: cleanPackSize,
          unitsPerPack: cleanUnits,
          baseUnit: (payload.baseUnit?.trim().toLowerCase() || 'unit').slice(0, 30),
          packagingUnits: [],
          packConfigConfirmed: false,
          sellingPricePaise: cleanSelling,
          mrpPaise: cleanMrp,
          gstPercent: cleanGst,
          ...(cleanHsn && /^[0-9]{4,8}$/.test(cleanHsn) ? { hsnCode: cleanHsn } : {}),
          ...(payload.taxCategory ? { taxCategory: payload.taxCategory } : {}),
          lowStockThreshold: cleanLowStock,
          ...(payload.minStockUnits !== undefined
            ? {
                minStockUnits: Math.min(
                  1000000,
                  Math.max(0, Math.round(payload.minStockUnits))
                ),
              }
            : {}),
          ...(payload.maxStockUnits !== undefined && payload.maxStockUnits > 0
            ? {
                maxStockUnits: Math.min(
                  10000000,
                  Math.max(1, Math.round(payload.maxStockUnits))
                ),
              }
            : {}),
          isScheduleH: Boolean(payload.isScheduleH),
          barcodes: [],
          ...(cleanNotes ? { notes: cleanNotes } : {}),
          source: cleanSource,
          verified: true,
          verifiedByUid: user.uid,
          verifiedAt: now,
          status: 'active',
          createdByUid: user.uid,
          createdAt: now,
          updatedAt: now,
        };
        tx.set(newProductRef, docData);
      });
      return { productId: newProductRef.id, success: true };
    } catch (fsErr) {
      mapPlanOrFirestoreError(
        fsErr,
        'Permission denied creating medicine product. Confirm you are signed in as the verified Pharmacy Owner with an active subscription.'
      );
    }
  }
}

export async function linkBarcodeRemote(payload: {
  pharmacyId: string;
  productId: string;
  barcode: string;
  symbology?: string;
  source?: string;
}): Promise<{ success: boolean }> {
  try {
    return await callBackend<typeof payload, { success: boolean }>('linkBarcode', payload, {
      silent: true,
    });
  } catch (err) {
    if (!shouldUseFirestoreSaleFallback(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user) {
      throw new BackendCallError('unauthenticated', 'Please sign in to link barcodes.');
    }
    if (!user.emailVerified) {
      throw new BackendCallError('permission-denied', 'Verified email is required to link barcodes.');
    }

    const cleanBarcode = String(payload.barcode || '').trim();
    if (!/^[0-9]{8,14}$/.test(cleanBarcode)) {
      throw new BackendCallError('invalid-argument', 'Barcode must be 8 to 14 numeric digits.');
    }

    const symbology =
      payload.symbology === 'GS1_GTIN14' || cleanBarcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13';
    const source = ALLOWED_PRODUCT_SOURCES.has(String(payload.source || ''))
      ? String(payload.source)
      : 'pharmacy_entered';
    const barcodeDocId = `${payload.pharmacyId}_${cleanBarcode}`;

    const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
    const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
    const prodRef = doc(db, 'products', payload.productId);
    const barcodeRef = doc(db, 'productBarcodes', barcodeDocId);

    try {
      await runTransaction(db, async (tx) => {
        const [memSnap, pharmacySnap, prodSnap, barcodeSnap] = await Promise.all([
          tx.get(memRef),
          tx.get(pharmacyRef),
          tx.get(prodRef),
          tx.get(barcodeRef),
        ]);
        assertFallbackMemberAndSub(
          memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : undefined,
          pharmacySnap.exists() ? (pharmacySnap.data() as Record<string, unknown>) : undefined,
          { uid: user.uid, email: user.email }
        );
        if (!prodSnap.exists()) {
          throw new BackendCallError('not-found', 'Target medicine product not found.');
        }
        const prodData = prodSnap.data() as Record<string, unknown>;
        if (prodData.pharmacyId !== payload.pharmacyId) {
          throw new BackendCallError('permission-denied', 'Product does not belong to this pharmacy.');
        }
        if (barcodeSnap.exists()) {
          const existing = barcodeSnap.data() as Record<string, unknown>;
          if (existing.productId === payload.productId) {
            return;
          }
          throw new BackendCallError(
            'failed-precondition',
            `Barcode ${cleanBarcode} is already linked to another medicine in your pharmacy.`
          );
        }

        tx.set(barcodeRef, {
          id: barcodeDocId,
          pharmacyId: payload.pharmacyId,
          productId: payload.productId,
          barcode: cleanBarcode,
          symbology,
          source,
          verified: true,
          verifiedByUid: user.uid,
          verifiedAt: serverTimestamp(),
        });
      });
      return { success: true };
    } catch (fsErr) {
      mapPlanOrFirestoreError(
        fsErr,
        'Permission denied linking barcode. Confirm owner access and active subscription.'
      );
    }
  }
}

export async function lookupBarcodeRemote(payload: {
  pharmacyId: string;
  barcode: string;
}): Promise<Record<string, unknown>> {
  try {
    return await callBackend<typeof payload, Record<string, unknown>>('lookupBarcode', payload, {
      silent: true,
    });
  } catch (err) {
    if (!isFunctionUnavailableError(err)) {
      throw err;
    }
    const cleanBarcode = String(payload.barcode || '').trim();
    if (auth.currentUser && payload.pharmacyId && /^[0-9]{8,14}$/.test(cleanBarcode)) {
      try {
        const barcodeSnap = await getDoc(
          doc(db, 'productBarcodes', `${payload.pharmacyId}_${cleanBarcode}`)
        );
        if (barcodeSnap.exists()) {
          const data = barcodeSnap.data() as Record<string, unknown>;
          const productId = String(data.productId || '');
          if (productId) {
            const prodSnap = await getDoc(doc(db, 'products', productId));
            if (prodSnap.exists()) {
              return {
                found: true,
                source: 'pharmacy_barcode',
                product: prodSnap.data(),
              };
            }
          }
        }
      } catch {
        // Ignore fallback lookup permission errors cleanly
      }
    }
    return { found: false, notFound: true };
  }
}

export async function changeBatchStatusRemote(payload: {
  batchId: string;
  action: 'quarantine' | 'return' | 'write_off';
  reason?: string;
  idempotencyKey?: string;
}): Promise<{
  success: boolean;
  batchId: string;
  status: string;
  newStatus: string;
  quantityRemoved: number;
  removedQuantity: number;
  balanceAfter: number;
}> {
  try {
    return await callBackend<typeof payload, any>('changeBatchStatus', payload, { silent: true });
  } catch (err) {
    if (!shouldUseFirestoreSaleFallback(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user) {
      throw new BackendCallError('unauthenticated', 'Please sign in to update batch status.');
    }
    if (!user.emailVerified) {
      throw new BackendCallError('permission-denied', 'Verified email is required to update batch status.');
    }

    const targetStatus: BatchStatus =
      payload.action === 'quarantine'
        ? 'quarantined'
        : payload.action === 'return'
          ? 'returned'
          : 'written_off';

    const batchRef = doc(db, 'batches', payload.batchId);
    const initialSnap = await getDoc(batchRef);
    if (!initialSnap.exists()) {
      throw new BackendCallError('not-found', 'Target batch not found.');
    }
    const initialBatch = initialSnap.data() as Batch;
    const pharmacyId = String(initialBatch.pharmacyId || '');
    if (!pharmacyId) {
      throw new BackendCallError('failed-precondition', 'Batch is missing pharmacy scope.');
    }
    if (initialBatch.status === targetStatus) {
      throw new BackendCallError(
        'failed-precondition',
        `Batch is already marked ${targetStatus.replace('_', ' ')}.`
      );
    }
    if (initialBatch.status !== 'active' && initialBatch.status !== 'quarantined') {
      throw new BackendCallError(
        'failed-precondition',
        `Cannot transition batch from status "${initialBatch.status}".`
      );
    }

    const priorQty = Math.max(0, Math.floor(Number(initialBatch.quantityOnHand || 0)));
    const cleanReason = (payload.reason || '').trim().slice(0, 240);

    if (priorQty > 0 && (payload.action === 'write_off' || payload.action === 'quarantine')) {
      const mappedReason: InventoryAdjustmentReason =
        payload.action === 'write_off'
          ? cleanReason.toLowerCase().includes('expir')
            ? 'expired_stock'
            : 'damage'
          : 'expired_stock';
      const adjRes = await adjustInventoryStockFirestoreFallback({
        pharmacyId,
        batchId: payload.batchId,
        adjustedQuantity: 0,
        reason: mappedReason,
        notes: cleanReason || `Batch ${payload.action.replace('_', ' ')}`,
        markBatchStatus: targetStatus,
        idempotencyKey:
          payload.idempotencyKey || `batchstatus_${payload.batchId}_${payload.action}_${priorQty}`,
      });
      return {
        success: true,
        batchId: payload.batchId,
        status: targetStatus,
        newStatus: targetStatus,
        quantityRemoved: adjRes.previousQuantity,
        removedQuantity: adjRes.previousQuantity,
        balanceAfter: adjRes.adjustedQuantity,
      };
    }

    const memRef = doc(db, 'memberships', `${pharmacyId}_${user.uid}`);
    const pharmacyRef = doc(db, 'pharmacies', pharmacyId);
    try {
      return await runTransaction(db, async (tx) => {
        const [memSnap, pharmacySnap, batchSnap] = await Promise.all([
          tx.get(memRef),
          tx.get(pharmacyRef),
          tx.get(batchRef),
        ]);
        assertFallbackMemberAndSub(
          memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : undefined,
          pharmacySnap.exists() ? (pharmacySnap.data() as Record<string, unknown>) : undefined,
          { uid: user.uid, email: user.email }
        );
        if (!batchSnap.exists()) {
          throw new BackendCallError('not-found', 'Target batch not found.');
        }
        const batch = batchSnap.data() as Batch;
        if (batch.status === targetStatus) {
          throw new BackendCallError(
            'failed-precondition',
            `Batch is already marked ${targetStatus.replace('_', ' ')}.`
          );
        }
        if (batch.status !== 'active' && batch.status !== 'quarantined') {
          throw new BackendCallError(
            'failed-precondition',
            `Cannot transition batch from status "${batch.status}".`
          );
        }
        const qty = Math.max(0, Math.floor(Number(batch.quantityOnHand || 0)));
        tx.update(batchRef, {
          quantityOnHand: 0,
          status: targetStatus,
          updatedAt: serverTimestamp(),
        });
        return {
          success: true,
          batchId: payload.batchId,
          status: targetStatus,
          newStatus: targetStatus,
          quantityRemoved: qty,
          removedQuantity: qty,
          balanceAfter: 0,
        };
      });
    } catch (fsErr) {
      mapPlanOrFirestoreError(
        fsErr,
        'Permission denied updating batch status. Confirm owner access and active subscription.'
      );
    }
  }
}

export function subscribeInventoryAdjustments(
  pharmacyId: string,
  onData: (adjustments: InventoryAdjustment[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<InventoryAdjustment & Record<string, unknown>>(
    'inventoryAdjustments',
    pharmacyId,
    'adjustmentId',
    onData,
    onError,
    {
      pageSize: 500,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.adjustmentId, 'desc')
        ),
    }
  );
}

export function subscribeStockTransfers(
  pharmacyId: string,
  onData: (transfers: StockTransfer[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<StockTransfer & Record<string, unknown>>(
    'stockTransfers',
    pharmacyId,
    'transferId',
    onData,
    onError,
    {
      pageSize: 250,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.transferId, 'desc')
        ),
    }
  );
}

export function subscribeStockAdjustmentRequests(
  pharmacyId: string,
  onData: (requests: StockAdjustmentRequest[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<StockAdjustmentRequest & Record<string, unknown>>(
    'stockAdjustmentRequests',
    pharmacyId,
    'requestId',
    onData,
    onError,
    {
      pageSize: 250,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.requestId, 'desc')
        ),
    }
  );
}

const VALID_PACKAGING_UNIT_NAMES: ReadonlySet<string> = new Set([
  'box',
  'strip',
  'tablet',
  'bottle',
  'pack',
  'unit',
]);

async function confirmProductPackagingFirestoreFallback(payload: {
  pharmacyId: string;
  productId: string;
  baseUnit: string;
  packagingUnits: PackagingUnitConfig[];
  minStockUnits?: number;
  maxStockUnits?: number;
}): Promise<{ success: boolean; productId: string; packConfigConfirmed: boolean }> {
  const user = auth.currentUser;
  if (!user) {
    throw new BackendCallError('unauthenticated', 'Please sign in again to confirm packaging.');
  }
  if (!user.emailVerified) {
    throw new BackendCallError(
      'permission-denied',
      'Your email address must be verified before updating product packaging.'
    );
  }

  const baseUnit = typeof payload.baseUnit === 'string' ? payload.baseUnit.trim().toLowerCase() : '';
  if (baseUnit.length < 1 || baseUnit.length > 30) {
    throw new BackendCallError('invalid-argument', 'Base unit must be between 1 and 30 characters.');
  }
  if (
    !Array.isArray(payload.packagingUnits) ||
    payload.packagingUnits.length < 1 ||
    payload.packagingUnits.length > 10
  ) {
    throw new BackendCallError('invalid-argument', 'Provide between 1 and 10 packaging units.');
  }
  const seenUnits = new Set<string>();
  const sanitizedUnits: PackagingUnitConfig[] = payload.packagingUnits.map((u) => {
    if (!VALID_PACKAGING_UNIT_NAMES.has(u.unitName)) {
      throw new BackendCallError('invalid-argument', `Unsupported packaging unit "${u.unitName}".`);
    }
    if (seenUnits.has(u.unitName)) {
      throw new BackendCallError('invalid-argument', `Duplicate packaging unit "${u.unitName}".`);
    }
    seenUnits.add(u.unitName);
    const label = typeof u.label === 'string' ? u.label.trim() : '';
    if (label.length < 1 || label.length > 60) {
      throw new BackendCallError('invalid-argument', 'Each packaging unit needs a label (1 to 60 characters).');
    }
    if (
      typeof u.unitsPerPackaging !== 'number' ||
      !Number.isSafeInteger(u.unitsPerPackaging) ||
      u.unitsPerPackaging < 1 ||
      u.unitsPerPackaging > 10000
    ) {
      throw new BackendCallError('invalid-argument', 'Units per packaging must be between 1 and 10,000.');
    }
    return {
      unitName: u.unitName,
      label,
      unitsPerPackaging: u.unitsPerPackaging,
      ...(u.isDefaultSaleUnit !== undefined ? { isDefaultSaleUnit: Boolean(u.isDefaultSaleUnit) } : {}),
      ...(u.isDefaultPurchaseUnit !== undefined
        ? { isDefaultPurchaseUnit: Boolean(u.isDefaultPurchaseUnit) }
        : {}),
    };
  });

  if (
    payload.minStockUnits !== undefined &&
    payload.maxStockUnits !== undefined &&
    payload.maxStockUnits < payload.minStockUnits
  ) {
    throw new BackendCallError('invalid-argument', 'Maximum stock must be >= minimum stock.');
  }

  const state: { stage: 'tx_read' | 'tx_commit'; failedPath: string | null } = {
    stage: 'tx_read',
    failedPath: null,
  };

  const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
  const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
  const prodRef = doc(db, 'products', payload.productId);

  try {
    return await runTransaction(db, async (tx) => {
      state.stage = 'tx_read';
      const readDoc = async (path: string, ref: Parameters<typeof tx.get>[0]) => {
        try {
          return await tx.get(ref);
        } catch (readErr) {
          state.failedPath = path;
          throw readErr;
        }
      };

      const [memSnap, pharmacySnap, prodSnap] = await Promise.all([
        readDoc(`memberships/${payload.pharmacyId}_${user.uid}`, memRef),
        readDoc(`pharmacies/${payload.pharmacyId}`, pharmacyRef),
        readDoc(`products/${payload.productId}`, prodRef),
      ]);

      assertOperationalMembershipAndSubscription({
        member: memSnap.exists()
          ? (memSnap.data() as MembershipRecordCandidate)
          : null,
        pharmacy: pharmacySnap.exists()
          ? (pharmacySnap.data() as PharmacyOwnerCandidate)
          : null,
        actorUid: user.uid,
        actorEmail: user.email,
        ownerRequiredMessage: 'Only the verified Pharmacy Owner can confirm product packaging.',
        actionLabel: 'update packaging',
      });
      if (!prodSnap.exists()) {
        throw new BackendCallError('not-found', 'Product not found.');
      }
      const prod = prodSnap.data() as Record<string, unknown>;
      if (prod.pharmacyId !== payload.pharmacyId) {
        throw new BackendCallError('permission-denied', 'Product does not belong to this pharmacy.');
      }

      const defaultSaleUnit =
        sanitizedUnits.find((u) => u.isDefaultSaleUnit) || sanitizedUnits[0];
      const unitsPerPack = defaultSaleUnit
        ? defaultSaleUnit.unitsPerPackaging
        : typeof prod.unitsPerPack === 'number' && prod.unitsPerPack >= 1
          ? Math.floor(prod.unitsPerPack)
          : 1;

      state.stage = 'tx_commit';
      const now = serverTimestamp();

      const updatePayload: Record<string, unknown> = {
        baseUnit,
        packagingUnits: sanitizedUnits,
        unitsPerPack,
        packConfigConfirmed: true,
        packConfirmedByUid: user.uid,
        packConfirmedAt: now,
        updatedAt: now,
      };
      if (payload.minStockUnits !== undefined) {
        const minVal = Math.max(0, Math.min(1000000, Math.floor(payload.minStockUnits)));
        updatePayload.minStockUnits = minVal;
        updatePayload.lowStockThreshold = minVal;
      }
      if (payload.maxStockUnits !== undefined) {
        updatePayload.maxStockUnits = Math.max(1, Math.min(1000000, Math.floor(payload.maxStockUnits)));
      }

      tx.update(prodRef, updatePayload);
      const auditRef = doc(collection(db, 'auditLogs'));
      tx.set(auditRef, {
        pharmacyId: payload.pharmacyId,
        actorUid: user.uid,
        action: 'confirm_product_packaging',
        entityType: 'product',
        entityId: payload.productId,
        before: {
          baseUnit: prod.baseUnit ?? null,
          packConfigConfirmed: Boolean(prod.packConfigConfirmed),
          packagingUnits: prod.packagingUnits ?? null,
        },
        after: {
          baseUnit,
          packConfigConfirmed: true,
          packagingUnits: sanitizedUnits,
        },
        createdAt: now,
      });

      return {
        success: true,
        productId: payload.productId,
        packConfigConfirmed: true,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    const msg = String((err as { message?: unknown })?.message || '');
    console.error('[Medical Zen Packaging Fallback Error]', {
      stage: state.stage,
      collection: state.failedPath ? state.failedPath.split('/')[0] : 'products',
      code,
      authenticated: Boolean(user),
      emailVerified: user.emailVerified,
    });
    if (code.includes('permission-denied')) {
      throw new BackendCallError(
        'permission-denied',
        state.stage === 'tx_commit'
          ? 'Firestore denied saving product packaging. Confirm this account is the active Pharmacy Owner with an active, unexpired subscription.'
          : state.failedPath
            ? `Firestore denied reading "${state.failedPath}". Confirm the product exists and belongs to your active pharmacy.`
            : 'Firestore denied reading pharmacy records while confirming packaging.'
      );
    }
    throw err;
  }
}

export async function confirmProductPackagingRemote(payload: {
  pharmacyId: string;
  productId: string;
  baseUnit: string;
  packagingUnits: PackagingUnitConfig[];
  minStockUnits?: number;
  maxStockUnits?: number;
}): Promise<{ success: boolean; productId: string; packConfigConfirmed: boolean }> {
  try {
    return await callBackend<
      typeof payload,
      { success: boolean; productId: string; packConfigConfirmed: boolean }
    >('confirmProductPackaging', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await confirmProductPackagingFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'confirmProductPackaging',
        code: err.code,
        rawCode: err.diagnostics?.rawCode,
        projectId: err.diagnostics?.projectId,
        region: err.diagnostics?.region,
        databaseId: err.diagnostics?.databaseId,
        endpointHint: err.diagnostics?.endpointHint,
      });
    }
    throw err;
  }
}

function mapPlanOrFirestoreError(err: unknown, fallbackMessage: string): never {
  if (err instanceof BackendCallError) throw err;
  if (err instanceof StockAdjustmentPlanError) {
    throw new BackendCallError(err.code, err.message);
  }
  const code = String((err as { code?: unknown })?.code || '');
  if (code.includes('permission-denied')) {
    throw new BackendCallError('permission-denied', fallbackMessage);
  }
  throw err;
}

function assertFallbackMemberAndSub(
  memData: Record<string, unknown> | undefined,
  pharmacyData: Record<string, unknown> | undefined,
  actor?: { uid?: string | null; email?: string | null }
): {
  allowedBranchIds: null;
  defaultBranchId: string | null;
  memberName: string | null;
} {
  const { allowedBranchIds, defaultBranchId, memberName } =
    assertOperationalMembershipAndSubscription({
      member: memData as MembershipRecordCandidate | undefined,
      pharmacy: pharmacyData as PharmacyOwnerCandidate | undefined,
      actorUid: actor?.uid ?? null,
      actorEmail: actor?.email ?? null,
      ownerRequiredMessage: 'Only an active verified Pharmacy Owner can manage stock adjustments.',
      actionLabel: 'manage stock adjustments',
    });
  return { allowedBranchIds, defaultBranchId, memberName };
}

async function createStockAdjustmentRequestFirestoreFallback(payload: {
  pharmacyId: string;
  batchId: string;
  requestedQuantity: number;
  reason: InventoryAdjustmentReason;
  notes?: string | null;
  markBatchStatus?: BatchStatus | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  idempotencyKey: string;
}): Promise<{
  success: true;
  requestId: string;
  requestNumber: string;
  currentQuantitySnapshot: number;
  requestedQuantity: number;
  quantityDelta: number;
  status: 'pending';
  idempotentReplay?: boolean;
}> {
  const user = auth.currentUser;
  if (!user) {
    throw new BackendCallError('unauthenticated', 'Please sign in to submit stock adjustment requests.');
  }
  if (!user.emailVerified) {
    throw new BackendCallError('permission-denied', 'Verified email is required for stock adjustment requests.');
  }

  const provisionalId = `${payload.pharmacyId}_adjreq_${String(payload.idempotencyKey)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80)}`.slice(0, 128);
  const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
  const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
  const batchRef = doc(db, 'batches', payload.batchId);
  const reqRef = doc(db, 'stockAdjustmentRequests', provisionalId);

  try {
    return await runTransaction(db, async (tx) => {
      const [memSnap, pharmacySnap, batchSnap, reqSnap] = await Promise.all([
        tx.get(memRef),
        tx.get(pharmacyRef),
        tx.get(batchRef),
        tx.get(reqRef),
      ]);

      const { allowedBranchIds, defaultBranchId, memberName } = assertFallbackMemberAndSub(
        memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : undefined,
        pharmacySnap.exists() ? (pharmacySnap.data() as Record<string, unknown>) : undefined,
        { uid: user.uid, email: user.email }
      );

      if (reqSnap.exists()) {
        const existing = reqSnap.data() as Record<string, unknown>;
        if (existing.pharmacyId === payload.pharmacyId && existing.batchId === payload.batchId) {
          return {
            success: true as const,
            requestId: reqSnap.id,
            requestNumber: String(existing.requestNumber || reqSnap.id),
            currentQuantitySnapshot: Number(existing.currentQuantitySnapshot ?? 0),
            requestedQuantity: Number(existing.requestedQuantity ?? payload.requestedQuantity),
            quantityDelta: Number(existing.quantityDelta ?? 0),
            status: 'pending' as const,
            idempotentReplay: true,
          };
        }
        throw new BackendCallError(
          'failed-precondition',
          'Idempotency key already used for a different stock adjustment request.'
        );
      }

      if (!batchSnap.exists()) {
        throw new BackendCallError('not-found', 'Target batch not found.');
      }
      const batch = batchSnap.data() as Batch;
      const prodSnap = await tx.get(doc(db, 'products', batch.productId));
      const prodName = prodSnap.exists()
        ? String((prodSnap.data() as Record<string, unknown>).name || batch.productId)
        : batch.productId;

      const plan = computeCreateStockAdjustmentRequestPlan({
        pharmacyId: payload.pharmacyId,
        idempotencyKey: payload.idempotencyKey,
        reason: payload.reason,
        requestedQuantity: payload.requestedQuantity,
        notes: payload.notes ?? null,
        markBatchStatus: payload.markBatchStatus ?? null,
        requesterUid: user.uid,
        requesterEmail: user.email || null,
        requesterName: user.displayName || memberName || user.email || user.uid,
        allowedBranchIds,
        selectedBranchId: payload.selectedBranchId ?? null,
        defaultBranchId: payload.defaultBranchId ?? defaultBranchId,
        batch: {
          batchId: batch.batchId || batchSnap.id,
          pharmacyId: batch.pharmacyId,
          branchId: batch.branchId ?? null,
          productId: batch.productId,
          batchNumber: batch.batchNumber,
          expiryDate: batch.expiryDate,
          quantityOnHand: batch.quantityOnHand,
          status: batch.status,
        },
        productName: prodName,
      });

      const now = serverTimestamp();
      tx.set(doc(db, 'stockAdjustmentRequests', plan.requestId), {
        ...plan.documentData,
        createdAt: now,
        updatedAt: now,
      });

      return {
        success: true as const,
        requestId: plan.requestId,
        requestNumber: plan.requestNumber,
        currentQuantitySnapshot: plan.documentData.currentQuantitySnapshot,
        requestedQuantity: plan.documentData.requestedQuantity,
        quantityDelta: plan.quantityDelta,
        status: 'pending' as const,
      };
    });
  } catch (err) {
    mapPlanOrFirestoreError(
      err,
      'Permission denied creating stock adjustment request. Confirm owner access and active subscription.'
    );
  }
}

async function approveStockAdjustmentRequestFirestoreFallback(payload: {
  pharmacyId: string;
  requestId: string;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
}): Promise<{
  success: true;
  requestId: string;
  requestNumber: string;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
}> {
  const user = auth.currentUser;
  if (!user) {
    throw new BackendCallError('unauthenticated', 'Please sign in to authorize stock adjustments.');
  }
  if (!user.emailVerified) {
    throw new BackendCallError('permission-denied', 'Verified email is required to authorize stock adjustments.');
  }

  const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
  const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
  const reqRef = doc(db, 'stockAdjustmentRequests', payload.requestId);

  try {
    return await runTransaction(db, async (tx) => {
      const [memSnap, pharmacySnap, reqSnap] = await Promise.all([
        tx.get(memRef),
        tx.get(pharmacyRef),
        tx.get(reqRef),
      ]);

      const { allowedBranchIds, defaultBranchId, memberName } = assertFallbackMemberAndSub(
        memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : undefined,
        pharmacySnap.exists() ? (pharmacySnap.data() as Record<string, unknown>) : undefined,
        { uid: user.uid, email: user.email }
      );

      if (!reqSnap.exists()) {
        throw new BackendCallError('not-found', 'Stock adjustment request not found.');
      }
      const req = reqSnap.data() as StockAdjustmentRequest;
      const batchRef = doc(db, 'batches', req.batchId);
      const batchSnap = await tx.get(batchRef);
      if (!batchSnap.exists()) {
        throw new BackendCallError('not-found', 'Target batch not found.');
      }
      const batch = batchSnap.data() as Batch;
      const prodSnap = await tx.get(doc(db, 'products', batch.productId));
      const prodName = prodSnap.exists()
        ? String((prodSnap.data() as Record<string, unknown>).name || req.productNameSnapshot)
        : req.productNameSnapshot;

      const adjRef = doc(collection(db, 'inventoryAdjustments'));
      const movRef = doc(collection(db, 'stockMovements'));
      const auditRef = doc(collection(db, 'auditLogs'));
      const reviewerName = user.displayName || memberName || user.email || user.uid;

      const plan = computeApproveStockAdjustmentRequestPlan({
        pharmacyId: payload.pharmacyId,
        reviewerUid: user.uid,
        reviewerEmail: user.email || null,
        reviewerName,
        allowedBranchIds,
        selectedBranchId: payload.selectedBranchId ?? null,
        defaultBranchId: payload.defaultBranchId ?? defaultBranchId,
        adjustmentId: adjRef.id,
        movementId: movRef.id,
        request: {
          requestId: req.requestId || reqSnap.id,
          requestNumber: req.requestNumber,
          pharmacyId: req.pharmacyId,
          branchId: req.branchId ?? null,
          productId: req.productId,
          productNameSnapshot: req.productNameSnapshot,
          batchId: req.batchId,
          batchNumberSnapshot: req.batchNumberSnapshot,
          currentQuantitySnapshot: req.currentQuantitySnapshot,
          requestedQuantity: req.requestedQuantity,
          quantityDelta: req.quantityDelta,
          reason: req.reason,
          notes: req.notes ?? null,
          markBatchStatus: req.markBatchStatus ?? null,
          status: req.status,
          approvedAdjustmentId: req.approvedAdjustmentId ?? null,
          approvedMovementId: req.approvedMovementId ?? null,
        },
        batch: {
          batchId: batch.batchId || batchSnap.id,
          pharmacyId: batch.pharmacyId,
          branchId: batch.branchId ?? null,
          productId: batch.productId,
          batchNumber: batch.batchNumber,
          quantityOnHand: batch.quantityOnHand,
          status: batch.status,
        },
        productName: prodName,
      });

      const now = serverTimestamp();

      tx.update(batchRef, {
        quantityOnHand: plan.adjustedQuantity,
        status: plan.nextBatchStatus,
        updatedAt: now,
      });

      tx.set(movRef, {
        id: movRef.id,
        pharmacyId: payload.pharmacyId,
        branchId: plan.branchId,
        batchId: req.batchId,
        productId: batch.productId,
        type: plan.movementType,
        quantityDelta: plan.quantityDelta,
        previousQuantity: plan.previousQuantity,
        balanceAfter: plan.adjustedQuantity,
        referenceType: 'inventory_adjustment',
        referenceId: adjRef.id,
        referenceDocument: plan.requestNumber,
        reason: plan.movementReason,
        createdByUid: user.uid,
        createdAt: now,
      });

      tx.set(adjRef, {
        adjustmentId: adjRef.id,
        requestId: plan.requestId,
        pharmacyId: payload.pharmacyId,
        branchId: plan.branchId,
        productId: batch.productId,
        productNameSnapshot: plan.productNameSnapshot,
        batchId: req.batchId,
        batchNumberSnapshot: batch.batchNumber || req.batchNumberSnapshot,
        previousQuantity: plan.previousQuantity,
        adjustedQuantity: plan.adjustedQuantity,
        quantityDelta: plan.quantityDelta,
        reason: req.reason,
        referenceDocument: plan.requestNumber,
        notes: req.notes ?? null,
        movementId: movRef.id,
        adjustedByUid: user.uid,
        createdAt: now,
      });

      tx.update(reqRef, {
        status: 'approved',
        reviewedByUid: user.uid,
        reviewedByEmail: user.email || null,
        reviewedByName: reviewerName,
        reviewedAt: now,
        rejectionReason: null,
        approvedAdjustmentId: adjRef.id,
        approvedMovementId: movRef.id,
        updatedAt: now,
      });

      tx.set(auditRef, {
        pharmacyId: payload.pharmacyId,
        actorUid: user.uid,
        action: 'inventory_adjustment_approved',
        entityType: 'adjustment_request',
        entityId: plan.requestId,
        before: {
          status: 'pending',
          quantityOnHand: plan.previousQuantity,
          batchStatus: batch.status,
        },
        after: {
          status: 'approved',
          quantityOnHand: plan.adjustedQuantity,
          batchStatus: plan.nextBatchStatus,
        },
        details: {
          requestNumber: plan.requestNumber,
          batchId: req.batchId,
          adjustmentId: adjRef.id,
          movementId: movRef.id,
          reason: req.reason,
        },
        createdAt: now,
      });

      return {
        success: true as const,
        requestId: plan.requestId,
        requestNumber: plan.requestNumber,
        adjustmentId: adjRef.id,
        movementId: movRef.id,
        previousQuantity: plan.previousQuantity,
        adjustedQuantity: plan.adjustedQuantity,
        quantityDelta: plan.quantityDelta,
      };
    });
  } catch (err) {
    mapPlanOrFirestoreError(
      err,
      'Permission denied approving stock adjustment request. Ensure Firestore rules are deployed and your owner subscription is active.'
    );
  }
}

async function rejectStockAdjustmentRequestFirestoreFallback(payload: {
  pharmacyId: string;
  requestId: string;
  rejectionReason: string;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
}): Promise<{
  success: true;
  requestId: string;
  status: 'rejected';
  rejectionReason: string;
}> {
  const user = auth.currentUser;
  if (!user) {
    throw new BackendCallError('unauthenticated', 'Please sign in to reject stock adjustment requests.');
  }
  if (!user.emailVerified) {
    throw new BackendCallError('permission-denied', 'Verified email is required to reject stock adjustment requests.');
  }

  const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
  const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
  const reqRef = doc(db, 'stockAdjustmentRequests', payload.requestId);

  try {
    return await runTransaction(db, async (tx) => {
      const [memSnap, pharmacySnap, reqSnap] = await Promise.all([
        tx.get(memRef),
        tx.get(pharmacyRef),
        tx.get(reqRef),
      ]);

      const { allowedBranchIds, defaultBranchId, memberName } = assertFallbackMemberAndSub(
        memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : undefined,
        pharmacySnap.exists() ? (pharmacySnap.data() as Record<string, unknown>) : undefined,
        { uid: user.uid, email: user.email }
      );

      if (!reqSnap.exists()) {
        throw new BackendCallError('not-found', 'Stock adjustment request not found.');
      }
      const req = reqSnap.data() as StockAdjustmentRequest;
      const plan = computeRejectStockAdjustmentRequestPlan({
        pharmacyId: payload.pharmacyId,
        rejectionReason: payload.rejectionReason,
        allowedBranchIds,
        selectedBranchId: payload.selectedBranchId ?? null,
        defaultBranchId: payload.defaultBranchId ?? defaultBranchId,
        request: {
          requestId: req.requestId || reqSnap.id,
          pharmacyId: req.pharmacyId,
          branchId: req.branchId ?? null,
          status: req.status,
        },
      });

      const now = serverTimestamp();
      const reviewerName = user.displayName || memberName || user.email || user.uid;

      tx.update(reqRef, {
        status: 'rejected',
        rejectionReason: plan.cleanRejectionReason,
        reviewedByUid: user.uid,
        reviewedByEmail: user.email || null,
        reviewedByName: reviewerName,
        reviewedAt: now,
        updatedAt: now,
      });

      tx.set(doc(collection(db, 'auditLogs')), {
        pharmacyId: payload.pharmacyId,
        actorUid: user.uid,
        action: 'inventory_adjustment_rejected',
        entityType: 'adjustment_request',
        entityId: plan.requestId,
        before: { status: 'pending' },
        after: { status: 'rejected', rejectionReason: plan.cleanRejectionReason },
        details: {
          requestNumber: req.requestNumber,
          batchId: req.batchId,
          reason: req.reason,
        },
        createdAt: now,
      });

      return {
        success: true as const,
        requestId: plan.requestId,
        status: 'rejected' as const,
        rejectionReason: plan.cleanRejectionReason,
      };
    });
  } catch (err) {
    mapPlanOrFirestoreError(
      err,
      'Permission denied rejecting stock adjustment request. Ensure Firestore rules are deployed and your owner subscription is active.'
    );
  }
}

async function adjustInventoryStockFirestoreFallback(payload: {
  pharmacyId: string;
  batchId: string;
  adjustedQuantity: number;
  expectedPreviousQuantity?: number;
  reason: InventoryAdjustmentReason;
  referenceDocument?: string;
  notes?: string | null;
  markBatchStatus?: BatchStatus;
  idempotencyKey: string;
}): Promise<{
  success: boolean;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
}> {
  const reqRes = await createStockAdjustmentRequestFirestoreFallback({
    pharmacyId: payload.pharmacyId,
    batchId: payload.batchId,
    requestedQuantity: payload.adjustedQuantity,
    reason: payload.reason,
    notes: payload.notes ?? null,
    markBatchStatus: payload.markBatchStatus ?? null,
    idempotencyKey: payload.idempotencyKey,
  });
  const approved = await approveStockAdjustmentRequestFirestoreFallback({
    pharmacyId: payload.pharmacyId,
    requestId: reqRes.requestId,
  });
  return {
    success: true,
    adjustmentId: approved.adjustmentId,
    movementId: approved.movementId,
    previousQuantity: approved.previousQuantity,
    adjustedQuantity: approved.adjustedQuantity,
    quantityDelta: approved.quantityDelta,
  };
}

export async function createStockAdjustmentRequestRemote(payload: {
  pharmacyId: string;
  batchId: string;
  requestedQuantity: number;
  reason: InventoryAdjustmentReason;
  notes?: string | null;
  markBatchStatus?: BatchStatus | null;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
  idempotencyKey: string;
}): Promise<{
  success: boolean;
  requestId: string;
  requestNumber: string;
  currentQuantitySnapshot: number;
  requestedQuantity: number;
  quantityDelta: number;
  status: 'pending';
}> {
  try {
    return await callBackend<typeof payload, any>('createStockAdjustmentRequest', payload, {
      silent: true,
    });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await createStockAdjustmentRequestFirestoreFallback(payload);
    }
    throw err;
  }
}

export async function approveStockAdjustmentRequestRemote(payload: {
  pharmacyId: string;
  requestId: string;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
}): Promise<{
  success: boolean;
  requestId: string;
  requestNumber: string;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
}> {
  try {
    return await callBackend<typeof payload, any>('approveStockAdjustmentRequest', payload, {
      silent: true,
    });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await approveStockAdjustmentRequestFirestoreFallback(payload);
    }
    throw err;
  }
}

export async function rejectStockAdjustmentRequestRemote(payload: {
  pharmacyId: string;
  requestId: string;
  rejectionReason: string;
  selectedBranchId?: string | null;
  defaultBranchId?: string | null;
}): Promise<{
  success: boolean;
  requestId: string;
  status: 'rejected';
  rejectionReason: string;
}> {
  try {
    return await callBackend<typeof payload, any>('rejectStockAdjustmentRequest', payload, {
      silent: true,
    });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await rejectStockAdjustmentRequestFirestoreFallback(payload);
    }
    throw err;
  }
}

export async function adjustInventoryStockRemote(payload: {
  pharmacyId: string;
  batchId: string;
  adjustedQuantity: number;
  expectedPreviousQuantity?: number;
  reason: InventoryAdjustmentReason;
  referenceDocument?: string;
  notes?: string | null;
  markBatchStatus?: BatchStatus;
  idempotencyKey: string;
}): Promise<{
  success: boolean;
  adjustmentId: string;
  movementId: string;
  previousQuantity: number;
  adjustedQuantity: number;
  quantityDelta: number;
}> {
  const cleanRefDoc = resolveAdjustmentReferenceDocument({
    referenceDocument: payload.referenceDocument,
    seed: payload.idempotencyKey,
  });
  const requestPayload = {
    ...payload,
    referenceDocument: cleanRefDoc,
  };
  try {
    return await callBackend<typeof requestPayload, any>('adjustInventoryStock', requestPayload, {
      silent: true,
    });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await adjustInventoryStockFirestoreFallback(requestPayload);
    }
    throw err;
  }
}

export async function dispatchStockTransferRemote(payload: {
  pharmacyId: string;
  sourceBranchId: string;
  destBranchId: string;
  dispatchNotes?: string | null;
  idempotencyKey: string;
  lines: Array<{ productId: string; sourceBatchId: string; quantity: number }>;
}): Promise<{ success: boolean; transferId: string; transferNumber: string }> {
  try {
    return await callBackend<
      typeof payload,
      { success: boolean; transferId: string; transferNumber: string }
    >('dispatchStockTransfer', payload, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Inter-branch stock transfers require the deployed Cloud Functions backend, which is not active on this Starter Tier environment.'
      );
    }
    throw err;
  }
}

export async function receiveStockTransferRemote(payload: {
  pharmacyId: string;
  transferId: string;
  receiveNotes?: string | null;
  idempotencyKey: string;
}): Promise<{ success: boolean; transferId: string; status: string }> {
  try {
    return await callBackend<typeof payload, { success: boolean; transferId: string; status: string }>(
      'receiveStockTransfer',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Receiving stock transfers requires the deployed Cloud Functions backend, which is not active on this Starter Tier environment.'
      );
    }
    throw err;
  }
}

export async function cancelStockTransferRemote(payload: {
  pharmacyId: string;
  transferId: string;
  cancelReason: string;
  idempotencyKey: string;
}): Promise<{ success: boolean; transferId: string; status: string }> {
  try {
    return await callBackend<typeof payload, { success: boolean; transferId: string; status: string }>(
      'cancelStockTransfer',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Cancelling stock transfers requires the deployed Cloud Functions backend, which is not active on this Starter Tier environment.'
      );
    }
    throw err;
  }
}

const VALID_SCAN_DECISIONS = new Set([
  'confirmed',
  'linked_product',
  'linked_batch',
  'created_draft_purchase',
  'pos_added',
  'opened_url_external',
  'opened_url_blocked',
  'cancelled',
  'rejected',
]);

function sanitizeScanText(value: string | null | undefined, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\u0000-\u001f\u007f]/g, ' ')
    .replace(/(https?:\/\/)([^/@\s]+)@/gi, '$1[redacted]@')
    .trim()
    .slice(0, maxLen);
}

function normalizeSafeAuditEntityId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  return cleaned || 'scan_event';
}

export async function logScanAuditRemote(
  payload: ScanAuditEventPayload & { pharmacyId: string }
): Promise<{ success: true; auditLogId: string }> {
  try {
    return await callBackend<typeof payload, { success: true; auditLogId: string }>(
      'logScanAuditEvent',
      payload,
      { silent: true }
    );
  } catch (err) {
    const isUnavailable =
      err instanceof BackendCallError &&
      (err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable');
    if (!isUnavailable) {
      if (err instanceof BackendCallError) {
        console.error('[Medical Zen Callable Error]', {
          functionName: 'logScanAuditEvent',
          code: err.code,
          rawCode: err.diagnostics?.rawCode,
          projectId: err.diagnostics?.projectId,
          region: err.diagnostics?.region,
          databaseId: err.diagnostics?.databaseId,
          endpointHint: err.diagnostics?.endpointHint,
        });
      }
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError(
        'unauthenticated',
        'Please sign in with a verified email account to record scan audit events.'
      );
    }

    const cleanHash = String(payload.payloadHashSha256 || '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(cleanHash)) {
      throw new BackendCallError('invalid-argument', 'Invalid SHA-256 payload digest.');
    }
    if (!VALID_SCAN_DECISIONS.has(payload.staffDecision)) {
      throw new BackendCallError('invalid-argument', 'Invalid scan audit decision.');
    }

    const entityType = payload.batchId
      ? 'batch'
      : payload.productId
        ? 'product'
        : payload.purchaseId
          ? 'purchase'
          : 'scan_event';
    const rawEntityId =
      payload.batchId ||
      payload.productId ||
      payload.purchaseId ||
      payload.gtin ||
      cleanHash.slice(0, 16);
    const entityId = normalizeSafeAuditEntityId(String(rawEntityId));

    const safePreview = sanitizeScanText(payload.sanitizedPreview, 96);
    const notesClean = sanitizeScanText(payload.notes, 200);
    const reasonParts = [
      payload.symbology ? `${payload.classification} (${payload.symbology})` : payload.classification,
      `verify=${payload.verificationStatus}`,
      `match=${payload.catalogueMatchOutcome}`,
      notesClean || undefined,
    ].filter(Boolean);

    const logRef = doc(collection(db, 'auditLogs'));
    await setDoc(logRef, {
      pharmacyId: payload.pharmacyId,
      branchId: payload.branchId || null,
      actorUid: user.uid,
      action: `scan_${payload.staffDecision}`,
      entityType,
      entityId,
      reason: reasonParts.join(' · ').slice(0, 320),
      before: null,
      after: {
        captureMethod: payload.captureMethod,
        symbology: payload.symbology || null,
        classification: payload.classification,
        parserVersion: payload.parserVersion,
        payloadHashSha256: cleanHash,
        sanitizedPreview: safePreview,
        gtin: payload.gtin || null,
        batchNumber: payload.batchNumber || null,
        verificationStatus: payload.verificationStatus,
        verificationProvider: payload.verificationProvider,
        catalogueMatchOutcome: payload.catalogueMatchOutcome,
        staffDecision: payload.staffDecision,
        productId: payload.productId || null,
        batchId: payload.batchId || null,
        purchaseId: payload.purchaseId || null,
      },
      createdAt: serverTimestamp(),
    });

    return { success: true, auditLogId: logRef.id };
  }
}

function buildSafeBatchDocId(pharmacyId: string, productId: string, batchKey: string): string {
  const raw = `${pharmacyId}_${productId}_${batchKey}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (raw.length <= 128) return raw;
  const suffix = `_${Math.random().toString(36).slice(2, 8)}`;
  return `${raw.slice(0, 128 - suffix.length)}${suffix}`;
}

/**
 * Atomically saves a pharmacy inventory intake from a master catalogue entry.
 * - If `existingProductId` is provided, NEVER creates a duplicate product and NEVER overwrites product prices.
 * - If creating a new product, uses ONLY identity fields from `identity` and pharmacy-entered prices from `intake`.
 * - ALWAYS creates a new `batches` doc, `stockMovements` (`purchase_in`), and `auditLogs` (`catalogue_batch_added`).
 */
export async function saveCatalogueInventoryRemote(params: {
  pharmacyId: string;
  branchId?: string | null;
  existingProductId?: string | null;
  identity: CatalogueIdentityDraft;
  intake: ValidatedInventoryIntake;
  gstPercent: 0 | 5 | 12 | 18;
  lowStockThreshold: number;
  isScheduleH: boolean;
  supplierName: string;
}): Promise<{ productId: string; batchId: string; movementId: string; reusedProduct: boolean }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError(
      'unauthenticated',
      'Please sign in with a verified email account to save inventory.'
    );
  }

  const now = serverTimestamp();
  const reusedProduct = Boolean(params.existingProductId);
  const productRef = params.existingProductId
    ? doc(db, 'products', params.existingProductId)
    : doc(collection(db, 'products'));
  const productId = productRef.id;

  const uniqueBarcodes = Array.from(
    new Set((params.identity.barcodes || []).map((b) => b.trim()).filter((b) => /^\d{8,14}$/.test(b)))
  ).slice(0, 10);

  if (!reusedProduct && uniqueBarcodes.length > 0) {
    const existingBarcodeSnap = await getDocs(
      query(
        collection(db, 'productBarcodes'),
        where('pharmacyId', '==', params.pharmacyId),
        where('barcode', 'in', uniqueBarcodes),
        limit(1)
      )
    );
    if (!existingBarcodeSnap.empty) {
      const taken = String(existingBarcodeSnap.docs[0].data()?.barcode || uniqueBarcodes[0]);
      throw new BackendCallError(
        'failed-precondition',
        `Barcode ${taken} is already linked to another product in your pharmacy.`
      );
    }
  }

  const batchKey = buildNormalizedBatchKey(params.intake.batchNumber, params.intake.expiryDate);
  const batchDocId = buildSafeBatchDocId(params.pharmacyId, productId, batchKey);
  const batchRef = doc(db, 'batches', batchDocId);
  const movementRef = doc(collection(db, 'stockMovements'));
  const auditRef = doc(collection(db, 'auditLogs'));

  const wb = writeBatch(db);

  if (!reusedProduct) {
    const cleanName = params.identity.name.trim().slice(0, 160);
    const cleanGeneric = (params.identity.genericName?.trim() || 'Not specified').slice(0, 200);
    const cleanComposition = (params.identity.composition?.trim() || cleanGeneric).slice(0, 240);
    const cleanStrength = (params.identity.strength?.trim() || 'Standard').slice(0, 80);
    const cleanManufacturer = (params.identity.manufacturer?.trim() || 'Standard').slice(0, 160);
    const cleanPackSize = (params.identity.packSize?.trim() || '1 strip').slice(0, 80);
    const cleanUnits = Math.min(10000, Math.max(1, Math.round(params.identity.unitsPerPack || 1)));
    const cleanLowStock = Math.min(1000000, Math.max(0, Math.round(params.lowStockThreshold || 0)));

    const productPayload: Record<string, unknown> = {
      productId,
      pharmacyId: params.pharmacyId,
      name: cleanName,
      nameLower: cleanName.toLowerCase(),
      genericName: cleanGeneric,
      genericNameLower: cleanGeneric.toLowerCase(),
      composition: cleanComposition,
      strength: cleanStrength,
      dosageForm: params.identity.dosageForm,
      manufacturer: cleanManufacturer,
      packSize: cleanPackSize,
      unitsPerPack: cleanUnits,
      baseUnit: 'unit',
      packagingUnits: [],
      packConfigConfirmed: false,
      sellingPricePaise: params.intake.sellingPricePaise,
      mrpPaise: params.intake.mrpPaise,
      gstPercent: params.gstPercent,
      lowStockThreshold: cleanLowStock,
      isScheduleH: Boolean(params.isScheduleH),
      barcodes: uniqueBarcodes,
      source: 'catalogue',
      verified: true,
      verifiedByUid: user.uid,
      verifiedAt: now,
      status: 'active',
      createdByUid: user.uid,
      createdAt: now,
      updatedAt: now,
    };
    if (params.identity.catalogueId) {
      productPayload.catalogueId = params.identity.catalogueId.slice(0, 120);
    }

    wb.set(productRef, productPayload);

    for (const barcode of uniqueBarcodes) {
      const barcodeDocId = `${params.pharmacyId}_${barcode}`;
      wb.set(doc(db, 'productBarcodes', barcodeDocId), {
        id: barcodeDocId,
        pharmacyId: params.pharmacyId,
        productId,
        barcode,
        symbology: barcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13',
        source: 'catalogue',
        verified: true,
        verifiedByUid: user.uid,
        verifiedAt: now,
      });
    }
  }

  const batchPayload: Record<string, unknown> = {
    batchId: batchDocId,
    batchKey,
    pharmacyId: params.pharmacyId,
    ...(params.branchId ? { branchId: params.branchId } : {}),
    productId,
    batchNumber: params.intake.batchNumber,
    expiryDate: params.intake.expiryDate,
    quantityOnHand: params.intake.quantity,
    purchasePricePaise: params.intake.purchasePricePaise,
    sellingPricePaise: params.intake.sellingPricePaise,
    mrpPaise: params.intake.mrpPaise,
    supplierName: (params.supplierName || '').trim().slice(0, 160),
    purchaseId: null,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
  wb.set(batchRef, batchPayload);

  wb.set(movementRef, {
    id: movementRef.id,
    pharmacyId: params.pharmacyId,
    ...(params.branchId ? { branchId: params.branchId } : {}),
    batchId: batchDocId,
    productId,
    type: 'purchase_in',
    quantityDelta: params.intake.quantity,
    balanceAfter: params.intake.quantity,
    referenceId: batchDocId,
    notes: reusedProduct ? 'Added batch from catalogue' : 'Initial batch from catalogue',
    actorUid: user.uid,
    createdAt: now,
  });

  wb.set(auditRef, {
    pharmacyId: params.pharmacyId,
    actorUid: user.uid,
    action: 'catalogue_batch_added',
    entityType: 'batch',
    entityId: batchDocId,
    after: {
      productId,
      batchNumber: params.intake.batchNumber,
      expiryDate: params.intake.expiryDate,
      quantityOnHand: params.intake.quantity,
      purchasePricePaise: params.intake.purchasePricePaise,
      sellingPricePaise: params.intake.sellingPricePaise,
      mrpPaise: params.intake.mrpPaise,
      reusedProduct,
    },
    createdAt: now,
  });

  try {
    await wb.commit();
  } catch (err: any) {
    if (String(err?.code || '').includes('permission-denied')) {
      throw new BackendCallError(
        'permission-denied',
        'Only the pharmacy owner with an active subscription can configure prices and add stock batches from the catalogue.'
      );
    }
    throw err;
  }

  return {
    productId,
    batchId: batchDocId,
    movementId: movementRef.id,
    reusedProduct,
  };
}

/**
 * Owner-only update for product-level pharmacy selling price, MRP, and GST rate.
 * Writes an immutable audit log entry. Does not alter historical invoices or batches.
 */
export async function updateProductPricesRemote(params: {
  pharmacyId: string;
  productId: string;
  prev: { mrpPaise: number; sellingPricePaise?: number; gstPercent: number };
  next: { mrpPaise: number; sellingPricePaise: number; gstPercent: 0 | 5 | 12 | 18 };
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account.');
  }

  const now = serverTimestamp();
  const wb = writeBatch(db);
  wb.update(doc(db, 'products', params.productId), {
    mrpPaise: params.next.mrpPaise,
    sellingPricePaise: params.next.sellingPricePaise,
    gstPercent: params.next.gstPercent,
    updatedAt: now,
  });
  wb.set(doc(collection(db, 'auditLogs')), {
    pharmacyId: params.pharmacyId,
    actorUid: user.uid,
    action: 'product_price_updated',
    entityType: 'product',
    entityId: params.productId,
    before: {
      mrpPaise: params.prev.mrpPaise,
      sellingPricePaise: params.prev.sellingPricePaise ?? params.prev.mrpPaise,
      gstPercent: params.prev.gstPercent,
    },
    after: {
      mrpPaise: params.next.mrpPaise,
      sellingPricePaise: params.next.sellingPricePaise,
      gstPercent: params.next.gstPercent,
    },
    createdAt: now,
  });

  try {
    await wb.commit();
  } catch (err: any) {
    if (String(err?.code || '').includes('permission-denied')) {
      throw new BackendCallError(
        'permission-denied',
        'Only the pharmacy owner can update product selling price and MRP.'
      );
    }
    throw err;
  }
}

/**
 * Owner-only update for batch-level pharmacy selling price and MRP.
 * Writes an immutable audit log entry. Historical invoices keep their line snapshots.
 */
export async function updateBatchPricesRemote(params: {
  pharmacyId: string;
  batchId: string;
  prev: { sellingPricePaise: number; mrpPaise?: number };
  next: { sellingPricePaise: number; mrpPaise: number };
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account.');
  }

  const now = serverTimestamp();
  const wb = writeBatch(db);
  wb.update(doc(db, 'batches', params.batchId), {
    sellingPricePaise: params.next.sellingPricePaise,
    mrpPaise: params.next.mrpPaise,
    updatedAt: now,
  });
  wb.set(doc(collection(db, 'auditLogs')), {
    pharmacyId: params.pharmacyId,
    actorUid: user.uid,
    action: 'batch_price_updated',
    entityType: 'batch',
    entityId: params.batchId,
    before: {
      sellingPricePaise: params.prev.sellingPricePaise,
      mrpPaise: params.prev.mrpPaise ?? params.prev.sellingPricePaise,
    },
    after: {
      sellingPricePaise: params.next.sellingPricePaise,
      mrpPaise: params.next.mrpPaise,
    },
    createdAt: now,
  });

  try {
    await wb.commit();
  } catch (err: any) {
    if (String(err?.code || '').includes('permission-denied')) {
      throw new BackendCallError(
        'permission-denied',
        'Only the pharmacy owner can update batch selling price and MRP.'
      );
    }
    throw err;
  }
}


