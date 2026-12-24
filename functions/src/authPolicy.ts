import { HttpsError } from 'firebase-functions/v2/https';

export type AppRole = 'SUPER_ADMIN' | 'PHARMACY_OWNER';
export type PharmacyRole = 'owner';

export interface PlatformOwnerConfig {
  uid: string;
  email: string;
}

export interface PlatformAuthCandidate {
  uid?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  token?: {
    email?: string | null;
    email_verified?: boolean;
  };
}

/**
 * Authoritative server-side Platform Owner configuration.
 * Fails closed when either PLATFORM_OWNER_UID or PLATFORM_OWNER_EMAIL is unset.
 */
export function getPlatformOwnerEnvConfig(
  env: Record<string, string | undefined> = process.env
): PlatformOwnerConfig | null {
  const uid = (env.PLATFORM_OWNER_UID || '').trim();
  const email = (env.PLATFORM_OWNER_EMAIL || '').trim().toLowerCase();
  if (!uid || !email) {
    return null;
  }
  return { uid, email };
}

/**
 * Strict dual-factor Super Admin validation.
 * Access is granted ONLY when BOTH Firebase UID and verified email match
 * PLATFORM_OWNER_UID and PLATFORM_OWNER_EMAIL simultaneously.
 */
export function isStrictPlatformOwnerMatch(
  auth: PlatformAuthCandidate | null | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const config = getPlatformOwnerEnvConfig(env);
  if (!config || !auth?.uid) {
    return false;
  }
  const emailVerified =
    auth.emailVerified === true || auth.token?.email_verified === true;
  if (!emailVerified) {
    return false;
  }
  const rawEmail = auth.email ?? auth.token?.email ?? '';
  const normalizedEmail = String(rawEmail).trim().toLowerCase();
  if (!normalizedEmail) {
    return false;
  }
  return auth.uid === config.uid && normalizedEmail === config.email;
}

export interface VerifyPharmacyOwnerInput {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  membershipExists: boolean;
  membershipData?: Record<string, any>;
  pharmacyExists: boolean;
  pharmacyData?: Record<string, any>;
}

export interface VerifiedOwnerResult {
  member: {
    role: 'owner';
    email?: string;
    allowedBranchIds: null;
    defaultBranchId: string | null;
  };
  pharmacy: Record<string, any>;
}

/**
 * Strict Pharmacy Owner authorization gate.
 * Rejects unverified emails, inactive/removed memberships, legacy non-owner roles
 * (e.g., pharmacist, cashier, staff, pharmacy_admin), and ownerUid/ownerEmail mismatches.
 */
