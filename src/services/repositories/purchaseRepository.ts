import { collection, doc, limit, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { db } from '../../firebase.ts';
import type {
  ItcEligibility,
  LedgerPaymentMode,
  Purchase,
  PurchaseSupplyType,
  PurchaseTaxMode,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
  TaxCategory,
} from '../../types/pharmacy.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import { subscribeQuery, type FirestoreSyncError } from './firestoreUtils.ts';

export interface SavePurchaseDraftPayload {
  pharmacyId: string;
  purchaseId?: string;
  branchId?: string | null;
  supplierId?: string | null;
  supplierName: string;
  supplierGstin?: string | null;
  supplierInvoiceNo: string;
  purchaseDate: string;
  dueDate?: string | null;
  paymentTermsDays?: number;
  supplyType?: PurchaseSupplyType;
  itcEligibility?: ItcEligibility;
  taxMode?: PurchaseTaxMode;
  invoiceDiscountPaise?: number;
  notes?: string | null;
  idempotencyKey?: string;
  lines: Array<{
    productId: string;
    productNameSnapshot?: string;
    batchNumber: string;
    mfgDate?: string | null;
    expiryDate: string;
    quantity: number;
    freeQuantity?: number;
    purchasePricePaise: number;
    sellingPricePaise: number;
    discountPaise?: number;
    gstPercent?: 0 | 5 | 12 | 18;
    hsnCodeSnapshot?: string | null;
    taxCategorySnapshot?: TaxCategory;
    taxMode?: PurchaseTaxMode;
    packUnit?: string;
    packQty?: number;
    unitsPerPackSnapshot?: number;
  }>;
}

export interface UpsertSupplierPayload {
  pharmacyId: string;
  supplierId?: string;
  supplierCode?: string | null;
  name: string;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  gstin?: string | null;
  drugLicenceNo?: string | null;
  paymentTermsDays?: number;
  leadTimeDays?: number;
  openingBalancePaise?: number;
  notes?: string | null;
  status?: 'active' | 'archived';
}

export interface RecordSupplierPaymentPayload {
  pharmacyId: string;
  branchId?: string | null;
  supplierId: string;
  purchaseId?: string | null;
  paymentDate?: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo?: string | null;
  notes?: string | null;
  idempotencyKey: string;
}

export function subscribePurchases(
  pharmacyId: string,
  onData: (purchases: Purchase[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(collection(db, 'purchases'), where('pharmacyId', '==', pharmacyId), limit(250));
  return subscribeQuery<Purchase & Record<string, unknown>>(
    q,
    `purchases?pharmacyId=${pharmacyId}`,
    'purchaseId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(sorted);
    },
    onError
  );
}

export function subscribeSuppliers(
  pharmacyId: string,
  onData: (suppliers: Supplier[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(collection(db, 'suppliers'), where('pharmacyId', '==', pharmacyId), limit(300));
  return subscribeQuery<Supplier & Record<string, unknown>>(
    q,
    `suppliers?pharmacyId=${pharmacyId}`,
    'supplierId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => a.name.localeCompare(b.name));
      onData(sorted);
    },
    onError
  );
}

export function subscribeSupplierPayments(
  pharmacyId: string,
  onData: (payments: SupplierPayment[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(
    collection(db, 'supplierPayments'),
    where('pharmacyId', '==', pharmacyId),
    limit(250)
  );
  return subscribeQuery<SupplierPayment & Record<string, unknown>>(
    q,
    `supplierPayments?pharmacyId=${pharmacyId}`,
    'paymentId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(sorted);
    },
    onError
  );
}

export function subscribeSupplierLedger(
  pharmacyId: string,
  onData: (entries: SupplierLedgerEntry[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(
    collection(db, 'supplierLedger'),
    where('pharmacyId', '==', pharmacyId),
    limit(500)
  );
  return subscribeQuery<SupplierLedgerEntry & Record<string, unknown>>(
    q,
    `supplierLedger?pharmacyId=${pharmacyId}`,
    'entryId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(sorted);
    },
    onError
  );
}

export async function savePurchaseDraftRemote(
  payload: SavePurchaseDraftPayload
): Promise<{ success: boolean; purchaseId: string; poNumber: string; totalPaise: number }> {
  return callBackend<
    SavePurchaseDraftPayload,
    { success: boolean; purchaseId: string; poNumber: string; totalPaise: number }
  >('savePurchaseDraft', payload);
}

export async function postPurchaseRemote(payload: {
  purchaseId: string;
  mergeLines?: boolean;
  allowExpiredException?: boolean;
  expiredExceptionReason?: string;
  receivedDate?: string;
  idempotencyKey?: string;
}): Promise<{ success: boolean; purchaseId: string; grnNumber?: string; totalPaise: number }> {
  return callBackend<
    typeof payload,
    { success: boolean; purchaseId: string; grnNumber?: string; totalPaise: number }
  >('postPurchase', payload);
}

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

export async function upsertSupplierRemote(
  payload: UpsertSupplierPayload
): Promise<{ success: boolean; supplierId: string }> {
  try {
    return await callBackend<UpsertSupplierPayload, { success: boolean; supplierId: string }>(
      'upsertSupplier',
      payload
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Creating or updating supplier records requires the deployed Cloud Functions backend, which is not active on this Starter Tier environment. No supplier record was saved.'
      );
    }
    throw err;
  }
}

export async function recordSupplierPaymentRemote(
  payload: RecordSupplierPaymentPayload
): Promise<{
  success: boolean;
  paymentId: string;
  voucherNumber?: string;
  newPayableBalancePaise: number;
}> {
  return callBackend<
    RecordSupplierPaymentPayload,
    {
      success: boolean;
      paymentId: string;
      voucherNumber?: string;
      newPayableBalancePaise: number;
    }
  >('recordSupplierPayment', payload);
}

export async function approveReorderDraftPosRemote(payload: {
  pharmacyId: string;
  branchId?: string | null;
  idempotencyKey: string;
  items: Array<{
    productId: string;
    supplierId?: string | null;
    supplierName?: string;
    quantity: number;
    purchasePricePaise: number;
    notes?: string;
  }>;
}): Promise<{
  success: boolean;
  createdPurchaseIds: string[];
  poNumbers: string[];
}> {
  return callBackend<typeof payload, { success: boolean; createdPurchaseIds: string[]; poNumbers: string[] }>(
    'approveReorderDraftPos',
    payload
  );
}
