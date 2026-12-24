export type SubscriptionStatus =
  | 'pending_approval'
  | 'trial'
  | 'active'
  | 'suspended'
  | 'inactive'
  | 'expired';

export type EffectiveSubscriptionStatus = SubscriptionStatus | 'invalid';

export type SubscriptionPlanId = 'trial' | 'starter' | 'professional' | 'enterprise';

export type SubscriptionPaymentStatus =
  | 'trial'
  | 'pending'
  | 'paid'
  | 'complimentary'
  | 'overdue'
  | 'refunded';

export type SubscriptionAdminAction =
  | 'activate'
  | 'suspend'
  | 'reactivate'
  | 'deactivate'
  | 'renew'
  | 'assign_plan'
  | 'update_notes';

export type EntitlementState =
  | 'operational'
  | 'read_only_lapsed'
  | 'pending_approval'
  | 'suspended'
  | 'inactive'
  | 'invalid';

export type SubscriptionDenialCode =
  | 'SUBSCRIPTION_EXPIRED'
  | 'TRIAL_EXPIRED'
  | 'SUBSCRIPTION_PENDING_APPROVAL'
  | 'SUBSCRIPTION_SUSPENDED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'SUBSCRIPTION_RECORD_INVALID';

export type SubscriptionBlockReason =
  | 'subscription_pending_approval'
  | 'subscription_suspended'
  | 'subscription_inactive'
  | 'subscription_expired'
  | 'trial_expired'
  | 'subscription_record_invalid';

export interface PlanDefinition {
  id: SubscriptionPlanId;
  name: string;
  priceMonthlyInr: number | null; // null = custom pricing
  maxStaff: number | null; // null = unlimited (staff invites disabled -> owner-only = 1)
  maxBranches: number | null; // null = unlimited
  tagline: string;
  features: string[];
  allowedFeatures: string[];
}

export const PLAN_CATALOG: Record<SubscriptionPlanId, PlanDefinition> = {
  trial: {
    id: 'trial',
    name: 'Free Trial',
    priceMonthlyInr: 0,
    maxStaff: 1,
    maxBranches: 1,
    tagline: '30-day evaluation access for new pharmacies.',
    features: [
      '1 Pharmacy Store',
      'Pharmacy Owner Account',
      'POS Billing & Inventory',
      'Medicine Catalogue Search',
      'Batch & Expiry Alerts',
    ],
    allowedFeatures: [
      'pos_billing',
      'inventory_management',
      'catalogue_search',
      'expiry_alerts',
      'udhaar_ledger',
      'basic_reports',
    ],
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    priceMonthlyInr: 399,
    maxStaff: 1,
    maxBranches: 1,
    tagline: 'Ideal for single independent retail medical stores.',
    features: [
      '1 Pharmacy Store',
      'Full Owner Counter & Stock Control',
      'Unlimited POS Billing & Udhaar',
      'Medicine Catalogue Search',
      'Batch & Expiry Alerts',
      'Email Support',
    ],
    allowedFeatures: [
      'pos_billing',
      'inventory_management',
      'catalogue_search',
      'expiry_alerts',
      'udhaar_ledger',
      'basic_reports',
    ],
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    priceMonthlyInr: 999,
    maxStaff: 1,
    maxBranches: 1,
    tagline: 'For busy pharmacies needing GST reports and compliance registers.',
    features: [
      '1 Pharmacy Store',
      'Owner-Only Role & Audit Protection',
      'Advanced GST Reports & B2B/B2C Summaries',
      'Schedule H Compliance Registers',
      'Customer Udhaar & Receivables Tracking',
      'Priority Support',
    ],
    allowedFeatures: [
      'pos_billing',
      'inventory_management',
      'catalogue_search',
      'expiry_alerts',
      'udhaar_ledger',
      'basic_reports',
      'gst_reports',
      'schedule_h_register',
    ],
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise / Multi-Branch',
    priceMonthlyInr: null,
    maxStaff: 1,
    maxBranches: null,
    tagline: 'Designed for multi-branch pharmacy owners and chains.',
    features: [
      'Unlimited Pharmacy Branches',
      'Owner-Level Multi-Branch Control',
      'Centralized Inventory & Stock Transfers',
      'Dedicated Account Manager',
      'Custom ERP Integrations',
      '24/7 Phone & WhatsApp Support',
    ],
    allowedFeatures: [
      'pos_billing',
      'inventory_management',
      'catalogue_search',
      'expiry_alerts',
      'udhaar_ledger',
      'basic_reports',
      'gst_reports',
      'schedule_h_register',
      'multi_branch',
      'stock_transfers',
    ],
  },
};

export interface TimestampInspectionResult {
  ms: number | null;
  iso: string | null;
  isMalformed: boolean;
  wasPresent: boolean;
}

const NUMERIC_STRING_RE = /^\d{9,16}$/;
const STRICT_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const UNIX_SECONDS_CUTOFF = 100_000_000_000; // < 1e11 => Unix epoch seconds

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Normalizes any timestamp representation safely:
 * - Firestore Timestamp (.toMillis() / .toDate())
 * - Serialized Timestamp objects ({ seconds, nanoseconds } / { _seconds, _nanoseconds })
 * - Firestore REST wire values ({ timestampValue })
 * - JavaScript Date objects
 * - ISO 8601 strings and strict YYYY-MM-DD strings
 * - Epoch milliseconds or Unix seconds (auto-scaled when < 1e11)
 */
