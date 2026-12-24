import test from 'node:test';
import assert from 'node:assert/strict';
import { runTwoRoleMigrationAudit } from './roleMigrationAudit.ts';

test('runTwoRoleMigrationAudit classifies owners, revokes legacy staff without auto-promotion, flags conflicts, and preserves invitations', () => {
  const report = runTwoRoleMigrationAudit({
    nowIso: '2026-12-01T00:00:00.000Z',
    pharmacies: [
      {
        pharmacyId: 'ph_valid',
        name: 'Alpha Medical',
        ownerUid: 'u_owner_1',
        ownerEmail: 'owner1@example.com',
      },
      {
        pharmacyId: 'ph_no_uid',
        name: 'Legacy No UID Pharmacy',
        ownerUid: '',
        ownerEmail: 'legacy@example.com',
      },
    ],
    usersByUid: new Map([
      ['u_owner_1', { uid: 'u_owner_1', email: 'owner1@example.com', emailVerified: true }],
      ['u_pharm_1', { uid: 'u_pharm_1', email: 'pharm@example.com', emailVerified: true }],
      ['u_extra_owner', { uid: 'u_extra_owner', email: 'extra@example.com', emailVerified: true }],
    ]),
    memberships: [
      {
        id: 'ph_valid_u_owner_1',
        pharmacyId: 'ph_valid',
        uid: 'u_owner_1',
        email: 'owner1@example.com',
        role: 'owner',
        status: 'active',
      },
      {
        id: 'ph_valid_u_pharm_1',
        pharmacyId: 'ph_valid',
        uid: 'u_pharm_1',
        email: 'pharm@example.com',
        role: 'pharmacist',
        status: 'active',
      },
      {
        id: 'ph_valid_u_cashier_1',
        pharmacyId: 'ph_valid',
        uid: 'u_cashier_1',
        email: 'cashier@example.com',
        role: 'cashier',
        status: 'active',
      },
      {
        id: 'ph_valid_u_extra_owner',
        pharmacyId: 'ph_valid',
        uid: 'u_extra_owner',
        email: 'extra@example.com',
        role: 'owner',
        status: 'active',
      },
      {
        id: 'ph_no_uid_u_legacy',
        pharmacyId: 'ph_no_uid',
        uid: 'u_legacy',
        email: 'legacy@example.com',
        role: 'owner',
        status: 'active',
      },
      {
        id: 'ph_valid_u_old',
        pharmacyId: 'ph_valid',
        uid: 'u_old',
        email: 'old@example.com',
        role: 'cashier',
        status: 'removed',
      },
    ],
    invitations: [
      {
        id: 'inv_1',
        pharmacyId: 'ph_valid',
        email: 'pharm@example.com',
        role: 'pharmacist',
        status: 'pending',
      },
    ],
  });

  // Note: because ph_valid has 2 active owner docs (u_owner_1 and u_extra_owner), both active owners are flagged as duplicate_conflicting_owner for manual review!
  assert.equal(report.counts.duplicate_conflicting_owner, 2);
  assert.equal(report.counts.revoke_legacy_staff, 2);
  assert.equal(report.counts.missing_owner_uid, 1);
  assert.equal(report.counts.already_removed_or_inactive, 1);
  assert.equal(report.counts.legacy_invitation_preserved, 1);

  const pharmFinding = report.membershipFindings.find((f) => f.membershipId === 'ph_valid_u_pharm_1')!;
  assert.equal(pharmFinding.classification, 'revoke_legacy_staff');
  assert.equal(pharmFinding.recommendedAction, 'revoke_to_removed');
  assert.equal(pharmFinding.proposedPatch?.status, 'removed');

  // Re-running on clean single canonical owner is deterministic & marks valid_owner
  const cleanReport = runTwoRoleMigrationAudit({
    nowIso: '2026-12-01T00:00:00.000Z',
    pharmacies: [
      {
        pharmacyId: 'ph_valid',
        ownerUid: 'u_owner_1',
        ownerEmail: 'owner1@example.com',
      },
    ],
    usersByUid: new Map([
      ['u_owner_1', { uid: 'u_owner_1', email: 'owner1@example.com', emailVerified: true }],
    ]),
    memberships: [
      {
        id: 'ph_valid_u_owner_1',
        pharmacyId: 'ph_valid',
        uid: 'u_owner_1',
        email: 'owner1@example.com',
        role: 'owner',
        status: 'active',
      },
    ],
  });

  assert.equal(cleanReport.counts.valid_owner, 1);
  assert.equal(cleanReport.manualReviewRequiredCount, 0);
  const cleanReportSecondRun = runTwoRoleMigrationAudit({
    nowIso: '2026-12-01T00:00:00.000Z',
    pharmacies: [{ pharmacyId: 'ph_valid', ownerUid: 'u_owner_1', ownerEmail: 'owner1@example.com' }],
    usersByUid: new Map([['u_owner_1', { uid: 'u_owner_1', email: 'owner1@example.com', emailVerified: true }]]),
    memberships: [
      {
        id: 'ph_valid_u_owner_1',
        pharmacyId: 'ph_valid',
        uid: 'u_owner_1',
        email: 'owner1@example.com',
        role: 'owner',
        status: 'active',
      },
    ],
  });
  assert.deepEqual(cleanReport, cleanReportSecondRun);
});
