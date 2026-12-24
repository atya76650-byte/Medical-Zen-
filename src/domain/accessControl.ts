import { BackendCallError } from './callableErrors.ts';
import {
  PLAN_CATALOG,
  checkBranchLimitForPlan,
  resolvePharmacyEntitlement,
  type PharmacyEntitlement,
  type SubscriptionCheckInput,
  type SubscriptionDenialCode,
} from './subscription.ts';

export type DiagnosticErrorCode =
  | 'AUTHENTICATION_REQUIRED'
  | 'EMAIL_NOT_VERIFIED'
  | 'SUPER_ADMIN_REQUIRED'
  | 'PHARMACY_NOT_FOUND'
  | 'PHARMACY_OWNERSHIP_NOT_FOUND'
  | 'PHARMACY_MEMBERSHIP_INACTIVE'
  | 'LEGACY_ROLE_DISABLED'
  | 'PHARMACY_OWNERSHIP_MISMATCH'
  | SubscriptionDenialCode
  | 'FEATURE_NOT_INCLUDED_IN_PLAN'
  | 'BRANCH_ACCESS_DENIED';

export type PharmacyOperationType =
  | 'read_dashboard'
  | 'read_billing'
  | 'read_settings'
  | 'read_sales_history'
  | 'read_udhaar_ledger'
  | 'read_inventory'
  | 'read_stock_adjustment_requests'
  | 'read_alerts'
  | 'read_reports'
  | 'read_audit_logs'
  | 'write_pos_sale'
  | 'write_purchase'
  | 'write_return'
  | 'inspect_return'
  | 'write_inventory'
  | 'request_stock_adjustment'
  | 'approve_stock_adjustment'
  | 'reject_stock_adjustment'
  | 'write_customer_payment'
  | 'write_customer_profile'
  | 'write_settings'
  | 'write_general_item'
  | 'write_expense'
  | 'create_branch'
  | 'stock_transfer';

const READ_ONLY_OPERATIONS: ReadonlySet<PharmacyOperationType> = new Set([
  'read_dashboard',
  'read_billing',
  'read_settings',
  'read_sales_history',
  'read_udhaar_ledger',
  'read_inventory',
  'read_stock_adjustment_requests',
  'read_alerts',
  'read_reports',
  'read_audit_logs',
]);

export interface AuthIdentityCandidate {
  uid?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
  isAnonymous?: boolean | null;
}

export interface IdentityVerificationResult {
  ok: boolean;
  uid: string | null;
  email: string | null;
  diagnosticCode: DiagnosticErrorCode | null;
  backendErrorCode: string | null;
  message: string | null;
}

export interface PlatformOwnerCandidateConfig {
  uid?: string | null;
  email?: string | null;
}

export interface PlatformOwnerResolutionResult {
  isSuperAdmin: boolean;
  role: 'SUPER_ADMIN' | null;
  uid: string | null;
  email: string | null;
  diagnosticCode: DiagnosticErrorCode | null;
  message: string | null;
}

export interface MembershipRecordCandidate {
  id?: string | null;
  pharmacyId?: string | null;
  uid?: string | null;
  email?: string | null;
  role?: string | null;
  status?: string | null;
  name?: string | null;
  allowedBranchIds?: unknown;
  defaultBranchId?: string | null;
}

export interface PharmacyOwnerCandidate extends SubscriptionCheckInput {
  pharmacyId?: string | null;
  ownerUid?: string | null;
  ownerEmail?: string | null;
}

export interface PharmacyOwnerResolutionResult {
  ok: boolean;
  role: 'PHARMACY_OWNER' | null;
  pharmacyId: string | null;
  memberName: string | null;
  defaultBranchId: string | null;
  diagnosticCode: DiagnosticErrorCode | null;
  backendErrorCode: string | null;
  message: string | null;
}

export interface BranchAccessResolutionResult {
  ok: boolean;
  resolvedBranchId: string | null;
  diagnosticCode: DiagnosticErrorCode | null;
  message: string | null;
}

export interface AuthorizePharmacyOperationInput {
  user: AuthIdentityCandidate | null | undefined;
  pharmacyId?: string | null;
  pharmacy: PharmacyOwnerCandidate | null | undefined;
  membership: MembershipRecordCandidate | null | undefined;
  operation: PharmacyOperationType;
  branchId?: string | null;
  settings?: {
    enableBranches?: boolean;
    defaultBranchId?: string | null;
  } | null;
  activeBranches?: Array<{
    branchId: string;
    pharmacyId?: string;
    status?: string;
  }>;
  nowMs?: number;
}