export function assertPharmacyOwnerRecord(
  input: VerifyPharmacyOwnerInput
): VerifiedOwnerResult {
  if (!input.uid || !input.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  if (!input.membershipExists || input.membershipData?.status !== 'active') {
    throw new HttpsError(
      'permission-denied',
      'Access revoked: an active Pharmacy Owner membership is required.'
    );
  }
  if (input.membershipData?.role !== 'owner') {
    throw new HttpsError(
      'permission-denied',
      'Access revoked: staff and legacy non-owner accounts are disabled. Only the Pharmacy Owner may operate Medical Zen.'
    );
  }
  if (!input.pharmacyExists || !input.pharmacyData) {
    throw new HttpsError('not-found', 'Pharmacy not found.');
  }

  const pharmacy = input.pharmacyData;
  const pharmacyOwnerUid =
    typeof pharmacy.ownerUid === 'string' ? pharmacy.ownerUid.trim() : '';
  if (pharmacyOwnerUid && pharmacyOwnerUid !== input.uid) {
    throw new HttpsError(
      'permission-denied',
      'Access denied: authenticated user is not the registered owner of this pharmacy.'
    );
  }

  const callerEmail = String(input.email || '').trim().toLowerCase();
  const pharmacyOwnerEmail =
    typeof pharmacy.ownerEmail === 'string'
      ? pharmacy.ownerEmail.trim().toLowerCase()
      : '';
  if (callerEmail && pharmacyOwnerEmail && callerEmail !== pharmacyOwnerEmail) {
    throw new HttpsError(
      'permission-denied',
      'Access denied: verified email does not match the registered pharmacy owner email.'
    );
  }

  return {
    member: {
      role: 'owner',
      email:
        callerEmail ||
        (typeof input.membershipData.email === 'string'
          ? input.membershipData.email.trim().toLowerCase()
          : undefined),
      allowedBranchIds: null,
      defaultBranchId:
        typeof input.membershipData.defaultBranchId === 'string'
          ? input.membershipData.defaultBranchId
          : null,
    },
    pharmacy,
  };
}

// ============================================================================
// Authoritative Server Timestamp Normalization & Fail-Closed Subscription Checks
// ============================================================================

export type ServerSubscriptionStatus =
  | 'pending_approval'
  | 'trial'
  | 'active'
  | 'suspended'
  | 'inactive'
  | 'expired';

export type EffectiveServerSubscriptionStatus = ServerSubscriptionStatus | 'invalid';

export interface InspectedServerTimestamp {
  millis: number | null;
  iso: string | null;
  isPresent: boolean;
  isMalformed: boolean;
  isValid: boolean;
}

const VALID_SERVER_STATUSES: ReadonlySet<ServerSubscriptionStatus> = new Set([
  'pending_approval',
  'trial',
  'active',
  'suspended',
  'inactive',
  'expired',
]);

const SERVER_LEGACY_STATUS_ALIASES: Record<string, ServerSubscriptionStatus> = {
  trialing: 'trial',
  free_trial: 'trial',
  past_due: 'expired',
  lapsed: 'expired',
  expired_trial: 'expired',
  cancelled: 'inactive',
  canceled: 'inactive',
  disabled: 'inactive',
  paused: 'inactive',
  pending: 'pending_approval',
  awaiting_approval: 'pending_approval',
};

function parseServerCalendarDateYmd(trimmed: string): number | null {
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d.getTime();
}

export function inspectServerTimestamp(value: unknown): InspectedServerTimestamp {
  if (value === null || value === undefined) {
    return { millis: null, iso: null, isPresent: false, isMalformed: false, isValid: false };
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return { millis: null, iso: null, isPresent: false, isMalformed: false, isValid: false };
    }
    if (/^\d{1,16}(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
      }
      const ms = numeric < 1e11 ? Math.round(numeric * 1000) : Math.round(numeric);
      const iso = new Date(ms).toISOString();
      return { millis: ms, iso, isPresent: true, isMalformed: false, isValid: true };
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const ms = parseServerCalendarDateYmd(trimmed);
      if (ms === null || !Number.isFinite(ms)) {
        return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
      }
      return {
        millis: ms,
        iso: new Date(ms).toISOString(),
        isPresent: true,
        isMalformed: false,
        isValid: true,
      };
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
    }
    return {
      millis: parsed,
      iso: new Date(parsed).toISOString(),
      isPresent: true,
      isMalformed: false,
      isValid: true,
    };
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
    }
    const ms = value < 1e11 ? Math.round(value * 1000) : Math.round(value);
    return {
      millis: ms,
      iso: new Date(ms).toISOString(),
      isPresent: true,
      isMalformed: false,
      isValid: true,
    };
  }

  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms) || ms <= 0) {
      return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
    }
    return {
      millis: ms,
      iso: new Date(ms).toISOString(),
      isPresent: true,
      isMalformed: false,
      isValid: true,
    };
  }

  if (typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = Number((obj.toMillis as () => number)());
        if (Number.isFinite(ms) && ms > 0) {
          return {
            millis: ms,
            iso: new Date(ms).toISOString(),
            isPresent: true,
            isMalformed: false,
            isValid: true,
          };
        }
      } catch {
        return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
      }
      return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
    }
    if (typeof obj.toDate === 'function') {
      try {
        const d = (obj.toDate as () => Date)();
        const ms = d instanceof Date ? d.getTime() : NaN;
        if (Number.isFinite(ms) && ms > 0) {
          return {
            millis: ms,
            iso: new Date(ms).toISOString(),
            isPresent: true,
            isMalformed: false,
            isValid: true,
          };
        }
      } catch {
        return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
      }
      return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
    }
    const sec =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
        ? obj._seconds
        : null;
    if (sec !== null) {
      const nano =
        typeof obj.nanoseconds === 'number'
          ? obj.nanoseconds
          : typeof obj._nanoseconds === 'number'
          ? obj._nanoseconds
          : 0;
      if (!Number.isFinite(sec) || !Number.isFinite(nano) || sec <= 0) {
        return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
      }
      const ms = Math.round(sec * 1000 + nano / 1e6);
      return {
        millis: ms,
        iso: new Date(ms).toISOString(),
        isPresent: true,
        isMalformed: false,
        isValid: true,
      };
    }
    if (typeof obj.timestampValue === 'string') {
      return inspectServerTimestamp(obj.timestampValue);
    }
  }

  return { millis: null, iso: null, isPresent: true, isMalformed: true, isValid: false };
}