export function inspectTimestamp(value: unknown): TimestampInspectionResult {
  if (value === null || value === undefined || value === '') {
    return { ms: null, iso: null, isMalformed: false, wasPresent: false };
  }

  if (typeof value === 'boolean' || Array.isArray(value)) {
    return { ms: null, iso: null, isMalformed: true, wasPresent: true };
  }

  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms) || ms <= 0) {
      return { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    return { ms, iso: new Date(ms).toISOString(), isMalformed: false, wasPresent: true };
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    const ms = value < UNIX_SECONDS_CUTOFF ? Math.round(value * 1000) : Math.round(value);
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) {
      return { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    return { ms, iso: d.toISOString(), isMalformed: false, wasPresent: true };
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return { ms: null, iso: null, isMalformed: false, wasPresent: false };
    }
    if (NUMERIC_STRING_RE.test(trimmed)) {
      const num = Number(trimmed);
      return inspectTimestamp(num);
    }
    const dateOnlyMatch = STRICT_DATE_ONLY_RE.exec(trimmed);
    if (dateOnlyMatch) {
      const y = Number(dateOnlyMatch[1]);
      const m = Number(dateOnlyMatch[2]);
      const d = Number(dateOnlyMatch[3]);
      if (!isValidCalendarDate(y, m, d)) {
        return { ms: null, iso: null, isMalformed: true, wasPresent: true };
      }
      const ms = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
      return { ms, iso: new Date(ms).toISOString(), isMalformed: false, wasPresent: true };
    }
    // Check ISO prefix calendar validity when YYYY-MM-DD appears before 'T'
    const isoPrefix = /^(\d{4})-(\d{2})-(\d{2})T/.exec(trimmed);
    if (isoPrefix) {
      const y = Number(isoPrefix[1]);
      const m = Number(isoPrefix[2]);
      const d = Number(isoPrefix[3]);
      if (!isValidCalendarDate(y, m, d)) {
        return { ms: null, iso: null, isMalformed: true, wasPresent: true };
      }
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    return {
      ms: parsed,
      iso: new Date(parsed).toISOString(),
      isMalformed: false,
      wasPresent: true,
    };
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      const ms = (obj as { toMillis: () => unknown }).toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
        return { ms, iso: new Date(ms).toISOString(), isMalformed: false, wasPresent: true };
      }
      return { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    if (typeof obj.toDate === 'function') {
      const d = (obj as { toDate: () => unknown }).toDate();
      return inspectTimestamp(d);
    }
    if (typeof obj.seconds === 'number') {
      if (!Number.isFinite(obj.seconds) || obj.seconds <= 0) {
        return { ms: null, iso: null, isMalformed: true, wasPresent: true };
      }
      const ns =
        typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds)
          ? obj.nanoseconds
          : 0;
      const ms = obj.seconds * 1000 + Math.floor(ns / 1_000_000);
      return Number.isFinite(ms) && ms > 0
        ? { ms, iso: new Date(ms).toISOString(), isMalformed: false, wasPresent: true }
        : { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    if (typeof obj._seconds === 'number') {
      if (!Number.isFinite(obj._seconds) || obj._seconds <= 0) {
        return { ms: null, iso: null, isMalformed: true, wasPresent: true };
      }
      const ns =
        typeof obj._nanoseconds === 'number' && Number.isFinite(obj._nanoseconds)
          ? obj._nanoseconds
          : 0;
      const ms = obj._seconds * 1000 + Math.floor(ns / 1_000_000);
      return Number.isFinite(ms) && ms > 0
        ? { ms, iso: new Date(ms).toISOString(), isMalformed: false, wasPresent: true }
        : { ms: null, iso: null, isMalformed: true, wasPresent: true };
    }
    if (typeof obj.timestampValue === 'string') {
      return inspectTimestamp(obj.timestampValue);
    }
  }

  return { ms: null, iso: null, isMalformed: true, wasPresent: true };
}

export function normalizeTimestampToMs(value: unknown): number | null {
  return inspectTimestamp(value).ms;
}

export function normalizeTimestampToIso(value: unknown): string | null {
  return inspectTimestamp(value).iso;
}

export interface SubscriptionCheckInput {
  pharmacyId?: string | null;
  subscriptionId?: string | null;
  subscriptionStatus?: SubscriptionStatus | string | null;
  planId?: SubscriptionPlanId | string | null;
  trialEndsAt?: unknown;
  membershipStartAt?: unknown;
  membershipExpiresAt?: unknown;
  gracePeriodEndsAt?: unknown;
  paymentStatus?: SubscriptionPaymentStatus | string | null;
  suspendedReason?: string | null;
}

export interface SubscriptionAccessEvaluation {
  rawStatus: EffectiveSubscriptionStatus;
  effectiveStatus: EffectiveSubscriptionStatus;
  planId: SubscriptionPlanId;
  isOperational: boolean;
  isExpiredByDate: boolean;
  isInGracePeriod: boolean;
  isRecordInvalid: boolean;
  blockReason: SubscriptionBlockReason | null;
  denialCode: SubscriptionDenialCode | null;
  reasonForDenial: string | null;
  expiresAtIso: string | null;
  trialEndsAtIso: string | null;
  gracePeriodEndsAtIso: string | null;
  daysRemaining: number | null;
}

export interface PharmacyEntitlement extends SubscriptionAccessEvaluation {
  pharmacyId: string | null;
  subscriptionId: string | null;
  plan: SubscriptionPlanId;
  normalizedStatus: EffectiveSubscriptionStatus;
  entitlementState: EntitlementState;
  allowedFeatures: string[];
  readOnlyCapabilities: string[];
  blockedCapabilities: string[];
  denialReason: string | null;
}

const VALID_STATUSES: ReadonlySet<SubscriptionStatus> = new Set([
  'pending_approval',
  'trial',
  'active',
  'suspended',
  'inactive',
  'expired',
]);

const LEGACY_STATUS_ALIASES: Record<string, SubscriptionStatus> = {
  trial: 'trial',
  trialing: 'trial',
  free_trial: 'trial',
  active: 'active',
  active_paid: 'active',
  paid: 'active',
  pending_approval: 'pending_approval',
  pending: 'pending_approval',
  awaiting_approval: 'pending_approval',
  suspended: 'suspended',
  on_hold: 'suspended',
  inactive: 'inactive',
  cancelled: 'inactive',
  canceled: 'inactive',
  disabled: 'inactive',
  revoked: 'inactive',
  terminated: 'inactive',
  expired: 'expired',
  past_due: 'expired',
  lapsed: 'expired',
};

const VALID_PLANS: ReadonlySet<SubscriptionPlanId> = new Set([
  'trial',
  'starter',
  'professional',
  'enterprise',
]);

const READ_ONLY_CAPABILITIES = [
  'view_account',
  'view_billing',
  'view_dashboard',
  'view_sales_history',
  'view_udhaar_ledger',
  'view_inventory',
  'view_stock_adjustment_requests',
  'view_alerts',
  'view_reports',
  'view_audit_logs',
  'view_settings',
];

const OPERATIONAL_CAPABILITIES = [
  'create_pos_sale',
  'create_purchase',
  'create_return',
  'inspect_return',
  'create_inventory',
  'request_stock_adjustment',
  'approve_stock_adjustment',
  'reject_stock_adjustment',
  'record_customer_payment',
  'modify_settings',
  'manage_general_items',
  'record_expense',
];

/**
 * Strictly normalizes a persisted subscriptionStatus string.
 * Maps explicit canonical values and idempotent legacy aliases.
 * Unknown/missing/invalid values return 'invalid' (never fail-open to 'trial' or 'active').
 */
export function normalizeSubscriptionStatusStrict(raw?: unknown): EffectiveSubscriptionStatus {
  if (typeof raw !== 'string') return 'invalid';
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return 'invalid';
  if (VALID_STATUSES.has(normalized as SubscriptionStatus)) {
    return normalized as SubscriptionStatus;
  }
  if (Object.prototype.hasOwnProperty.call(LEGACY_STATUS_ALIASES, normalized)) {
    return LEGACY_STATUS_ALIASES[normalized];
  }
  return 'invalid';
}

/**
 * Legacy helper preserving SubscriptionStatus display fallback for UI formatting tables,
 * converting invalid raw values safely to 'inactive' (never 'trial' or 'active').
 */
export function normalizeSubscriptionStatus(raw?: unknown): SubscriptionStatus {
  const strict = normalizeSubscriptionStatusStrict(raw);
  return strict === 'invalid' ? 'inactive' : strict;
}

export function normalizePlanId(
  raw?: unknown,
  status?: EffectiveSubscriptionStatus | string | null
): SubscriptionPlanId {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (VALID_PLANS.has(clean as SubscriptionPlanId)) {
      return clean as SubscriptionPlanId;
    }
  }
  return status === 'active' ? 'starter' : 'trial';
}

/**
 * Single Authoritative Subscription & Entitlement Evaluation Engine.
 * Enforces fail-closed validation on status, timestamps, and expiry presence.
 */
export function resolvePharmacyEntitlement(
  pharmacy: SubscriptionCheckInput | null | undefined,
  nowMs: number = Date.now()
): PharmacyEntitlement {
  const pharmacyId =
    pharmacy && typeof pharmacy.pharmacyId === 'string' && pharmacy.pharmacyId.trim()
      ? pharmacy.pharmacyId.trim()
      : null;
  const subscriptionId =
    pharmacy && typeof pharmacy.subscriptionId === 'string' && pharmacy.subscriptionId.trim()
      ? pharmacy.subscriptionId.trim()
      : pharmacyId;

  if (!pharmacy) {
    const reason = 'No pharmacy subscription record is loaded.';
    return {
      pharmacyId: null,
      subscriptionId: null,
      plan: 'trial',
      planId: 'trial',
      rawStatus: 'inactive',
      normalizedStatus: 'inactive',
      effectiveStatus: 'inactive',
      entitlementState: 'inactive',
      isOperational: false,
      isExpiredByDate: false,
      isInGracePeriod: false,
      isRecordInvalid: false,
      blockReason: 'subscription_inactive',
      denialCode: 'SUBSCRIPTION_INACTIVE',
      denialReason: reason,
      reasonForDenial: reason,
      expiresAtIso: null,
      trialEndsAtIso: null,
      gracePeriodEndsAtIso: null,
      daysRemaining: null,
      allowedFeatures: [],
      readOnlyCapabilities: READ_ONLY_CAPABILITIES,
      blockedCapabilities: OPERATIONAL_CAPABILITIES,
    };
  }

  const normalizedStatus = normalizeSubscriptionStatusStrict(pharmacy.subscriptionStatus);
  const planId = normalizePlanId(pharmacy.planId, normalizedStatus);
  const planDef = PLAN_CATALOG[planId];

  const membershipExpCheck = inspectTimestamp(pharmacy.membershipExpiresAt);
  const trialEndCheck = inspectTimestamp(pharmacy.trialEndsAt);
  const graceCheck = inspectTimestamp(pharmacy.gracePeriodEndsAt);

  // Pick authoritative expiry timestamp: membershipExpiresAt takes precedence if present;
  // only a trial can use trialEndsAt instead, consistent with Firestore rules.
  const primaryExpiry = normalizedStatus === 'trial' && !membershipExpCheck.wasPresent ? trialEndCheck : membershipExpCheck;
  const expiresAtIso = primaryExpiry.iso;
  const expiresMs = primaryExpiry.ms;
  const trialEndsAtIso = trialEndCheck.iso;
  const gracePeriodEndsAtIso = graceCheck.iso;

  const isExpiredByDate = expiresMs !== null && nowMs > expiresMs;
  const isInGracePeriod =
    normalizedStatus === 'active' &&
    isExpiredByDate &&
    graceCheck.ms !== null &&
    nowMs <= graceCheck.ms;

  const daysRemaining =
    expiresMs !== null ? Math.ceil((expiresMs - nowMs) / (24 * 60 * 60 * 1000)) : null;

  const buildDenied = (params: {
    effectiveStatus: EffectiveSubscriptionStatus;
    entitlementState: EntitlementState;
    blockReason: SubscriptionBlockReason;
    denialCode: SubscriptionDenialCode;
    reason: string;
    expiredFlag?: boolean;
    recordInvalid?: boolean;
  }): PharmacyEntitlement => ({
    pharmacyId,
    subscriptionId,
    plan: planId,
    planId,
    rawStatus: normalizedStatus,
    normalizedStatus,
    effectiveStatus: params.effectiveStatus,
    entitlementState: params.entitlementState,
    isOperational: false,
    isExpiredByDate: params.expiredFlag ?? isExpiredByDate,
    isInGracePeriod: false,
    isRecordInvalid: params.recordInvalid ?? false,
    blockReason: params.blockReason,
    denialCode: params.denialCode,
    denialReason: params.reason,
    reasonForDenial: params.reason,
    expiresAtIso,
    trialEndsAtIso,
    gracePeriodEndsAtIso,
    daysRemaining,
    allowedFeatures: [],
    readOnlyCapabilities: READ_ONLY_CAPABILITIES,
    blockedCapabilities: OPERATIONAL_CAPABILITIES,
  });

  if (normalizedStatus === 'invalid') {
    return buildDenied({
      effectiveStatus: 'invalid',
      entitlementState: 'invalid',
      blockReason: 'subscription_record_invalid',
      denialCode: 'SUBSCRIPTION_RECORD_INVALID',
      reason: `Unrecognized subscription status "${String(pharmacy.subscriptionStatus ?? '')}".`,
      recordInvalid: true,
    });
  }

  if (normalizedStatus === 'pending_approval') {
    return buildDenied({
      effectiveStatus: 'pending_approval',
      entitlementState: 'pending_approval',
      blockReason: 'subscription_pending_approval',
      denialCode: 'SUBSCRIPTION_PENDING_APPROVAL',
      reason: 'Pharmacy subscription is awaiting administrator approval.',
      expiredFlag: false,
    });
  }

  if (normalizedStatus === 'suspended') {
    return buildDenied({
      effectiveStatus: 'suspended',
      entitlementState: 'suspended',
      blockReason: 'subscription_suspended',
      denialCode: 'SUBSCRIPTION_SUSPENDED',
      reason:
        typeof pharmacy.suspendedReason === 'string' && pharmacy.suspendedReason.trim()
          ? `Subscription suspended: ${pharmacy.suspendedReason.trim()}`
          : 'Subscription is currently suspended by platform administration.',
    });
  }

  if (normalizedStatus === 'inactive') {
    return buildDenied({
      effectiveStatus: 'inactive',
      entitlementState: 'inactive',
      blockReason: 'subscription_inactive',
      denialCode: 'SUBSCRIPTION_INACTIVE',
      reason: 'Subscription is inactive.',
    });
  }

  if (normalizedStatus === 'expired') {
    return buildDenied({
      effectiveStatus: 'expired',
      entitlementState: 'read_only_lapsed',
      blockReason: 'subscription_expired',
      denialCode: 'SUBSCRIPTION_EXPIRED',
      reason: 'Subscription has expired.',
      expiredFlag: true,
    });
  }

  // Status is 'trial' or 'active': fail-closed if expiry timestamp is malformed or missing
  if (
    membershipExpCheck.isMalformed ||
    (!membershipExpCheck.wasPresent && trialEndCheck.isMalformed) ||
    graceCheck.isMalformed
  ) {
    return buildDenied({
      effectiveStatus: 'invalid',
      entitlementState: 'invalid',
      blockReason: 'subscription_record_invalid',
      denialCode: 'SUBSCRIPTION_RECORD_INVALID',
      reason: 'Subscription expiry date is malformed or unparseable.',
      recordInvalid: true,
    });
  }

  if (expiresMs === null) {
    return buildDenied({
      effectiveStatus: 'invalid',
      entitlementState: 'invalid',
      blockReason: 'subscription_record_invalid',
      denialCode: 'SUBSCRIPTION_RECORD_INVALID',
      reason: 'Subscription is missing a required expiration date.',
      recordInvalid: true,
    });
  }

  if (isExpiredByDate && !isInGracePeriod) {
    const isTrial = normalizedStatus === 'trial';
    return buildDenied({
      effectiveStatus: 'expired',
      entitlementState: 'read_only_lapsed',
      blockReason: isTrial ? 'trial_expired' : 'subscription_expired',
      denialCode: isTrial ? 'TRIAL_EXPIRED' : 'SUBSCRIPTION_EXPIRED',
      reason: isTrial
        ? 'Free trial period has ended.'
        : 'Subscription billing period has expired.',
      expiredFlag: true,
    });
  }

  return {
    pharmacyId,
    subscriptionId,
    plan: planId,
    planId,
    rawStatus: normalizedStatus,
    normalizedStatus,
    effectiveStatus: normalizedStatus,
    entitlementState: 'operational',
    isOperational: true,
    isExpiredByDate,
    isInGracePeriod,
    isRecordInvalid: false,
    blockReason: null,
    denialCode: null,
    denialReason: null,
    reasonForDenial: null,
    expiresAtIso,
    trialEndsAtIso,
    gracePeriodEndsAtIso,
    daysRemaining,
    allowedFeatures: [...planDef.allowedFeatures],
    readOnlyCapabilities: READ_ONLY_CAPABILITIES,
    blockedCapabilities: [],
  };
}

export function evaluateSubscriptionAccess(
  pharmacy: SubscriptionCheckInput | null | undefined,
  nowMs: number = Date.now()
): SubscriptionAccessEvaluation {
  return resolvePharmacyEntitlement(pharmacy, nowMs);
}

export function checkStaffLimitForPlan(
  planId: SubscriptionPlanId | string | null | undefined,
  _currentActiveStaffCount: number
): { allowed: boolean; maxStaff: number | null; message: string | null } {
  const plan = PLAN_CATALOG[normalizePlanId(planId)];
  return {
    allowed: false,
    maxStaff: plan.maxStaff,
    message:
      'Staff invitations have been disabled. Each pharmacy is operated solely by its Pharmacy Owner.',
  };
}

export function checkBranchLimitForPlan(
  planId: SubscriptionPlanId | string | null | undefined,
  currentActiveBranchCount: number
): { allowed: boolean; maxBranches: number | null; message: string | null } {
  const plan = PLAN_CATALOG[normalizePlanId(planId)];
  if (plan.maxBranches === null) {
    return { allowed: true, maxBranches: null, message: null };
  }
  if (currentActiveBranchCount >= plan.maxBranches) {
    return {
      allowed: false,
      maxBranches: plan.maxBranches,
      message: `Your ${plan.name} plan supports up to ${plan.maxBranches} branch. Upgrade to Enterprise for multi-branch access.`,
    };
  }
  return { allowed: true, maxBranches: plan.maxBranches, message: null };
}

export interface SearchableAdminPharmacy {
  pharmacyId: string;
  name: string;
  ownerEmail?: string | null;
  city?: string | null;
  subscriptionStatus: SubscriptionStatus;
  effectiveStatus?: EffectiveSubscriptionStatus;
  planId?: SubscriptionPlanId | string | null;
}

export function filterAdminPharmacies<T extends SearchableAdminPharmacy>(
  pharmacies: T[],
  options: {
    query?: string;
    statusFilter?: EffectiveSubscriptionStatus | 'all';
    planFilter?: SubscriptionPlanId | 'all';
  }
): T[] {
  const q = (options.query || '').trim().toLowerCase();
  const statusFilter = options.statusFilter || 'all';
  const planFilter = options.planFilter || 'all';

  return pharmacies.filter((p) => {
    const effectiveStatus = p.effectiveStatus || p.subscriptionStatus;
    if (statusFilter !== 'all' && effectiveStatus !== statusFilter) {
      return false;
    }
    const planId = normalizePlanId(p.planId, p.subscriptionStatus);
    if (planFilter !== 'all' && planId !== planFilter) {
      return false;
    }
    if (!q) return true;
    return (
      p.pharmacyId.toLowerCase().includes(q) ||
      p.name.toLowerCase().includes(q) ||
      (p.ownerEmail || '').toLowerCase().includes(q) ||
      (p.city || '').toLowerCase().includes(q)
    );
  });
}

export function mapFirebaseAuthErrorMessage(err: unknown): string {
  const code = typeof (err as any)?.code === 'string' ? (err as any).code : '';
  const message = err instanceof Error ? err.message : String(err || '');

  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Please sign in instead, or use Google Sign-In.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 8 characters with a mix of letters and numbers.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Invalid email or password. Double-check your credentials or reset your password.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes before trying again.';
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In popup was closed before finishing. Please try again.';
    case 'auth/popup-blocked':
      return 'Popup was blocked by your browser. Redirecting to Google Sign-In or allow popups for this site.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in request is already open. Please complete or close it and try again.';
    case 'auth/unauthorized-domain':
      return 'This website domain is not yet authorized in Firebase Authentication. Add this domain under Authentication → Settings → Authorized domains.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled in Firebase Authentication yet. Enable Email/Password and Google under Authentication → Sign-in method in Firebase Console.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using another sign-in method. Sign in with your original method, then link additional sign-in methods in Settings → Account Security.';
    case 'auth/provider-already-linked':
      return 'This sign-in method is already linked to your account.';
    case 'auth/credential-already-in-use':
      return 'These credentials are already associated with another account.';
    case 'auth/requires-recent-login':
      return 'For your security, please sign in again and retry this security change.';
    case 'auth/expired-action-code':
      return 'This verification or password reset link has expired. Please request a new link.';
    case 'auth/invalid-action-code':
      return 'This verification or password reset link is invalid or has already been used. Please request a new link.';
    case 'auth/network-request-failed':
      return 'Network error while contacting Firebase Authentication. Check your internet connection and retry.';
    case 'auth/user-disabled':
      return 'This authentication account has been disabled. Contact support for assistance.';
    default:
      if (message.includes('unauthorized-domain')) {
        return 'This website domain is not authorized in Firebase Authentication.';
      }
      return message || 'Authentication failed. Please try again.';
  }
}

