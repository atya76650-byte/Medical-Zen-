import { getCanonicalMembershipId } from './canonicalOwner.ts';

export type MembershipAuditStatus =
  | 'valid_owner'
  | 'revoke_legacy_staff'
  | 'duplicate_conflicting_owner'
  | 'unverified_or_missing_owner_email'
  | 'missing_owner_uid'
  | 'already_removed_or_inactive'
  | 'orphaned_membership';

export interface AuditPharmacyRecord {
  pharmacyId: string;
  name?: string;
  ownerUid?: string | null;
  ownerEmail?: string | null;
}

export interface AuditMembershipRecord {
  id: string;
  pharmacyId: string;
  uid: string;
  email?: string | null;
  role?: string | null;
  status?: string | null;
}

export interface AuditInvitationRecord {
  id: string;
  pharmacyId: string;
  email?: string | null;
  role?: string | null;
  status?: string | null;
}

export interface AuditUserRecord {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
}

export interface MembershipAuditFinding {
  membershipId: string;
  pharmacyId: string;
  uid: string;
  email: string | null;
  role: string | null;
  status: string | null;
  classification: MembershipAuditStatus;
  recommendedAction:
    | 'keep_owner'
    | 'revoke_to_removed'
    | 'manual_review_conflict'
    | 'manual_review_verification'
    | 'preserve_readonly_inactive';
  reason: string;
  proposedPatch?: {
    status: 'removed';
    revocationReason: 'legacy_staff_role_removed' | 'two_role_migration_non_owner';
    migratedFromRole: string | null;
  };
}

export interface InvitationAuditFinding {
  invitationId: string;
  pharmacyId: string;
  email: string | null;
  role: string | null;
  status: string | null;
  classification: 'legacy_invitation_preserved';
  recommendedAction: 'preserve_readonly_history';
}

export interface RoleMigrationAuditReport {
  generatedAtIso: string;
  totalPharmaciesScanned: number;
  totalMembershipsScanned: number;
  totalInvitationsScanned: number;
  counts: Record<MembershipAuditStatus, number> & {
    legacy_invitation_preserved: number;
  };
  manualReviewRequiredCount: number;
  membershipFindings: MembershipAuditFinding[];
  invitationFindings: InvitationAuditFinding[];
}

