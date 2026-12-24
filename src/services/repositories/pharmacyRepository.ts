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
  updateDoc,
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
import { diagnosePharmacyFirestoreWriteBlock } from '../../domain/subscription.ts';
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

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

function sanitizeInvoiceBrandingInput(branding: InvoiceBranding): InvoiceBranding {
  const clean: InvoiceBranding = {};
  if (branding.tagline !== undefined) clean.tagline = String(branding.tagline).trim().slice(0, 120);
  if (branding.headerNote !== undefined) clean.headerNote = String(branding.headerNote).trim().slice(0, 240);
  if (branding.footerNote !== undefined) clean.footerNote = String(branding.footerNote).trim().slice(0, 240);
  if (branding.termsAndConditions !== undefined) {
    clean.termsAndConditions = String(branding.termsAndConditions).trim().slice(0, 500);
  }
  if (branding.showGstin !== undefined) clean.showGstin = Boolean(branding.showGstin);
  if (branding.showDrugLicence !== undefined) clean.showDrugLicence = Boolean(branding.showDrugLicence);
  if (branding.defaultPrintFormat === 'a4' || branding.defaultPrintFormat === 'thermal80') {
    clean.defaultPrintFormat = branding.defaultPrintFormat;
  }
  return clean;
}

async function mapFallbackWriteError(
  err: unknown,
  actionLabel: string,
  pharmacyId: string,
  uid: string,
  email?: string | null,
  requireOperationalPlan = false,
  failedStage?: string
): Promise<BackendCallError> {
  if (err instanceof BackendCallError) return err;
  const code = String((err as any)?.code || '');
  if (code.includes('permission-denied')) {
    const [pResult, mResult] = await Promise.allSettled([
      getDoc(doc(db, 'pharmacies', pharmacyId)),
      getDoc(doc(db, 'memberships', getCanonicalMembershipId(pharmacyId, uid))),
    ]);

    const rawPharmacy =
      pResult.status === 'fulfilled' && pResult.value.exists()
        ? (pResult.value.data() as Record<string, unknown>)
        : null;
    const rawMembership =
      mResult.status === 'fulfilled' && mResult.value.exists()
        ? (mResult.value.data() as Record<string, unknown>)
        : null;

    if (mResult.status === 'fulfilled' && !mResult.value.exists()) {
      return new BackendCallError(
        'permission-denied',
        `Permission denied while saving ${actionLabel}: canonical owner membership record is missing for this pharmacy and account.`
      );
    }

    if (mResult.status === 'fulfilled' && rawMembership) {
      if (rawMembership.status !== 'active' || rawMembership.role !== 'owner') {
        return new BackendCallError(
          'permission-denied',
          `Permission denied while saving ${actionLabel}: membership status is "${String(
            rawMembership.status ?? 'unknown'
          )}" with role "${String(rawMembership.role ?? 'unknown')}" (requires active owner).`
        );
      }
    }

    if (rawPharmacy) {
      const diagnosticMessage = diagnosePharmacyFirestoreWriteBlock({
        actionLabel,
        actorUid: uid,
        actorEmail: email ?? null,
        rawPharmacy,
        rawMembership,
        requireOperationalPlan,
      });
      if (failedStage && diagnosticMessage.includes('latest Firestore security rules are deployed')) {
        return new BackendCallError(
          'permission-denied',
          `${diagnosticMessage} (stage: ${failedStage})`
        );
      }
      return new BackendCallError('permission-denied', diagnosticMessage);
    }

    const stageSuffix = failedStage ? ` (stage: ${failedStage})` : '';
    return new BackendCallError(
      'permission-denied',
      `Permission denied while saving ${actionLabel}. Confirm you are signed in as the verified Pharmacy Owner and that the latest Firestore security rules are deployed.${stageSuffix}`
    );
  }
  return new BackendCallError(
    'internal',
    `Unable to save ${actionLabel} right now. Please check your connection and try again.`
  );
}

async function ensureSettingsDocExistsForFallback(
  pharmacyId: string,
  uid: string,
  fallbackPrefix?: string
): Promise<void> {
  const settingsRef = doc(db, 'settings', pharmacyId);
  const settingsSnap = await getDoc(settingsRef);
  if (settingsSnap.exists()) return;
  let rawPrefix = fallbackPrefix;
  if (!rawPrefix) {
    const pSnap = await getDoc(doc(db, 'pharmacies', pharmacyId));
    rawPrefix = pSnap.exists() ? String(pSnap.data()?.invoicePrefix || 'MZ') : 'MZ';
  }
  const prefix = normalizeInvoicePrefix(rawPrefix);
  await setDoc(settingsRef, buildInitialSettingsDoc(pharmacyId, prefix, uid, serverTimestamp()));
}

