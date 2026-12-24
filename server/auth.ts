import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { BoundedLruCache } from './security.ts';

export type AppRole = 'SUPER_ADMIN' | 'PHARMACY_OWNER';
export type VerifiedPharmacyRole = 'owner';

export interface PlatformOwnerConfig {
  uid: string;
  email: string;
}

export function getPlatformOwnerConfig(
  env: Record<string, string | undefined> = process.env
): PlatformOwnerConfig | null {
  const uid = typeof env.PLATFORM_OWNER_UID === 'string' ? env.PLATFORM_OWNER_UID.trim() : '';
  const email =
    typeof env.PLATFORM_OWNER_EMAIL === 'string' ? env.PLATFORM_OWNER_EMAIL.trim().toLowerCase() : '';
  if (!uid || !email) {
    return null;
  }
  return { uid, email };
}

export function isStrictPlatformOwnerMatch(
  identity: Pick<VerifiedAuthIdentity, 'uid' | 'email' | 'emailVerified'> | null | undefined,
  config: PlatformOwnerConfig | null | undefined
): boolean {
  if (!identity || !config) return false;
  if (identity.emailVerified !== true) return false;
  const cleanConfigUid = typeof config.uid === 'string' ? config.uid.trim() : '';
  const cleanConfigEmail = typeof config.email === 'string' ? config.email.trim().toLowerCase() : '';
  if (!cleanConfigUid || !cleanConfigEmail) return false;
  const email = typeof identity.email === 'string' ? identity.email.trim().toLowerCase() : '';
  return identity.uid === cleanConfigUid && Boolean(email) && email === cleanConfigEmail;
}

export interface VerifiedAuthIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  authTimeSec: number;
  issuedAtSec: number;
  expiresAtSec: number;
  signInProvider: string | null;
  rawToken: string;
}

export interface VerifiedMembership {
  pharmacyId: string;
  uid: string;
  role: VerifiedPharmacyRole;
  status: string;
  allowedBranchIds: string[] | null;
}

export interface AuthVerificationError extends Error {
  status: number;
  code: string;
}

function makeAuthError(status: number, code: string, message: string): AuthVerificationError {
  const err = new Error(message) as AuthVerificationError;
  err.status = status;
  err.code = code;
  return err;
}

export const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidFirebaseId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_REGEX.test(value);
}

export const SUPPORTED_SIGN_IN_PROVIDERS: ReadonlySet<string> = new Set([
  'google.com',
  'password',
]);

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const CLOCK_SKEW_TOLERANCE_SEC = 30;
const MIN_CERT_TTL_MS = 60_000;
const MAX_CERT_TTL_MS = 6 * 60 * 60 * 1000;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 30_000;
const FIRESTORE_REST_TIMEOUT_MS = 4_000;
const MEMBERSHIP_CACHE_TTL_MS = 15_000;

export type PublicCertMap = Record<string, string>;

export interface GoogleCertProvider {
  getCerts(forceRefresh?: boolean): Promise<PublicCertMap>;
}

/**
 * Fetches and caches Google's public X.509 signing certificates for Firebase ID tokens.
 * Uses only public endpoints — requires zero service-account keys, IAM, or Admin SDK.
 */
export class CachedGoogleCertProvider implements GoogleCertProvider {
  private certs: PublicCertMap = {};
  private expiresAtMs = 0;
  private lastFetchMs = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly certsUrl: string;
  private readonly nowMsFn: () => number;

