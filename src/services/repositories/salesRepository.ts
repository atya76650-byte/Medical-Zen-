import {
  collection,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../firebase.ts';
import type {
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  GeneralItem,
  HeldBill,
  HeldBillLine,
  LedgerPaymentMode,
  PaymentComponent,
  PaymentMode,
  PurchaseSupplyType,
  ReturnDisposition,
  ReturnInspectionOutcome,
  ReturnInspectionStatus,
  ReturnRecord,
  ReturnRefundMode,
  ReturnType,
  Sale,
  ScheduleHPrescription,
  SharedInvoiceData,
  TaxCategory,
} from '../../types/pharmacy.ts';
import {
  generalItemToBatchView,
  generalItemToProductView,
  getGeneralItemIdFromVirtualBatchId,
  isGeneralItemVirtualBatchId,
} from '../../domain/generalItems.ts';
import {
  computePostSaleTransactionPlan,
  generateStrictShareToken,
  shouldUseFirestoreSaleFallback,
  type PostSaleExistingSaleSnapshot,
  type PostSaleMembershipSnapshot,
  type PostSalePharmacySnapshot,
} from '../../domain/postSaleComputation.ts';
import {
  computeCustomerUpsertPlan,
  normalizeUpsertCustomerInput,
  type CustomerUpsertMembershipSnapshot,
  type CustomerUpsertPharmacySnapshot,
} from '../../domain/customerUpsert.ts';
import {
  buildCustomerPaymentDocId,
  computeCustomerPaymentPlan,
  normalizeCustomerPaymentInput,
  type OpenCreditSaleSnapshot,
} from '../../domain/customerPaymentPlan.ts';
import {
  buildReturnDocId,
  computeCreateReturnPlan,
  computeInspectSalesReturnPlan,
  normalizeCreateReturnInput,
  normalizeInspectSalesReturnInput,
} from '../../domain/returnPlan.ts';
import {
  computeCancelSaleTransactionPlan,
  normalizeCancelSaleInput,
  type CancelSaleSnapshot,
} from '../../domain/cancelSalePlan.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import {
  fetchAllPaginatedDocs,
  subscribeAllByPharmacy,
  type CollectionSyncMeta,
  type FirestoreSyncError,
} from './firestoreUtils.ts';
import { compareByFieldWithIdTieBreak } from '../../domain/pagination.ts';
import { getCanonicalMembershipId } from '../../domain/canonicalOwner.ts';
import { diagnosePharmacyFirestoreWriteBlock } from '../../domain/subscription.ts';
import { assertGeneralItemSellable } from './generalItemsRepository.ts';

async function mapSalesFirestorePermissionError(params: {
  actionLabel: string;
  pharmacyId?: string | null;
  uid: string;
  email?: string | null;
  rawPharmacy?: Record<string, unknown> | null;
  rawMembership?: Record<string, unknown> | null;
}): Promise<BackendCallError> {
  const { actionLabel, pharmacyId, uid, email } = params;
  let rawPharmacy = params.rawPharmacy;
  let rawMembership = params.rawMembership;

  if ((rawPharmacy === undefined || rawMembership === undefined) && pharmacyId) {
    try {
      const [pSnap, mSnap] = await Promise.all([
        rawPharmacy === undefined ? getDoc(doc(db, 'pharmacies', pharmacyId)) : Promise.resolve(null),
        rawMembership === undefined
          ? getDoc(doc(db, 'memberships', getCanonicalMembershipId(pharmacyId, uid)))
          : Promise.resolve(null),
      ]);
      if (rawPharmacy === undefined && pSnap) {
        rawPharmacy = pSnap.exists() ? (pSnap.data() as Record<string, unknown>) : null;
      }
      if (rawMembership === undefined && mSnap) {
        rawMembership = mSnap.exists() ? (mSnap.data() as Record<string, unknown>) : null;
      }
    } catch {
      return new BackendCallError(
        'permission-denied',
        `Permission denied while saving ${actionLabel}. Confirm this account is the active Pharmacy Owner (ownerUid/ownerEmail match) with an active, unexpired subscription.`
      );
    }
  }

  if (rawPharmacy !== undefined || rawMembership !== undefined) {
    return new BackendCallError(
      'permission-denied',
      diagnosePharmacyFirestoreWriteBlock({
        actionLabel,
        actorUid: uid,
        actorEmail: email ?? null,
        rawPharmacy: rawPharmacy ?? null,
        rawMembership: rawMembership ?? null,
        requireOperationalPlan: true,
      })
    );
  }

  return new BackendCallError(
    'permission-denied',
    `Permission denied while saving ${actionLabel}. Confirm this account is the active Pharmacy Owner (ownerUid/ownerEmail match) with an active, unexpired subscription.`
  );
}

export interface PostSalePayload {
  pharmacyId: string;
  branchId?: string | null;
  customerId?: string | null;
  idempotencyKey: string;
  lines: Array<{
    productId: string;
    batchId: string;
    quantity: number;
    packUnit?: string;
    packQty?: number;
    hsnCodeSnapshot?: string | null;
    taxCategorySnapshot?: TaxCategory;
  }>;
  customerName?: string | null;
  customerPhone?: string | null;
  customerGstin?: string | null;
  supplyType?: PurchaseSupplyType;
  placeOfSupplyState?: string | null;
  paymentMode: PaymentMode;
  paymentComponents?: PaymentComponent[];
  amountPaidPaise: number;
  discountPaise?: number;
  scheduleH?: ScheduleHPrescription | null;
}

export interface UpsertCustomerPayload {
  pharmacyId: string;
  customerId?: string;
  name: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  gstin?: string | null;
  creditLimitPaise?: number | null;
  creditPeriodDays?: number | null;
  udhaarEnabled?: boolean;
  notes?: string | null;
  status?: 'active' | 'archived';
}

export interface RecordCustomerPaymentPayload {
  pharmacyId: string;
  branchId?: string | null;
  customerId: string;
  saleId?: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo?: string | null;
  notes?: string | null;
  selectedSaleIds?: string[];
  allocationStrategy?: 'fifo' | 'selected';
  idempotencyKey: string;
}

export interface CreateReturnPayload {
  pharmacyId: string;
  branchId?: string | null;
  type: ReturnType;
  referenceId: string;
  reason: string;
  refundMode: ReturnRefundMode;
  idempotencyKey: string;
  lines: Array<{
    productId: string;
    batchId: string;
    quantity: number;
    unitPricePaise?: number;
    disposition?: ReturnDisposition;
  }>;
}

export interface InspectSalesReturnPayload {
  pharmacyId: string;
  returnId: string;
  inspectionNotes?: string;
  idempotencyKey: string;
  lineOutcomes: Array<{
    productId: string;
    batchId: string;
    outcome: Exclude<ReturnInspectionOutcome, 'pending'>;
  }>;
}

export interface ParkHeldBillPayload {
  pharmacyId: string;
  heldBillId?: string;
  branchId?: string | null;
  label: string;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  discountPaise?: number;
  notes?: string | null;
  lines: HeldBillLine[];
}

export function subscribeSales(
  pharmacyId: string,
  onData: (sales: Sale[]) => void,
  onError: (err: FirestoreSyncError) => void,
  onMeta?: (meta: CollectionSyncMeta) => void
): () => void {
  return subscribeAllByPharmacy<Sale & Record<string, unknown>>(
    'sales',
    pharmacyId,
    'saleId',
    onData,
    onError,
    {
      pageSize: 300,
      onMeta,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.saleId, 'desc')
        ),
    }
  );
}

export function subscribeCustomers(
  pharmacyId: string,
  onData: (customers: Customer[]) => void,
  onError: (err: FirestoreSyncError) => void,
  onMeta?: (meta: CollectionSyncMeta) => void
): () => void {
  return subscribeAllByPharmacy<Customer & Record<string, unknown>>(
    'customers',
    pharmacyId,
    'customerId',
    onData,
    onError,
    {
      pageSize: 500,
      onMeta,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.name || '', (x) => x.customerId, 'asc')
        ),
    }
  );
}

export function subscribeCustomerPayments(
  pharmacyId: string,
  onData: (payments: CustomerPayment[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<CustomerPayment & Record<string, unknown>>(
    'customerPayments',
    pharmacyId,
    'paymentId',
    onData,
    onError,
    {
      pageSize: 250,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.paymentId, 'desc')
        ),
    }
  );
}

export function subscribeCustomerLedger(
  pharmacyId: string,
  onData: (entries: CustomerLedgerEntry[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<CustomerLedgerEntry & Record<string, unknown>>(
    'customerLedger',
    pharmacyId,
    'entryId',
    onData,
    onError,
    {
      pageSize: 500,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.entryId, 'desc')
        ),
    }
  );
}