export interface PharmacyAuthorizationDecision {
  allowed: boolean;
  role: 'PHARMACY_OWNER' | null;
  uid: string | null;
  email: string | null;
  pharmacyId: string | null;
  resolvedBranchId: string | null;
  entitlement: PharmacyEntitlement;
  diagnosticCode: DiagnosticErrorCode | null;
  backendErrorCode: string | null;
  message: string | null;
  isReadOnlyAllowed: boolean;
}

/**
 * Stage 1: Verify Firebase Authentication Identity.
 */
export function verifyFirebaseIdentity(
  user: AuthIdentityCandidate | null | undefined
): IdentityVerificationResult {
  const uid = typeof user?.uid === 'string' ? user.uid.trim() : '';
  if (!uid || user?.isAnonymous === true) {
    return {
      ok: false,
      uid: null,
      email: null,
      diagnosticCode: 'AUTHENTICATION_REQUIRED',
      backendErrorCode: 'unauthenticated',
      message: 'Please sign in with a verified account to continue.',
    };
  }
  if (user?.emailVerified !== true) {
    return {
      ok: false,
      uid,
      email: typeof user?.email === 'string' ? user.email.trim().toLowerCase() : null,
      diagnosticCode: 'EMAIL_NOT_VERIFIED',
      backendErrorCode: 'unauthenticated',
      message: 'A verified email account is required to access Medical Zen.',
    };
  }
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : null;
  return {
    ok: true,
    uid,
    email,
    diagnosticCode: null,
    backendErrorCode: null,
    message: null,
  };
}

/**
 * Stage 2: Strict Super Admin Resolution (requires BOTH UID + verified email + optional admin doc).
 */
export function resolvePlatformOwner(
  user: AuthIdentityCandidate | null | undefined,
  config: PlatformOwnerCandidateConfig | null | undefined,
  adminDoc?: { uid?: string | null; email?: string | null; role?: string | null } | null
): PlatformOwnerResolutionResult {
  const identity = verifyFirebaseIdentity(user);
  if (!identity.ok || !identity.uid || !identity.email) {
    return {
      isSuperAdmin: false,
      role: null,
      uid: identity.uid,
      email: identity.email,
      diagnosticCode: identity.diagnosticCode || 'AUTHENTICATION_REQUIRED',
      message: identity.message || 'Verified authentication is required.',
    };
  }

  const email = identity.email.trim().toLowerCase();
  if (!config?.uid || config.uid !== identity.uid || !config.email || email !== config.email.trim().toLowerCase()) {
    return {
      isSuperAdmin: false,
      role: null,
      uid: identity.uid,
      email: identity.email,
      diagnosticCode: 'SUPER_ADMIN_REQUIRED',
      message: 'Platform Super Admin authorization requires the configured UID and verified email.',
    };
  }

  if (adminDoc) {
    const docUid = typeof adminDoc.uid === 'string' ? adminDoc.uid.trim() : '';
    const docEmail = typeof adminDoc.email === 'string' ? adminDoc.email.trim().toLowerCase() : '';
    const docRole = typeof adminDoc.role === 'string' ? adminDoc.role.trim() : '';
    if (
      (docUid && docUid !== identity.uid) ||
      (docEmail && docEmail !== identity.email) ||
      (docRole && docRole !== 'SUPER_ADMIN' && docRole !== 'super_admin')
    ) {
      return {
        isSuperAdmin: false,
        role: null,
        uid: identity.uid,
        email: identity.email,
        diagnosticCode: 'SUPER_ADMIN_REQUIRED',
        message: 'Admin directory record does not match the authenticated Super Admin.',
      };
    }
  }

  return {
    isSuperAdmin: true,
    role: 'SUPER_ADMIN',
    uid: identity.uid,
    email: identity.email,
    diagnosticCode: null,
    message: null,
  };
}

/**
 * Stage 3: Pharmacy Owner Resolution (STRICTLY independent of subscription state).
 * Only verified Pharmacy Owners ('owner' + 'active') pass. Legacy staff roles are always rejected.
 */