  constructor(options?: {
    fetchImpl?: typeof fetch;
    certsUrl?: string;
    nowMsFn?: () => number;
  }) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.certsUrl = options?.certsUrl ?? GOOGLE_CERTS_URL;
    this.nowMsFn = options?.nowMsFn ?? (() => Date.now());
  }

  public async getCerts(forceRefresh = false): Promise<PublicCertMap> {
    const nowMs = this.nowMsFn();
    const hasValidCache = Object.keys(this.certs).length > 0 && nowMs < this.expiresAtMs;
    if (hasValidCache && !forceRefresh) {
      return this.certs;
    }
    if (
      forceRefresh &&
      Object.keys(this.certs).length > 0 &&
      nowMs - this.lastFetchMs < UNKNOWN_KID_REFRESH_COOLDOWN_MS
    ) {
      return this.certs;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.certsUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw makeAuthError(503, 'auth-certs-unavailable', 'Authentication verification service is temporarily unavailable.');
      }
      const data = (await res.json()) as unknown;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw makeAuthError(503, 'auth-certs-invalid', 'Authentication verification certificates could not be loaded.');
      }
      const parsed: PublicCertMap = {};
      for (const [kid, pem] of Object.entries(data as Record<string, unknown>)) {
        if (typeof kid === 'string' && kid.length > 0 && typeof pem === 'string' && pem.includes('BEGIN CERTIFICATE')) {
          parsed[kid] = pem;
        }
      }
      if (Object.keys(parsed).length === 0) {
        throw makeAuthError(503, 'auth-certs-empty', 'No valid authentication certificates available.');
      }

      const cacheControl = res.headers.get('cache-control') || '';
      const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
      const rawTtlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3_600_000;
      const ttlMs = Math.min(MAX_CERT_TTL_MS, Math.max(MIN_CERT_TTL_MS, rawTtlMs));

      this.certs = parsed;
      this.lastFetchMs = nowMs;
      this.expiresAtMs = nowMs + ttlMs;
      return this.certs;
    } catch (err) {
      if ((err as AuthVerificationError)?.status) throw err;
      throw makeAuthError(503, 'auth-certs-unavailable', 'Authentication verification service is temporarily unavailable.');
    } finally {
      clearTimeout(timeout);
    }
  }
}

function decodeBase64UrlSegment(segment: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw makeAuthError(401, 'invalid-token', 'Malformed authentication token.');
  }
  return Buffer.from(segment, 'base64url');
}

function parseJsonObjectSegment(segment: string): Record<string, unknown> {
  try {
    const raw = decodeBase64UrlSegment(segment).toString('utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Not a JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw makeAuthError(401, 'invalid-token', 'Malformed authentication token.');
  }
}

export function extractBearerToken(authorizationHeader: unknown): string {
  if (typeof authorizationHeader !== 'string') {
    throw makeAuthError(401, 'missing-token', 'Authentication token is required.');
  }
  const match = authorizationHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match || !match[1]) {
    throw makeAuthError(401, 'malformed-auth-header', 'Authorization header must use Bearer token format.');
  }
  const token = match[1].trim();
  if (token.length < 20 || token.length > 8_192) {
    throw makeAuthError(401, 'invalid-token', 'Invalid authentication token.');
  }
  return token;
}

/**
 * Cryptographically verifies a Firebase ID token (RS256) against Google public X.509 certs.
 * Enforces algorithm, kid, signature, issuer, audience, expiry, iat, auth_time, sub, and email_verified.
 *
 * NOTE: Without Firebase Admin SDK, instant server-side revocation checks (checkRevoked)
 * are not performed; stolen tokens remain bounded by Firebase's 1-hour expiry while
 * Firestore rules and live membership lookups enforce active account/member status.
 */