export function isValidRegistrationEmail(email: string): boolean {
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function validateRegistrationPassword(password: string): string | null {
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  return null;
}

export function getSubscriptionBlockCopy(reason: SubscriptionBlockReason | null): {
  title: string;
  description: string;
} {
  switch (reason) {
    case 'subscription_pending_approval':
      return {
        title: 'Membership Pending Activation',
        description:
          'Your pharmacy account is awaiting platform administrator approval. You retain read-only access to your historical records and billing page.',
      };
    case 'subscription_suspended':
      return {
        title: 'Subscription Suspended',
        description:
          'Write operations for this pharmacy are temporarily paused by platform administration. Your owner login and historical records remain accessible read-only.',
      };
    case 'subscription_inactive':
      return {
        title: 'Subscription Inactive',
        description:
          'This pharmacy subscription is currently inactive. Historical records remain viewable read-only; activate a plan to resume billing and stock mutations.',
      };
    case 'subscription_record_invalid':
      return {
        title: 'Subscription Record Needs Attention',
        description:
          'The pharmacy subscription record has a missing or unrecognized status or expiration date. Historical records remain accessible read-only while an administrator repairs the subscription record.',
      };
    case 'trial_expired':
      return {
        title: 'Free Trial Ended',
        description:
          'Your 30-day evaluation trial has ended. Historical invoices, Udhaar balances, and reports remain viewable read-only — activate a plan to resume billing and stock changes.',
      };
    case 'subscription_expired':
    default:
      return {
        title: 'Subscription Expired',
        description:
          'Your subscription term has expired. Historical records remain viewable read-only — renew your plan to resume billing and stock mutations.',
      };
  }
}

export interface AdminMembershipTransitionInput {
  action: SubscriptionAdminAction;
  planId?: SubscriptionPlanId;
  membershipStartAt?: string | null;
  membershipExpiresAt?: string | null;
  paymentStatus?: SubscriptionPaymentStatus;
  paymentAmountPaise?: number | null;
  paymentReference?: string | null;
  reason?: string | null;
  adminNotes?: string | null;
}

export interface AdminMembershipTransitionResult {
  prevStatus: SubscriptionStatus;
  nextStatus: SubscriptionStatus;
  prevPlan: SubscriptionPlanId;
  nextPlan: SubscriptionPlanId;
  prevPaymentStatus: SubscriptionPaymentStatus | null;
  nextPaymentStatus: SubscriptionPaymentStatus;
  nextStartMs: number | null;
  nextExpiryMs: number | null;
  nextStartIso: string | null;
  nextExpiryIso: string | null;
  prevStartIso: string | null;
  prevExpiryIso: string | null;
  prevSuspendedReason: string | null;
  nextSuspendedReason: string | null;
  nextAdminNotes: string;
  shouldStampApproval: boolean;
  shouldUpdateTrialEndsAt: boolean;
}

const VALID_PAYMENT_STATUSES: ReadonlySet<SubscriptionPaymentStatus> = new Set([
  'trial',
  'pending',
  'paid',
  'complimentary',
  'overdue',
  'refunded',
]);

function normalizePaymentStatus(
  raw: unknown,
  fallbackStatus: SubscriptionStatus
): SubscriptionPaymentStatus {
  if (typeof raw === 'string' && VALID_PAYMENT_STATUSES.has(raw as SubscriptionPaymentStatus)) {
    return raw as SubscriptionPaymentStatus;
  }
  return fallbackStatus === 'active' ? 'paid' : 'trial';
}

export function computeAdminMembershipTransition(
  before: Record<string, any>,
  input: AdminMembershipTransitionInput,
  nowMs: number = Date.now()
): AdminMembershipTransitionResult {
  const prevStatus = normalizeSubscriptionStatus(before.subscriptionStatus);
  const prevPlan = normalizePlanId(before.planId, prevStatus);
  const prevPaymentStatus =
    typeof before.paymentStatus === 'string' &&
    VALID_PAYMENT_STATUSES.has(before.paymentStatus as SubscriptionPaymentStatus)
      ? (before.paymentStatus as SubscriptionPaymentStatus)
      : null;

  const prevStartMs =
    normalizeTimestampToMs(before.membershipStartAt) ?? normalizeTimestampToMs(before.createdAt);
  const prevExpiryMs =
    normalizeTimestampToMs(before.membershipExpiresAt) ??
    normalizeTimestampToMs(before.trialEndsAt);
  const prevSuspendedReason =
    typeof before.suspendedReason === 'string' ? before.suspendedReason : null;

  const startInspection = inspectTimestamp(input.membershipStartAt);
  const expiryInspection = inspectTimestamp(input.membershipExpiresAt);

  if (startInspection.wasPresent && startInspection.isMalformed) {
    throw new Error('Invalid membershipStartAt date.');
  }
  if (expiryInspection.wasPresent && expiryInspection.isMalformed) {
    throw new Error('Invalid membershipExpiresAt date.');
  }
  const startMsInput = startInspection.ms;
  const expiryMsInput = expiryInspection.ms;

  if (startMsInput !== null && expiryMsInput !== null && expiryMsInput < startMsInput) {
    throw new Error('Subscription expiry date must be on or after the start date.');
  }

  let nextStatus: SubscriptionStatus = prevStatus;
  let nextPlan: SubscriptionPlanId = input.planId
    ? normalizePlanId(input.planId, prevStatus)
    : prevPlan;
  let nextPaymentStatus: SubscriptionPaymentStatus = input.paymentStatus
    ? normalizePaymentStatus(input.paymentStatus, prevStatus)
    : normalizePaymentStatus(before.paymentStatus, prevStatus);
  let nextStartMs: number | null = startMsInput ?? prevStartMs ?? nowMs;
  let nextExpiryMs: number | null = expiryMsInput ?? prevExpiryMs;
  let nextSuspendedReason: string | null = prevSuspendedReason;
  let nextAdminNotes: string =
    typeof input.adminNotes === 'string'
      ? input.adminNotes.slice(0, 2000)
      : typeof before.adminNotes === 'string'
      ? before.adminNotes
      : '';

  const default30DaysMs = 30 * 24 * 60 * 60 * 1000;

  switch (input.action) {
    case 'activate': {
      nextStatus = 'active';
      if (nextPlan === 'trial' && !input.planId) {
        nextPlan = 'starter';
      }
      nextStartMs = startMsInput ?? nowMs;
      nextExpiryMs = expiryMsInput ?? nextStartMs + default30DaysMs;
      nextPaymentStatus = input.paymentStatus
        ? normalizePaymentStatus(input.paymentStatus, 'active')
        : 'paid';
      nextSuspendedReason = null;
      break;
    }
    case 'reactivate': {
      nextStatus = 'active';
      if (expiryMsInput !== null) {
        nextExpiryMs = expiryMsInput;
      } else if (nextExpiryMs === null || nextExpiryMs < nowMs) {
        nextExpiryMs = nowMs + default30DaysMs;
      }
      nextSuspendedReason = null;
      break;
    }
    case 'suspend': {
      nextStatus = 'suspended';
      nextSuspendedReason =
        (typeof input.reason === 'string' && input.reason.trim()) ||
        'Suspended by platform administrator.';
      break;
    }
    case 'deactivate': {
      nextStatus = 'inactive';
      nextSuspendedReason =
        (typeof input.reason === 'string' && input.reason.trim()) ||
        'Deactivated by platform administrator.';
      break;
    }
    case 'renew': {
      nextStatus = 'active';
      if (nextPlan === 'trial' && !input.planId) {
        nextPlan = 'starter';
      }
      const baseStart = nextExpiryMs !== null && nextExpiryMs > nowMs ? nextExpiryMs : nowMs;
      nextStartMs = startMsInput ?? normalizeTimestampToMs(before.membershipStartAt) ?? nowMs;
      nextExpiryMs = expiryMsInput ?? baseStart + default30DaysMs;
      nextPaymentStatus = input.paymentStatus
        ? normalizePaymentStatus(input.paymentStatus, 'active')
        : 'paid';
      nextSuspendedReason = null;
      break;
    }
    case 'assign_plan': {
      if (!input.planId) {
        throw new Error('planId is required for assign_plan.');
      }
      nextPlan = normalizePlanId(input.planId, prevStatus);
      if (expiryMsInput !== null) {
        nextExpiryMs = expiryMsInput;
      }
      break;
    }
    case 'update_notes': {
      if (input.adminNotes === undefined) {
        throw new Error('adminNotes is required for update_notes.');
      }
      nextAdminNotes = (input.adminNotes || '').slice(0, 2000);
      break;
    }
  }

  if (nextStartMs !== null && nextExpiryMs !== null && nextExpiryMs < nextStartMs) {
    throw new Error('Subscription expiry date cannot be earlier than the start date.');
  }

  return {
    prevStatus,
    nextStatus,
    prevPlan,
    nextPlan,
    prevPaymentStatus,
    nextPaymentStatus,
    nextStartMs,
    nextExpiryMs,
    nextStartIso: nextStartMs !== null ? new Date(nextStartMs).toISOString() : null,
    nextExpiryIso: nextExpiryMs !== null ? new Date(nextExpiryMs).toISOString() : null,
    prevStartIso: prevStartMs !== null ? new Date(prevStartMs).toISOString() : null,
    prevExpiryIso: prevExpiryMs !== null ? new Date(prevExpiryMs).toISOString() : null,
    prevSuspendedReason,
    nextSuspendedReason,
    nextAdminNotes,
    shouldStampApproval:
      input.action === 'activate' ||
      input.action === 'reactivate' ||
      input.action === 'renew',
    shouldUpdateTrialEndsAt: nextPlan === 'trial' && nextExpiryMs !== null,
  };
}

export function isFirestoreTimestampType(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value instanceof Date) {
    return false;
  }
  const obj = value as { toMillis?: unknown; seconds?: unknown; _seconds?: unknown };
  return (
    typeof obj.toMillis === 'function' ||
    typeof obj.seconds === 'number' ||
    typeof obj._seconds === 'number'
  );
}

