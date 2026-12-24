import test from 'node:test';
import assert from 'node:assert/strict';
import { BackendCallError, mapFirebaseCallableError } from './callableErrors.ts';

const TEST_CONTEXT = {
  projectId: 'demo-medicalzen',
  region: 'asia-northeast1',
  databaseId: 'demo-db',
};

test('mapFirebaseCallableError preserves diagnostic context for bare internal errors', () => {
  const err = mapFirebaseCallableError(
    Object.assign(new Error('internal'), { code: 'functions/internal' }),
    'createPharmacy',
    TEST_CONTEXT
  );

  assert.ok(err instanceof BackendCallError);
  assert.equal(err.code, 'internal');
  assert.equal(err.diagnostics?.functionName, 'createPharmacy');
  assert.equal(err.diagnostics?.region, 'asia-northeast1');
  assert.equal(err.diagnostics?.projectId, 'demo-medicalzen');
  assert.equal(
    err.diagnostics?.endpointHint,
    'https://asia-northeast1-demo-medicalzen.cloudfunctions.net/createPharmacy'
  );
  assert.match(err.message, /createPharmacy/);
  assert.match(err.message, /asia-northeast1/);
  assert.match(err.message, /not deployed/i);
  assert.doesNotMatch(err.message, /Unable to reach the cloud service right now/i);
});

test('mapFirebaseCallableError distinguishes auth, permission, validation, not-found, and network codes', () => {
  const unauth = mapFirebaseCallableError(
    Object.assign(new Error('User must have a verified email.'), { code: 'functions/unauthenticated' }),
    'createPharmacy',
    TEST_CONTEXT
  );
  assert.equal(unauth.code, 'unauthenticated');

  const denied = mapFirebaseCallableError(
    Object.assign(new Error('Only pharmacy owners can update store settings.'), { code: 'functions/permission-denied' }),
    'updatePharmacy',
    TEST_CONTEXT
  );
  assert.equal(denied.code, 'permission-denied');

  const invalid = mapFirebaseCallableError(
    Object.assign(new Error('Invalid 6-digit pincode'), { code: 'functions/invalid-argument' }),
    'createPharmacy',
    TEST_CONTEXT
  );
  assert.equal(invalid.code, 'invalid-argument');

  const missingFn = mapFirebaseCallableError(
    Object.assign(new Error('not-found'), { code: 'functions/not-found' }),
    'createPharmacy',
    TEST_CONTEXT
  );
  assert.equal(missingFn.code, 'not-found');
  assert.match(missingFn.message, /asia-northeast1/);

  const timeout = mapFirebaseCallableError(
    Object.assign(new Error('deadline'), { code: 'functions/deadline-exceeded' }),
    'createPharmacy',
    TEST_CONTEXT
  );
  assert.equal(timeout.code, 'deadline-exceeded');
  assert.match(timeout.message, /timed out/i);

  const unavailable = mapFirebaseCallableError(
    Object.assign(new Error('unavailable'), { code: 'functions/unavailable' }),
    'createPharmacy',
    TEST_CONTEXT
  );
  assert.equal(unavailable.code, 'unavailable');
  assert.match(unavailable.message, /unavailable/i);
});

test('mapFirebaseCallableError maps subscription preconditions and redacts tokens/keys', () => {
  const suspended = mapFirebaseCallableError(
    Object.assign(new Error('subscription_suspended: Account paused'), {
      code: 'functions/failed-precondition',
    }),
    'postSale',
    TEST_CONTEXT
  );
  assert.equal(suspended.code, 'subscription_suspended');

  const leaked = mapFirebaseCallableError(
    Object.assign(
      new Error('Failed with Bearer secret_token_123 and key AIzaSyABCDEFGHIJKLMNOPQRSTUVWX123'),
      { code: 'functions/permission-denied' }
    ),
    'createPharmacy',
    TEST_CONTEXT
  );
  assert.doesNotMatch(leaked.message, /secret_token_123/);
  assert.doesNotMatch(leaked.message, /AIzaSyABCDEFGHIJKLMNOPQRSTUVWX123/);
  assert.match(leaked.message, /\[REDACTED\]/);
  assert.match(leaked.message, /\[REDACTED_KEY\]/);
});