export function resolvePharmacyOwner(params: {
  identity: IdentityVerificationResult;
  pharmacyId?: string | null;
  pharmacy: PharmacyOwnerCandidate | null | undefined;
  membership: MembershipRecordCandidate | null | undefined;
}): PharmacyOwnerResolutionResult {
  const { identity, pharmacy, membership } = params;
  if (!identity.ok || !identity.uid) {
    return {
      ok: false,
      role: null,
      pharmacyId: null,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: identity.diagnosticCode || 'AUTHENTICATION_REQUIRED',
      backendErrorCode: identity.backendErrorCode || 'unauthenticated',
      message: identity.message || 'Please sign in with a verified email.',
    };
  }

  if (!pharmacy) {
    return {
      ok: false,
      role: null,
      pharmacyId: params.pharmacyId ?? null,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_NOT_FOUND',
      backendErrorCode: 'not-found',
      message: 'Pharmacy record not found.',
    };
  }

  const resolvedPharmacyId =
    (typeof pharmacy.pharmacyId === 'string' && pharmacy.pharmacyId.trim()) ||
    params.pharmacyId ||
    null;

  if (!membership) {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_OWNERSHIP_NOT_FOUND',
      backendErrorCode: 'permission-denied',
      message: 'No pharmacy owner membership record found for this account.',
    };
  }

  if (
    resolvedPharmacyId &&
    typeof membership.pharmacyId === 'string' &&
    membership.pharmacyId &&
    membership.pharmacyId !== resolvedPharmacyId
  ) {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_OWNERSHIP_MISMATCH',
      backendErrorCode: 'permission-denied',
      message: 'Membership record belongs to a different pharmacy tenant.',
    };
  }

  if (membership.uid && membership.uid !== identity.uid) {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_OWNERSHIP_MISMATCH',
      backendErrorCode: 'permission-denied',
      message: 'Membership UID does not match the signed-in user.',
    };
  }

  if (membership.role !== 'owner') {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'LEGACY_ROLE_DISABLED',
      backendErrorCode: 'permission-denied',
      message:
        'Access revoked: staff and legacy non-owner roles are disabled. Only the Pharmacy Owner may operate Medical Zen.',
    };
  }

  if (membership.status !== 'active') {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_MEMBERSHIP_INACTIVE',
      backendErrorCode: 'permission-denied',
      message: `Pharmacy owner membership status is "${String(membership.status || 'inactive')}".`,
    };
  }

  const pharmacyOwnerUid =
    typeof pharmacy.ownerUid === 'string' ? pharmacy.ownerUid.trim() : '';
  if (pharmacyOwnerUid && pharmacyOwnerUid !== identity.uid) {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_OWNERSHIP_MISMATCH',
      backendErrorCode: 'permission-denied',
      message: 'Authenticated user is not the registered owner of this pharmacy.',
    };
  }

  const pharmacyOwnerEmail =
    typeof pharmacy.ownerEmail === 'string' ? pharmacy.ownerEmail.trim().toLowerCase() : '';
  if (identity.email && pharmacyOwnerEmail && identity.email !== pharmacyOwnerEmail) {
    return {
      ok: false,
      role: null,
      pharmacyId: resolvedPharmacyId,
      memberName: null,
      defaultBranchId: null,
      diagnosticCode: 'PHARMACY_OWNERSHIP_MISMATCH',
      backendErrorCode: 'permission-denied',
      message: 'Verified email does not match the registered pharmacy owner email.',
    };
  }

  return {
    ok: true,
    role: 'PHARMACY_OWNER',
    pharmacyId: resolvedPharmacyId,
    memberName: typeof membership.name === 'string' ? membership.name : null,
    defaultBranchId:
      typeof membership.defaultBranchId === 'string' ? membership.defaultBranchId : null,
    diagnosticCode: null,
    backendErrorCode: null,
    message: null,
  };
}

/**
 * Stage 4: Resolve Subscription Entitlement.
 */
export function resolveSubscriptionEntitlement(
  pharmacy: SubscriptionCheckInput | null | undefined,
  nowMs: number = Date.now()
): PharmacyEntitlement {
  return resolvePharmacyEntitlement(pharmacy, nowMs);
}

/**
 * Stage 5: Resolve Feature & Plan Entitlement.
 */
