import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  FirestoreRestMembershipResolver,
  extractBearerToken,
  getPlatformOwnerConfig,
  isStrictPlatformOwnerMatch,
  isValidFirebaseId,
  verifyFirebaseIdToken,
  type GoogleCertProvider,
} from './auth.ts';

const TEST_PROJECT_ID = 'demo-medicalzen-auth';
const TEST_DB_ID = 'demo-db';
const NOW_SEC = 1_800_000_000;

function makeKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signJwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid: 'kid_primary' }
): string {
  const h = Buffer.from(JSON.stringify(header)).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = signer.sign(privateKeyPem).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function baseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    aud: TEST_PROJECT_ID,
    auth_time: NOW_SEC - 120,
    iat: NOW_SEC - 60,
    exp: NOW_SEC + 3600,
    sub: 'user_verified_1',
    email: 'owner@example-pharmacy.test',
    email_verified: true,
    firebase: { sign_in_provider: 'google.com' },
    ...overrides,
  };
}

const primaryKeys = makeKeyPair();
const rogueKeys = makeKeyPair();

const certProvider: GoogleCertProvider = {
  async getCerts() {
    return {
      kid_primary: primaryKeys.publicKey,
    };
  },
};

test('extractBearerToken rejects missing, non-Bearer, or malformed headers', () => {
  assert.throws(() => extractBearerToken(undefined), /required/i);
  assert.throws(() => extractBearerToken('Basic abcdefghijklmnopqrst'), /Bearer/i);
  assert.throws(() => extractBearerToken('Bearer short'), /Invalid/i);
  assert.equal(
    extractBearerToken('Bearer abcdefghijklmnopqrstuvwxyz123456'),
    'abcdefghijklmnopqrstuvwxyz123456'
  );
});

test('isValidFirebaseId rejects path traversal and special characters', () => {
  assert.equal(isValidFirebaseId('ph_valid-123'), true);
  assert.equal(isValidFirebaseId('../admins/x'), false);
  assert.equal(isValidFirebaseId('a/b'), false);
  assert.equal(isValidFirebaseId(''), false);
  assert.equal(isValidFirebaseId('a'.repeat(129)), false);
});

test('verifyFirebaseIdToken accepts valid RS256 token with required claims', async () => {
  const token = signJwt(baseClaims(), primaryKeys.privateKey);
  const identity = await verifyFirebaseIdToken(token, {
    projectId: TEST_PROJECT_ID,
    certProvider,
    nowSecFn: () => NOW_SEC,
  });
  assert.equal(identity.uid, 'user_verified_1');
  assert.equal(identity.email, 'owner@example-pharmacy.test');
  assert.equal(identity.emailVerified, true);
  assert.equal(identity.signInProvider, 'google.com');
});

test('verifyFirebaseIdToken accepts verified password sign-in and rejects unverified password or unsupported providers', async () => {
  const passwordToken = signJwt(
    baseClaims({ firebase: { sign_in_provider: 'password' } }),
    primaryKeys.privateKey
  );
  const passwordIdentity = await verifyFirebaseIdToken(passwordToken, {
    projectId: TEST_PROJECT_ID,
    certProvider,
    nowSecFn: () => NOW_SEC,
  });
  assert.equal(passwordIdentity.signInProvider, 'password');
  assert.equal(passwordIdentity.emailVerified, true);

  const unverifiedPasswordToken = signJwt(
    baseClaims({ email_verified: false, firebase: { sign_in_provider: 'password' } }),
    primaryKeys.privateKey
  );
  await assert.rejects(
    verifyFirebaseIdToken(unverifiedPasswordToken, {
      projectId: TEST_PROJECT_ID,
      certProvider,
      nowSecFn: () => NOW_SEC,
    }),
    (err: { status?: number; code?: string }) =>
      err.status === 403 && err.code === 'email-not-verified'
  );

  const anonymousToken = signJwt(
    baseClaims({ firebase: { sign_in_provider: 'anonymous' } }),
    primaryKeys.privateKey
  );
  await assert.rejects(
    verifyFirebaseIdToken(anonymousToken, {
      projectId: TEST_PROJECT_ID,
      certProvider,
      nowSecFn: () => NOW_SEC,
    }),
    (err: { status?: number; code?: string }) =>
      err.status === 403 && err.code === 'unsupported-sign-in-provider'
  );
});