export async function verifyFirebaseIdToken(
  token: string,
  options: {
    projectId: string;
    certProvider: GoogleCertProvider;
    nowSecFn?: () => number;
    requireEmailVerified?: boolean;
  }
): Promise<VerifiedAuthIdentity> {
  const { projectId, certProvider } = options;
  if (!projectId || !isValidFirebaseId(projectId)) {
    throw makeAuthError(500, 'auth-misconfigured', 'Authentication project is not configured.');
  }
  const nowSec = (options.nowSecFn ?? (() => Math.floor(Date.now() / 1000)))();
  const requireEmailVerified = options.requireEmailVerified ?? true;

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw makeAuthError(401, 'invalid-token', 'Malformed authentication token.');
  }

  const header = parseJsonObjectSegment(parts[0]);
  const payload = parseJsonObjectSegment(parts[1]);

  if (header.alg !== 'RS256') {
    throw makeAuthError(401, 'invalid-token-alg', 'Unsupported authentication token algorithm.');
  }
  if (typeof header.kid !== 'string' || header.kid.length === 0 || header.kid.length > 128) {
    throw makeAuthError(401, 'invalid-token-kid', 'Authentication token key identifier is missing.');
  }

  let certs = await certProvider.getCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await certProvider.getCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw makeAuthError(401, 'unknown-token-key', 'Authentication token signing key is not trusted.');
  }

  let signatureValid = false;
  try {
    const signingInput = `${parts[0]}.${parts[1]}`;
    const signature = decodeBase64UrlSegment(parts[2]);
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(signingInput);
    verifier.end();
    signatureValid = verifier.verify(pem, signature);
  } catch {
    throw makeAuthError(401, 'invalid-signature', 'Authentication token signature verification failed.');
  }

  if (!signatureValid) {
    throw makeAuthError(401, 'invalid-signature', 'Authentication token signature verification failed.');
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer) {
    throw makeAuthError(401, 'invalid-issuer', 'Authentication token issuer does not match project.');
  }
  if (payload.aud !== projectId) {
    throw makeAuthError(401, 'invalid-audience', 'Authentication token audience does not match project.');
  }

  const exp = payload.exp;
  const iat = payload.iat;
  const authTime = payload.auth_time;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= nowSec) {
    throw makeAuthError(401, 'token-expired', 'Authentication token has expired. Please sign in again.');
  }
  if (typeof iat !== 'number' || !Number.isFinite(iat) || iat > nowSec + CLOCK_SKEW_TOLERANCE_SEC) {
    throw makeAuthError(401, 'invalid-iat', 'Authentication token issued-at timestamp is invalid.');
  }
  if (
    typeof authTime !== 'number' ||
    !Number.isFinite(authTime) ||
    authTime > nowSec + CLOCK_SKEW_TOLERANCE_SEC
  ) {
    throw makeAuthError(401, 'invalid-auth-time', 'Authentication token auth_time claim is invalid.');
  }

  const sub = payload.sub;
  if (!isValidFirebaseId(sub)) {
    throw makeAuthError(401, 'invalid-subject', 'Authentication token subject is missing or invalid.');
  }

  const emailVerified = payload.email_verified === true;
  if (requireEmailVerified && !emailVerified) {
    throw makeAuthError(
      403,
      'email-not-verified',
      'Email verification is required before accessing this resource.'
    );
  }

  const firebaseClaim = payload.firebase as { sign_in_provider?: unknown } | undefined;
  const signInProvider =
    typeof firebaseClaim?.sign_in_provider === 'string' ? firebaseClaim.sign_in_provider : null;

  if (signInProvider !== null && !SUPPORTED_SIGN_IN_PROVIDERS.has(signInProvider)) {
    throw makeAuthError(
      403,
      'unsupported-sign-in-provider',
      'This sign-in method is not permitted. Please sign in with a verified Google or email/password account.'
    );
  }

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified,
    authTimeSec: authTime,
    issuedAtSec: iat,
    expiresAtSec: exp,
    signInProvider,
    rawToken: token,
  };
}

export interface MembershipResolver {
  getMembership(
    identity: VerifiedAuthIdentity,
    pharmacyId: string,
    options?: { bypassCache?: boolean }
  ): Promise<VerifiedMembership | null>;
  isPlatformAdmin(identity: VerifiedAuthIdentity, options?: { bypassCache?: boolean }): Promise<boolean>;
}