export function toServerMillis(val: unknown): number | null {
  return inspectServerTimestamp(val).millis;
}

export function toServerIsoString(val: unknown): string | null {
  return inspectServerTimestamp(val).iso;
}

export function normalizeServerSubscriptionStatus(
  raw: unknown
): ServerSubscriptionStatus | 'invalid' {
  if (typeof raw !== 'string') return 'invalid';
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!cleaned) return 'invalid';
  if (VALID_SERVER_STATUSES.has(cleaned as ServerSubscriptionStatus)) {
    return cleaned as ServerSubscriptionStatus;
  }
  return SERVER_LEGACY_STATUS_ALIASES[cleaned] || 'invalid';
}

export function evaluateSubscriptionRecord(
  pharmacy: Record<string, any> | null | undefined,
  nowMs: number = Date.now()
): {
  rawStatus: ServerSubscriptionStatus | 'invalid';
  effectiveStatus: EffectiveServerSubscriptionStatus;
  isOperational: boolean;
  blockCode: string | null;
  expiresAtIso: string | null;
  graceEndsAtIso: string | null;
  inGracePeriod: boolean;
} {
  if (!pharmacy) {
    return {
      rawStatus: 'invalid',
      effectiveStatus: 'inactive',
      isOperational: false,
      blockCode: 'subscription_inactive',
      expiresAtIso: null,
      graceEndsAtIso: null,
      inGracePeriod: false,
    };
  }

  const raw = normalizeServerSubscriptionStatus(pharmacy.subscriptionStatus);
  const membershipExp = inspectServerTimestamp(pharmacy.membershipExpiresAt);
  const trialExp = inspectServerTimestamp(pharmacy.trialEndsAt);
  const graceExp = inspectServerTimestamp(pharmacy.gracePeriodEndsAt);

  const primaryExp = raw === 'trial' && !membershipExp.isPresent ? trialExp : membershipExp;

  const expiresAtIso = primaryExp.isValid ? primaryExp.iso : null;
  const graceEndsAtIso = graceExp.isValid ? graceExp.iso : null;

  if (raw === 'invalid') {
    return {
      rawStatus: 'invalid',
      effectiveStatus: 'invalid',
      isOperational: false,
      blockCode: 'subscription_record_invalid',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }
  if (raw === 'pending_approval') {
    return {
      rawStatus: raw,
      effectiveStatus: 'pending_approval',
      isOperational: false,
      blockCode: 'subscription_pending_approval',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }
  if (raw === 'suspended') {
    return {
      rawStatus: raw,
      effectiveStatus: 'suspended',
      isOperational: false,
      blockCode: 'subscription_suspended',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }
  if (raw === 'inactive') {
    return {
      rawStatus: raw,
      effectiveStatus: 'inactive',
      isOperational: false,
      blockCode: 'subscription_inactive',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }
  if (raw === 'expired') {
    return {
      rawStatus: raw,
      effectiveStatus: 'expired',
      isOperational: false,
      blockCode: 'subscription_inactive',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }

  if (primaryExp.isMalformed || graceExp.isMalformed || !primaryExp.isValid || primaryExp.millis === null) {
    return {
      rawStatus: raw,
      effectiveStatus: 'invalid',
      isOperational: false,
      blockCode: 'subscription_record_invalid',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }

  const effectiveDeadlineMs =
    raw === 'active' && graceExp.isValid && graceExp.millis !== null && graceExp.millis > primaryExp.millis
      ? graceExp.millis
      : primaryExp.millis;

  if (nowMs > effectiveDeadlineMs) {
    return {
      rawStatus: raw,
      effectiveStatus: 'expired',
      isOperational: false,
      blockCode: 'subscription_inactive',
      expiresAtIso,
      graceEndsAtIso,
      inGracePeriod: false,
    };
  }

  return {
    rawStatus: raw,
    effectiveStatus: raw,
    isOperational: true,
    blockCode: null,
    expiresAtIso,
    graceEndsAtIso,
    inGracePeriod: nowMs > primaryExp.millis && nowMs <= effectiveDeadlineMs,
  };
}

export function assertSubscriptionOperational(
  pharmacy: Record<string, any> | null | undefined,
  nowMs: number = Date.now()
): void {
  const result = evaluateSubscriptionRecord(pharmacy, nowMs);
  if (!result.isOperational) {
    throw new HttpsError('failed-precondition', result.blockCode || 'subscription_inactive');
  }
}
