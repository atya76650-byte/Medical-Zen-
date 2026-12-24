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
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../firebase.ts';
import {
  buildCanonicalOwnerMembershipDoc,
  buildInitialSettingsDoc,
  canSelfHealOwnerMembership,
  getCanonicalMembershipId,
  normalizeInvoicePrefix,
} from '../../domain/canonicalOwner.ts';
import type {
  Branch,
  GeneralItemCategory,
  InvoiceBranding,
  Membership,
  Pharmacy,
  PharmacySettings,
  TaxClassificationRule,
} from '../../types/pharmacy.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import {
  subscribeDocument,
  subscribeQuery,
  type FirestoreSyncError,
} from './firestoreUtils.ts';

export type { FirestoreSyncError };

export interface CreatePharmacyPayload {
  name: string;
  addressLine: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  gstin?: string | null;
  drugLicenceNo?: string | null;
  invoicePrefix?: string;
  requestId?: string;
}

export interface UpsertBranchPayload {
  pharmacyId: string;
  branchId?: string;
  name: string;
  code: string;
  addressLine: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  drugLicenceNo?: string | null;
  gstin?: string | null;
  isDefault?: boolean;
  status?: 'active' | 'inactive';
}

export interface UpdatePharmacySettingsPayload {
  pharmacyId: string;
  invoicePrefix?: string;
  roundOffBill?: boolean;
  requireScheduleHDetails?: boolean;
  lowStockDefaultThreshold?: number;
  expiryAlertDays?: number;
  enableBranches?: boolean;
  defaultBranchId?: string | null;
  retentionNote?: string;
  invoiceBranding?: InvoiceBranding;
  taxClassificationRules?: TaxClassificationRule[];
  defaultSupplyState?: string | null;
  udhaarEnabled?: boolean;
  allowNewCreditSales?: boolean;
  defaultCreditLimitPaise?: number | null;
  defaultCreditPeriodDays?: number | null;
}

export function subscribeUserMemberships(
  uid: string,
  onData: (memberships: Membership[]) => void,
  onError: (err: FirestoreSyncError) => void,
  onRevoked?: (revoked: Membership | null) => void
): () => void {
  const q = query(collection(db, 'memberships'), where('uid', '==', uid), limit(50));
  return subscribeQuery<Membership & Record<string, unknown>>(
    q,
    'memberships',
    'id',
    (rows) => {
      // Strictly two-role system: only active 'owner' memberships unlock a pharmacy workspace.
      const activeOwners = rows.filter((m) => m.status === 'active' && m.role === 'owner');
      onData(activeOwners);
      if (onRevoked) {
        if (activeOwners.length > 0) {
          onRevoked(null);
        } else {
          const nonOwnerOrRemoved =
            rows.find((m) => m.status === 'active' && m.role !== 'owner') ||
            rows.find((m) => m.status !== 'active') ||
            null;
          onRevoked(nonOwnerOrRemoved);
        }
      }
    },
    onError,
    { forceDocId: true }
  );
}

export function subscribePharmacyDoc(
  pharmacyId: string,
  onData: (pharmacy: Pharmacy | null) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeDocument<Pharmacy & Record<string, unknown>>(
    doc(db, 'pharmacies', pharmacyId),
    `pharmacies/${pharmacyId}`,
    'pharmacyId',
    onData,
    onError
  );
}

export function subscribePharmacySettings(
  pharmacyId: string,
  onData: (settings: PharmacySettings | null) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeDocument<PharmacySettings & Record<string, unknown>>(
    doc(db, 'settings', pharmacyId),
    `settings/${pharmacyId}`,
    'pharmacyId',
    onData,
    onError
  );
}

