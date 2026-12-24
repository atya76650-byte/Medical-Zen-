import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCanonicalOwnerMembershipDoc,
  buildInitialSettingsDoc,
  canSelfHealOwnerMembership,
  getCanonicalMembershipId,
  hasCanonicalActiveMembership,
  normalizeInvoicePrefix,
  selectActiveMembership,
  shouldWaitForPharmacyDoc,
} from './canonicalOwner';
import type { Membership } from '../types/pharmacy';

const makeMem = (overrides: Partial<Membership>): Membership => ({
  id: 'ph1_u1',
  pharmacyId: 'ph1',
  uid: 'u1',
  email: 'owner@example.com',
  role: 'owner',
  status: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

test('selectActiveMembership prefers canonical {pharmacyId}_{uid} document', () => {
  const randomDoc = makeMem({ id: 'randomAutoId123' });
  const canonicalDoc = makeMem({ id: 'ph1_u1' });
  const picked = selectActiveMembership([randomDoc, canonicalDoc], 'ph1', 'u1');
  assert.equal(picked?.id, 'ph1_u1');
});

test('hasCanonicalActiveMembership detects manual auto-ID membership mismatch', () => {
  const randomDoc = makeMem({ id: 'manualConsoleAutoId' });
  assert.equal(hasCanonicalActiveMembership([randomDoc], 'ph1', 'u1'), false);
  assert.equal(
    hasCanonicalActiveMembership([randomDoc, makeMem({ id: 'ph1_u1' })], 'ph1', 'u1'),
    true
  );
});

test('canSelfHealOwnerMembership requires verified matching ownerUid and ownerEmail (when present)', () => {
  assert.equal(
    canSelfHealOwnerMembership(
      { pharmacyId: 'ph1', ownerUid: 'u1', ownerEmail: 'owner@example.com' },
      { uid: 'u1', email: 'OWNER@Example.com', emailVerified: true }
    ),
    true
  );
  assert.equal(
    canSelfHealOwnerMembership(
      { pharmacyId: 'ph1', ownerUid: 'u1', ownerEmail: 'other@example.com' },
      { uid: 'u1', email: 'owner@example.com', emailVerified: true }
    ),
    false
  );
  assert.equal(
    canSelfHealOwnerMembership(
      { pharmacyId: 'ph1', ownerUid: 'u_other', ownerEmail: 'owner@example.com' },
      { uid: 'u1', email: 'owner@example.com', emailVerified: true }
    ),
    false
  );
  assert.equal(
    canSelfHealOwnerMembership(
      { pharmacyId: 'ph1', ownerUid: '', ownerEmail: 'Owner@Example.com' },
      { uid: 'u1', email: 'owner@example.com', emailVerified: true }
    ),
    false
  );
  assert.equal(
    canSelfHealOwnerMembership(
      { pharmacyId: 'ph1', ownerUid: 'u1', ownerEmail: 'owner@example.com' },
      { uid: 'u1', email: 'owner@example.com', emailVerified: false }
    ),
    false
  );
});

test('buildCanonicalOwnerMembershipDoc and buildInitialSettingsDoc normalize keys and prefix', () => {
  const m = buildCanonicalOwnerMembershipDoc('ph1', 'u1', ' Owner@Example.COM ', 'TS');
  assert.equal(m.id, getCanonicalMembershipId('ph1', 'u1'));
  assert.equal(m.email, 'owner@example.com');
  assert.equal(m.role, 'owner');
  assert.equal(m.status, 'active');

  assert.equal(normalizeInvoicePrefix('mz'), 'MZ');
  assert.equal(normalizeInvoicePrefix('1'), 'MZ');
  const s = buildInitialSettingsDoc('ph1', 'bad!', 'u1', 'TS');
  assert.equal(s.invoicePrefix, 'MZ');
  assert.equal(s.pharmacyId, 'ph1');
  assert.equal(s.updatedByUid, 'u1');

  // Strictly match firestore.rules isValidInitialSettings keys
  assert.deepEqual(Object.keys(s).sort(), [
    'defaultBranchId',
    'enableBranches',
    'expiryAlertDays',
    'invoiceBranding',
    'invoicePrefix',
    'lowStockDefaultThreshold',
    'pharmacyId',
    'requireScheduleHDetails',
    'retentionNote',
    'roundOffBill',
    'updatedAt',
    'updatedByUid',
  ]);
});

test('shouldWaitForPharmacyDoc keeps loading state until active pharmacy doc resolves', () => {
  assert.equal(
    shouldWaitForPharmacyDoc({
      membershipsLoading: true,
      activePharmacyId: null,
      hasActivePharmacyDoc: false,
      activePharmacyDocResolved: false,
      hasSyncError: false,
    }),
    true
  );
  assert.equal(
    shouldWaitForPharmacyDoc({
      membershipsLoading: false,
      activePharmacyId: 'ph1',
      hasActivePharmacyDoc: false,
      activePharmacyDocResolved: false,
      hasSyncError: false,
    }),
    true
  );
  assert.equal(
    shouldWaitForPharmacyDoc({
      membershipsLoading: false,
      activePharmacyId: 'ph1',
      hasActivePharmacyDoc: true,
      activePharmacyDocResolved: true,
      hasSyncError: false,
    }),
    false
  );
  assert.equal(
    shouldWaitForPharmacyDoc({
      membershipsLoading: false,
      activePharmacyId: 'ph1',
      hasActivePharmacyDoc: false,
      activePharmacyDocResolved: true,
      hasSyncError: false,
    }),
    false
  );
  assert.equal(
    shouldWaitForPharmacyDoc({
      membershipsLoading: false,
      activePharmacyId: 'ph1',
      hasActivePharmacyDoc: false,
      activePharmacyDocResolved: false,
      hasSyncError: true,
    }),
    false
  );
  assert.equal(
    shouldWaitForPharmacyDoc({
      membershipsLoading: false,
      activePharmacyId: null,
      hasActivePharmacyDoc: false,
      activePharmacyDocResolved: false,
      hasSyncError: false,
    }),
    false
  );
});
