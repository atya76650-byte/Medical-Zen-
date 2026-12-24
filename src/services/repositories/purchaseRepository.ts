import { collection, doc, serverTimestamp, setDoc } from 'firebase/firestore';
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
import { subscribeAllByPharmacy, type FirestoreSyncError } from './firestoreUtils.ts';
import { compareByFieldWithIdTieBreak } from '../../domain/pagination.ts';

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
  return subscribeAllByPharmacy<Purchase & Record<string, unknown>>(
    'purchases',
    pharmacyId,
    'purchaseId',
    onData,
    onError,
    {
      pageSize: 250,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.createdAt || '', (x) => x.purchaseId, 'desc')
        ),
    }
  );
}

export function subscribeSuppliers(
  pharmacyId: string,
  onData: (suppliers: Supplier[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<Supplier & Record<string, unknown>>(
    'suppliers',
    pharmacyId,
    'supplierId',
    onData,
    onError,
    {
      pageSize: 300,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(a, b, (x) => x.name || '', (x) => x.supplierId, 'asc')
        ),
    }
  );
}

export function subscribeSupplierPayments(
  pharmacyId: string,
  onData: (payments: SupplierPayment[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<SupplierPayment & Record<string, unknown>>(
    'supplierPayments',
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

export function subscribeSupplierLedger(
  pharmacyId: string,
  onData: (entries: SupplierLedgerEntry[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<SupplierLedgerEntry & Record<string, unknown>>(
    'supplierLedger',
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

export async function savePurchaseDraftRemote(
  payload: SavePurchaseDraftPayload
): Promise<{ success: boolean; purchaseId: string; poNumber: string; totalPaise: number }> {
  try {
    return await callBackend<
      SavePurchaseDraftPayload,
      { success: boolean; purchaseId: string; poNumber: string; totalPaise: number }
    >('savePurchaseDraft', payload, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The purchase service is currently unavailable. No purchase draft was saved; please keep this tab open and try again.'
      );
    }
    throw err;
  }
}

export async function postPurchaseRemote(payload: {
  purchaseId: string;
  mergeLines?: boolean;
  allowExpiredException?: boolean;
  expiredExceptionReason?: string;
  receivedDate?: string;
  idempotencyKey?: string;
}): Promise<{ success: boolean; purchaseId: string; grnNumber?: string; totalPaise: number }> {
  try {
    return await callBackend<
      typeof payload,
      { success: boolean; purchaseId: string; grnNumber?: string; totalPaise: number }
    >('postPurchase', payload, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The purchase posting service is currently unavailable. No GRN was posted; please try again shortly or use Catalogue intake to record stock batches.'
      );
    }
    throw err;
  }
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
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The supplier service is currently unavailable. No supplier record was saved; please try again shortly.'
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
  try {
    return await callBackend<
      RecordSupplierPaymentPayload,
      {
        success: boolean;
        paymentId: string;
        voucherNumber?: string;
        newPayableBalancePaise: number;
      }
    >('recordSupplierPayment', payload, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The supplier payment service is currently unavailable. No payment was saved; please try again shortly.'
      );
    }
    throw err;
  }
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
  try {
    return await callBackend<typeof payload, { success: boolean; createdPurchaseIds: string[]; poNumbers: string[] }>(
      'approveReorderDraftPos',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'The purchase order service is currently unavailable. No draft purchase orders were created; please try again shortly.'
      );
    }
    throw err;
  }
}
