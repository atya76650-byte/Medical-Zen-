import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeCustomerUpsertPlan,
  normalizeUpsertCustomerInput,
} from './customerUpsert.ts';
import { BackendCallError } from './callableErrors.ts';

const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');
const FUTURE_EXP_MS = Date.parse('2027-06-15T10:00:00.000Z');

test('normalizeUpsertCustomerInput normalizes Indian phone, GSTIN, and optional strings', () => {
  const res = normalizeUpsertCustomerInput({
    pharmacyId: 'pharm_1',
    name: '  Riya Verma  ',
    phone: '098765-43210',
    email: ' riya@example.com ',
    address: ' ',
    gstin: '27aabcu9603r1zm',
    creditLimitPaise: 50000,
    notes: ' Regular patient ',
  });

  assert.equal(res.name, 'Riya Verma');
  assert.equal(res.phone, '+919876543210');
  assert.equal(res.email, 'riya@example.com');
  assert.equal(res.address, null);
  assert.equal(res.gstin, '27AABCU9603R1ZM');
  assert.equal(res.creditLimitPaise, 50000);
  assert.equal(res.notes, 'Regular patient');
  assert.equal(res.status, 'active');

  assert.throws(
    () =>
      normalizeUpsertCustomerInput({
        pharmacyId: 'pharm_1',
        name: 'A',
        phone: '9876543210',
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'invalid-argument'
  );

  assert.throws(
    () =>
      normalizeUpsertCustomerInput({
        pharmacyId: 'pharm_1',
        name: 'Asha',
        phone: '12345',
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'invalid-argument'
  );

  assert.throws(
    () =>
      normalizeUpsertCustomerInput({
        pharmacyId: 'pharm_1',
        name: 'Asha',
        phone: '9876543210',
        gstin: 'BADGSTIN',
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'invalid-argument'
  );
});

test('computeCustomerUpsertPlan deduplicates on create and rejects collision on edit', () => {
  const dedup = computeCustomerUpsertPlan({
    payload: {
      pharmacyId: 'pharm_1',
      name: 'New Name',
      phone: '+91 98765 43210',
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
    existing: null,
    duplicateMatches: [{ id: 'cust_existing', name: 'Existing Patient' }],
    nowMs: NOW_MS,
  });

  assert.deepEqual(dedup, {
    action: 'deduplicated',
    customerId: 'cust_existing',
    normalisedPhone: '+919876543210',
  });

  assert.throws(
    () =>
      computeCustomerUpsertPlan({
        payload: {
          pharmacyId: 'pharm_1',
          customerId: 'cust_1',
          name: 'Renamed',
          phone: '9876543210',
        },
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
        existing: { customerId: 'cust_1', pharmacyId: 'pharm_1', status: 'active' },
        duplicateMatches: [{ id: 'cust_other', name: 'Existing Patient' }],
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'failed-precondition'
  );
});

test('computeCustomerUpsertPlan rejects legacy cashier/pharmacist roles and preserves existing credit limit for owner', () => {
  for (const legacyRole of ['cashier', 'pharmacist'] as const) {
    assert.throws(
      () =>
        computeCustomerUpsertPlan({
          payload: {
            pharmacyId: 'pharm_1',
            name: 'Customer',
            phone: '9876543210',
          },
          member: { status: 'active', role: legacyRole },
          pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
          existing: null,
          duplicateMatches: [],
          nowMs: NOW_MS,
        }),
      (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
    );
  }

  const ownerEdit = computeCustomerUpsertPlan({
    payload: {
      pharmacyId: 'pharm_1',
      customerId: 'cust_1',
      name: 'Customer Updated',
      phone: '9876543210',
      creditLimitPaise: undefined,
      status: 'active',
    },
    member: { status: 'active', role: 'owner' },
    pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
    existing: {
      customerId: 'cust_1',
      pharmacyId: 'pharm_1',
      creditLimitPaise: 50000,
      status: 'active',
    },
    duplicateMatches: [{ id: 'cust_1', name: 'Old Name' }],
    nowMs: NOW_MS,
  });

  assert.equal(ownerEdit.action, 'update');
  if (ownerEdit.action === 'update') {
    assert.equal(ownerEdit.fields.creditLimitPaise, 50000);
    assert.equal(ownerEdit.fields.name, 'Customer Updated');
  }
});

test('computeCustomerUpsertPlan enforces tenant isolation and subscription status', () => {
  assert.throws(
    () =>
      computeCustomerUpsertPlan({
        payload: {
          pharmacyId: 'pharm_1',
          customerId: 'cust_other_pharm',
          name: 'Customer',
          phone: '9876543210',
        },
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'active', membershipExpiresAt: FUTURE_EXP_MS },
        existing: { customerId: 'cust_other_pharm', pharmacyId: 'pharm_2', status: 'active' },
        duplicateMatches: [],
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'permission-denied'
  );

  assert.throws(
    () =>
      computeCustomerUpsertPlan({
        payload: {
          pharmacyId: 'pharm_1',
          name: 'Customer',
          phone: '9876543210',
        },
        member: { status: 'active', role: 'owner' },
        pharmacy: { subscriptionStatus: 'expired', membershipExpiresAt: FUTURE_EXP_MS },
        existing: null,
        duplicateMatches: [],
        nowMs: NOW_MS,
      }),
    (err: unknown) => err instanceof BackendCallError && err.code === 'subscription_inactive'
  );
});

test('firestore.rules allows validated customer create and profile update while protecting ledger counters', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  assert.equal(/\blet\s+[a-zA-Z_]/.test(rules), false, 'firestore.rules must not contain let bindings');
  assert.match(rules, /function isValidNewCustomer\(/);
  assert.match(rules, /function isValidCustomerProfileUpdate\(/);
  assert.match(rules, /match \/customers\/\{customerId\}[\s\S]*?allow create:/);
  assert.match(rules, /match \/customers\/\{customerId\}[\s\S]*?isValidCustomerProfileUpdate\(/);
  assert.match(rules, /match \/customers\/\{customerId\}[\s\S]*?allow delete: if false;/);

  const salesRepoPath = path.resolve(process.cwd(), 'src/services/repositories/salesRepository.ts');
  const salesRepo = fs.readFileSync(salesRepoPath, 'utf8');
  assert.match(salesRepo, /'upsertCustomer',\s*payload,\s*\{\s*silent:\s*true\s*\}/);
});