export function runTwoRoleMigrationAudit(params: {
  pharmacies: AuditPharmacyRecord[];
  memberships: AuditMembershipRecord[];
  invitations?: AuditInvitationRecord[];
  usersByUid?: Map<string, AuditUserRecord>;
  nowIso?: string;
}): RoleMigrationAuditReport {
  const { pharmacies, memberships, invitations = [], usersByUid = new Map(), nowIso = new Date().toISOString() } =
    params;

  const pharmacyById = new Map<string, AuditPharmacyRecord>();
  for (const ph of pharmacies) {
    if (ph && typeof ph.pharmacyId === 'string' && ph.pharmacyId.trim()) {
      pharmacyById.set(ph.pharmacyId.trim(), ph);
    }
  }

  // Sort deterministically so re-runs are 100% idempotent
  const sortedMemberships = [...memberships].sort((a, b) => a.id.localeCompare(b.id));
  const activeOwnersByPharmacy = new Map<string, AuditMembershipRecord[]>();
  for (const mem of sortedMemberships) {
    if (mem.status === 'active' && mem.role === 'owner') {
      const list = activeOwnersByPharmacy.get(mem.pharmacyId) || [];
      list.push(mem);
      activeOwnersByPharmacy.set(mem.pharmacyId, list);
    }
  }

  const counts: RoleMigrationAuditReport['counts'] = {
    valid_owner: 0,
    revoke_legacy_staff: 0,
    duplicate_conflicting_owner: 0,
    unverified_or_missing_owner_email: 0,
    missing_owner_uid: 0,
    already_removed_or_inactive: 0,
    orphaned_membership: 0,
    legacy_invitation_preserved: 0,
  };

  const membershipFindings: MembershipAuditFinding[] = [];

  for (const mem of sortedMemberships) {
    const email = typeof mem.email === 'string' ? mem.email.trim().toLowerCase() || null : null;
    const role = typeof mem.role === 'string' ? mem.role : null;
    const status = typeof mem.status === 'string' ? mem.status : null;
    const ph = pharmacyById.get(mem.pharmacyId);

    if (status !== 'active') {
      counts.already_removed_or_inactive += 1;
      membershipFindings.push({
        membershipId: mem.id,
        pharmacyId: mem.pharmacyId,
        uid: mem.uid,
        email,
        role,
        status,
        classification: 'already_removed_or_inactive',
        recommendedAction: 'preserve_readonly_inactive',
        reason: 'Membership is already inactive/removed; preserve as read-only audit history.',
      });
      continue;
    }

    if (!ph) {
      counts.orphaned_membership += 1;
      membershipFindings.push({
        membershipId: mem.id,
        pharmacyId: mem.pharmacyId,
        uid: mem.uid,
        email,
        role,
        status,
        classification: 'orphaned_membership',
        recommendedAction: 'manual_review_conflict',
        reason: 'Referenced pharmacy document does not exist.',
      });
      continue;
    }

    if (role !== 'owner') {
      // Never auto-promote legacy staff ('pharmacist' | 'cashier' | etc.) to owner
      counts.revoke_legacy_staff += 1;
      membershipFindings.push({
        membershipId: mem.id,
        pharmacyId: mem.pharmacyId,
        uid: mem.uid,
        email,
        role,
        status,
        classification: 'revoke_legacy_staff',
        recommendedAction: 'revoke_to_removed',
        reason: `Legacy non-owner role "${role || 'unknown'}" must be revoked under strict two-role policy (no silent auto-promotion).`,
        proposedPatch: {
          status: 'removed',
          revocationReason: 'legacy_staff_role_removed',
          migratedFromRole: role,
        },
      });
      continue;
    }

    const ownerUid = typeof ph.ownerUid === 'string' ? ph.ownerUid.trim() : '';
    const ownerEmail = typeof ph.ownerEmail === 'string' ? ph.ownerEmail.trim().toLowerCase() : '';

    if (!ownerUid) {
      counts.missing_owner_uid += 1;
      membershipFindings.push({
        membershipId: mem.id,
        pharmacyId: mem.pharmacyId,
        uid: mem.uid,
        email,
        role,
        status,
        classification: 'missing_owner_uid',
        recommendedAction: 'manual_review_conflict',
        reason: 'Pharmacy document is missing ownerUid and cannot be automatically bound without manual review.',
      });
      continue;
    }

    const activeOwners = activeOwnersByPharmacy.get(mem.pharmacyId) || [];
    const expectedCanonicalId = getCanonicalMembershipId(mem.pharmacyId, ownerUid);

    if (mem.uid !== ownerUid || activeOwners.length > 1 || mem.id !== expectedCanonicalId) {
      counts.duplicate_conflicting_owner += 1;
      membershipFindings.push({
        membershipId: mem.id,
        pharmacyId: mem.pharmacyId,
        uid: mem.uid,
        email,
        role,
        status,
        classification: 'duplicate_conflicting_owner',
        recommendedAction: 'manual_review_conflict',
        reason:
          mem.uid !== ownerUid
            ? `Active owner membership UID (${mem.uid}) conflicts with pharmacy.ownerUid (${ownerUid}).`
            : activeOwners.length > 1
              ? `Pharmacy has ${activeOwners.length} active owner memberships; single canonical owner required.`
              : `Membership document ID (${mem.id}) does not match canonical ID (${expectedCanonicalId}).`,
      });
      continue;
    }

    const userRec = usersByUid.get(mem.uid);
    const userEmail = typeof userRec?.email === 'string' ? userRec.email.trim().toLowerCase() : '';
    const emailUnverified = userRec ? userRec.emailVerified === false : false;
    const missingOwnerEmail = !ownerEmail || (!email && !userEmail);
    const emailMismatch =
      Boolean(ownerEmail) &&
      ((email !== null && email !== ownerEmail) || (userEmail !== '' && userEmail !== ownerEmail));

    if (emailUnverified || missingOwnerEmail || emailMismatch) {
      counts.unverified_or_missing_owner_email += 1;
      membershipFindings.push({
        membershipId: mem.id,
        pharmacyId: mem.pharmacyId,
        uid: mem.uid,
        email,
        role,
        status,
        classification: 'unverified_or_missing_owner_email',
        recommendedAction: 'manual_review_verification',
        reason: emailUnverified
          ? 'Owner Firebase account email is not verified.'
          : emailMismatch
            ? 'Membership/user email does not match pharmacy.ownerEmail.'
            : 'Pharmacy.ownerEmail or membership email is missing.',
      });
      continue;
    }

    counts.valid_owner += 1;
    membershipFindings.push({
      membershipId: mem.id,
      pharmacyId: mem.pharmacyId,
      uid: mem.uid,
      email,
      role,
      status,
      classification: 'valid_owner',
      recommendedAction: 'keep_owner',
      reason: 'Canonical verified Pharmacy Owner membership matches pharmacy.ownerUid and pharmacy.ownerEmail.',
    });
  }

  const sortedInvitations = [...invitations].sort((a, b) => a.id.localeCompare(b.id));
  const invitationFindings: InvitationAuditFinding[] = sortedInvitations.map((inv) => {
    counts.legacy_invitation_preserved += 1;
    return {
      invitationId: inv.id,
      pharmacyId: inv.pharmacyId,
      email: typeof inv.email === 'string' ? inv.email.trim().toLowerCase() || null : null,
      role: typeof inv.role === 'string' ? inv.role : null,
      status: typeof inv.status === 'string' ? inv.status : null,
      classification: 'legacy_invitation_preserved',
      recommendedAction: 'preserve_readonly_history',
    };
  });

  const manualReviewRequiredCount =
    counts.duplicate_conflicting_owner +
    counts.unverified_or_missing_owner_email +
    counts.missing_owner_uid +
    counts.orphaned_membership;

  return {
    generatedAtIso: nowIso,
    totalPharmaciesScanned: pharmacyById.size,
    totalMembershipsScanned: sortedMemberships.length,
    totalInvitationsScanned: sortedInvitations.length,
    counts,
    manualReviewRequiredCount,
    membershipFindings,
    invitationFindings,
  };
}