export function resolveFeatureEntitlement(
  entitlement: PharmacyEntitlement,
  operation: PharmacyOperationType,
  context?: { activeBranchCount?: number }
): {
  allowed: boolean;
  diagnosticCode: DiagnosticErrorCode | null;
  backendErrorCode: string | null;
  message: string | null;
} {
  if (READ_ONLY_OPERATIONS.has(operation)) {
    return { allowed: true, diagnosticCode: null, backendErrorCode: null, message: null };
  }

  if (!entitlement.isOperational) {
    const backendErrorCode =
      entitlement.blockReason === 'subscription_pending_approval' ||
      entitlement.blockReason === 'subscription_suspended'
        ? entitlement.blockReason
        : 'subscription_inactive';
    return {
      allowed: false,
      diagnosticCode: entitlement.denialCode || 'SUBSCRIPTION_INACTIVE',
      backendErrorCode,
      message:
        entitlement.reasonForDenial ||
        'An active subscription is required to perform this operation.',
    };
  }

  if (operation === 'create_branch') {
    const branchCheck = checkBranchLimitForPlan(
      entitlement.planId,
      context?.activeBranchCount ?? 0
    );
    if (!branchCheck.allowed) {
      return {
        allowed: false,
        diagnosticCode: 'FEATURE_NOT_INCLUDED_IN_PLAN',
        backendErrorCode: 'failed-precondition',
        message:
          branchCheck.message ||
          `${PLAN_CATALOG[entitlement.planId].name} plan does not include additional branches.`,
      };
    }
  }

  if (
    operation === 'stock_transfer' &&
    !entitlement.allowedFeatures.includes('stock_transfers')
  ) {
    return {
      allowed: false,
      diagnosticCode: 'FEATURE_NOT_INCLUDED_IN_PLAN',
      backendErrorCode: 'failed-precondition',
      message: 'Stock transfers require an Enterprise Multi-Branch plan.',
    };
  }

  return { allowed: true, diagnosticCode: null, backendErrorCode: null, message: null };
}

/**
 * Stage 6: Branch Access Check.
 */
export function resolveBranchAccess(params: {
  pharmacyId: string | null;
  branchId?: string | null;
  settings?: { enableBranches?: boolean; defaultBranchId?: string | null } | null;
  activeBranches?: Array<{ branchId: string; pharmacyId?: string; status?: string }>;
}): BranchAccessResolutionResult {
  const requested =
    typeof params.branchId === 'string' && params.branchId.trim()
      ? params.branchId.trim()
      : null;

  if (!params.settings?.enableBranches) {
    if (!requested) {
      return {
        ok: true,
        resolvedBranchId: null,
        diagnosticCode: null,
        message: null,
      };
    }
    // If branchId is explicitly supplied when branches exist, confirm it belongs to this pharmacy
    if (params.activeBranches && params.activeBranches.length > 0) {
      const hit = params.activeBranches.find(
        (b) =>
          b.branchId === requested &&
          (!params.pharmacyId || !b.pharmacyId || b.pharmacyId === params.pharmacyId) &&
          (!b.status || b.status === 'active')
      );
      if (!hit) {
        return {
          ok: false,
          resolvedBranchId: null,
          diagnosticCode: 'BRANCH_ACCESS_DENIED',
          message: `Branch "${requested}" is inactive or does not belong to this pharmacy.`,
        };
      }
    }
    return {
      ok: true,
      resolvedBranchId: requested,
      diagnosticCode: null,
      message: null,
    };
  }

  const branchToCheck = requested || params.settings.defaultBranchId || null;
  if (!branchToCheck) {
    return {
      ok: false,
      resolvedBranchId: null,
      diagnosticCode: 'BRANCH_ACCESS_DENIED',
      message: 'Select an active branch before continuing.',
    };
  }

  if (params.activeBranches) {
    const match = params.activeBranches.find(
      (b) =>
        b.branchId === branchToCheck &&
        (!params.pharmacyId || !b.pharmacyId || b.pharmacyId === params.pharmacyId) &&
        (!b.status || b.status === 'active')
    );
    if (!match) {
      return {
        ok: false,
        resolvedBranchId: null,
        diagnosticCode: 'BRANCH_ACCESS_DENIED',
        message: `Branch "${branchToCheck}" is not an active branch of this pharmacy.`,
      };
    }
  }

  return {
    ok: true,
    resolvedBranchId: branchToCheck,
    diagnosticCode: null,
    message: null,
  };
}

