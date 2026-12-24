import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { createApp, loadFirebaseRuntimeConfig } from './app.ts';
import { AiControlsManager } from './aiControls.ts';
import type { GoogleCertProvider, MembershipResolver, VerifiedMembership } from './auth.ts';
import { BoundedLruCache } from './security.ts';

const PROJECT_ID = 'demo-medicalzen-sec';
const DB_ID = 'demo-sec-db';
const NOW_SEC = 1_800_000_000;

const keys = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

function makeToken(uid: string, overrides: Record<string, unknown> = {}): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'k1' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      auth_time: NOW_SEC - 60,
      iat: NOW_SEC - 30,
      exp: NOW_SEC + 3600,
      sub: uid,
      email: `${uid}@synthetic.test`,
      email_verified: true,
      ...overrides,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${signer.sign(keys.privateKey).toString('base64url')}`;
}

const certProvider: GoogleCertProvider = {
  async getCerts() {
    return { k1: keys.publicKey };
  },
};

const rawMembershipTable: Record<
  string,
  { pharmacyId: string; uid: string; role: string; status: string; allowedBranchIds: string[] | null }
> = {
  'ph_alpha:uid_owner': { pharmacyId: 'ph_alpha', uid: 'uid_owner', role: 'owner', status: 'active', allowedBranchIds: null },
  'ph_alpha:uid_pharmacist': { pharmacyId: 'ph_alpha', uid: 'uid_pharmacist', role: 'pharmacist', status: 'active', allowedBranchIds: ['br_1'] },
  'ph_alpha:uid_cashier': { pharmacyId: 'ph_alpha', uid: 'uid_cashier', role: 'cashier', status: 'active', allowedBranchIds: ['br_1'] },
  'ph_alpha:uid_inactive': { pharmacyId: 'ph_alpha', uid: 'uid_inactive', role: 'owner', status: 'suspended', allowedBranchIds: null },
  'ph_beta:uid_beta_owner': { pharmacyId: 'ph_beta', uid: 'uid_beta_owner', role: 'owner', status: 'active', allowedBranchIds: null },
};

const membershipResolver: MembershipResolver = {
  async getMembership(identity, pharmacyId) {
    const rec = rawMembershipTable[`${pharmacyId}:${identity.uid}`];
    if (!rec || rec.role !== 'owner') return null;
    return rec as VerifiedMembership;
  },
  async isPlatformAdmin(identity) {
    return (
      identity.emailVerified === true &&
      identity.uid === 'uid_platform_admin' &&
      identity.email.toLowerCase() === 'uid_platform_admin@synthetic.test'
    );
  },
};

async function startTestServer(overrides?: { rateLimitScale?: number; allowedOrigins?: Set<string> }) {
  const aiControls = new AiControlsManager(null);
  const { app, finalizeErrorHandlers } = createApp({
    projectId: PROJECT_ID,
    databaseId: DB_ID,
    certProvider,
    membershipResolver,
    aiControls,
    nowSecFn: () => NOW_SEC,
    rateLimitScale: overrides?.rateLimitScale ?? 1,
    allowedOrigins: overrides?.allowedOrigins ?? new Set(['https://allowed.medicalzen.test']),
    catalogLoader: async () => {},
    catalogService: {
      getStats: () => ({ totalCount: 253973, activeCount: 250000, ready: true }),
      searchRanked: ((q: string) => ({
        confidence: 'high',
        requiresConfirmation: false,
        warnings: [],
        candidates: q
          ? [
              {
                score: 0.95,
                confidence: 'high',
                warnings: [],
                reasons: ['Exact match'],
                brandStem: 'dolo',
                record: {
                  id: 'ref_1',
                  brandName: 'Dolo 650',
                  brandNameLower: 'dolo 650',
                  brandStem: 'dolo',
                  genericSalt: 'Paracetamol',
                  strength: '650 mg',
                  dosageForm: 'tablet',
                  manufacturer: 'Micro Labs',
                  packSize: '15 tablets',
                  unitsPerPack: 15,
                  mrp: 30,
                  category: 'Allopathy',
                  isDiscontinued: false,
                },
              },
            ]
          : [],
      })) as any,
      matchBrand: () => null,
    },
    externalBarcodeLookup: async (barcode, opts) => ({
      found: true,
      source: 'synthetic_stub',
      barcode,
      aiAllowed: opts.allowAiSearch,
    }),
    aiRunners: {
      identifyFromPhoto: (async (_body: unknown, pharmacyId: string | undefined) => ({
        status: 200,
        body: { ok: true, pharmacyId, source: 'synthetic_ocr' },
      })) as any,
      catalogueAssist: (async (_body: unknown, pharmacyId: string | undefined) => ({
        status: 200,
        body: { ok: true, pharmacyId, aiUsed: false },
      })) as any,
      transcribeSearch: (async (_body: unknown, pharmacyId: string | undefined) => ({
        status: 200,
        body: { ok: true, pharmacyId, transcript: 'dolo 650' },
      })) as any,
      insights: (async (_body: unknown, pharmacyId: string | undefined) => ({
        status: 200,
        body: { ok: true, pharmacyId, aiUsed: false },
      })) as any,
    },
  });

  app.get('/i/sample-token', (_req, res) => {
    res.type('text/plain').send('share-page-ok');
  });
  app.get('/test-boom', () => {
    throw new Error('SECRET_INTERNAL_PATH=/app/secret/key.pem');
  });
  finalizeErrorHandlers();

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

test('Express security headers, disabled x-powered-by, privacy headers on /i/*, and CORS enforcement', async () => {
  const srv = await startTestServer();
  try {
    // Public read-only stats endpoint works without auth
    const statsRes = await fetch(`${srv.baseUrl}/api/catalog/stats`);
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.headers.get('x-powered-by'), null);
    assert.equal(statsRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(statsRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(statsRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(statsRes.headers.get('x-ratelimit-scope'), 'per-instance');
    const statsJson = (await statsRes.json()) as { totalCount: number };
    assert.equal(statsJson.totalCount, 253973);

    // /i/* privacy headers
    const shareRes = await fetch(`${srv.baseUrl}/i/sample-token`);
    assert.equal(shareRes.status, 200);
    assert.equal(shareRes.headers.get('referrer-policy'), 'no-referrer');
    assert.match(shareRes.headers.get('cache-control') || '', /no-store/);
    assert.equal(shareRes.headers.get('x-robots-tag'), 'noindex, nofollow');

    // Disallowed cross-origin rejected
    const badCors = await fetch(`${srv.baseUrl}/api/catalog/stats`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(badCors.status, 403);
    assert.equal(badCors.headers.get('access-control-allow-origin'), null);

    // Allowed origin echoed cleanly (never wildcard *)
    const goodCors = await fetch(`${srv.baseUrl}/api/catalog/stats`, {
      headers: { Origin: 'https://allowed.medicalzen.test' },
    });
    assert.equal(goodCors.status, 200);
    assert.equal(goodCors.headers.get('access-control-allow-origin'), 'https://allowed.medicalzen.test');

    // Unknown /api route returns JSON 404
    const notFoundRes = await fetch(`${srv.baseUrl}/api/does-not-exist`);
    assert.equal(notFoundRes.status, 404);
    const nfJson = (await notFoundRes.json()) as { error: string };
    assert.equal(nfJson.error, 'not-found');
  } finally {
    await srv.close();
  }
});

test('All protected /api/* routes reject missing, malformed, and expired tokens with 401', async () => {
  const srv = await startTestServer();
  const expiredToken = makeToken('uid_owner', { exp: NOW_SEC - 60 });
  const unverifiedToken = makeToken('uid_owner', { email_verified: false });

  try {
    const protectedRequests: Array<{ method: string; path: string; body?: string }> = [
      { method: 'GET', path: '/api/catalog/search?q=dolo' },
      { method: 'POST', path: '/api/catalog/matchBrand', body: JSON.stringify({ brandName: 'Dolo' }) },
      { method: 'POST', path: '/api/lookupExternalBarcode', body: JSON.stringify({ barcode: '8901234567890' }) },
      { method: 'POST', path: '/api/lookupBarcode', body: JSON.stringify({ barcode: '8901234567890' }) },
      { method: 'POST', path: '/api/identifyFromPhoto', body: JSON.stringify({ pharmacyId: 'ph_alpha' }) },
      { method: 'POST', path: '/api/ai/catalogue-assist', body: JSON.stringify({ pharmacyId: 'ph_alpha' }) },
      { method: 'POST', path: '/api/ai/transcribe-search', body: JSON.stringify({ pharmacyId: 'ph_alpha' }) },
      { method: 'POST', path: '/api/ai/insights', body: JSON.stringify({ pharmacyId: 'ph_alpha' }) },
      { method: 'GET', path: '/api/ai/usage?pharmacyId=ph_alpha' },
      { method: 'POST', path: '/api/ai/controls', body: JSON.stringify({ pharmacyId: 'ph_alpha', maxDailyCalls: 50 }) },
    ];

    for (const r of protectedRequests) {
      const noAuth = await fetch(`${srv.baseUrl}${r.path}`, {
        method: r.method,
        headers: r.body ? { 'Content-Type': 'application/json' } : undefined,
        body: r.body,
      });
      assert.equal(noAuth.status, 401, `${r.method} ${r.path} must reject missing token`);

      const badAuth = await fetch(`${srv.baseUrl}${r.path}`, {
        method: r.method,
        headers: {
          Authorization: 'Bearer invalid.jwt.tokenvalue1234567890',
          ...(r.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: r.body,
      });
      assert.equal(badAuth.status, 401, `${r.method} ${r.path} must reject invalid token`);

      const expAuth = await fetch(`${srv.baseUrl}${r.path}`, {
        method: r.method,
        headers: {
          Authorization: `Bearer ${expiredToken}`,
          ...(r.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: r.body,
      });
      assert.equal(expAuth.status, 401, `${r.method} ${r.path} must reject expired token`);

      const unvAuth = await fetch(`${srv.baseUrl}${r.path}`, {
        method: r.method,
        headers: {
          Authorization: `Bearer ${unverifiedToken}`,
          ...(r.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: r.body,
      });
      assert.equal(unvAuth.status, 403, `${r.method} ${r.path} must reject unverified email`);
    }
  } finally {
    await srv.close();
  }
});

test('Pharmacy membership, inactive status, cross-tenant, and role boundaries enforced server-side', async () => {
  const srv = await startTestServer();
  const ownerToken = makeToken('uid_owner');
  const pharmacistToken = makeToken('uid_pharmacist');
  const cashierToken = makeToken('uid_cashier');
  const inactiveToken = makeToken('uid_inactive');
  const otherOwnerToken = makeToken('uid_beta_owner');
  const adminToken = makeToken('uid_platform_admin');

  try {
    // Cross-tenant rejected (beta owner accessing alpha pharmacy)
    const crossTenant = await fetch(`${srv.baseUrl}/api/ai/catalogue-assist`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${otherOwnerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pharmacyId: 'ph_alpha', name: 'Dolo' }),
    });
    assert.equal(crossTenant.status, 403);

    // Inactive/suspended membership rejected
    const suspended = await fetch(`${srv.baseUrl}/api/identifyFromPhoto`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${inactiveToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pharmacyId: 'ph_alpha' }),
    });
    assert.equal(suspended.status, 403);

    // Legacy Pharmacist & Cashier accounts rejected from ALL pharmacy endpoints (controls, usage, insights, catalogue-assist)
    for (const token of [cashierToken, pharmacistToken]) {
      const ctrlRes = await fetch(`${srv.baseUrl}/api/ai/controls`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pharmacyId: 'ph_alpha', maxDailyCalls: 10 }),
      });
      assert.equal(ctrlRes.status, 403);

      const usageRes = await fetch(`${srv.baseUrl}/api/ai/usage?pharmacyId=ph_alpha`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(usageRes.status, 403);

      const insightsRes = await fetch(`${srv.baseUrl}/api/ai/insights`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pharmacyId: 'ph_alpha' }),
      });
      assert.equal(insightsRes.status, 403);

      const assistRes = await fetch(`${srv.baseUrl}/api/ai/catalogue-assist`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pharmacyId: 'ph_alpha', name: 'Dolo 650' }),
      });
      assert.equal(assistRes.status, 403);
    }

    // Barcode lookup without pharmacyId works for signed-in user WITHOUT enabling AI Search grounding
    const personalBarcode = await fetch(`${srv.baseUrl}/api/lookupExternalBarcode`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${otherOwnerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ barcode: '8901234567890' }),
    });
    assert.equal(personalBarcode.status, 200);
    const pbJson = (await personalBarcode.json()) as { aiAllowed: boolean };
    assert.equal(pbJson.aiAllowed, false);

    // Barcode lookup with active pharmacy membership enables AI search path (quota-gated)
    const memberBarcode = await fetch(`${srv.baseUrl}/api/lookupExternalBarcode`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ barcode: '8901234567890', pharmacyId: 'ph_alpha' }),
    });
    assert.equal(memberBarcode.status, 200);
    const mbJson = (await memberBarcode.json()) as { aiAllowed: boolean };
    assert.equal(mbJson.aiAllowed, true);

    // Conflicting pharmacyId in query vs body rejected with 400
    const mismatch = await fetch(`${srv.baseUrl}/api/ai/controls?pharmacyId=ph_beta`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pharmacyId: 'ph_alpha', maxDailyCalls: 25 }),
    });
    assert.equal(mismatch.status, 400);

    // Owner succeeds on usage, insights, and controls
    const ownerCtrl = await fetch(`${srv.baseUrl}/api/ai/controls`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pharmacyId: 'ph_alpha', maxDailyCalls: 50 }),
    });
    assert.equal(ownerCtrl.status, 200);

    const ownerUsage = await fetch(`${srv.baseUrl}/api/ai/usage?pharmacyId=ph_alpha`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerUsage.status, 200);

    // Platform admin succeeds on owner-level endpoint
    const adminUsage = await fetch(`${srv.baseUrl}/api/ai/usage?pharmacyId=ph_alpha`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminUsage.status, 200);

    // Platform admin status endpoint enforces strict UID + verified email check
    const adminStatusOk = await fetch(`${srv.baseUrl}/api/auth/platform-admin-status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminStatusOk.status, 200);
    const adminStatusOkJson = (await adminStatusOk.json()) as { isPlatformAdmin: boolean; role: string | null };
    assert.equal(adminStatusOkJson.isPlatformAdmin, true);
    assert.equal(adminStatusOkJson.role, 'SUPER_ADMIN');

    const ownerAdminStatus = await fetch(`${srv.baseUrl}/api/auth/platform-admin-status`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(ownerAdminStatus.status, 200);
    const ownerAdminJson = (await ownerAdminStatus.json()) as { isPlatformAdmin: boolean; role: string | null };
    assert.equal(ownerAdminJson.isPlatformAdmin, false);
    assert.equal(ownerAdminJson.role, null);

    // Authenticated search succeeds for pharmacy owner
    const searchRes = await fetch(`${srv.baseUrl}/api/catalog/search?q=dolo`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(searchRes.status, 200);
  } finally {
    await srv.close();
  }
});