export async function updatePharmacyRemote(
  pharmacyId: string,
  patch: Partial<Pharmacy>
): Promise<{ success: boolean }> {
  const cleanPharmacyPatch: Record<string, unknown> = {};
  const allowedKeys: Array<keyof Pharmacy> = [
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

  for (const key of allowedKeys) {
    if (patch[key] === undefined) continue;
    if (key === 'phone') {
      cleanPharmacyPatch[key] = String(patch[key]).trim().replace(/\s+/g, '');
    } else if (key === 'gstin') {
      const raw = patch[key] ? String(patch[key]).trim().toUpperCase() : '';
      cleanPharmacyPatch[key] = raw || null;
    } else if (key === 'drugLicenceNo') {
      const raw = patch[key] ? String(patch[key]).trim() : '';
      cleanPharmacyPatch[key] = raw || null;
    } else if (key === 'invoicePrefix') {
      cleanPharmacyPatch[key] = String(patch[key]).trim().toUpperCase();
    } else if (key === 'name' || key === 'addressLine' || key === 'city' || key === 'state' || key === 'pincode' || key === 'retentionNote') {
      cleanPharmacyPatch[key] = String(patch[key]).trim();
    } else if (key === 'invoiceBranding' && patch[key]) {
      cleanPharmacyPatch[key] = sanitizeInvoiceBrandingInput(patch[key] as InvoiceBranding);
    } else {
      cleanPharmacyPatch[key] = patch[key];
    }
  }

  if (Object.keys(cleanPharmacyPatch).length === 0) {
    return { success: true };
  }

  // Client-side pre-validation matching backend schema & Firestore rules
  if (typeof cleanPharmacyPatch.name === 'string' && (cleanPharmacyPatch.name.length < 2 || cleanPharmacyPatch.name.length > 100)) {
    throw new BackendCallError('invalid-argument', 'Pharmacy name must be between 2 and 100 characters.');
  }
  if (typeof cleanPharmacyPatch.addressLine === 'string' && (cleanPharmacyPatch.addressLine.length < 3 || cleanPharmacyPatch.addressLine.length > 200)) {
    throw new BackendCallError('invalid-argument', 'Address line must be between 3 and 200 characters.');
  }
  if (typeof cleanPharmacyPatch.city === 'string' && (cleanPharmacyPatch.city.length < 2 || cleanPharmacyPatch.city.length > 50)) {
    throw new BackendCallError('invalid-argument', 'City must be between 2 and 50 characters.');
  }
  if (typeof cleanPharmacyPatch.state === 'string' && (cleanPharmacyPatch.state.length < 2 || cleanPharmacyPatch.state.length > 50)) {
    throw new BackendCallError('invalid-argument', 'State must be between 2 and 50 characters.');
  }
  if (typeof cleanPharmacyPatch.pincode === 'string' && !/^[1-9][0-9]{5}$/.test(cleanPharmacyPatch.pincode)) {
    throw new BackendCallError('invalid-argument', 'Invalid Pincode (must be exactly 6 digits).');
  }
  if (typeof cleanPharmacyPatch.phone === 'string' && (cleanPharmacyPatch.phone.length < 10 || cleanPharmacyPatch.phone.length > 15)) {
    throw new BackendCallError('invalid-argument', 'Phone number must be between 10 and 15 characters.');
  }
  if (
    typeof cleanPharmacyPatch.gstin === 'string' &&
    !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(cleanPharmacyPatch.gstin)
  ) {
    throw new BackendCallError('invalid-argument', 'Invalid GSTIN format (must be 15 alphanumeric characters).');
  }
  if (typeof cleanPharmacyPatch.drugLicenceNo === 'string' && cleanPharmacyPatch.drugLicenceNo.length > 50) {
    throw new BackendCallError('invalid-argument', 'Drug licence number must be 50 characters or fewer.');
  }
  if (typeof cleanPharmacyPatch.invoicePrefix === 'string' && !/^[A-Z]{2,6}$/.test(cleanPharmacyPatch.invoicePrefix)) {
    throw new BackendCallError('invalid-argument', 'Invoice prefix must be 2 to 6 uppercase letters.');
  }
  if (typeof cleanPharmacyPatch.retentionNote === 'string' && cleanPharmacyPatch.retentionNote.length > 500) {
    throw new BackendCallError('invalid-argument', 'Retention note must be 500 characters or fewer.');
  }

  const allowed: Record<string, unknown> = { pharmacyId, ...cleanPharmacyPatch };

  try {
    return await callBackend<Record<string, unknown>, { success: boolean }>('updatePharmacy', allowed, {
      silent: true,
    });
  } catch (err) {
    if (!isFunctionUnavailableError(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError('unauthenticated', 'Please sign in with a verified Google account.');
    }

    try {
      const settingsSync: Record<string, unknown> = {};
      if (cleanPharmacyPatch.invoicePrefix !== undefined) settingsSync.invoicePrefix = cleanPharmacyPatch.invoicePrefix;
      if (cleanPharmacyPatch.roundOffBill !== undefined) settingsSync.roundOffBill = cleanPharmacyPatch.roundOffBill;
      if (cleanPharmacyPatch.requireScheduleHDetails !== undefined) {
        settingsSync.requireScheduleHDetails = cleanPharmacyPatch.requireScheduleHDetails;
      }
      if (cleanPharmacyPatch.retentionNote !== undefined) settingsSync.retentionNote = cleanPharmacyPatch.retentionNote;
      if (cleanPharmacyPatch.invoiceBranding !== undefined) {
        settingsSync.invoiceBranding = cleanPharmacyPatch.invoiceBranding;
      }

      if (Object.keys(settingsSync).length > 0) {
        await ensureSettingsDocExistsForFallback(
          pharmacyId,
          user.uid,
          typeof cleanPharmacyPatch.invoicePrefix === 'string'
            ? cleanPharmacyPatch.invoicePrefix
            : undefined
        );
      }

      const now = serverTimestamp();
      const wb = writeBatch(db);
      wb.update(doc(db, 'pharmacies', pharmacyId), {
        ...cleanPharmacyPatch,
        updatedAt: now,
      });

      if (Object.keys(settingsSync).length > 0) {
        wb.update(doc(db, 'settings', pharmacyId), {
          ...settingsSync,
          updatedAt: now,
          updatedByUid: user.uid,
        });
      }

      const auditSummary: Record<string, unknown> = {
        updatedFieldCount: Object.keys(cleanPharmacyPatch).length,
        hasBrandingUpdate: cleanPharmacyPatch.invoiceBranding !== undefined,
      };
      if (cleanPharmacyPatch.invoicePrefix !== undefined) {
        auditSummary.invoicePrefix = cleanPharmacyPatch.invoicePrefix;
      }
      if (cleanPharmacyPatch.roundOffBill !== undefined) {
        auditSummary.roundOffBill = cleanPharmacyPatch.roundOffBill;
      }
      if (cleanPharmacyPatch.requireScheduleHDetails !== undefined) {
        auditSummary.requireScheduleHDetails = cleanPharmacyPatch.requireScheduleHDetails;
      }

      wb.set(doc(collection(db, 'auditLogs')), {
        pharmacyId,
        actorUid: user.uid,
        action: 'update_pharmacy',
        entityType: 'pharmacy',
        entityId: pharmacyId,
        after: auditSummary,
        createdAt: now,
      });

      await wb.commit();
      return { success: true };
    } catch (fallbackErr) {
      throw await mapFallbackWriteError(
        fallbackErr,
        'pharmacy profile',
        pharmacyId,
        user.uid,
        user.email,
        false,
        'pharmacy_profile_batch'
      );
    }
  }
}

export async function saveInvoiceBrandingRemote(
  pharmacyId: string,
  branding: InvoiceBranding
): Promise<{ success: boolean; invoiceBranding: InvoiceBranding }> {
  const cleanBranding = sanitizeInvoiceBrandingInput(branding);
  try {
    await callBackend<Record<string, unknown>, { success: boolean }>(
      'updatePharmacy',
      { pharmacyId, invoiceBranding: cleanBranding },
      { silent: true }
    );
    return { success: true, invoiceBranding: cleanBranding };
  } catch (err) {
    if (!isFunctionUnavailableError(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError('unauthenticated', 'Please sign in with a verified Google account.');
    }

    let stage = 'settings_sync';
    let settingsReady = false;
    try {
      await ensureSettingsDocExistsForFallback(pharmacyId, user.uid);
      settingsReady = true;
    } catch (settingsErr) {
      const settingsCode = String((settingsErr as any)?.code || '');
      if (!settingsCode.includes('permission-denied')) {
        throw await mapFallbackWriteError(
          settingsErr,
          'invoice branding',
          pharmacyId,
          user.uid,
          user.email,
          false,
          'settings_sync'
        );
      }
      stage = 'pharmacy_update_only';
    }

    if (settingsReady) {
      try {
        stage = 'branding_batch';
        const now = serverTimestamp();
        const wb = writeBatch(db);
        wb.update(doc(db, 'pharmacies', pharmacyId), {
          invoiceBranding: cleanBranding,
          updatedAt: now,
        });
        wb.update(doc(db, 'settings', pharmacyId), {
          invoiceBranding: cleanBranding,
          updatedAt: now,
          updatedByUid: user.uid,
        });
        wb.set(doc(collection(db, 'auditLogs')), {
          pharmacyId,
          actorUid: user.uid,
          action: 'update_pharmacy',
          entityType: 'pharmacy',
          entityId: pharmacyId,
          after: {
            updatedFieldCount: 1,
            hasBrandingUpdate: true,
          },
          createdAt: now,
        });
        await wb.commit();
        return { success: true, invoiceBranding: cleanBranding };
      } catch (batchErr) {
        const batchCode = String((batchErr as any)?.code || '');
        if (!batchCode.includes('permission-denied')) {
          throw await mapFallbackWriteError(
            batchErr,
            'invoice branding',
            pharmacyId,
            user.uid,
            user.email,
            false,
            'branding_batch'
          );
        }
        stage = 'pharmacy_update_only';
      }
    }

    // Secondary fallback: update canonical pharmacies/{pharmacyId} directly (still strictly
    // enforced by firestore.rules isOwner + isNonSuspendedPharmacyDoc + isValidOwnerPharmacyProfileUpdate).
    try {
      await updateDoc(doc(db, 'pharmacies', pharmacyId), {
        invoiceBranding: cleanBranding,
        updatedAt: serverTimestamp(),
      });
      return { success: true, invoiceBranding: cleanBranding };
    } catch (fallbackErr) {
      throw await mapFallbackWriteError(
        fallbackErr,
        'invoice branding',
        pharmacyId,
        user.uid,
        user.email,
        false,
        stage
      );
    }
  }
}

export async function updatePharmacySettingsRemote(
  payload: UpdatePharmacySettingsPayload
): Promise<{ success: boolean }> {
  const cleanPayload: UpdatePharmacySettingsPayload = { pharmacyId: payload.pharmacyId };
  if (payload.invoicePrefix !== undefined) {
    cleanPayload.invoicePrefix = String(payload.invoicePrefix).trim().toUpperCase();
  }
  if (payload.roundOffBill !== undefined) cleanPayload.roundOffBill = Boolean(payload.roundOffBill);
  if (payload.requireScheduleHDetails !== undefined) {
    cleanPayload.requireScheduleHDetails = Boolean(payload.requireScheduleHDetails);
  }
  if (payload.lowStockDefaultThreshold !== undefined) {
    cleanPayload.lowStockDefaultThreshold = Math.round(Number(payload.lowStockDefaultThreshold));
  }
  if (payload.expiryAlertDays !== undefined) {
    cleanPayload.expiryAlertDays = Math.round(Number(payload.expiryAlertDays));
  }
  if (payload.enableBranches !== undefined) cleanPayload.enableBranches = Boolean(payload.enableBranches);
  if (payload.defaultBranchId !== undefined) {
    cleanPayload.defaultBranchId = payload.defaultBranchId ? String(payload.defaultBranchId).trim() : null;
  }
  if (payload.retentionNote !== undefined) {
    cleanPayload.retentionNote = String(payload.retentionNote).trim().slice(0, 500);
  }
  if (payload.invoiceBranding !== undefined) {
    cleanPayload.invoiceBranding = sanitizeInvoiceBrandingInput(payload.invoiceBranding);
  }
  if (payload.taxClassificationRules !== undefined) {
    cleanPayload.taxClassificationRules = payload.taxClassificationRules.slice(0, 50);
  }
  if (payload.defaultSupplyState !== undefined) {
    cleanPayload.defaultSupplyState = payload.defaultSupplyState
      ? String(payload.defaultSupplyState).trim().slice(0, 60) || null
      : null;
  }
  if (payload.udhaarEnabled !== undefined) cleanPayload.udhaarEnabled = Boolean(payload.udhaarEnabled);
  if (payload.allowNewCreditSales !== undefined) {
    cleanPayload.allowNewCreditSales = Boolean(payload.allowNewCreditSales);
  }
  if (payload.defaultCreditLimitPaise !== undefined) {
    if (payload.defaultCreditLimitPaise === null) {
      cleanPayload.defaultCreditLimitPaise = null;
    } else {
      const n = Number(payload.defaultCreditLimitPaise);
      if (Number.isFinite(n)) {
        cleanPayload.defaultCreditLimitPaise = Math.max(0, Math.round(n));
      }
    }
  }
  if (payload.defaultCreditPeriodDays !== undefined) {
    if (payload.defaultCreditPeriodDays === null) {
      cleanPayload.defaultCreditPeriodDays = null;
    } else {
      const n = Number(payload.defaultCreditPeriodDays);
      if (Number.isFinite(n)) {
        cleanPayload.defaultCreditPeriodDays = Math.min(365, Math.max(0, Math.round(n)));
      }
    }
  }

  try {
    return await callBackend<UpdatePharmacySettingsPayload, { success: boolean }>(
      'updatePharmacySettings',
      cleanPayload,
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError('unauthenticated', 'Please sign in with a verified Google account.');
    }

    try {
      const { pharmacyId, ...settingsFields } = cleanPayload;
      if (Object.keys(settingsFields).length === 0) {
        return { success: true };
      }

      if (settingsFields.udhaarEnabled === false) {
        settingsFields.allowNewCreditSales = false;
      }

      await ensureSettingsDocExistsForFallback(
        pharmacyId,
        user.uid,
        settingsFields.invoicePrefix
      );

      const now = serverTimestamp();
      const wb = writeBatch(db);
      wb.update(doc(db, 'settings', pharmacyId), {
        ...settingsFields,
        updatedAt: now,
        updatedByUid: user.uid,
      });

      const pharmacySync: Record<string, unknown> = {};
      if (settingsFields.invoicePrefix !== undefined) pharmacySync.invoicePrefix = settingsFields.invoicePrefix;
      if (settingsFields.roundOffBill !== undefined) pharmacySync.roundOffBill = settingsFields.roundOffBill;
      if (settingsFields.requireScheduleHDetails !== undefined) {
        pharmacySync.requireScheduleHDetails = settingsFields.requireScheduleHDetails;
      }
      if (settingsFields.retentionNote !== undefined) pharmacySync.retentionNote = settingsFields.retentionNote;
      if (settingsFields.invoiceBranding !== undefined) {
        pharmacySync.invoiceBranding = settingsFields.invoiceBranding;
      }
      if (Object.keys(pharmacySync).length > 0) {
        wb.update(doc(db, 'pharmacies', pharmacyId), {
          ...pharmacySync,
          updatedAt: now,
        });
      }

      wb.set(doc(collection(db, 'auditLogs')), {
        pharmacyId,
        actorUid: user.uid,
        action: 'update_pharmacy_settings',
        entityType: 'settings',
        entityId: pharmacyId,
        after: {
          updatedFieldCount: Object.keys(settingsFields).length,
          ...(settingsFields.udhaarEnabled !== undefined
            ? { udhaarEnabled: settingsFields.udhaarEnabled }
            : {}),
          ...(settingsFields.enableBranches !== undefined
            ? { enableBranches: settingsFields.enableBranches }
            : {}),
        },
        createdAt: now,
      });

      await wb.commit();
      return { success: true };
    } catch (fallbackErr) {
      throw await mapFallbackWriteError(
        fallbackErr,
        'pharmacy settings',
        payload.pharmacyId,
        user.uid,
        user.email,
        false
      );
    }
  }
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
  try {
    return await callBackend<UpsertBranchPayload, { success: boolean; branchId: string }>(
      'upsertBranch',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Creating or editing branches requires the deployed Cloud Functions backend, which is not active on this Starter Tier environment.'
      );
    }
    throw err;
  }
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
  try {
    return await callBackend<typeof payload, any>('runBranchMigration', payload, { silent: true });
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Running branch data migration requires the deployed Cloud Functions backend, which is not active on this Starter Tier environment.'
      );
    }
    throw err;
  }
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
  try {
    return await callBackend<typeof payload, { success: boolean; entryId: string; newCreditBalancePaise: number }>(
      'adjustCustomerUdhaar',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Manual Udhaar ledger adjustments require the deployed Cloud Functions backend, which is not active on this Starter Tier environment. Record customer payments or credit returns instead.'
      );
    }
    throw err;
  }
}