export function diagnosePharmacyFirestoreWriteBlock(params: {
  actionLabel: string;
  actorUid: string;
  actorEmail?: string | null;
  rawPharmacy: Record<string, unknown> | null | undefined;
  rawMembership: Record<string, unknown> | null | undefined;
  nowMs?: number;
  requireOperationalPlan?: boolean;
}): string {
  const { actionLabel, actorUid, rawPharmacy, rawMembership } = params;
  const requireOperationalPlan = params.requireOperationalPlan !== false;
  const cleanActorEmail = (params.actorEmail || '').trim().toLowerCase();
  const nowMs = params.nowMs ?? Date.now();

  if (!rawPharmacy) {
    return `Unable to save ${actionLabel}: the pharmacy document does not exist or could not be read.`;
  }

  if (!rawMembership || rawMembership.status !== 'active' || rawMembership.role !== 'owner') {
    return `Permission denied while saving ${actionLabel}: your canonical active owner membership record is missing or inactive.`;
  }

  const ownerUid = typeof rawPharmacy.ownerUid === 'string' ? rawPharmacy.ownerUid.trim() : '';
  if (!ownerUid || ownerUid !== actorUid) {
    return `Permission denied while saving ${actionLabel}: the pharmacy ownerUid does not match your signed-in Google account.`;
  }

  const ownerEmail =
    typeof rawPharmacy.ownerEmail === 'string' ? rawPharmacy.ownerEmail.trim().toLowerCase() : '';
  if (ownerEmail && cleanActorEmail && ownerEmail !== cleanActorEmail) {
    return `Permission denied while saving ${actionLabel}: the pharmacy ownerEmail (${ownerEmail}) does not match your signed-in Google account (${cleanActorEmail}).`;
  }

  const status = normalizeSubscriptionStatusStrict(rawPharmacy.subscriptionStatus);
  if (!requireOperationalPlan) {
    if (status === 'suspended') {
      return `Permission denied while saving ${actionLabel}: this pharmacy account is currently suspended.`;
    }
    return `Permission denied while saving ${actionLabel}. Confirm you are signed in as the verified Pharmacy Owner and that the latest Firestore security rules are deployed.`;
  }

  if (status !== 'trial' && status !== 'active') {
    const label = status === 'invalid' ? String(rawPharmacy.subscriptionStatus ?? 'unknown') : status;
    return `Permission denied while saving ${actionLabel}: subscriptionStatus is "${label}" (must be "active" or "trial").`;
  }

  const memExp = rawPharmacy.membershipExpiresAt;
  const trialEnd = rawPharmacy.trialEndsAt;
  const graceEnd = rawPharmacy.gracePeriodEndsAt;

  if (graceEnd !== undefined && graceEnd !== null && !isFirestoreTimestampType(graceEnd)) {
    return `Permission denied while saving ${actionLabel}: the "gracePeriodEndsAt" field in Firestore is stored as ${typeof graceEnd} instead of a Firestore Timestamp or null. Remove it or set it to null in Firebase Console.`;
  }

  if (memExp !== undefined && memExp !== null) {
    if (!isFirestoreTimestampType(memExp)) {
      return `Permission denied while saving ${actionLabel}: the "membershipExpiresAt" field in Firestore is stored as ${typeof memExp} instead of a Firestore Timestamp. Open Firebase Console -> pharmacies and set "membershipExpiresAt" to type Timestamp with a future date.`;
    }
    const ms = normalizeTimestampToMs(memExp);
    if (ms !== null && nowMs > ms) {
      return `Permission denied while saving ${actionLabel}: your pharmacy subscription expired on ${new Date(ms).toISOString()}. Update "membershipExpiresAt" to a future Timestamp to resume edits.`;
    }
  } else if (status === 'active') {
    return `Permission denied while saving ${actionLabel}: subscriptionStatus is "active", but "membershipExpiresAt" is missing or null. Set "membershipExpiresAt" to a future Firestore Timestamp.`;
  } else {
    // status === 'trial' and membershipExpiresAt is null/undefined
    if (!trialEnd || !isFirestoreTimestampType(trialEnd)) {
      return `Permission denied while saving ${actionLabel}: your trial record is missing a valid Firestore Timestamp in "trialEndsAt" or "membershipExpiresAt".`;
    }
    const trialMs = normalizeTimestampToMs(trialEnd);
    if (trialMs !== null && nowMs > trialMs) {
      return `Permission denied while saving ${actionLabel}: your pharmacy trial expired on ${new Date(trialMs).toISOString()}.`;
    }
  }

  return `Permission denied while saving ${actionLabel}. Confirm you are signed in as the verified Pharmacy Owner with an active plan and that the latest Firestore security rules are deployed.`;
}