test('Malformed JSON (400), oversized body (413), rate limiting (429), and sanitized errors work', async () => {
  const srv = await startTestServer({ rateLimitScale: 0.05 });
  const ownerToken = makeToken('uid_owner');
  try {
    // Malformed JSON -> sanitized JSON 400
    const badJson = await fetch(`${srv.baseUrl}/api/catalog/matchBrand`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: '{bad json',
    });
    assert.equal(badJson.status, 400);
    const bjBody = (await badJson.json()) as { error: string; stack?: string };
    assert.equal(bjBody.error, 'invalid-json');
    assert.equal(bjBody.stack, undefined);

    // Oversized body on 16kb route -> sanitized JSON 413
    const hugeBody = JSON.stringify({ brandName: 'A'.repeat(25_000) });
    const tooLarge = await fetch(`${srv.baseUrl}/api/catalog/matchBrand`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: hugeBody,
    });
    assert.equal(tooLarge.status, 413);
    const tlBody = (await tooLarge.json()) as { error: string };
    assert.equal(tlBody.error, 'payload-too-large');

    // Rate limiting triggers 429 cleanly with Retry-After header
    const r1 = await fetch(`${srv.baseUrl}/api/catalog/stats`);
    const r2 = await fetch(`${srv.baseUrl}/api/catalog/stats`);
    const r3 = await fetch(`${srv.baseUrl}/api/catalog/stats`);
    const r4 = await fetch(`${srv.baseUrl}/api/catalog/stats`);
    assert.ok([r1.status, r2.status, r3.status, r4.status].includes(429));
    const limitedRes = [r1, r2, r3, r4].find((r) => r.status === 429)!;
    assert.ok(Number(limitedRes.headers.get('retry-after')) >= 1);

    // Unhandled internal error never leaks secrets, paths, or stack traces
    const boomRes = await fetch(`${srv.baseUrl}/test-boom`);
    assert.equal(boomRes.status, 500);
    const boomJson = (await boomRes.json()) as { error: string; message: string; stack?: string };
    assert.equal(boomJson.error, 'internal');
    assert.equal(boomJson.stack, undefined);
    assert.equal(JSON.stringify(boomJson).includes('SECRET_INTERNAL_PATH'), false);
    assert.equal(JSON.stringify(boomJson).includes('key.pem'), false);
  } finally {
    await srv.close();
  }
});

