import { assertOperationalMembershipAndSubscription } from './accessControl.ts';
import { BackendCallError } from './callableErrors.ts';
import { normaliseIndianPhone } from './rules.ts';

export interface CustomerUpsertMembershipSnapshot {
  status?: string;
  role?: string;
  [key: string]: unknown;
}

export interface CustomerUpsertPharmacySnapshot {
  subscriptionStatus?: string;
  membershipExpiresAt?: unknown;
  trialEndsAt?: unknown;
  [key: string]: unknown;
}

export interface CustomerPhoneMatch {
  id: string;
  name?: unknown;
  phone?: unknown;
  [key: string]: unknown;
}

export interface UpsertCustomerInput {
  pharmacyId: string;
  customerId?: string;
  name: string;
  phone: string;
  email?: string | null;
  address?: string | null;
  gstin?: string | null;
  udhaarEnabled?: boolean;
  creditPeriodDays?: number | null;
  creditLimitPaise?: number | null;
  notes?: string | null;
  status?: 'active' | 'archived';
}

export type CustomerUpsertPlan =
  | {
      action: 'deduplicated';
      customerId: string;
      normalisedPhone: string;
    }
  | {
      action: 'create';
      fields: {
        pharmacyId: string;
        name: string;
        phone: string;
        email: string | null;
        address: string | null;
        gstin: string | null;
        udhaarEnabled: boolean;
        creditPeriodDays: number | null;
        creditLimitPaise: number | null;
        notes: string | null;
        status: 'active' | 'archived';
      };
    }
  | {
      action: 'update';
      customerId: string;
      fields: {
        name: string;
        phone: string;
        email: string | null;
        address: string | null;
        gstin: string | null;
        udhaarEnabled: boolean;
        creditPeriodDays: number | null;
        creditLimitPaise: number | null;
        notes: string | null;
        status: 'active' | 'archived';
      };
    };

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'object' && value !== null && 'toMillis' in value) {
    const fn = (value as { toMillis?: unknown }).toMillis;
    if (typeof fn === 'function') {
      const ms = fn.call(value);
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
    }
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function normalizeUpsertCustomerInput(payload: UpsertCustomerInput): {
  pharmacyId: string;
  customerId?: string;
  name: string;
  phone: string;
  email: string | null;
  address: string | null;
  gstin: string | null;
  udhaarEnabled: boolean | undefined;
  creditPeriodDays: number | null | undefined;
  creditLimitPaise: number | null | undefined;
  notes: string | null;
  status: 'active' | 'archived';
} {
  if (!payload || typeof payload.pharmacyId !== 'string' || !VALID_ID_RE.test(payload.pharmacyId)) {
    throw new BackendCallError('invalid-argument', 'Invalid pharmacy identifier.');
  }

  if (
    payload.customerId !== undefined &&
    (typeof payload.customerId !== 'string' || !VALID_ID_RE.test(payload.customerId))
  ) {
    throw new BackendCallError('invalid-argument', 'Invalid customer identifier.');
  }

  const trimmedName = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (trimmedName.length < 2 || trimmedName.length > 120) {
    throw new BackendCallError('invalid-argument', 'Customer name must be between 2 and 120 characters.');
  }

  const normalisedPhone = normaliseIndianPhone(payload.phone);
  if (!normalisedPhone) {
    throw new BackendCallError('invalid-argument', 'Enter a valid 10-digit Indian mobile number.');
  }

  let email: string | null = null;
  if (typeof payload.email === 'string' && payload.email.trim()) {
    const trimmedEmail = payload.email.trim();
    if (trimmedEmail.length > 160 || !EMAIL_RE.test(trimmedEmail)) {
      throw new BackendCallError('invalid-argument', 'Enter a valid customer email address.');
    }
    email = trimmedEmail;
  }

  let address: string | null = null;
  if (typeof payload.address === 'string' && payload.address.trim()) {
    const trimmedAddress = payload.address.trim();
    if (trimmedAddress.length > 250) {
      throw new BackendCallError('invalid-argument', 'Customer address cannot exceed 250 characters.');
    }
    address = trimmedAddress;
  }

  let gstin: string | null = null;
  if (typeof payload.gstin === 'string' && payload.gstin.trim()) {
    const cleanGstin = payload.gstin.trim().toUpperCase();
    if (!GSTIN_RE.test(cleanGstin)) {
      throw new BackendCallError('invalid-argument', 'Enter a valid 15-character GSTIN.');
    }
    gstin = cleanGstin;
  }

  let notes: string | null = null;
  if (typeof payload.notes === 'string' && payload.notes.trim()) {
    const trimmedNotes = payload.notes.trim();
    if (trimmedNotes.length > 500) {
      throw new BackendCallError('invalid-argument', 'Customer notes cannot exceed 500 characters.');
    }
    notes = trimmedNotes;
  }

  let udhaarEnabled: boolean | undefined = payload.udhaarEnabled;
  if (udhaarEnabled !== undefined && typeof udhaarEnabled !== 'boolean') {
    throw new BackendCallError('invalid-argument', 'Customer Udhaar eligibility must be true or false.');
  }

  let creditPeriodDays: number | null | undefined = payload.creditPeriodDays;
  if (creditPeriodDays !== undefined && creditPeriodDays !== null) {
    if (
      typeof creditPeriodDays !== 'number' ||
      !Number.isSafeInteger(creditPeriodDays) ||
      creditPeriodDays < 0 ||
      creditPeriodDays > 365
    ) {
      throw new BackendCallError('invalid-argument', 'Credit period must be between 0 and 365 days.');
    }
  }

  let creditLimitPaise: number | null | undefined = payload.creditLimitPaise;
  if (creditLimitPaise !== undefined && creditLimitPaise !== null) {
    if (
      typeof creditLimitPaise !== 'number' ||
      !Number.isSafeInteger(creditLimitPaise) ||
      creditLimitPaise < 0 ||
      creditLimitPaise > 1_000_000_000
    ) {
      throw new BackendCallError('invalid-argument', 'Credit limit must be a non-negative amount in paise.');
    }
  }

  const status = payload.status ?? 'active';
  if (status !== 'active' && status !== 'archived') {
    throw new BackendCallError('invalid-argument', 'Invalid customer status.');
  }

  return {
    pharmacyId: payload.pharmacyId,
    ...(payload.customerId ? { customerId: payload.customerId } : {}),
    name: trimmedName,
    phone: normalisedPhone,
    email,
    address,
    gstin,
    udhaarEnabled,
    creditPeriodDays,
    creditLimitPaise,
    notes,
    status,
  };
}

export function computeCustomerUpsertPlan(params: {
  payload: UpsertCustomerInput;
  member: CustomerUpsertMembershipSnapshot | null;
  pharmacy: CustomerUpsertPharmacySnapshot | null;
  existing: Record<string, unknown> | null;
  duplicateMatches: CustomerPhoneMatch[];
  nowMs: number;
}): CustomerUpsertPlan {
  const { member, pharmacy, existing, duplicateMatches, nowMs } = params;
  const normalized = normalizeUpsertCustomerInput(params.payload);

  assertOperationalMembershipAndSubscription({
    member,
    pharmacy,
    nowMs,
    ownerRequiredMessage: 'Only the pharmacy owner can manage customer records.',
    actionLabel: 'save customer records',
  });

  if (normalized.customerId) {
    if (!existing) {
      throw new BackendCallError('not-found', 'Customer record not found.');
    }
    if (existing.pharmacyId !== normalized.pharmacyId) {
      throw new BackendCallError('permission-denied', 'Customer does not belong to this pharmacy.');
    }
  }

  const existingCreditLimit =
    typeof existing?.creditLimitPaise === 'number' ? existing.creditLimitPaise : null;
  const existingUdhaarEnabled =
    typeof existing?.udhaarEnabled === 'boolean' ? existing.udhaarEnabled : existing ? true : false;
  const existingCreditPeriodDays =
    typeof existing?.creditPeriodDays === 'number' ? existing.creditPeriodDays : null;

  const matchingOther = duplicateMatches.find((d) => d.id !== normalized.customerId);
  if (matchingOther) {
    if (!normalized.customerId) {
      return {
        action: 'deduplicated',
        customerId: matchingOther.id,
        normalisedPhone: normalized.phone,
      };
    }
    const existingLabel =
      typeof matchingOther.name === 'string' && matchingOther.name.trim()
        ? matchingOther.name.trim()
        : normalized.phone;
    throw new BackendCallError(
      'failed-precondition',
      `Another customer (${existingLabel}) already uses this mobile number.`
    );
  }

  const resolvedCreditLimitPaise =
    normalized.creditLimitPaise !== undefined ? normalized.creditLimitPaise : existingCreditLimit;
  const resolvedUdhaarEnabled =
    normalized.udhaarEnabled !== undefined
      ? normalized.udhaarEnabled
      : normalized.customerId
        ? existingUdhaarEnabled
        : true;
  const resolvedCreditPeriodDays =
    normalized.creditPeriodDays !== undefined
      ? normalized.creditPeriodDays
      : existingCreditPeriodDays;

  if (!normalized.customerId) {
    return {
      action: 'create',
      fields: {
        pharmacyId: normalized.pharmacyId,
        name: normalized.name,
        phone: normalized.phone,
        email: normalized.email,
        address: normalized.address,
        gstin: normalized.gstin,
        udhaarEnabled: resolvedUdhaarEnabled,
        creditPeriodDays: resolvedCreditPeriodDays,
        creditLimitPaise: resolvedCreditLimitPaise,
        notes: normalized.notes,
        status: normalized.status,
      },
    };
  }

  return {
    action: 'update',
    customerId: normalized.customerId,
    fields: {
      name: normalized.name,
      phone: normalized.phone,
      email: normalized.email,
      address: normalized.address,
      gstin: normalized.gstin,
      udhaarEnabled: resolvedUdhaarEnabled,
      creditPeriodDays: resolvedCreditPeriodDays,
      creditLimitPaise: resolvedCreditLimitPaise,
      notes: normalized.notes,
      status: normalized.status,
    },
  };
}