export function subscribeReturns(
  pharmacyId: string,
  onData: (returns: ReturnRecord[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<ReturnRecord & Record<string, unknown>>(
    'returns',
    pharmacyId,
    'returnId',
    onData,
    onError,
    {
      pageSize: 250,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.returnId, 'desc')
        ),
    }
  );
}

export function subscribeHeldBills(
  pharmacyId: string,
  onData: (bills: HeldBill[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<HeldBill & Record<string, unknown>>(
    'heldBills',
    pharmacyId,
    'heldBillId',
    onData,
    onError,
    {
      pageSize: 100,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(
            a,
            b,
            (x) => x.updatedAt || x.createdAt || '',
            (x) => x.heldBillId,
            'desc'
          )
        ),
    }
  );
}

async function postSaleFirestoreFallback(
  payload: PostSalePayload
): Promise<{ saleId: string; invoiceNumber: string; totalPaise: number; shareToken: string }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified email account to complete sales.');
  }

  const saleId = `${payload.pharmacyId}_${payload.idempotencyKey}`;
  const uniqueProductIds = Array.from(new Set(payload.lines.map((l) => l.productId))).sort();
  const uniqueBatchIds = Array.from(new Set(payload.lines.map((l) => l.batchId))).sort();

  try {
    return await runTransaction(db, async (tx) => {
      // Phase 1: All reads before any writes
      const memRef = doc(db, 'memberships', `${payload.pharmacyId}_${user.uid}`);
      const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
      const settingsRef = doc(db, 'settings', payload.pharmacyId);
      const saleRef = doc(db, 'sales', saleId);
      const customerRef = payload.customerId ? doc(db, 'customers', payload.customerId) : null;

      const memSnap = await tx.get(memRef);
      const pharmacySnap = await tx.get(pharmacyRef);
      const settingsSnap = await tx.get(settingsRef);
      const existingSaleSnap = await tx.get(saleRef);
      const customerSnap = customerRef ? await tx.get(customerRef) : null;

      const products = new Map<string, Record<string, unknown>>();
      const batches = new Map<string, Record<string, unknown>>();
      const generalItemsById = new Map<string, GeneralItem>();

      const generalItemIds = new Set<string>();
      for (const batchId of uniqueBatchIds) {
        const giId = getGeneralItemIdFromVirtualBatchId(batchId);
        if (giId) generalItemIds.add(giId);
      }

      for (const productId of uniqueProductIds) {
        if (generalItemIds.has(productId)) continue;
        const pSnap = await tx.get(doc(db, 'products', productId));
        if (pSnap.exists()) {
          products.set(productId, pSnap.data() as Record<string, unknown>);
        }
      }

      for (const batchId of uniqueBatchIds) {
        const giId = getGeneralItemIdFromVirtualBatchId(batchId);
        if (giId) {
          const giSnap = await tx.get(doc(db, 'generalItems', giId));
          if (!giSnap.exists()) {
            throw new BackendCallError('not-found', 'A general item in your cart no longer exists.');
          }
          const giData = {
            ...(giSnap.data() as GeneralItem),
            itemId: giId,
          };
          assertGeneralItemSellable(giData);
          generalItemsById.set(giId, giData);
          products.set(giId, generalItemToProductView(giData) as unknown as Record<string, unknown>);
          batches.set(batchId, generalItemToBatchView(giData) as unknown as Record<string, unknown>);
        } else {
          const bSnap = await tx.get(doc(db, 'batches', batchId));
          if (bSnap.exists()) {
            batches.set(batchId, bSnap.data() as Record<string, unknown>);
          }
        }
      }

      // Phase 2: Validation & calculation (pure domain planner)
      const settingsData = settingsSnap.exists() ? (settingsSnap.data() as Record<string, unknown>) : null;
      const plan = computePostSaleTransactionPlan({
        payload,
        member: memSnap.exists() ? (memSnap.data() as PostSaleMembershipSnapshot) : null,
        pharmacy: pharmacySnap.exists() ? (pharmacySnap.data() as PostSalePharmacySnapshot) : null,
        settingsDefaultBranchId:
          typeof settingsData?.defaultBranchId === 'string' ? settingsData.defaultBranchId : null,
        settingsDefaultSupplyState:
          typeof settingsData?.defaultSupplyState === 'string' ? settingsData.defaultSupplyState : null,
        settingsCreditConfig: settingsData
          ? {
              udhaarEnabled:
                typeof settingsData.udhaarEnabled === 'boolean' ? settingsData.udhaarEnabled : undefined,
              allowNewCreditSales:
                typeof settingsData.allowNewCreditSales === 'boolean'
                  ? settingsData.allowNewCreditSales
                  : undefined,
              defaultCreditLimitPaise:
                typeof settingsData.defaultCreditLimitPaise === 'number'
                  ? settingsData.defaultCreditLimitPaise
                  : null,
              defaultCreditPeriodDays:
                typeof settingsData.defaultCreditPeriodDays === 'number'
                  ? settingsData.defaultCreditPeriodDays
                  : null,
            }
          : null,
        existingSale: existingSaleSnap.exists()
          ? (existingSaleSnap.data() as PostSaleExistingSaleSnapshot)
          : null,
        customer: customerSnap?.exists() ? (customerSnap.data() as Record<string, unknown>) : null,
        products,
        batches,
        nowMs: Date.now(),
        shareToken: generateStrictShareToken(),
      });

      if (plan.idempotentReplay) {
        return {
          saleId: plan.saleId,
          invoiceNumber: plan.invoiceNumber,
          totalPaise: plan.totalPaise,
          shareToken: plan.shareToken,
        };
      }

      // Phase 3: Atomic writes (shareTokens stays locked / server-only)
      const now = serverTimestamp();

      tx.update(pharmacyRef, {
        nextInvoiceSeq: plan.nextInvoiceSeq!,
        updatedAt: now,
      });

      for (const deduction of plan.batchDeductions!) {
        const giId = getGeneralItemIdFromVirtualBatchId(deduction.batchId);
        if (giId) {
          tx.update(doc(db, 'generalItems', giId), {
            currentStockQty: deduction.finalBalance,
            updatedAt: now,
          });
        } else {
          tx.update(doc(db, 'batches', deduction.batchId), {
            quantityOnHand: deduction.finalBalance,
            updatedAt: now,
          });
        }
      }

      for (const movement of plan.movements!) {
        const giId = getGeneralItemIdFromVirtualBatchId(movement.batchId);
        if (giId) {
          const gi = generalItemsById.get(giId);
          const giMovementRef = doc(collection(db, 'generalItemMovements'));
          tx.set(giMovementRef, {
            movementId: giMovementRef.id,
            pharmacyId: payload.pharmacyId,
            branchId: gi?.branchId ?? payload.branchId ?? null,
            itemId: giId,
            itemNameSnapshot: String(gi?.name || '').slice(0, 160),
            type: 'sale_out',
            quantityDelta: movement.quantityDelta,
            balanceAfter: movement.balanceAfter,
            referenceId: plan.saleId,
            reason: 'POS sale',
            createdByUid: user.uid,
            createdAt: now,
          });
        } else {
          const movementRef = doc(collection(db, 'stockMovements'));
          tx.set(movementRef, {
            id: movementRef.id,
            pharmacyId: payload.pharmacyId,
            branchId: payload.branchId || null,
            batchId: movement.batchId,
            productId: movement.productId,
            type: 'sale_out',
            quantityDelta: movement.quantityDelta,
            balanceAfter: movement.balanceAfter,
            referenceType: 'sale',
            referenceId: plan.saleId,
            createdByUid: user.uid,
            createdAt: now,
          });
        }
      }

      tx.set(saleRef, {
        saleId: plan.saleId,
        idempotencyKey: payload.idempotencyKey,
        pharmacyId: payload.pharmacyId,
        branchId: payload.branchId || null,
        customerId: payload.customerId || null,
        invoiceNumber: plan.invoiceNumber,
        financialYear: plan.financialYear!,
        customerName: plan.customerName ?? null,
        customerPhone: plan.customerPhone ?? null,
        customerGstin: plan.customerGstin ?? null,
        supplyType: plan.supplyType!,
        placeOfSupplyState: plan.placeOfSupplyState ?? null,
        subtotalPaise: plan.subtotalPaise!,
        discountPaise: plan.discountPaise!,
        gstPaise: plan.gstPaise!,
        roundOffPaise: plan.roundOffPaise!,
        totalPaise: plan.totalPaise,
        paymentMode: plan.paymentMode!,
        paymentComponents: plan.paymentComponents!,
        paymentStatus: plan.paymentStatus!,
        collectedPaise: plan.collectedPaise!,
        creditDuePaise: plan.creditDuePaise!,
        creditPaidPaise: plan.creditPaidPaise ?? 0,
        creditRemainingPaise: plan.creditRemainingPaise ?? plan.creditDuePaise!,
        creditDueDate: plan.creditDueDate ?? null,
        creditSettledAt: plan.creditDuePaise! === 0 ? now : null,
        amountPaidPaise: plan.amountPaidPaise!,
        changePaise: plan.changePaise!,
        status: 'completed',
        shareToken: plan.shareToken,
        shareRevoked: false,
        shareExpiresAt: plan.shareExpiresAt!,
        scheduleH: plan.scheduleH ?? null,
        lines: plan.lines!,
        createdAt: now,
        updatedAt: now,
        createdByUid: user.uid,
      });

      if (customerRef && plan.customerUpdate) {
        tx.update(customerRef, {
          totalSpentPaise: plan.customerUpdate.totalSpentPaise,
          totalInvoicesCount: plan.customerUpdate.totalInvoicesCount,
          lastPurchaseAt: now,
          creditBalancePaise: plan.customerUpdate.creditBalancePaise,
          updatedAt: now,
        });

        if (plan.customerUpdate.ledgerDeltaPaise > 0) {
          const ledgerRef = doc(collection(db, 'customerLedger'));
          tx.set(ledgerRef, {
            entryId: ledgerRef.id,
            pharmacyId: payload.pharmacyId,
            branchId: payload.branchId || null,
            customerId: customerRef.id,
            entryType: 'sale_credit',
            amountDeltaPaise: plan.customerUpdate.ledgerDeltaPaise,
            balanceAfterPaise: plan.customerUpdate.creditBalancePaise,
            referenceType: 'sale',
            referenceId: plan.saleId,
            referenceNumber: plan.invoiceNumber,
            paymentMode: null,
            notes:
              plan.paymentMode === 'split'
                ? 'Split-tender credit component'
                : 'Credit sale',
            createdAt: now,
            createdByUid: user.uid,
          });
        }
      }

      const auditRef = doc(collection(db, 'auditLogs'));
      tx.set(auditRef, {
        pharmacyId: payload.pharmacyId,
        actorUid: user.uid,
        action: 'complete_sale',
        entityType: 'sale',
        entityId: plan.saleId,
        createdAt: now,
      });

      return {
        saleId: plan.saleId,
        invoiceNumber: plan.invoiceNumber,
        totalPaise: plan.totalPaise,
        shareToken: plan.shareToken,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    if (code.includes('permission-denied')) {
      throw await mapSalesFirestorePermissionError({
        actionLabel: 'sale',
        pharmacyId: payload.pharmacyId,
        uid: user.uid,
        email: user.email,
      });
    }
    throw err;
  }
}

export async function postSaleRemote(
  payload: PostSalePayload
): Promise<{ saleId: string; invoiceNumber: string; totalPaise: number; shareToken: string }> {
  // Carts containing General Items execute directly via the atomic Firestore transaction
  // against generalItems + generalItemMovements (plus medicine batches for mixed carts).
  const hasGeneralItems = payload.lines.some((l) => isGeneralItemVirtualBatchId(l.batchId));
  if (hasGeneralItems) {
    return await postSaleFirestoreFallback(payload);
  }

  try {
    return await callBackend<
      PostSalePayload,
      { saleId: string; invoiceNumber: string; totalPaise: number; shareToken: string }
    >('postSale', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await postSaleFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'postSale',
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

async function cancelSaleFirestoreFallback(payload: {
  saleId: string;
  reason: string;
  idempotencyKey?: string;
}): Promise<{
  success: boolean;
  saleId: string;
  shareRevoked: boolean;
  alreadyCancelled?: boolean;
  idempotentReplay?: boolean;
  restoredBatches?: string[];
  skippedBatches?: Array<{ batchId: string; reason: string }>;
}> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError(
      'unauthenticated',
      'Please sign in with a verified email account to cancel sales.'
    );
  }

  const normalized = normalizeCancelSaleInput(payload);
  const saleRef = doc(db, 'sales', normalized.saleId);
  let resolvedDiagnosticPharmacyId: string | null = null;

  try {
    // Pre-read sale to discover pharmacyId so transaction reads stay strictly scoped
    const preSaleSnap = await getDoc(saleRef);
    if (!preSaleSnap.exists()) {
      throw new BackendCallError('not-found', 'Invoice not found.');
    }
    const preSaleData = preSaleSnap.data() as CancelSaleSnapshot;
    const pharmacyId =
      typeof preSaleData.pharmacyId === 'string' ? preSaleData.pharmacyId.trim() : '';
    if (!pharmacyId) {
      throw new BackendCallError('failed-precondition', 'Invoice is missing pharmacyId.');
    }
    resolvedDiagnosticPharmacyId = pharmacyId;

    // Reject prior returns even when the paginated UI has not loaded them.
    // This preflight cannot serialize a concurrent return with this transaction.
    const linkedReturns = await getDocsFromServer(query(
      collection(db, 'returns'),
      where('pharmacyId', '==', pharmacyId),
      where('referenceId', '==', normalized.saleId),
      where('type', '==', 'sales_return'),
      limit(1)
    ));
    if (!linkedReturns.empty) {
      throw new BackendCallError('failed-precondition', 'This invoice has a return. Review Sales Returns instead of cancelling the whole invoice.');
    }

    return await runTransaction(db, async (tx) => {
      // Phase 1: All reads before writes
      const saleSnap = await tx.get(saleRef);
      if (!saleSnap.exists()) {
        throw new BackendCallError('not-found', 'Invoice not found.');
      }
      const saleData = saleSnap.data() as CancelSaleSnapshot;
      if ((saleData as any).hasReturns || (typeof (saleData as any).returnCount === 'number' && (saleData as any).returnCount > 0)) {
        throw new BackendCallError('failed-precondition', 'This invoice has a return. Review Sales Returns instead of cancelling the whole invoice.');
      }
      const resolvedPharmacyId =
        typeof saleData.pharmacyId === 'string' ? saleData.pharmacyId.trim() : pharmacyId;

      const memRef = doc(db, 'memberships', `${resolvedPharmacyId}_${user.uid}`);
      const pharmacyRef = doc(db, 'pharmacies', resolvedPharmacyId);
      const customerId =
        typeof saleData.customerId === 'string' && saleData.customerId.trim()
          ? saleData.customerId.trim()
          : null;
      const customerRef = customerId ? doc(db, 'customers', customerId) : null;

      const [memSnap, pharmacySnap, customerSnap] = await Promise.all([
        tx.get(memRef),
        tx.get(pharmacyRef),
        customerRef ? tx.get(customerRef) : Promise.resolve(null),
      ]);

      const saleLines = Array.isArray(saleData.lines) ? saleData.lines : [];
      const uniqueBatchIds = Array.from(
        new Set(saleLines.map((l) => String(l.batchId || '')).filter(Boolean))
      ).sort();

      const batches = new Map<string, Record<string, unknown>>();
      const generalItems = new Map<string, Record<string, unknown>>();

      for (const batchId of uniqueBatchIds) {
        const giId = getGeneralItemIdFromVirtualBatchId(batchId);
        if (giId) {
          const giSnap = await tx.get(doc(db, 'generalItems', giId));
          if (giSnap.exists()) {
            generalItems.set(giId, giSnap.data() as Record<string, unknown>);
          }
        } else {
          const bSnap = await tx.get(doc(db, 'batches', batchId));
          if (bSnap.exists()) {
            batches.set(batchId, bSnap.data() as Record<string, unknown>);
          }
        }
      }

      // Phase 2: Pure validation & planning
      const plan = computeCancelSaleTransactionPlan({
        payload,
        actorUid: user.uid,
        sale: { ...saleData, saleId: saleData.saleId || saleSnap.id },
        member: memSnap.exists()
          ? (memSnap.data() as { status?: string; role?: string })
          : null,
        pharmacy: pharmacySnap.exists()
          ? (pharmacySnap.data() as {
              subscriptionStatus?: string;
              membershipExpiresAt?: unknown;
              trialEndsAt?: unknown;
              ownerUid?: string | null;
              ownerEmail?: string | null;
            })
          : null,
        customer: customerSnap?.exists() ? (customerSnap.data() as Record<string, unknown>) : null,
        batches,
        generalItems,
        nowMs: Date.now(),
      });

      if (plan.idempotentReplay) {
        return {
          success: true,
          saleId: plan.saleId,
          shareRevoked: plan.shareRevoked,
          alreadyCancelled: true,
          idempotentReplay: true,
          restoredBatches: plan.restoredBatches,
          skippedBatches: plan.skippedBatches,
        };
      }

      // Phase 3: Atomic writes
      const now = serverTimestamp();

      for (const restore of plan.batchRestores) {
        tx.update(doc(db, 'batches', restore.batchId), {
          quantityOnHand: restore.finalBalance,
          updatedAt: now,
        });
        for (const mv of restore.movements) {
          const mvRef = doc(collection(db, 'stockMovements'));
          tx.set(mvRef, {
            id: mvRef.id,
            pharmacyId: plan.pharmacyId,
            branchId: saleData.branchId || null,
            batchId: restore.batchId,
            productId: mv.productId,
            type: 'sale_cancel_in',
            quantityDelta: mv.quantityDelta,
            balanceAfter: mv.balanceAfter,
            referenceType: 'sale_cancel',
            referenceId: plan.saleId,
            reason: plan.reason,
            createdByUid: user.uid,
            createdAt: now,
          });
        }
      }

      for (const giRestore of plan.generalItemRestores) {
        tx.update(doc(db, 'generalItems', giRestore.itemId), {
          currentStockQty: giRestore.finalBalance,
          updatedAt: now,
        });
        for (const mv of giRestore.movements) {
          const giMvRef = doc(collection(db, 'generalItemMovements'));
          tx.set(giMvRef, {
            movementId: giMvRef.id,
            pharmacyId: plan.pharmacyId,
            branchId: giRestore.branchId,
            itemId: giRestore.itemId,
            itemNameSnapshot: giRestore.itemNameSnapshot,
            type: 'sale_cancel_in',
            quantityDelta: mv.quantityDelta,
            balanceAfter: mv.balanceAfter,
            referenceId: plan.saleId,
            reason: plan.reason,
            createdByUid: user.uid,
            createdAt: now,
          });
        }
      }

      tx.update(saleRef, {
        status: 'cancelled',
        paymentStatus: 'cancelled',
        creditRemainingPaise: 0,
        cancelReason: plan.reason,
        cancelIdempotencyKey: plan.idempotencyKey,
        cancelRestoredBatches: plan.restoredBatches,
        cancelSkippedBatches: plan.skippedBatches,
        cancelledAt: now,
        cancelledByUid: user.uid,
        shareRevoked: true,
        updatedAt: now,
      });

      if (plan.customerUpdate) {
        tx.update(doc(db, 'customers', plan.customerUpdate.customerId), {
          totalSpentPaise: plan.customerUpdate.totalSpentPaise,
          creditBalancePaise: plan.customerUpdate.creditBalancePaise,
          updatedAt: now,
        });
      }

      if (plan.ledgerEntry) {
        const ledgerRef = doc(collection(db, 'customerLedger'));
        tx.set(ledgerRef, {
          entryId: ledgerRef.id,
          pharmacyId: plan.pharmacyId,
          branchId: plan.ledgerEntry.branchId,
          customerId: plan.ledgerEntry.customerId,
          entryType: 'sale_cancel_reversal',
          amountDeltaPaise: plan.ledgerEntry.amountDeltaPaise,
          balanceAfterPaise: plan.ledgerEntry.balanceAfterPaise,
          referenceType: 'sale_cancel',
          referenceId: plan.saleId,
          referenceNumber: plan.ledgerEntry.referenceNumber,
          paymentMode: null,
          notes: plan.ledgerEntry.notes,
          createdAt: now,
          createdByUid: user.uid,
        });
      }

      const auditRef = doc(collection(db, 'auditLogs'));
      tx.set(auditRef, {
        pharmacyId: plan.pharmacyId,
        actorUid: user.uid,
        action: 'cancel_sale',
        entityType: 'sale',
        entityId: plan.saleId,
        after: {
          status: 'cancelled',
          reason: plan.reason,
          restoredCount: plan.restoredBatches.length,
        },
        createdAt: now,
      });

      return {
        success: true,
        saleId: plan.saleId,
        shareRevoked: true,
        restoredBatches: plan.restoredBatches,
        skippedBatches: plan.skippedBatches,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    if (code.includes('permission-denied')) {
      throw await mapSalesFirestorePermissionError({
        actionLabel: 'sale cancellation',
        pharmacyId: resolvedDiagnosticPharmacyId,
        uid: user.uid,
        email: user.email,
      });
    }
    throw err;
  }
}

export async function cancelSaleRemote(payload: {
  saleId: string;
  reason: string;
  idempotencyKey?: string;
}): Promise<{ success: boolean; saleId: string; shareRevoked: boolean }> {
  try {
    return await callBackend<
      typeof payload,
      { success: boolean; saleId: string; shareRevoked: boolean }
    >('cancelSale', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await cancelSaleFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'cancelSale',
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

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

export async function revokeShareLinkRemote(saleId: string): Promise<{ success: boolean }> {
  try {
    return await callBackend<{ saleId: string }, { success: boolean }>(
      'revokeShareLink',
      { saleId },
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;
    try {
      await updateDoc(doc(db, 'sales', saleId), {
        shareExpiresAt: new Date(0).toISOString(),
      });
      return { success: true };
    } catch (fsErr: any) {
      if (String(fsErr?.code || '').includes('permission-denied')) {
        throw new BackendCallError(
          'unavailable',
          'Revoking invoice share links is currently unavailable because the share-link service could not be reached.'
        );
      }
      throw fsErr;
    }
  }
}

export async function rotateShareLinkRemote(
  saleId: string,
  expiryDays?: number
): Promise<{ shareToken: string; shareExpiresAt?: string }> {
  try {
    return await callBackend<
      { saleId: string; expiryDays?: number },
      { shareToken: string; shareExpiresAt?: string }
    >('rotateShareLink', expiryDays ? { saleId, expiryDays } : { saleId }, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Rotating invoice share links is currently unavailable because the share-link service could not be reached.'
      );
    }
    throw err;
  }
}

export async function getSharedInvoiceRemote(token: string): Promise<SharedInvoiceData> {
  try {
    return await callBackend<{ token: string }, SharedInvoiceData>(
      'getSharedInvoice',
      { token },
      { allowUnauthenticated: true, silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Shared invoice links are temporarily unavailable. Please request a printed or PDF copy directly from the pharmacy.'
      );
    }
    throw err;
  }
}

async function upsertCustomerFirestoreFallback(
  payload: UpsertCustomerPayload
): Promise<{ success: boolean; customerId: string; deduplicated?: boolean }> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError(
      'unauthenticated',
      'Please sign in with a verified email account to save customers.'
    );
  }

  const normalized = normalizeUpsertCustomerInput(payload);

  try {
    const dupSnap = await getDocs(
      query(
        collection(db, 'customers'),
        where('pharmacyId', '==', normalized.pharmacyId),
        where('phone', '==', normalized.phone),
        limit(5)
      )
    );
    const duplicateMatches = dupSnap.docs.map((d) => ({
      id: d.id,
      name: (d.data() as { name?: unknown })?.name,
    }));

    return await runTransaction(db, async (tx) => {
      const memRef = doc(db, 'memberships', `${normalized.pharmacyId}_${user.uid}`);
      const pharmacyRef = doc(db, 'pharmacies', normalized.pharmacyId);
      const existingRef = normalized.customerId
        ? doc(db, 'customers', normalized.customerId)
        : null;

      const memSnap = await tx.get(memRef);
      const pharmacySnap = await tx.get(pharmacyRef);
      const existingSnap = existingRef ? await tx.get(existingRef) : null;

      const plan = computeCustomerUpsertPlan({
        payload,
        member: memSnap.exists() ? (memSnap.data() as CustomerUpsertMembershipSnapshot) : null,
        pharmacy: pharmacySnap.exists()
          ? (pharmacySnap.data() as CustomerUpsertPharmacySnapshot)
          : null,
        existing: existingSnap?.exists() ? (existingSnap.data() as Record<string, unknown>) : null,
        duplicateMatches,
        nowMs: Date.now(),
      });

      if (plan.action === 'deduplicated') {
        return {
          success: true,
          customerId: plan.customerId,
          deduplicated: true,
        };
      }

      const now = serverTimestamp();

      if (plan.action === 'create') {
        const newCustomerRef = doc(collection(db, 'customers'));
        tx.set(newCustomerRef, {
          customerId: newCustomerRef.id,
          ...plan.fields,
          creditBalancePaise: 0,
          totalSpentPaise: 0,
          totalInvoicesCount: 0,
          lastPurchaseAt: null,
          createdAt: now,
          updatedAt: now,
          createdByUid: user.uid,
        });
        return {
          success: true,
          customerId: newCustomerRef.id,
          deduplicated: false,
        };
      }

      tx.update(existingRef!, {
        ...plan.fields,
        updatedAt: now,
      });

      return {
        success: true,
        customerId: plan.customerId,
        deduplicated: false,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    if (code.includes('permission-denied')) {
      throw await mapSalesFirestorePermissionError({
        actionLabel: 'customer',
        pharmacyId: normalized.pharmacyId,
        uid: user.uid,
        email: user.email,
      });
    }
    throw err;
  }
}

export async function upsertCustomerRemote(
  payload: UpsertCustomerPayload
): Promise<{ success: boolean; customerId: string; deduplicated?: boolean }> {
  try {
    return await callBackend<
      UpsertCustomerPayload,
      { success: boolean; customerId: string; deduplicated?: boolean }
    >('upsertCustomer', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await upsertCustomerFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'upsertCustomer',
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

async function recordCustomerPaymentFirestoreFallback(
  payload: RecordCustomerPaymentPayload
): Promise<{
  success: boolean;
  paymentId: string;
  receiptNumber?: string;
  newCreditBalancePaise: number;
  allocations?: Array<{
    saleId: string;
    invoiceNumber: string;
    appliedPaise: number;
    remainingAfterPaise: number;
  }>;
  idempotentReplay?: boolean;
}> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError(
      'unauthenticated',
      'Please sign in with a verified email account to record customer payments.'
    );
  }

  const normalized = normalizeCustomerPaymentInput(payload);
  const paymentId = buildCustomerPaymentDocId(normalized.pharmacyId, normalized.idempotencyKey);

  try {
    // Query candidate open credit sales via cursor pagination before runTransaction (web SDK disallows tx.get(query)).
    const salesPage = await fetchAllPaginatedDocs<Sale & Record<string, unknown>>(
      'sales',
      [
        where('pharmacyId', '==', normalized.pharmacyId),
        where('customerId', '==', normalized.customerId),
      ],
      'saleId',
      { pageSize: 250, maxPages: 10 }
    );
    const openOrSelectedIds = salesPage.items
      .filter(
        (s) =>
          s.status === 'completed' &&
          (typeof s.creditRemainingPaise === 'number'
            ? s.creditRemainingPaise > 0
            : ((s.creditDuePaise || 0) - (s.creditPaidPaise || 0)) > 0)
      )
      .map((s) => s.saleId);
    const candidateSaleIds = Array.from(
      new Set([
        ...openOrSelectedIds,
        ...(normalized.saleId ? [normalized.saleId] : []),
        ...normalized.selectedSaleIds,
      ])
    ).slice(0, 400);

    return await runTransaction(db, async (tx) => {
      const memRef = doc(db, 'memberships', `${normalized.pharmacyId}_${user.uid}`);
      const pharmacyRef = doc(db, 'pharmacies', normalized.pharmacyId);
      const customerRef = doc(db, 'customers', normalized.customerId);
      const paymentRef = doc(db, 'customerPayments', paymentId);

      const [memSnap, pharmacySnap, customerSnap, existingPaymentSnap] = await Promise.all([
        tx.get(memRef),
        tx.get(pharmacyRef),
        tx.get(customerRef),
        tx.get(paymentRef),
      ]);

      if (existingPaymentSnap.exists()) {
        const rec = existingPaymentSnap.data() as Record<string, unknown>;
        return {
          success: true,
          paymentId,
          receiptNumber: typeof rec.receiptNumber === 'string' ? rec.receiptNumber : undefined,
          newCreditBalancePaise:
            typeof customerSnap.data()?.creditBalancePaise === 'number'
              ? (customerSnap.data()!.creditBalancePaise as number)
              : 0,
          allocations: Array.isArray(rec.allocations)
            ? (rec.allocations as Array<{
                saleId: string;
                invoiceNumber: string;
                appliedPaise: number;
                remainingAfterPaise: number;
              }>)
            : undefined,
          idempotentReplay: true,
        };
      }

      const saleSnaps = await Promise.all(
        candidateSaleIds.map((saleId) => tx.get(doc(db, 'sales', saleId)))
      );
      const candidateSales: OpenCreditSaleSnapshot[] = saleSnaps
        .filter((s) => s.exists())
        .map((s) => {
          const d = s.data() as Record<string, unknown>;
          return {
            saleId: typeof d.saleId === 'string' ? d.saleId : s.id,
            docId: s.id,
            pharmacyId: typeof d.pharmacyId === 'string' ? d.pharmacyId : undefined,
            customerId: typeof d.customerId === 'string' ? d.customerId : null,
            status: typeof d.status === 'string' ? d.status : undefined,
            invoiceNumber: typeof d.invoiceNumber === 'string' ? d.invoiceNumber : s.id,
            creditDuePaise: typeof d.creditDuePaise === 'number' ? d.creditDuePaise : 0,
            creditPaidPaise: typeof d.creditPaidPaise === 'number' ? d.creditPaidPaise : 0,
            creditRemainingPaise:
              typeof d.creditRemainingPaise === 'number' ? d.creditRemainingPaise : undefined,
            createdAt: d.createdAt,
          };
        });

      const plan = computeCustomerPaymentPlan({
        payload,
        member: memSnap.exists()
          ? (memSnap.data() as { status?: string; role?: string })
          : null,
        pharmacy: pharmacySnap.exists()
          ? (pharmacySnap.data() as {
              subscriptionStatus?: string;
              membershipExpiresAt?: unknown;
              trialEndsAt?: unknown;
              invoicePrefix?: string;
              nextReceiptSeq?: number | null;
            })
          : null,
        customer: customerSnap.exists()
          ? (customerSnap.data() as {
              pharmacyId?: string;
              name?: string;
              creditBalancePaise?: number;
              totalRepaymentsPaise?: number;
            })
          : null,
        candidateSales,
        nowMs: Date.now(),
      });

      const now = serverTimestamp();
      const customerData = customerSnap.data() as Record<string, unknown>;
      const ledgerRef = doc(db, 'customerLedger', plan.ledgerEntryId);

      tx.update(pharmacyRef, {
        nextReceiptSeq: plan.nextReceiptSeq,
        updatedAt: now,
      });

      for (const upd of plan.saleUpdates) {
        tx.update(doc(db, 'sales', upd.docId), {
          creditPaidPaise: upd.creditPaidPaise,
          creditRemainingPaise: upd.creditRemainingPaise,
          paymentStatus: upd.paymentStatus,
          ...(upd.settled ? { creditSettledAt: now } : {}),
          updatedAt: now,
        });
      }

      tx.set(paymentRef, {
        paymentId: plan.paymentId,
        pharmacyId: normalized.pharmacyId,
        branchId: normalized.branchId,
        customerId: normalized.customerId,
        customerNameSnapshot:
          typeof customerData.name === 'string' && customerData.name.trim()
            ? customerData.name.trim().slice(0, 120)
            : 'Customer',
        saleId: plan.resolvedSaleId,
        receiptNumber: plan.receiptNumber,
        paymentDate: plan.paymentDate,
        amountPaise: normalized.amountPaise,
        paymentMode: normalized.paymentMode,
        referenceNo: normalized.referenceNo,
        notes: normalized.notes,
        allocations: plan.allocations,
        settledFullDues: plan.settledFullDues,
        idempotencyKey: normalized.idempotencyKey,
        createdAt: now,
        createdByUid: user.uid,
      });

      tx.set(ledgerRef, {
        entryId: plan.ledgerEntryId,
        pharmacyId: normalized.pharmacyId,
        branchId: normalized.branchId,
        customerId: normalized.customerId,
        entryType: 'payment',
        amountDeltaPaise: -normalized.amountPaise,
        balanceAfterPaise: plan.newCreditBalancePaise,
        referenceType: 'customer_payment',
        referenceId: plan.paymentId,
        referenceNumber: plan.receiptNumber,
        paymentMode: normalized.paymentMode,
        notes: plan.ledgerNotes,
        createdAt: now,
        createdByUid: user.uid,
      });

      tx.update(customerRef, {
        creditBalancePaise: plan.newCreditBalancePaise,
        totalRepaymentsPaise: plan.nextTotalRepaymentsPaise,
        lastPaymentAt: now,
        updatedAt: now,
      });

      return {
        success: true,
        paymentId: plan.paymentId,
        receiptNumber: plan.receiptNumber,
        newCreditBalancePaise: plan.newCreditBalancePaise,
        allocations: plan.allocations,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    if (code.includes('permission-denied')) {
      throw await mapSalesFirestorePermissionError({
        actionLabel: 'customer payment',
        pharmacyId: normalized.pharmacyId,
        uid: user.uid,
        email: user.email,
      });
    }
    throw err;
  }
}

export async function recordCustomerPaymentRemote(
  payload: RecordCustomerPaymentPayload
): Promise<{
  success: boolean;
  paymentId: string;
  receiptNumber?: string;
  newCreditBalancePaise: number;
  allocations?: Array<{
    saleId: string;
    invoiceNumber: string;
    appliedPaise: number;
    remainingAfterPaise: number;
  }>;
  idempotentReplay?: boolean;
}> {
  try {
    return await callBackend<
      RecordCustomerPaymentPayload,
      {
        success: boolean;
        paymentId: string;
        receiptNumber?: string;
        newCreditBalancePaise: number;
        allocations?: Array<{
          saleId: string;
          invoiceNumber: string;
          appliedPaise: number;
          remainingAfterPaise: number;
        }>;
        idempotentReplay?: boolean;
      }
    >('recordCustomerPayment', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await recordCustomerPaymentFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'recordCustomerPayment',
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

async function createReturnFirestoreFallback(
  payload: CreateReturnPayload
): Promise<{
  success: boolean;
  returnId: string;
  creditNoteNumber?: string | null;
  debitNoteNumber?: string | null;
  totalPaise: number;
  inspectionStatus?: ReturnInspectionStatus;
}> {
  const user = auth.currentUser;
  if (!user) {
    throw new BackendCallError('unauthenticated', 'Please sign in again to process returns.');
  }
  if (!user.emailVerified) {
    throw new BackendCallError(
      'permission-denied',
      'Your email address must be verified before creating returns. Please verify your email and sign in again.'
    );
  }

  const normalized = normalizeCreateReturnInput(payload);
  const returnId = buildReturnDocId(normalized.pharmacyId, normalized.idempotencyKey);

  const state: {
    stage: 'query_prior_returns' | 'tx_read' | 'tx_commit';
    failedPath: string | null;
    rawPharmacy?: Record<string, unknown> | null;
    rawMembership?: Record<string, unknown> | null;
  } = {
    stage: 'query_prior_returns',
    failedPath: null,
  };

  const uniqueProductIds = Array.from(new Set(normalized.lines.map((l) => l.productId)));
  const uniqueBatchIds = Array.from(new Set(normalized.lines.map((l) => l.batchId)));
  const generalItemIds = new Set<string>();
  for (const batchId of uniqueBatchIds) {
    const giId = getGeneralItemIdFromVirtualBatchId(batchId);
    if (giId) {
      if (normalized.type === 'purchase_return') {
        throw new BackendCallError(
          'failed-precondition',
          'Purchase returns are only supported for stocked medicine batches.'
        );
      }
      generalItemIds.add(giId);
    }
  }

  const memPath = `memberships/${normalized.pharmacyId}_${user.uid}`;
  const pharmacyPath = `pharmacies/${normalized.pharmacyId}`;
  const returnPath = `returns/${returnId}`;
  const refCollection = normalized.type === 'sales_return' ? 'sales' : 'purchases';
  const refPath = `${refCollection}/${normalized.referenceId}`;

  const memRef = doc(db, 'memberships', `${normalized.pharmacyId}_${user.uid}`);
  const pharmacyRef = doc(db, 'pharmacies', normalized.pharmacyId);
  const returnRef = doc(db, 'returns', returnId);
  const refDocRef = doc(db, refCollection, normalized.referenceId);

  try {
    // Web Firestore SDK disallows tx.get(query(...)), so fetch all prior returns via cursor pagination before runTransaction.
    const priorReturnsPage = await fetchAllPaginatedDocs<Record<string, unknown>>(
      'returns',
      [
        where('pharmacyId', '==', normalized.pharmacyId),
        where('referenceId', '==', normalized.referenceId),
      ],
      'returnId',
      { pageSize: 200, maxPages: 10 }
    );
    if (priorReturnsPage.truncated) {
      throw new BackendCallError(
        'failed-precondition',
        'Return history limit reached for this invoice. Contact support before creating another return.'
      );
    }
    const priorReturns = priorReturnsPage.items;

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

      const [memSnap, pharmacySnap, existingReturnSnap, refSnap] = await Promise.all([
        readDoc(memPath, memRef),
        readDoc(pharmacyPath, pharmacyRef),
        readDoc(returnPath, returnRef),
        readDoc(refPath, refDocRef),
      ]);
      state.rawMembership = memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : null;
      state.rawPharmacy = pharmacySnap.exists()
        ? (pharmacySnap.data() as Record<string, unknown>)
        : null;

      if (existingReturnSnap.exists()) {
        const rec = existingReturnSnap.data() as Record<string, unknown>;
        return {
          success: true,
          returnId: existingReturnSnap.id,
          creditNoteNumber:
            typeof rec.creditNoteNumber === 'string' ? rec.creditNoteNumber : null,
          debitNoteNumber:
            typeof rec.debitNoteNumber === 'string' ? rec.debitNoteNumber : null,
          totalPaise: typeof rec.totalPaise === 'number' ? rec.totalPaise : 0,
          inspectionStatus:
            (rec.inspectionStatus as ReturnInspectionStatus | undefined) || 'pending',
        };
      }

      const refData = refSnap.exists() ? (refSnap.data() as Record<string, unknown>) : null;
      const partyId =
        normalized.type === 'sales_return'
          ? refData && typeof refData.customerId === 'string' && refData.customerId
            ? refData.customerId
            : null
          : refData && typeof refData.supplierId === 'string' && refData.supplierId
            ? refData.supplierId
            : null;
      const partyCollection = normalized.type === 'sales_return' ? 'customers' : 'suppliers';

      const medicineProductIds = uniqueProductIds.filter((id) => !generalItemIds.has(id));
      const medicineBatchIds = uniqueBatchIds.filter(
        (id) => !getGeneralItemIdFromVirtualBatchId(id)
      );
      const giBatchEntries = uniqueBatchIds
        .map((batchId) => ({ batchId, giId: getGeneralItemIdFromVirtualBatchId(batchId) }))
        .filter((e): e is { batchId: string; giId: string } => Boolean(e.giId));

      const [partySnap, productSnaps, batchSnaps, giSnaps] = await Promise.all([
        partyId
          ? readDoc(`${partyCollection}/${partyId}`, doc(db, partyCollection, partyId))
          : Promise.resolve(null),
        Promise.all(
          medicineProductIds.map((id) => readDoc(`products/${id}`, doc(db, 'products', id)))
        ),
        Promise.all(
          medicineBatchIds.map((id) => readDoc(`batches/${id}`, doc(db, 'batches', id)))
        ),
        Promise.all(
          giBatchEntries.map(({ giId }) =>
            readDoc(`generalItems/${giId}`, doc(db, 'generalItems', giId))
          )
        ),
      ]);

      const products = new Map<string, Record<string, unknown>>();
      productSnaps.forEach((snap) => {
        if (snap.exists()) products.set(snap.id, snap.data() as Record<string, unknown>);
      });
      const batches = new Map<string, Record<string, unknown>>();
      batchSnaps.forEach((snap) => {
        if (snap.exists()) batches.set(snap.id, snap.data() as Record<string, unknown>);
      });
      giBatchEntries.forEach(({ batchId, giId }, idx) => {
        const giSnap = giSnaps[idx];
        if (!giSnap || !giSnap.exists()) {
          throw new BackendCallError(
            'not-found',
            'A general item on this invoice no longer exists.'
          );
        }
        const giData = {
          ...(giSnap.data() as GeneralItem),
          itemId: giId,
        };
        products.set(giId, generalItemToProductView(giData) as unknown as Record<string, unknown>);
        batches.set(batchId, generalItemToBatchView(giData) as unknown as Record<string, unknown>);
      });

      const partyDoc =
        partySnap && partySnap.exists()
          ? { id: partySnap.id, data: partySnap.data() as Record<string, unknown> }
          : null;

      const plan = computeCreateReturnPlan({
        payload: normalized,
        member: memSnap.exists()
          ? (memSnap.data() as { status?: string; role?: string })
          : null,
        pharmacy: pharmacySnap.exists()
          ? (pharmacySnap.data() as {
              subscriptionStatus?: string;
              membershipExpiresAt?: unknown;
              trialEndsAt?: unknown;
              invoicePrefix?: string;
              nextCreditNoteSeq?: number | null;
              nextDebitNoteSeq?: number | null;
            })
          : null,
        refDoc: refData,
        priorReturns,
        partyDoc,
        products,
        batches,
        nowMs: Date.now(),
      });

      state.stage = 'tx_commit';
      const now = serverTimestamp();

      tx.update(pharmacyRef, {
        [plan.seqUpdateField]: plan.seqNextValue,
        updatedAt: now,
      });

      for (const ded of plan.batchDeductions) {
        tx.update(doc(db, 'batches', ded.batchId), {
          quantityOnHand: ded.nextQuantityOnHand,
          updatedAt: now,
        });
      }

      for (const m of plan.stockMovements) {
        tx.set(doc(db, 'stockMovements', m.id), {
          id: m.id,
          pharmacyId: normalized.pharmacyId,
          branchId: m.branchId,
          batchId: m.batchId,
          productId: m.productId,
          type: 'purchase_return_out',
          quantityDelta: m.quantityDelta,
          balanceAfter: m.balanceAfter,
          referenceType: 'purchase_return',
          referenceId: plan.returnId,
          reason: m.reason,
          createdByUid: user.uid,
          createdAt: now,
        });
      }

      if (plan.totalPaise > 0 && plan.saleCreditUpdate) {
        tx.update(doc(db, 'sales', plan.saleCreditUpdate.saleId), {
          hasReturns: true,
          lastReturnId: plan.returnId,
          creditRemainingPaise: plan.saleCreditUpdate.nextCreditRemainingPaise,
          paymentStatus: plan.saleCreditUpdate.nextPaymentStatus,
          ...(plan.saleCreditUpdate.settled ? { creditSettledAt: now } : {}),
          updatedAt: now,
        });
      } else if (normalized.type === 'sales_return') {
        tx.update(doc(db, 'sales', normalized.referenceId), {
          hasReturns: true,
          lastReturnId: plan.returnId,
          updatedAt: now,
        });
      }

      if (plan.totalPaise > 0) {
        if (plan.customerUpdate) {
          tx.update(doc(db, 'customers', plan.customerUpdate.customerId), {
            creditBalancePaise: plan.customerUpdate.nextCreditBalancePaise,
            updatedAt: now,
          });
        }
        if (plan.customerLedgerEntry) {
          tx.set(doc(db, 'customerLedger', plan.customerLedgerEntry.entryId), {
            entryId: plan.customerLedgerEntry.entryId,
            pharmacyId: normalized.pharmacyId,
            branchId: plan.resolvedBranchId,
            customerId: plan.customerLedgerEntry.customerId,
            entryType: 'return_credit_adjustment',
            amountDeltaPaise: plan.customerLedgerEntry.amountDeltaPaise,
            balanceAfterPaise: plan.customerLedgerEntry.balanceAfterPaise,
            referenceType: 'sales_return',
            referenceId: plan.returnId,
            referenceNumber: plan.customerLedgerEntry.referenceNumber,
            paymentMode: null,
            notes: plan.customerLedgerEntry.notes,
            createdAt: now,
            createdByUid: user.uid,
          });
        }
      }

      if (plan.supplierUpdate) {
        tx.update(doc(db, 'suppliers', plan.supplierUpdate.supplierId), {
          totalReturnedPaise: plan.supplierUpdate.nextTotalReturnedPaise,
          ...(plan.totalPaise > 0 && plan.supplierUpdate.nextPayableBalancePaise !== undefined
            ? { payableBalancePaise: plan.supplierUpdate.nextPayableBalancePaise }
            : {}),
          updatedAt: now,
        });
      }

      if (plan.totalPaise > 0 && plan.supplierLedgerEntry) {
        tx.set(doc(db, 'supplierLedger', plan.supplierLedgerEntry.entryId), {
          entryId: plan.supplierLedgerEntry.entryId,
          pharmacyId: normalized.pharmacyId,
          branchId: plan.resolvedBranchId,
          supplierId: plan.supplierLedgerEntry.supplierId,
          entryType: 'debit_note',
          amountDeltaPaise: plan.supplierLedgerEntry.amountDeltaPaise,
          balanceAfterPaise: plan.supplierLedgerEntry.balanceAfterPaise,
          referenceType: 'purchase_return',
          referenceId: plan.returnId,
          referenceNumber: plan.supplierLedgerEntry.referenceNumber,
          invoiceNumber: plan.supplierLedgerEntry.invoiceNumber,
          dueDate: null,
          paymentMode: null,
          notes: plan.supplierLedgerEntry.notes,
          createdAt: now,
          createdByUid: user.uid,
        });
      }

      tx.set(returnRef, {
        returnId: plan.returnId,
        pharmacyId: normalized.pharmacyId,
        branchId: plan.resolvedBranchId,
        type: normalized.type,
        referenceId: normalized.referenceId,
        referenceNumber: plan.referenceNumber,
        creditNoteNumber: plan.creditNoteNumber,
        debitNoteNumber: plan.debitNoteNumber,
        customerId: plan.customerId,
        supplierId: plan.supplierId,
        partyName: plan.partyName,
        reason: normalized.reason,
        totalPaise: plan.totalPaise,
        taxAdjustedPaise: plan.taxAdjustedPaise,
        itcReversalPaise: plan.itcReversalPaise,
        discountAdjustedPaise: plan.discountAdjustedPaise,
        refundMode: normalized.refundMode,
        inspectionStatus: plan.inspectionStatus,
        inspectedAt: normalized.type === 'sales_return' ? null : now,
        inspectedByUid: normalized.type === 'sales_return' ? null : user.uid,
        inspectionNotes: null,
        lines: plan.lines,
        idempotencyKey: normalized.idempotencyKey,
        createdAt: now,
        createdByUid: user.uid,
      });

      return {
        success: true,
        returnId: plan.returnId,
        creditNoteNumber: plan.creditNoteNumber,
        debitNoteNumber: plan.debitNoteNumber,
        totalPaise: plan.totalPaise,
        inspectionStatus: plan.inspectionStatus,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    console.error('[Medical Zen Return Fallback Error]', {
      stage: state.stage,
      collection: state.failedPath ? state.failedPath.split('/')[0] : 'returns',
      code,
      type: normalized.type,
      authenticated: Boolean(user),
      emailVerified: user.emailVerified,
    });
    if (code.includes('permission-denied')) {
      const actionLabel = normalized.type === 'sales_return' ? 'sales return' : 'purchase return';
      if (state.stage !== 'tx_commit' && state.failedPath) {
        throw new BackendCallError(
          'permission-denied',
          `Firestore denied reading "${state.failedPath}" for this return. Confirm the referenced record exists and belongs to your active pharmacy.`
        );
      }
      throw await mapSalesFirestorePermissionError({
        actionLabel,
        pharmacyId: normalized.pharmacyId,
        uid: user.uid,
        email: user.email,
        rawPharmacy: state.rawPharmacy,
        rawMembership: state.rawMembership,
      });
    }
    throw err;
  }
}

export async function createReturnRemote(
  payload: CreateReturnPayload
): Promise<{
  success: boolean;
  returnId: string;
  creditNoteNumber?: string | null;
  debitNoteNumber?: string | null;
  totalPaise: number;
  inspectionStatus?: ReturnInspectionStatus;
}> {
  try {
    return await callBackend<
      CreateReturnPayload,
      {
        success: boolean;
        returnId: string;
        creditNoteNumber?: string | null;
        debitNoteNumber?: string | null;
        totalPaise: number;
        inspectionStatus?: ReturnInspectionStatus;
      }
    >('createReturn', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await createReturnFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'createReturn',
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

async function inspectSalesReturnFirestoreFallback(
  payload: InspectSalesReturnPayload
): Promise<{
  success: boolean;
  returnId: string;
  restockedCount: number;
  quarantinedCount: number;
  writtenOffCount: number;
}> {
  const user = auth.currentUser;
  if (!user) {
    throw new BackendCallError('unauthenticated', 'Please sign in again to inspect returns.');
  }
  if (!user.emailVerified) {
    throw new BackendCallError(
      'permission-denied',
      'Your email address must be verified before inspecting returns. Please verify your email and sign in again.'
    );
  }

  const normalized = normalizeInspectSalesReturnInput(payload);
  const state: {
    stage: 'tx_read' | 'tx_commit';
    failedPath: string | null;
    rawPharmacy?: Record<string, unknown> | null;
    rawMembership?: Record<string, unknown> | null;
  } = {
    stage: 'tx_read',
    failedPath: null,
  };

  const memPath = `memberships/${normalized.pharmacyId}_${user.uid}`;
  const pharmacyPath = `pharmacies/${normalized.pharmacyId}`;
  const returnPath = `returns/${normalized.returnId}`;

  const memRef = doc(db, 'memberships', `${normalized.pharmacyId}_${user.uid}`);
  const pharmacyRef = doc(db, 'pharmacies', normalized.pharmacyId);
  const returnRef = doc(db, 'returns', normalized.returnId);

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

      const [memSnap, pharmacySnap, returnSnap] = await Promise.all([
        readDoc(memPath, memRef),
        readDoc(pharmacyPath, pharmacyRef),
        readDoc(returnPath, returnRef),
      ]);
      state.rawMembership = memSnap.exists() ? (memSnap.data() as Record<string, unknown>) : null;
      state.rawPharmacy = pharmacySnap.exists()
        ? (pharmacySnap.data() as Record<string, unknown>)
        : null;

      const returnData = returnSnap.exists()
        ? (returnSnap.data() as Record<string, unknown>)
        : null;

      if (returnData && returnData.pharmacyId === normalized.pharmacyId && returnData.inspectionStatus === 'inspected') {
        const lines = Array.isArray(returnData.lines)
          ? (returnData.lines as Array<Record<string, unknown>>)
          : [];
        return {
          success: true,
          returnId: normalized.returnId,
          restockedCount: lines
            .filter((l) => l.inspectionOutcome === 'restocked')
            .reduce((s, l) => s + (Number(l.quantity) || 0), 0),
          quarantinedCount: lines
            .filter((l) => l.inspectionOutcome === 'quarantined')
            .reduce((s, l) => s + (Number(l.quantity) || 0), 0),
          writtenOffCount: lines
            .filter((l) => l.inspectionOutcome === 'written_off')
            .reduce((s, l) => s + (Number(l.quantity) || 0), 0),
        };
      }

      const lines = Array.isArray(returnData?.lines)
        ? (returnData!.lines as Array<Record<string, unknown>>)
        : [];
      const uniqueBatchIds = Array.from(
        new Set(lines.map((l) => String(l.batchId || '')).filter(Boolean))
      );
      const generalItemIds = new Set<string>();
      const medicineBatchIds: string[] = [];
      const giEntries: Array<{ batchId: string; giId: string }> = [];

      for (const batchId of uniqueBatchIds) {
        const giId = getGeneralItemIdFromVirtualBatchId(batchId);
        if (giId) {
          generalItemIds.add(batchId);
          giEntries.push({ batchId, giId });
        } else {
          medicineBatchIds.push(batchId);
        }
      }

      const [batchSnaps, giSnaps] = await Promise.all([
        Promise.all(
          medicineBatchIds.map((id) => readDoc(`batches/${id}`, doc(db, 'batches', id)))
        ),
        Promise.all(
          giEntries.map(({ giId }) =>
            readDoc(`generalItems/${giId}`, doc(db, 'generalItems', giId))
          )
        ),
      ]);

      const batches = new Map<string, Record<string, unknown>>();
      batchSnaps.forEach((snap) => {
        if (snap.exists()) batches.set(snap.id, snap.data() as Record<string, unknown>);
      });
      const generalItems = new Map<string, Record<string, unknown>>();
      giSnaps.forEach((snap, idx) => {
        if (snap.exists()) {
          generalItems.set(giEntries[idx].giId, snap.data() as Record<string, unknown>);
        }
      });

      const plan = computeInspectSalesReturnPlan({
        payload: normalized,
        member: memSnap.exists()
          ? (memSnap.data() as { status?: string; role?: string })
          : null,
        pharmacy: pharmacySnap.exists()
          ? (pharmacySnap.data() as {
              subscriptionStatus?: string;
              membershipExpiresAt?: unknown;
              trialEndsAt?: unknown;
            })
          : null,
        returnDoc: returnData,
        batches,
        generalItemIds,
        generalItems,
        nowMs: Date.now(),
      });

      state.stage = 'tx_commit';
      const now = serverTimestamp();

      for (const bu of plan.batchUpdates) {
        const patch: Record<string, unknown> = { updatedAt: now };
        if (bu.quantityOnHand !== undefined) patch.quantityOnHand = bu.quantityOnHand;
        if (bu.quarantinedQuantity !== undefined) {
          patch.quarantinedQuantity = bu.quarantinedQuantity;
        }
        tx.update(doc(db, 'batches', bu.batchId), patch);
      }

      for (const sm of plan.stockMovements) {
        tx.set(doc(db, 'stockMovements', sm.id), {
          id: sm.id,
          pharmacyId: normalized.pharmacyId,
          branchId: sm.branchId,
          batchId: sm.batchId,
          productId: sm.productId,
          type: 'sales_return_in',
          quantityDelta: sm.quantityDelta,
          balanceAfter: sm.balanceAfter,
          referenceType: 'sales_return',
          referenceId: plan.returnId,
          reason: sm.reason,
          createdByUid: user.uid,
          createdAt: now,
        });
      }

      for (const gu of plan.generalItemUpdates) {
        tx.update(doc(db, 'generalItems', gu.itemId), {
          currentStockQty: gu.currentStockQty,
          updatedAt: now,
        });
      }

      for (const gm of plan.generalItemMovements) {
        tx.set(doc(db, 'generalItemMovements', gm.movementId), {
          movementId: gm.movementId,
          pharmacyId: normalized.pharmacyId,
          branchId: gm.branchId,
          itemId: gm.itemId,
          itemNameSnapshot: gm.itemNameSnapshot,
          type: 'sales_return_in',
          quantityDelta: gm.quantityDelta,
          balanceAfter: gm.balanceAfter,
          referenceId: gm.referenceId,
          reason: gm.reason,
          createdByUid: user.uid,
          createdAt: now,
        });
      }

      tx.update(returnRef, {
        inspectionStatus: 'inspected',
        inspectedAt: now,
        inspectedByUid: user.uid,
        inspectionNotes: plan.inspectionNotes,
        lines: plan.updatedLines,
      });

      return {
        success: true,
        returnId: plan.returnId,
        restockedCount: plan.restockedCount,
        quarantinedCount: plan.quarantinedCount,
        writtenOffCount: plan.writtenOffCount,
      };
    });
  } catch (err: unknown) {
    if (err instanceof BackendCallError) {
      throw err;
    }
    const code = String((err as { code?: unknown })?.code || '');
    console.error('[Medical Zen Inspect Return Fallback Error]', {
      stage: state.stage,
      collection: state.failedPath ? state.failedPath.split('/')[0] : 'returns',
      code,
      authenticated: Boolean(user),
      emailVerified: user.emailVerified,
    });
    if (code.includes('permission-denied')) {
      if (state.stage !== 'tx_commit' && state.failedPath) {
        throw new BackendCallError(
          'permission-denied',
          `Firestore denied reading "${state.failedPath}" for inspection. Confirm the referenced record exists and belongs to your active pharmacy.`
        );
      }
      throw await mapSalesFirestorePermissionError({
        actionLabel: 'return inspection',
        pharmacyId: normalized.pharmacyId,
        uid: user.uid,
        email: user.email,
        rawPharmacy: state.rawPharmacy,
        rawMembership: state.rawMembership,
      });
    }
    throw err;
  }
}

export async function inspectSalesReturnRemote(
  payload: InspectSalesReturnPayload
): Promise<{
  success: boolean;
  returnId: string;
  restockedCount: number;
  quarantinedCount: number;
  writtenOffCount: number;
}> {
  try {
    return await callBackend<
      InspectSalesReturnPayload,
      {
        success: boolean;
        returnId: string;
        restockedCount: number;
        quarantinedCount: number;
        writtenOffCount: number;
      }
    >('inspectSalesReturn', payload, { silent: true });
  } catch (err) {
    if (shouldUseFirestoreSaleFallback(err)) {
      return await inspectSalesReturnFirestoreFallback(payload);
    }
    if (err instanceof BackendCallError) {
      console.error('[Medical Zen Callable Error]', {
        functionName: 'inspectSalesReturn',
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

export async function parkHeldBillRemote(
  payload: ParkHeldBillPayload
): Promise<{ success: boolean; heldBillId: string }> {
  try {
    return await callBackend<ParkHeldBillPayload, { success: boolean; heldBillId: string }>(
      'parkHeldBill',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The held-bills service is currently unavailable. This bill was not parked on the server.'
      );
    }
    throw err;
  }
}

export async function deleteHeldBillRemote(payload: {
  pharmacyId: string;
  heldBillId: string;
}): Promise<{ success: boolean; heldBillId: string }> {
  try {
    return await callBackend<
      { pharmacyId: string; heldBillId: string },
      { success: boolean; heldBillId: string }
    >('deleteHeldBill', payload, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The held-bills service is currently unavailable. This held bill could not be deleted.'
      );
    }
    throw err;
  }
}