test('BoundedLruCache enforces maximum capacity and evicts least-recently-used entry', () => {
  const cache = new BoundedLruCache<number>(2);
  cache.set('a', 1, 60_000, 1_000);
  cache.set('b', 2, 60_000, 1_000);
  assert.equal(cache.get('a', 1_000), 1); // Refresh 'a'
  cache.set('c', 3, 60_000, 1_000); // Evicts 'b'
  assert.equal(cache.size, 2);
  assert.equal(cache.get('b', 1_000), undefined);
  assert.equal(cache.get('a', 1_000), 1);
  assert.equal(cache.get('c', 1_000), 3);
});

test('GET /api/health exposes non-sensitive project and database alignment info', async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.deepEqual(body, {
      ok: true,
      projectId: PROJECT_ID,
      firestoreDatabaseId: DB_ID,
    });
  } finally {
    await srv.close();
  }
});

test('loadFirebaseRuntimeConfig rejects conflicting FIREBASE_PROJECT_ID and FIRESTORE_DATABASE_ID overrides', () => {
  assert.throws(
    () =>
      loadFirebaseRuntimeConfig({
        FIREBASE_PROJECT_ID: 'stale-previous-project',
      }),
    /projectId mismatch/
  );
  assert.throws(
    () =>
      loadFirebaseRuntimeConfig({
        FIRESTORE_DATABASE_ID: '(default)',
      }),
    /firestoreDatabaseId mismatch/
  );
  const valid = loadFirebaseRuntimeConfig({});
  assert.ok(valid.projectId.length > 0);
  assert.ok(valid.firestoreDatabaseId.length > 0);
});