function readFirestoreString(fields: Record<string, unknown>, key: string): string | null {
  const entry = fields[key] as { stringValue?: unknown } | undefined;
  return typeof entry?.stringValue === 'string' ? entry.stringValue : null;
}

function readFirestoreStringArray(fields: Record<string, unknown>, key: string): string[] | null {
  const entry = fields[key] as { arrayValue?: { values?: Array<{ stringValue?: unknown }> } } | undefined;
  const values = entry?.arrayValue?.values;
  if (!Array.isArray(values)) return null;
  return values
    .map((v) => (typeof v?.stringValue === 'string' ? v.stringValue : null))
    .filter((v): v is string => v !== null);
}

/**
 * Resolves membership & platform admin status via the official Firestore REST API v1
 * using the caller's own verified Firebase ID token. Firestore Security Rules remain
 * authoritative — zero Admin SDK, zero service-account credentials, zero IAM escalation.
 */
export class FirestoreRestMembershipResolver implements MembershipResolver {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly getPlatformOwnerCfg: () => PlatformOwnerConfig | null;
  private readonly membershipCache = new BoundedLruCache<VerifiedMembership | null>(1_000);
  private readonly adminCache = new BoundedLruCache<boolean>(500);

  constructor(options: {
    projectId: string;
    databaseId: string;
    fetchImpl?: typeof fetch;
    getPlatformOwnerConfigFn?: () => PlatformOwnerConfig | null;
  }) {
    this.projectId = options.projectId;
    this.databaseId = options.databaseId;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.getPlatformOwnerCfg = options.getPlatformOwnerConfigFn ?? (() => getPlatformOwnerConfig());
  }