/**
 * Single Central Authorization Gate for Pharmacy Owner Operations.
 * Separates identity -> ownership -> subscription entitlement -> plan features -> branch access.
 */
export function authorizePharmacyOperation(
  input: AuthorizePharmacyOperationInput
): PharmacyAuthorizationDecision {
  const nowMs = input.nowMs ?? Date.now();
  const identity = verifyFirebaseIdentity(input.user);
  const entitlement = resolveSubscriptionEntitlement(input.pharmacy, nowMs);

  const buildDeny = (params: {
    role?: 'PHARMACY_OWNER' | null;
    pharmacyId?: string | null;
    diagnosticCode: DiagnosticErrorCode;
    backendErrorCode: string;
    message: string;
  }): PharmacyAuthorizationDecision => ({
    allowed: false,
    role: params.role ?? null,
    uid: identity.uid,
    email: identity.email,
    pharmacyId: params.pharmacyId ?? input.pharmacyId ?? entitlement.pharmacyId,
    resolvedBranchId: null,
    entitlement,
    diagnosticCode: params.diagnosticCode,
    backendErrorCode: params.backendErrorCode,
    message: params.message,
    isReadOnlyAllowed: params.role === 'PHARMACY_OWNER',
  });

  if (!identity.ok) {
    return buildDeny({
      diagnosticCode: identity.diagnosticCode || 'AUTHENTICATION_REQUIRED',
      backendErrorCode: identity.backendErrorCode || 'unauthenticated',
      message: identity.message || 'Authentication required.',
    });
  }

  const owner = resolvePharmacyOwner({
    identity,
    pharmacyId: input.pharmacyId ?? input.pharmacy?.pharmacyId ?? null,
    pharmacy: input.pharmacy,
    membership: input.membership,
  });

  if (!owner.ok) {
    return buildDeny({
      pharmacyId: owner.pharmacyId,
      diagnosticCode: owner.diagnosticCode || 'PHARMACY_OWNERSHIP_MISMATCH',
      backendErrorCode: owner.backendErrorCode || 'permission-denied',
      message: owner.message || 'Pharmacy Owner authorization failed.',
    });
  }

  const feature = resolveFeatureEntitlement(entitlement, input.operation, {
    activeBranchCount: input.activeBranches?.length ?? 0,
  });

  if (!feature.allowed) {
    return buildDeny({
      role: 'PHARMACY_OWNER',
      pharmacyId: owner.pharmacyId,
      diagnosticCode: feature.diagnosticCode || 'SUBSCRIPTION_INACTIVE',
      backendErrorCode: feature.backendErrorCode || 'subscription_inactive',
      message: feature.message || 'Subscription entitlement required.',
    });
  }

  if (!READ_ONLY_OPERATIONS.has(input.operation) && (input.branchId || input.settings?.enableBranches)) {
    const branchRes = resolveBranchAccess({
      pharmacyId: owner.pharmacyId,
      branchId: input.branchId,
      settings: input.settings,
      activeBranches: input.activeBranches,
    });
    if (!branchRes.ok) {
      return buildDeny({
        role: 'PHARMACY_OWNER',
        pharmacyId: owner.pharmacyId,
        diagnosticCode: branchRes.diagnosticCode || 'BRANCH_ACCESS_DENIED',
        backendErrorCode: 'permission-denied',
        message: branchRes.message || 'Branch access denied.',
      });
    }
    return {
      allowed: true,
      role: 'PHARMACY_OWNER',
      uid: identity.uid,
      email: identity.email,
      pharmacyId: owner.pharmacyId,
      resolvedBranchId: branchRes.resolvedBranchId,
      entitlement,
      diagnosticCode: null,
      backendErrorCode: null,
      message: null,
      isReadOnlyAllowed: true,
    };
  }

  return {
    allowed: true,
    role: 'PHARMACY_OWNER',
    uid: identity.uid,
    email: identity.email,
    pharmacyId: owner.pharmacyId,
    resolvedBranchId: input.branchId ?? null,
    entitlement,
    diagnosticCode: null,
    backendErrorCode: null,
    message: null,
    isReadOnlyAllowed: true,
  };
}

