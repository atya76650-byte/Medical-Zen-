import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUserProfileSyncKey,
  buildUserProfileUpdateFields,
  normalizeUserProfileFields,
} from './userProfile.ts';

test('normalizeUserProfileFields normalizes verified user arrival payload', () => {
  const normalized = normalizeUserProfileFields({
    uid: 'Sg8twyrT9gQ5DrrDOD5eBxW5QTD3',
    email: 'FrustratedAditya002@GMAIL.com ',
    emailVerified: true,
    displayName: '  Aditya Sharma  ',
    photoURL: 'https://lh3.googleusercontent.com/avatar.png',
    providerIds: ['google.com', 'password', 'google.com', '', null],
    activePharmacyId: '0PG6bQyZYW4QtxrHIPC0',
    activeRole: 'owner',
  });

  assert.ok(normalized);
  assert.equal(normalized.uid, 'Sg8twyrT9gQ5DrrDOD5eBxW5QTD3');
  assert.equal(normalized.email, 'frustratedaditya002@gmail.com');
  assert.equal(normalized.emailVerified, true);
  assert.equal(normalized.displayName, 'Aditya Sharma');
  assert.equal(normalized.photoURL, 'https://lh3.googleusercontent.com/avatar.png');
  assert.deepEqual(normalized.providerIds, ['google.com', 'password']);
  assert.equal(normalized.activePharmacyId, '0PG6bQyZYW4QtxrHIPC0');
  assert.equal(normalized.activeRole, 'owner');
});

test('normalizeUserProfileFields rejects unverified users and invalid photoURL or orphaned role', () => {
  assert.equal(
    normalizeUserProfileFields({
      uid: 'u1',
      email: 'user@example.com',
      emailVerified: false,
    }),
    null
  );

  const withoutPharmacy = normalizeUserProfileFields({
    uid: 'u2',
    email: 'newuser@example.com',
    emailVerified: true,
    displayName: '   ',
    photoURL: 'javascript:alert(1)',
    providerIds: Array.from({ length: 15 }, (_, i) => `provider_${i}`),
    activePharmacyId: null,
    activeRole: 'owner',
  });

  assert.ok(withoutPharmacy);
  assert.equal(withoutPharmacy.displayName, null);
  assert.equal(withoutPharmacy.photoURL, null);
  assert.equal(withoutPharmacy.providerIds.length, 10);
  assert.equal(withoutPharmacy.activePharmacyId, null);
  assert.equal(withoutPharmacy.activeRole, null);
});

test('buildUserProfileUpdateFields omits immutable uid/email, accepts owner, and strips legacy roles', () => {
  const a = normalizeUserProfileFields({
    uid: 'u3',
    email: 'owner@example.com',
    emailVerified: true,
    providerIds: ['password'],
    activePharmacyId: null,
    activeRole: null,
  })!;
  const b = normalizeUserProfileFields({
    uid: 'u3',
    email: 'owner@example.com',
    emailVerified: true,
    providerIds: ['password'],
    activePharmacyId: 'ph_1',
    activeRole: 'owner',
  })!;
  const c = normalizeUserProfileFields({
    uid: 'u4',
    email: 'staff@example.com',
    emailVerified: true,
    providerIds: ['password'],
    activePharmacyId: 'ph_1',
    activeRole: 'pharmacist',
  })!;

  assert.notEqual(buildUserProfileSyncKey(a), buildUserProfileSyncKey(b));
  const patch = buildUserProfileUpdateFields(b);
  assert.equal('uid' in patch, false);
  assert.equal('email' in patch, false);
  assert.equal(patch.activePharmacyId, 'ph_1');
  assert.equal(patch.activeRole, 'owner');
  assert.equal(c.activeRole, null);
});