  private buildDocumentUrl(collection: 'memberships' | 'admins', docId: string): string {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      this.projectId
    )}/databases/${encodeURIComponent(this.databaseId)}/documents/${collection}/${encodeURIComponent(
      docId
    )}`;
  }

  public async getMembership(
    identity: VerifiedAuthIdentity,
    pharmacyId: string,
    options?: { bypassCache?: boolean }
  ): Promise<VerifiedMembership | null> {
    if (!isValidFirebaseId(pharmacyId) || !isValidFirebaseId(identity.uid)) {
      return null;
    }

    const cacheKey = `${identity.uid}:${pharmacyId}`;
    if (!options?.bypassCache) {
      const cached = this.membershipCache.get(cacheKey);
      if (cached !== undefined) return cached;
    }

    const docId = `${pharmacyId}_${identity.uid}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.buildDocumentUrl('memberships', docId), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${identity.rawToken}`,
        },
        signal: controller.signal,
      });

      if (res.status === 404 || res.status === 403) {
        if (!options?.bypassCache) {
          this.membershipCache.set(cacheKey, null, 5_000);
        }
        return null;
      }
      if (res.status === 401) {
        throw makeAuthError(401, 'invalid-token', 'Authentication token rejected by authorization service.');
      }
      if (!res.ok) {
        throw makeAuthError(503, 'membership-check-unavailable', 'Unable to verify pharmacy membership right now.');
      }

      const json = (await res.json()) as { fields?: Record<string, unknown> };
      const fields = json?.fields;
      if (!fields || typeof fields !== 'object') return null;

      const docPharmacyId = readFirestoreString(fields, 'pharmacyId');
      const docUid = readFirestoreString(fields, 'uid');
      const docStatus = readFirestoreString(fields, 'status');
      const docRole = readFirestoreString(fields, 'role');

      if (docPharmacyId !== pharmacyId || docUid !== identity.uid) {
        return null;
      }
      if (docRole !== 'owner') {
        return null;
      }

      const membership: VerifiedMembership = {
        pharmacyId: docPharmacyId,
        uid: docUid,
        role: docRole,
        status: docStatus || 'inactive',
        allowedBranchIds: null,
      };

      if (!options?.bypassCache && membership.status === 'active') {
        this.membershipCache.set(cacheKey, membership, MEMBERSHIP_CACHE_TTL_MS);
      }
      return membership;
    } catch (err) {
      if ((err as AuthVerificationError)?.status) throw err;
      throw makeAuthError(503, 'membership-check-unavailable', 'Unable to verify pharmacy membership right now.');
    } finally {
      clearTimeout(timeout);
    }
  }

  public async isPlatformAdmin(
    identity: VerifiedAuthIdentity,
    options?: { bypassCache?: boolean }
  ): Promise<boolean> {
    if (!isValidFirebaseId(identity.uid)) return false;

    const ownerCfg = this.getPlatformOwnerCfg();
    if (!isStrictPlatformOwnerMatch(identity, ownerCfg)) {
      return false;
    }

    if (!options?.bypassCache) {
      const cached = this.adminCache.get(identity.uid);
      if (cached !== undefined) return cached;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FIRESTORE_REST_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(this.buildDocumentUrl('admins', identity.uid), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${identity.rawToken}`,
        },
        signal: controller.signal,
      });

      if (res.status === 404 || res.status === 403) {
        if (!options?.bypassCache) {
          this.adminCache.set(identity.uid, false, 10_000);
        }
        return false;
      }
      if (res.status === 401) {
        throw makeAuthError(401, 'invalid-token', 'Authentication token rejected by authorization service.');
      }
      if (!res.ok) {
        throw makeAuthError(503, 'admin-check-unavailable', 'Unable to verify administrator access right now.');
      }

      const json = (await res.json()) as { fields?: Record<string, unknown> };
      const fields = json?.fields;
      if (!fields || typeof fields !== 'object') {
        return false;
      }
      const docUid = readFirestoreString(fields, 'uid');
      const docEmail = readFirestoreString(fields, 'email')?.trim().toLowerCase() ?? '';
      const docRole = readFirestoreString(fields, 'role');
      const isValidAdminDoc =
        (!docUid || docUid === ownerCfg!.uid) &&
        docEmail === ownerCfg!.email.trim().toLowerCase() &&
        docRole === 'SUPER_ADMIN';

      if (!options?.bypassCache) {
        this.adminCache.set(identity.uid, isValidAdminDoc, MEMBERSHIP_CACHE_TTL_MS);
      }
      return isValidAdminDoc;
    } catch (err) {
      if ((err as AuthVerificationError)?.status) throw err;
      throw makeAuthError(503, 'admin-check-unavailable', 'Unable to verify administrator access right now.');
    } finally {
      clearTimeout(timeout);
    }
  }
}

export interface RequestAuthContext {
  identity: VerifiedAuthIdentity;
  membership: VerifiedMembership | null;
  pharmacyId: string | null;
  isPlatformAdmin: boolean;
}

declare global {
  namespace Express {
    interface Request {
      authContext?: RequestAuthContext;
    }
  }
}

export function extractValidatedPharmacyId(req: Request): string | null {
  const fromQuery = typeof req.query.pharmacyId === 'string' ? req.query.pharmacyId.trim() : '';
  const fromBody =
    req.body && typeof req.body === 'object' && typeof (req.body as { pharmacyId?: unknown }).pharmacyId === 'string'
      ? (req.body as { pharmacyId: string }).pharmacyId.trim()
      : '';

  if (fromQuery && fromBody && fromQuery !== fromBody) {
    throw makeAuthError(400, 'pharmacy-id-mismatch', 'Conflicting pharmacy identifiers in request.');
  }

  const candidate = fromBody || fromQuery;
  if (!candidate) return null;
  if (!isValidFirebaseId(candidate)) {
    throw makeAuthError(400, 'invalid-pharmacy-id', 'Invalid pharmacy identifier format.');
  }
  return candidate;
}