export function assertAuthorizedPharmacyOperation(
  input: AuthorizePharmacyOperationInput
): PharmacyAuthorizationDecision {
  const decision = authorizePharmacyOperation(input);
  if (!decision.allowed) {
    throw new BackendCallError(
      decision.backendErrorCode || 'permission-denied',
      decision.message || 'Operation not authorized.',
      { diagnosticCode: decision.diagnosticCode }
    );
  }
  return decision;
}

/**
 * Unified membership + operational subscription assertion for transaction plan builders
 * and Firestore fallback handlers.
 */
export function assertOperationalMembershipAndSubscription(params: {
  member: MembershipRecordCandidate | null | undefined;
  pharmacy: PharmacyOwnerCandidate | null | undefined;
  actorUid?: string | null;
  actorEmail?: string | null;
  nowMs?: number;
  ownerRequiredMessage?: string;
  actionLabel?: string;
}): {
  entitlement: PharmacyEntitlement;
  allowedBranchIds: null;
  defaultBranchId: string | null;
  memberName: string | null;
} {
  const {
    member,
    pharmacy,
    actorUid,
    actorEmail,
    nowMs = Date.now(),
    ownerRequiredMessage,
    actionLabel,
  } = params;

  if (!member || member.status !== 'active' || member.role !== 'owner') {
    throw new BackendCallError(
      'permission-denied',
      ownerRequiredMessage ||
        'Access revoked: an active Pharmacy Owner membership is required.',
      { diagnosticCode: member && member.role !== 'owner' ? 'LEGACY_ROLE_DISABLED' : 'PHARMACY_MEMBERSHIP_INACTIVE' }
    );
  }

  if (!pharmacy) {
    throw new BackendCallError('not-found', 'Pharmacy record not found.', {
      diagnosticCode: 'PHARMACY_NOT_FOUND',
    });
  }

  if (actorUid) {
    const ownerUid = typeof pharmacy.ownerUid === 'string' ? pharmacy.ownerUid.trim() : '';
    if (ownerUid && ownerUid !== actorUid.trim()) {
      throw new BackendCallError(
        'permission-denied',
        'Access denied: authenticated user is not the registered owner of this pharmacy.',
        { diagnosticCode: 'PHARMACY_OWNERSHIP_MISMATCH' }
      );
    }
  }

  if (actorEmail) {
    const normalizedActorEmail = actorEmail.trim().toLowerCase();
    const ownerEmail =
      typeof pharmacy.ownerEmail === 'string' ? pharmacy.ownerEmail.trim().toLowerCase() : '';
    if (normalizedActorEmail && ownerEmail && ownerEmail !== normalizedActorEmail) {
      throw new BackendCallError(
        'permission-denied',
        'Access denied: verified email does not match the registered pharmacy owner email.',
        { diagnosticCode: 'PHARMACY_OWNERSHIP_MISMATCH' }
      );
    }
  }

  const entitlement = resolveSubscriptionEntitlement(pharmacy, nowMs);
  if (!entitlement.isOperational) {
    const label = actionLabel ? ` to ${actionLabel}` : ' to modify records';
    if (entitlement.blockReason === 'subscription_pending_approval') {
      throw new BackendCallError(
        'subscription_pending_approval',
        'Your pharmacy membership is pending administrator approval. View Billing & Plan for status.',
        { diagnosticCode: entitlement.denialCode }
      );
    }
    if (entitlement.blockReason === 'subscription_suspended') {
      throw new BackendCallError(
        'subscription_suspended',
        'Your pharmacy subscription is currently suspended. Contact platform support or review Billing & Plan.',
        { diagnosticCode: entitlement.denialCode }
      );
    }
    if (entitlement.blockReason === 'subscription_record_invalid') {
      throw new BackendCallError(
        'subscription_inactive',
        `Pharmacy subscription record is invalid or missing an expiration date (${entitlement.reasonForDenial || 'check Billing & Plan'}).`,
        { diagnosticCode: entitlement.denialCode }
      );
    }
    throw new BackendCallError(
      'subscription_inactive',
      `Pharmacy subscription is inactive or expired. Renew your plan${label}.`,
      { diagnosticCode: entitlement.denialCode }
    );
  }

  return {
    entitlement,
    allowedBranchIds: null,
    defaultBranchId: typeof member.defaultBranchId === 'string' ? member.defaultBranchId : null,
    memberName: typeof member.name === 'string' ? member.name : null,
  };
}