test('verifyFirebaseIdToken rejects expired, tampered, wrong-issuer, wrong-audience, wrong-alg, unknown-kid, and unverified tokens', async () => {
  const expired = signJwt(baseClaims({ exp: NOW_SEC - 1 }), primaryKeys.privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(expired, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'token-expired'
  );

  const wrongSig = signJwt(baseClaims(), rogueKeys.privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(wrongSig, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'invalid-signature'
  );

  const valid = signJwt(baseClaims(), primaryKeys.privateKey);
  const [h, , s] = valid.split('.');
  const forgedPayload = Buffer.from(JSON.stringify(baseClaims({ sub: 'admin_spoof' }))).toString('base64url');
  await assert.rejects(
    verifyFirebaseIdToken(`${h}.${forgedPayload}.${s}`, {
      projectId: TEST_PROJECT_ID,
      certProvider,
      nowSecFn: () => NOW_SEC,
    }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'invalid-signature'
  );

  const wrongIss = signJwt(baseClaims({ iss: 'https://evil.example.com' }), primaryKeys.privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(wrongIss, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'invalid-issuer'
  );

  const wrongAud = signJwt(baseClaims({ aud: 'other-project' }), primaryKeys.privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(wrongAud, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'invalid-audience'
  );

  const futureIat = signJwt(baseClaims({ iat: NOW_SEC + 120 }), primaryKeys.privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(futureIat, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'invalid-iat'
  );

  const noneAlg = signJwt(baseClaims(), primaryKeys.privateKey, { alg: 'none', kid: 'kid_primary' });
  await assert.rejects(
    verifyFirebaseIdToken(noneAlg, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'invalid-token-alg'
  );

  const unknownKid = signJwt(baseClaims(), primaryKeys.privateKey, { alg: 'RS256', kid: 'kid_unknown' });
  await assert.rejects(
    verifyFirebaseIdToken(unknownKid, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 401 && err.code === 'unknown-token-key'
  );

  const unverified = signJwt(baseClaims({ email_verified: false }), primaryKeys.privateKey);
  await assert.rejects(
    verifyFirebaseIdToken(unverified, { projectId: TEST_PROJECT_ID, certProvider, nowSecFn: () => NOW_SEC }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'email-not-verified'
  );
});

test('FirestoreRestMembershipResolver parses trusted membership, rejects mismatched uid/pharmacy, and fails closed', async () => {
  const identity = await verifyFirebaseIdToken(signJwt(baseClaims(), primaryKeys.privateKey), {
    projectId: TEST_PROJECT_ID,
    certProvider,
    nowSecFn: () => NOW_SEC,
  });

  const calls: Array<{ url: string; authHeader: string | null }> = [];
  const fakeFetch: typeof fetch = async (url, init) => {
    const urlStr = String(url);
    const headers = new Headers(init?.headers);
    calls.push({ url: urlStr, authHeader: headers.get('Authorization') });

    if (urlStr.endsWith('/memberships/ph_active_user_verified_1')) {
      return new Response(
        JSON.stringify({
          fields: {
            pharmacyId: { stringValue: 'ph_active' },
            uid: { stringValue: 'user_verified_1' },
            role: { stringValue: 'owner' },
            status: { stringValue: 'active' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.endsWith('/memberships/ph_spoof_user_verified_1')) {
      return new Response(
        JSON.stringify({
          fields: {
            pharmacyId: { stringValue: 'ph_other' },
            uid: { stringValue: 'user_verified_1' },
            role: { stringValue: 'owner' },
            status: { stringValue: 'active' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.endsWith('/memberships/ph_down_user_verified_1')) {
      return new Response('unavailable', { status: 500 });
    }
    if (urlStr.endsWith('/memberships/ph_legacy_user_verified_1')) {
      return new Response(
        JSON.stringify({
          fields: {
            pharmacyId: { stringValue: 'ph_legacy' },
            uid: { stringValue: 'user_verified_1' },
            role: { stringValue: 'pharmacist' },
            status: { stringValue: 'active' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.endsWith('/admins/user_verified_1')) {
      return new Response(
        JSON.stringify({
          fields: {
            uid: { stringValue: 'user_verified_1' },
            email: { stringValue: 'owner@example-pharmacy.test' },
            role: { stringValue: 'SUPER_ADMIN' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('forbidden', { status: 403 });
  };

  const resolver = new FirestoreRestMembershipResolver({
    projectId: TEST_PROJECT_ID,
    databaseId: TEST_DB_ID,
    fetchImpl: fakeFetch,
    getPlatformOwnerConfigFn: () => null,
  });

  const m = await resolver.getMembership(identity, 'ph_active');
  assert.equal(m?.role, 'owner');
  assert.equal(m?.status, 'active');
  assert.equal(calls[0]?.authHeader, `Bearer ${identity.rawToken}`);

  const legacyRejected = await resolver.getMembership(identity, 'ph_legacy');
  assert.equal(legacyRejected, null);

  const spoof = await resolver.getMembership(identity, 'ph_spoof');
  assert.equal(spoof, null);

  const denied = await resolver.getMembership(identity, 'ph_forbidden');
  assert.equal(denied, null);

  await assert.rejects(
    resolver.getMembership(identity, 'ph_down'),
    (err: { status?: number }) => err.status === 503
  );

  // When config is unset, Super Admin fails closed
  const adminFlag = await resolver.isPlatformAdmin(identity);
  assert.equal(adminFlag, false);

  // Dual UID + verified email match passes; UID-only or email-only fails
  const strictResolver = new FirestoreRestMembershipResolver({
    projectId: TEST_PROJECT_ID,
    databaseId: TEST_DB_ID,
    fetchImpl: fakeFetch,
    getPlatformOwnerConfigFn: () => ({
      uid: 'user_verified_1',
      email: 'owner@example-pharmacy.test',
    }),
  });
  assert.equal(await strictResolver.isPlatformAdmin(identity), true);

  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'user_verified_1', email: 'wrong@example.com', emailVerified: true },
      { uid: 'user_verified_1', email: 'owner@example-pharmacy.test' }
    ),
    false
  );
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'other_uid', email: 'owner@example-pharmacy.test', emailVerified: true },
      { uid: 'user_verified_1', email: 'owner@example-pharmacy.test' }
    ),
    false
  );
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'user_verified_1', email: 'owner@example-pharmacy.test', emailVerified: false },
      { uid: 'user_verified_1', email: 'owner@example-pharmacy.test' }
    ),
    false
  );
  assert.equal(getPlatformOwnerConfig({ PLATFORM_OWNER_UID: 'u1' }), null);
  assert.deepEqual(
    getPlatformOwnerConfig({ PLATFORM_OWNER_UID: 'u1', PLATFORM_OWNER_EMAIL: 'Admin@Test.COM ' }),
    { uid: 'u1', email: 'admin@test.com' }
  );
});

test('Admin status fails closed for incomplete configuration and missing admin records', async () => {
  assert.equal(getPlatformOwnerConfig({}), null);
  assert.equal(getPlatformOwnerConfig({ PLATFORM_OWNER_EMAIL: 'admin@example.test' }), null);
  const config = { uid: 'verified_admin', email: 'admin@example.test' };
  const identity = {
    ...config, rawToken: 'unit-test-only', emailVerified: true, authTimeSec: 0,
    issuedAtSec: 0, expiresAtSec: 1, signInProvider: 'google.com',
  };
  for (const fields of [
    {}, { role: { stringValue: 'SUPER_ADMIN' } },
    { email: { stringValue: config.email } },
    { email: { stringValue: config.email }, role: { stringValue: 'owner' } },
  ]) {
    const resolver = new FirestoreRestMembershipResolver({
      projectId: TEST_PROJECT_ID, databaseId: TEST_DB_ID,
      getPlatformOwnerConfigFn: () => config,
      fetchImpl: async () => new Response(JSON.stringify({ fields }), { status: 200 }),
    });
    assert.equal(await resolver.isPlatformAdmin(identity), false);
  }
});