export function createAuthMiddleware(options: {
  projectId: string;
  certProvider: GoogleCertProvider;
  membershipResolver: MembershipResolver;
  nowSecFn?: () => number;
}) {
  const sendAuthError = (res: Response, err: unknown) => {
    const authErr = err as AuthVerificationError;
    const status = typeof authErr?.status === 'number' ? authErr.status : 401;
    const code = typeof authErr?.code === 'string' ? authErr.code : 'unauthenticated';
    const message =
      status >= 500
        ? authErr.message || 'Authentication verification failed.'
        : authErr.message || 'Authentication required.';
    res.status(status).json({ error: code, message });
  };

  /**
   * Requires a cryptographically verified, unexpired, email-verified Firebase ID token.
   */
  const requireAuth = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const identity = await verifyFirebaseIdToken(token, {
        projectId: options.projectId,
        certProvider: options.certProvider,
        nowSecFn: options.nowSecFn,
        requireEmailVerified: true,
      });
      req.authContext = {
        identity,
        membership: null,
        pharmacyId: null,
        isPlatformAdmin: false,
      };
      next();
    } catch (err) {
      sendAuthError(res, err);
    }
  };

  /**
   * Requires active pharmacy membership (or platform admin) in the requested pharmacyId.
   * Rejects missing/invalid pharmacyId, missing membership, inactive status, or tenant mismatch.
   */
  const requirePharmacyAccess = (accessOpts: {
    allowedRoles?: VerifiedPharmacyRole[];
    allowPlatformAdmin?: boolean;
    optionalPharmacy?: boolean;
    bypassCache?: boolean;
  }) => {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const ctx = req.authContext;
        if (!ctx) {
          throw makeAuthError(401, 'unauthenticated', 'Authentication required.');
        }

        const pharmacyId = extractValidatedPharmacyId(req);
        if (!pharmacyId) {
          if (accessOpts.optionalPharmacy) {
            next();
            return;
          }
          throw makeAuthError(400, 'pharmacy-id-required', 'A valid pharmacyId is required.');
        }

        const membership = await options.membershipResolver.getMembership(ctx.identity, pharmacyId, {
          bypassCache: accessOpts.bypassCache,
        });

        const hasActiveMember = Boolean(
          membership &&
            membership.pharmacyId === pharmacyId &&
            membership.uid === ctx.identity.uid &&
            membership.status === 'active'
        );

        const roleAllowed =
          hasActiveMember &&
          (!accessOpts.allowedRoles || accessOpts.allowedRoles.includes(membership!.role));

        if (roleAllowed) {
          ctx.membership = membership;
          ctx.pharmacyId = pharmacyId;
          next();
          return;
        }

        if (accessOpts.allowPlatformAdmin) {
          const isAdmin = await options.membershipResolver.isPlatformAdmin(ctx.identity, {
            bypassCache: accessOpts.bypassCache,
          });
          if (isAdmin) {
            ctx.isPlatformAdmin = true;
            ctx.pharmacyId = pharmacyId;
            next();
            return;
          }
        }

        if (!membership) {
          throw makeAuthError(403, 'not-a-member', 'You do not have access to this pharmacy.');
        }
        if (membership.status !== 'active') {
          throw makeAuthError(403, 'membership-inactive', 'Your pharmacy membership is not active.');
        }
        throw makeAuthError(403, 'insufficient-role', 'Your role does not permit this action.');
      } catch (err) {
        sendAuthError(res, err);
      }
    };
  };

  return {
    requireAuth,
    requirePharmacyMember: requirePharmacyAccess({
      allowedRoles: ['owner'],
      allowPlatformAdmin: true,
    }),
    requireOptionalPharmacyMember: requirePharmacyAccess({
      allowedRoles: ['owner'],
      allowPlatformAdmin: true,
      optionalPharmacy: true,
    }),
    requirePharmacyOwnerOrAdmin: (bypassCache = false) =>
      requirePharmacyAccess({
        allowedRoles: ['owner'],
        allowPlatformAdmin: true,
        bypassCache,
      }),
  };
}
