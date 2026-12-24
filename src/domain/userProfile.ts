import type { UserRole } from '../types/pharmacy.ts';

export interface UserProfileInput {
  uid: string;
  email: string | null | undefined;
  emailVerified: boolean;
  displayName?: string | null;
  photoURL?: string | null;
  providerIds?: Array<string | null | undefined>;
  activePharmacyId?: string | null;
  activeRole?: UserRole | string | null;
}

export interface NormalizedUserProfileFields {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string | null;
  photoURL: string | null;
  providerIds: string[];
  activePharmacyId: string | null;
  activeRole: UserRole | null;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_ROLES: ReadonlySet<string> = new Set(['owner']);

function sanitizeDisplayName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 120);
}

function sanitizePhotoUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function sanitizeProviderIds(raw: Array<string | null | undefined> | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 64);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 10) break;
  }
  return out;
}

export function normalizeUserProfileFields(
  input: UserProfileInput
): NormalizedUserProfileFields | null {
  const uid = typeof input.uid === 'string' ? input.uid.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (!VALID_ID_RE.test(uid) || !email || !input.emailVerified) {
    return null;
  }

  const activePharmacyId =
    typeof input.activePharmacyId === 'string' && VALID_ID_RE.test(input.activePharmacyId.trim())
      ? input.activePharmacyId.trim()
      : null;

  const activeRole: UserRole | null =
    input.activeRole && VALID_ROLES.has(input.activeRole) && activePharmacyId
      ? (input.activeRole as UserRole)
      : null;

  return {
    uid,
    email: email.slice(0, 254),
    emailVerified: true,
    displayName: sanitizeDisplayName(input.displayName),
    photoURL: sanitizePhotoUrl(input.photoURL),
    providerIds: sanitizeProviderIds(input.providerIds),
    activePharmacyId,
    activeRole,
  };
}

export function buildUserProfileSyncKey(fields: NormalizedUserProfileFields): string {
  return JSON.stringify([
    fields.uid,
    fields.email,
    fields.emailVerified,
    fields.displayName,
    fields.photoURL,
    fields.providerIds,
    fields.activePharmacyId,
    fields.activeRole,
  ]);
}

export function buildUserProfileUpdateFields(
  fields: NormalizedUserProfileFields
): Omit<NormalizedUserProfileFields, 'uid' | 'email'> {
  return {
    emailVerified: fields.emailVerified,
    displayName: fields.displayName,
    photoURL: fields.photoURL,
    providerIds: fields.providerIds,
    activePharmacyId: fields.activePharmacyId,
    activeRole: fields.activeRole,
  };
}
