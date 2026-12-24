import type { Membership, Pharmacy } from '../types/pharmacy';

export interface VerifiedOwnerActor {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export function getCanonicalMembershipId(pharmacyId: string, uid: string): string {
  return `${pharmacyId}_${uid}`;
}

export function selectActiveMembership(
  memberships: Membership[],
  activePharmacyId: string | null,
  uid: string | null | undefined
): Membership | null {
  if (!activePharmacyId || !uid) return null;
  const canonicalId = getCanonicalMembershipId(activePharmacyId, uid);
  const matches = memberships.filter(
    (m) => m.pharmacyId === activePharmacyId && m.uid === uid && m.status === 'active'
  );
  if (matches.length === 0) return null;
  return matches.find((m) => m.id === canonicalId) || matches[0];
}

export function hasCanonicalActiveMembership(
  memberships: Membership[],
  activePharmacyId: string | null,
  uid: string | null | undefined
): boolean {
  if (!activePharmacyId || !uid) return false;
  const canonicalId = getCanonicalMembershipId(activePharmacyId, uid);
  return memberships.some(
    (m) =>
      m.id === canonicalId &&
      m.pharmacyId === activePharmacyId &&
      m.uid === uid &&
      m.status === 'active'
  );
}

export function canSelfHealOwnerMembership(
  pharmacy: Pick<Pharmacy, 'pharmacyId' | 'ownerUid' | 'ownerEmail'> | null | undefined,
  actor: VerifiedOwnerActor | null | undefined
): boolean {
  if (!pharmacy || !pharmacy.pharmacyId || !actor || !actor.uid || !actor.emailVerified) {
    return false;
  }
  const cleanOwnerUid = typeof pharmacy.ownerUid === 'string' ? pharmacy.ownerUid.trim() : '';
  if (!cleanOwnerUid || cleanOwnerUid !== actor.uid) {
    return false;
  }
  const cleanOwnerEmail =
    typeof pharmacy.ownerEmail === 'string' ? pharmacy.ownerEmail.trim().toLowerCase() : '';
  const actorEmail = actor.email.trim().toLowerCase();
  if (cleanOwnerEmail && cleanOwnerEmail !== actorEmail) {
    return false;
  }
  return true;
}

export function normalizeInvoicePrefix(rawPrefix: string | null | undefined): string {
  const cleaned = typeof rawPrefix === 'string' ? rawPrefix.trim().toUpperCase() : '';
  return /^[A-Z]{2,6}$/.test(cleaned) ? cleaned : 'MZ';
}

export function buildCanonicalOwnerMembershipDoc<TTime>(
  pharmacyId: string,
  uid: string,
  email: string,
  timestamp: TTime
) {
  return {
    id: getCanonicalMembershipId(pharmacyId, uid),
    pharmacyId,
    uid,
    email: email.trim().toLowerCase(),
    role: 'owner' as const,
    status: 'active' as const,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function shouldWaitForPharmacyDoc(params: {
  membershipsLoading: boolean;
  activePharmacyId: string | null;
  hasActivePharmacyDoc: boolean;
  activePharmacyDocResolved: boolean;
  hasSyncError: boolean;
}): boolean {
  if (params.membershipsLoading) return true;
  if (
    params.activePharmacyId &&
    !params.hasActivePharmacyDoc &&
    !params.activePharmacyDocResolved &&
    !params.hasSyncError
  ) {
    return true;
  }
  return false;
}

export function buildInitialSettingsDoc<TTime>(
  pharmacyId: string,
  rawInvoicePrefix: string | null | undefined,
  uid: string,
  timestamp: TTime
) {
  return {
    pharmacyId,
    invoicePrefix: normalizeInvoicePrefix(rawInvoicePrefix),
    roundOffBill: false,
    requireScheduleHDetails: true,
    lowStockDefaultThreshold: 10,
    expiryAlertDays: 90,
    enableBranches: false,
    defaultBranchId: null,
    retentionNote: '',
    invoiceBranding: {},
    updatedAt: timestamp,
    updatedByUid: uid,
  };
}