export function subscribeBranches(
  pharmacyId: string,
  onData: (branches: Branch[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(collection(db, 'branches'), where('pharmacyId', '==', pharmacyId), limit(100));
  return subscribeQuery<Branch & Record<string, unknown>>(
    q,
    `branches?pharmacyId=${pharmacyId}`,
    'branchId',
    (rows) => {
      const sorted = [...rows].sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      onData(sorted);
    },
    onError
  );
}

export function subscribePharmacyMemberships(
  pharmacyId: string,
  onData: (memberships: Membership[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  const q = query(collection(db, 'memberships'), where('pharmacyId', '==', pharmacyId), limit(100));
  return subscribeQuery<Membership & Record<string, unknown>>(
    q,
    `memberships?pharmacyId=${pharmacyId}`,
    'id',
    (rows) => {
      const sorted = [...rows].sort((a, b) => a.email.localeCompare(b.email));
      onData(sorted);
    },
    onError,
    { forceDocId: true }
  );
}


export interface CreatePharmacyResult {
  pharmacyId: string;
  success: boolean;
  pharmacy?: Pharmacy;
  membership?: Membership;
}

export async function createPharmacyRemote(
  payload: CreatePharmacyPayload
): Promise<CreatePharmacyResult> {
  const user = auth.currentUser;
  const cleanPrefix = normalizeInvoicePrefix(payload.invoicePrefix);
  const cleanPhone = payload.phone.trim().replace(/\s+/g, '');
  const cleanGstin = payload.gstin ? payload.gstin.trim().toUpperCase() : null;
  const cleanDl = payload.drugLicenceNo ? payload.drugLicenceNo.trim() : null;
  const email = (user?.email || '').trim().toLowerCase();

  const buildOptimisticRecords = (pharmacyId: string): { pharmacy?: Pharmacy; membership?: Membership } => {
    if (!user || !email) return {};
    const nowIso = new Date().toISOString();
    const trialEndsIso = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const membership: Membership = buildCanonicalOwnerMembershipDoc(
      pharmacyId,
      user.uid,
      email,
      nowIso
    );
    const pharmacy: Pharmacy = {
      pharmacyId,
      name: payload.name.trim(),
      addressLine: payload.addressLine.trim(),
      city: payload.city.trim(),
      state: payload.state.trim(),
      pincode: payload.pincode.trim(),
      phone: cleanPhone,
      gstin: cleanGstin || null,
      drugLicenceNo: cleanDl || null,
      ownerUid: user.uid,
      ownerEmail: email,
      invoicePrefix: cleanPrefix,
      nextInvoiceSeq: 1,
      nextCreditNoteSeq: 1,
      nextReceiptSeq: 1,
      financialYearStartMonth: 4,
      roundOffBill: false,
      requireScheduleHDetails: true,
      invoiceBranding: {},
      subscriptionStatus: 'trial',
      planId: 'trial',
      paymentStatus: 'trial',
      membershipStartAt: nowIso,
      membershipExpiresAt: trialEndsIso,
      trialEndsAt: trialEndsIso,
      adminNotes: '',
      suspendedReason: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdByUid: user.uid,
    };
    return { pharmacy, membership };
  };

  try {
    const res = await callBackend<CreatePharmacyPayload, { pharmacyId: string; success: boolean }>(
      'createPharmacy',
      payload,
      { silent: true }
    );
    return {
      ...res,
      ...buildOptimisticRecords(res.pharmacyId),
    };
  } catch (err) {
    const isUnavailable =
      err instanceof BackendCallError &&
      (err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable');
    if (!isUnavailable) {
      throw err;
    }

    if (!user || !user.emailVerified || !email) {
      throw new BackendCallError(
        'unauthenticated',
        'Please sign in with a verified email account to create a pharmacy.'
      );
    }

    // Prevent duplicate active pharmacy creation before writing the atomic batch.
    // If a previous retry/tab already created this owner's pharmacy, return it idempotently
    // without modifying its trial dates or settings.
    const existingMems = await getDocs(
      query(
        collection(db, 'memberships'),
        where('uid', '==', user.uid),
        where('status', '==', 'active'),
        limit(1)
      )
    );
    if (!existingMems.empty) {
      const existingMemDoc = existingMems.docs[0];
      const existingMemData = existingMemDoc.data() as Membership;
      const existingPharmacyId = String(existingMemData.pharmacyId || '');
      if (existingMemData.role === 'owner' && existingPharmacyId) {
        const existingPharmacySnap = await getDoc(doc(db, 'pharmacies', existingPharmacyId));
        if (existingPharmacySnap.exists()) {
          return {
            pharmacyId: existingPharmacyId,
            success: true,
            pharmacy: existingPharmacySnap.data() as Pharmacy,
            membership: { ...existingMemData, id: existingMemDoc.id },
          };
        }
      }
      throw new BackendCallError(
        'failed-precondition',
        'User already belongs to an active pharmacy.'
      );
    }

    const pharmacyRef = doc(collection(db, 'pharmacies'));
    const pharmacyId = pharmacyRef.id;
    const membershipRef = doc(db, 'memberships', `${pharmacyId}_${user.uid}`);
    const settingsRef = doc(db, 'settings', pharmacyId);
    const now = serverTimestamp();
    const trialEndsAt = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const batch = writeBatch(db);
    batch.set(pharmacyRef, {
      pharmacyId,
      name: payload.name.trim(),
      addressLine: payload.addressLine.trim(),
      city: payload.city.trim(),
      state: payload.state.trim(),
      pincode: payload.pincode.trim(),
      phone: cleanPhone,
      gstin: cleanGstin || null,
      drugLicenceNo: cleanDl || null,
      ownerUid: user.uid,
      ownerEmail: email,
      invoicePrefix: cleanPrefix,
      nextInvoiceSeq: 1,
      nextCreditNoteSeq: 1,
      nextReceiptSeq: 1,
      financialYearStartMonth: 4,
      roundOffBill: false,
      requireScheduleHDetails: true,
      invoiceBranding: {},
      subscriptionStatus: 'trial',
      planId: 'trial',
      paymentStatus: 'trial',
      membershipStartAt: now,
      membershipExpiresAt: trialEndsAt,
      trialEndsAt,
      adminNotes: '',
      suspendedReason: null,
      createdAt: now,
      updatedAt: now,
      createdByUid: user.uid,
    });
    batch.set(
      membershipRef,
      buildCanonicalOwnerMembershipDoc(pharmacyId, user.uid, email, now)
    );
    batch.set(settingsRef, buildInitialSettingsDoc(pharmacyId, cleanPrefix, user.uid, now));

    await batch.commit();
    return {
      pharmacyId,
      success: true,
      ...buildOptimisticRecords(pharmacyId),
    };
  }
}

export async function ensureCanonicalOwnerDocsRemote(
  pharmacy: Pharmacy,
  options: { createCanonicalMembership: boolean }
): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !user.email) {
    return false;
  }

  const eligible = canSelfHealOwnerMembership(pharmacy, {
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
  });
  if (!eligible) {
    return false;
  }

  let modified = false;
  const now = serverTimestamp();

  if (options.createCanonicalMembership) {
    const canonicalMemId = getCanonicalMembershipId(pharmacy.pharmacyId, user.uid);
    const memRef = doc(db, 'memberships', canonicalMemId);
    const existingMemSnap = await getDoc(memRef);
    if (!existingMemSnap.exists()) {
      await setDoc(
        memRef,
        buildCanonicalOwnerMembershipDoc(pharmacy.pharmacyId, user.uid, user.email, now)
      );
      modified = true;
    } else if (existingMemSnap.data()?.status !== 'active') {
      throw new Error(
        `Canonical membership "${canonicalMemId}" already exists with status "${String(
          existingMemSnap.data()?.status || 'unknown'
        )}" and cannot be overwritten from the client.`
      );
    }
  }

  const settingsRef = doc(db, 'settings', pharmacy.pharmacyId);
  const settingsSnap = await getDoc(settingsRef);
  if (!settingsSnap.exists()) {
    await setDoc(
      settingsRef,
      buildInitialSettingsDoc(pharmacy.pharmacyId, pharmacy.invoicePrefix, user.uid, now)
    );
    modified = true;
  }

  return modified;
}

export async function updatePharmacyRemote(
  pharmacyId: string,
  patch: Partial<Pharmacy>
): Promise<{ success: boolean }> {
  const allowed: Record<string, unknown> = { pharmacyId };
  const keys: Array<keyof Pharmacy> = [
    'name',
    'addressLine',
    'city',
    'state',
    'pincode',
    'phone',
    'gstin',
    'drugLicenceNo',
    'invoicePrefix',
    'roundOffBill',
    'requireScheduleHDetails',
    'retentionNote',
    'invoiceBranding',
  ];
  for (const key of keys) {
    if (patch[key] !== undefined) {
      allowed[key] = patch[key];
    }
  }
  return callBackend<Record<string, unknown>, { success: boolean }>('updatePharmacy', allowed);
}

export async function updatePharmacySettingsRemote(
  payload: UpdatePharmacySettingsPayload
): Promise<{ success: boolean }> {
  return callBackend<UpdatePharmacySettingsPayload, { success: boolean }>(
    'updatePharmacySettings',
    payload
  );
}

export async function saveGeneralCategoriesRemote(params: {
  pharmacyId: string;
  categories: GeneralItemCategory[];
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new BackendCallError('unauthenticated', 'Please sign in with a verified account.');
  }
  const cleanCategories = params.categories.slice(0, 50).map((c, idx) => ({
    categoryId: String(c.categoryId).trim().slice(0, 64),
    name: String(c.name).trim().slice(0, 60),
    isDefault: Boolean(c.isDefault),
    status: c.status === 'inactive' ? 'inactive' : 'active',
    sortOrder: Number.isFinite(c.sortOrder) ? c.sortOrder : idx + 1,
    createdAt: c.createdAt ?? null,
    updatedAt: new Date().toISOString(),
  }));

  const now = serverTimestamp();
  const wb = writeBatch(db);
  wb.update(doc(db, 'settings', params.pharmacyId), {
    generalItemCategories: cleanCategories,
    updatedAt: now,
    updatedByUid: user.uid,
  });
  wb.set(doc(collection(db, 'auditLogs')), {
    pharmacyId: params.pharmacyId,
    actorUid: user.uid,
    action: 'general_categories_updated',
    entityType: 'category',
    entityId: params.pharmacyId,
    after: {
      count: cleanCategories.length,
      activeCount: cleanCategories.filter((c) => c.status === 'active').length,
    },
    createdAt: now,
  });
  try {
    await wb.commit();
  } catch (err: any) {
    if (String(err?.code || '').includes('permission-denied')) {
      throw new BackendCallError(
        'permission-denied',
        'Only the pharmacy owner with an active subscription can manage general item categories.'
      );
    }
    throw err;
  }
}

export async function upsertBranchRemote(
  payload: UpsertBranchPayload
): Promise<{ success: boolean; branchId: string }> {
  return callBackend<UpsertBranchPayload, { success: boolean; branchId: string }>(
    'upsertBranch',
    payload
  );
}

export async function runBranchMigrationRemote(payload: {
  pharmacyId: string;
  action: 'plan' | 'apply' | 'rollback';
  defaultBranchId?: string;
  migrationId?: string;
}): Promise<{
  success: boolean;
  action: 'plan' | 'apply' | 'rollback';
  migrationId?: string;
  defaultBranchId?: string;
  counts: Record<string, number>;
}> {
  return callBackend<typeof payload, any>('runBranchMigration', payload);
}

export async function adjustCustomerUdhaarRemote(payload: {
  pharmacyId: string;
  branchId?: string | null;
  customerId: string;
  saleId?: string | null;
  direction: 'debit' | 'credit' | 'reversal';
  amountPaise: number;
  reason: string;
  referenceNumber?: string | null;
  idempotencyKey: string;
}): Promise<{ success: boolean; entryId: string; newCreditBalancePaise: number }> {
  return callBackend<typeof payload, { success: boolean; entryId: string; newCreditBalancePaise: number }>(
    'adjustCustomerUdhaar',
    payload
  );
}
