import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAN_CATALOG,
  checkBranchLimitForPlan,
  checkStaffLimitForPlan,
  computeAdminMembershipTransition,
  evaluateSubscriptionAccess,
  filterAdminPharmacies,
  isValidRegistrationEmail,
  mapFirebaseAuthErrorMessage,
  validateRegistrationPassword,
} from './subscription.ts';

test('evaluateSubscriptionAccess handles trial, active, date-expired, suspended, inactive, and pending_approval', () => {
  const now = Date.parse('2026-06-15T00:00:00.000Z');

  // Active trial before expiry
  const validTrial = evaluateSubscriptionAccess(
    {
      subscriptionStatus: 'trial',
      trialEndsAt: '2026-07-01T00:00:00.000Z',
    },
    now
  );
  assert.equal(validTrial.isOperational, true);
  assert.equal(validTrial.effectiveStatus, 'trial');
  assert.equal(validTrial.planId, 'trial');
  assert.equal(validTrial.blockReason, null);
  assert.equal(validTrial.daysRemaining, 16);

  // Trial past expiry date becomes non-operational even if raw status still says trial
  const expiredTrial = evaluateSubscriptionAccess(
    {
      subscriptionStatus: 'trial',
      trialEndsAt: '2026-06-01T00:00:00.000Z',
    },
    now
  );
  assert.equal(expiredTrial.isOperational, false);
  assert.equal(expiredTrial.effectiveStatus, 'expired');
  assert.equal(expiredTrial.isExpiredByDate, true);
  assert.equal(expiredTrial.blockReason, 'trial_expired');

  // An active status alone must not unlock a workspace.
  const missingExpiryActive = evaluateSubscriptionAccess(
    { subscriptionStatus: 'active' },
    now
  );
  assert.equal(missingExpiryActive.isOperational, false);
  assert.equal(missingExpiryActive.effectiveStatus, 'invalid');
  assert.equal(missingExpiryActive.blockReason, 'subscription_record_invalid');

  // Active paid plan with valid future membershipExpiresAt is operational
  const validPaid = evaluateSubscriptionAccess(
    {
      subscriptionStatus: 'active',
      planId: 'starter',
      membershipExpiresAt: '2026-07-15T00:00:00.000Z',
    },
    now
  );
  assert.equal(validPaid.isOperational, true);
  assert.equal(validPaid.effectiveStatus, 'active');

  assert.equal(evaluateSubscriptionAccess({
    subscriptionStatus: 'active', trialEndsAt: '2026-07-01T00:00:00.000Z'
  }, now).blockReason, 'subscription_record_invalid');

  // Active paid plan past membershipExpiresAt
  const lapsedPaid = evaluateSubscriptionAccess(
    {
      subscriptionStatus: 'active',
      planId: 'professional',
      membershipExpiresAt: '2026-06-14T23:59:59.000Z',
    },
    now
  );
  assert.equal(lapsedPaid.isOperational, false);
  assert.equal(lapsedPaid.effectiveStatus, 'expired');
  assert.equal(lapsedPaid.blockReason, 'subscription_expired');
  assert.equal(lapsedPaid.planId, 'professional');

  // Suspended / inactive / pending_approval
  assert.equal(
    evaluateSubscriptionAccess({ subscriptionStatus: 'suspended' }, now).blockReason,
    'subscription_suspended'
  );
  assert.equal(
    evaluateSubscriptionAccess({ subscriptionStatus: 'inactive' }, now).blockReason,
    'subscription_inactive'
  );
  assert.equal(
    evaluateSubscriptionAccess({ subscriptionStatus: 'pending_approval' }, now).blockReason,
    'subscription_pending_approval'
  );
});

test('staff invitations are disabled across all plans while branch limits enforce plan tiers', () => {
  assert.equal(checkStaffLimitForPlan('starter', 0).allowed, false);
  assert.equal(checkStaffLimitForPlan('professional', 0).allowed, false);
  assert.equal(checkStaffLimitForPlan('enterprise', 0).allowed, false);

  assert.equal(checkBranchLimitForPlan('starter', 1).allowed, false);
  assert.equal(checkBranchLimitForPlan('professional', 1).allowed, false);
  assert.equal(checkBranchLimitForPlan('enterprise', 20).allowed, true);
});

test('filterAdminPharmacies searches by name, owner email, pharmacy ID, and filters by status/plan', () => {
  const list = [
    {
      pharmacyId: 'ph_alpha',
      name: 'Shree Ganesh Medical',
      ownerEmail: 'ganesh@gmail.com',
      city: 'Pune',
      subscriptionStatus: 'active' as const,
      planId: 'professional' as const,
    },
    {
      pharmacyId: 'ph_beta',
      name: 'Apollo Care Chemists',
      ownerEmail: 'manager@apollocare.in',
      city: 'Mumbai',
      subscriptionStatus: 'suspended' as const,
      planId: 'starter' as const,
    },
    {
      pharmacyId: 'ph_gamma',
      name: 'City Health Pharmacy',
      ownerEmail: 'owner@outlook.com',
      city: 'Delhi',
      subscriptionStatus: 'trial' as const,
      effectiveStatus: 'expired' as const,
      planId: 'trial' as const,
    },
  ];

  assert.equal(filterAdminPharmacies(list, { query: 'ganesh@gmail.com' }).length, 1);
  assert.equal(filterAdminPharmacies(list, { query: 'ph_beta' })[0].pharmacyId, 'ph_beta');
  assert.equal(filterAdminPharmacies(list, { query: 'city health' })[0].pharmacyId, 'ph_gamma');
  assert.equal(filterAdminPharmacies(list, { statusFilter: 'expired' })[0].pharmacyId, 'ph_gamma');
  assert.equal(filterAdminPharmacies(list, { planFilter: 'professional' })[0].pharmacyId, 'ph_alpha');
  assert.equal(filterAdminPharmacies(list, { statusFilter: 'suspended', planFilter: 'enterprise' }).length, 0);
});

test('email/password validation allows Gmail and non-Gmail addresses and maps Firebase Auth errors', () => {
  assert.equal(isValidRegistrationEmail('new.owner@gmail.com'), true);
  assert.equal(isValidRegistrationEmail('pharmacist@customclinic.co.in'), true);
  assert.equal(isValidRegistrationEmail('not-an-email'), false);
  assert.equal(isValidRegistrationEmail('a@b'), false);

  assert.equal(validateRegistrationPassword('short'), 'Password must be at least 8 characters long.');
  assert.equal(validateRegistrationPassword('ValidPass123'), null);

  assert.match(
    mapFirebaseAuthErrorMessage({ code: 'auth/email-already-in-use' }),
    /already exists/i
  );
  assert.match(
    mapFirebaseAuthErrorMessage({ code: 'auth/invalid-credential' }),
    /Invalid email or password/i
  );
  assert.match(
    mapFirebaseAuthErrorMessage({ code: 'auth/unauthorized-domain' }),
    /Authorized domains/i
  );
  assert.match(
    mapFirebaseAuthErrorMessage({ code: 'auth/account-exists-with-different-credential' }),
    /another sign-in method/i
  );
});

test('computeAdminMembershipTransition handles activate, renew, suspend, deactivate, assign_plan, and guards', () => {
  const now = Date.parse('2026-07-01T00:00:00.000Z');
  const basePharmacy = {
    subscriptionStatus: 'trial',
    planId: 'trial',
    paymentStatus: 'trial',
    membershipStartAt: '2026-06-01T00:00:00.000Z',
    membershipExpiresAt: '2026-07-10T00:00:00.000Z',
    trialEndsAt: '2026-07-10T00:00:00.000Z',
    adminNotes: 'Initial onboarding',
  };

  // Activate transitions trial -> starter active + paid
  const activated = computeAdminMembershipTransition(
    basePharmacy,
    { action: 'activate' },
    now
  );
  assert.equal(activated.nextStatus, 'active');
  assert.equal(activated.nextPlan, 'starter');
  assert.equal(activated.nextPaymentStatus, 'paid');
  assert.equal(activated.shouldStampApproval, true);
  assert.equal(activated.nextStartIso, '2026-07-01T00:00:00.000Z');
  assert.equal(activated.nextExpiryIso, '2026-07-31T00:00:00.000Z');

  // Renew extends from current non-expired expiry (+30 days from July 10 -> Aug 9)
  const renewed = computeAdminMembershipTransition(
    { ...basePharmacy, subscriptionStatus: 'active', planId: 'professional' },
    { action: 'renew' },
    now
  );
  assert.equal(renewed.nextStatus, 'active');
  assert.equal(renewed.nextPlan, 'professional');
  assert.equal(renewed.nextExpiryIso, '2026-08-09T00:00:00.000Z');

  // Suspend sets suspendedReason and clears approval stamping
  const suspended = computeAdminMembershipTransition(
    { ...basePharmacy, subscriptionStatus: 'active', planId: 'starter' },
    { action: 'suspend', reason: 'Chargeback pending' },
    now
  );
  assert.equal(suspended.nextStatus, 'suspended');
  assert.equal(suspended.nextSuspendedReason, 'Chargeback pending');
  assert.equal(suspended.shouldStampApproval, false);

  // Reject expiry < start date
  assert.throws(
    () =>
      computeAdminMembershipTransition(
        basePharmacy,
        {
          action: 'activate',
          membershipStartAt: '2026-08-10T00:00:00.000Z',
          membershipExpiresAt: '2026-08-01T00:00:00.000Z',
        },
        now
      ),
    /on or after the start date/i
  );

  // Reject assign_plan without planId
  assert.throws(
    () => computeAdminMembershipTransition(basePharmacy, { action: 'assign_plan' }, now),
    /planId is required/i
  );
});

test('PLAN_CATALOG defines Starter, Professional, and Enterprise plans with single-owner pricing and entitlements', () => {
  assert.equal(PLAN_CATALOG.starter.priceMonthlyInr, 399);
  assert.equal(PLAN_CATALOG.professional.priceMonthlyInr, 999);
  assert.equal(PLAN_CATALOG.enterprise.priceMonthlyInr, null);
  assert.equal(PLAN_CATALOG.starter.maxStaff, 1);
  assert.equal(PLAN_CATALOG.professional.maxStaff, 1);
  assert.equal(PLAN_CATALOG.enterprise.maxStaff, 1);
});

import { diagnosePharmacyFirestoreWriteBlock } from './subscription.ts';

test('diagnosePharmacyFirestoreWriteBlock flags non-Timestamp membershipExpiresAt and active null expiry clearly', () => {
  const validMem = { role: 'owner', status: 'active' };
  const now = Date.parse('2026-12-23T20:00:00.000Z');

  // String ISO date stored manually in Firebase Console instead of Firestore Timestamp
  const stringMsg = diagnosePharmacyFirestoreWriteBlock({
    actionLabel: 'pharmacy profile',
    actorUid: 'u1',
    actorEmail: 'owner@test.com',
    rawPharmacy: {
      ownerUid: 'u1',
      ownerEmail: 'owner@test.com',
      subscriptionStatus: 'active',
      planId: 'professional',
      membershipExpiresAt: '2027-12-23T00:00:00.000Z',
    },
    rawMembership: validMem,
    nowMs: now,
  });
  assert.match(stringMsg, /stored as string instead of a Firestore Timestamp/i);

  // Active plan missing membershipExpiresAt
  const missingActiveMsg = diagnosePharmacyFirestoreWriteBlock({
    actionLabel: 'pharmacy profile',
    actorUid: 'u1',
    actorEmail: 'owner@test.com',
    rawPharmacy: {
      ownerUid: 'u1',
      ownerEmail: 'owner@test.com',
      subscriptionStatus: 'active',
      planId: 'professional',
      membershipExpiresAt: null,
    },
    rawMembership: validMem,
    nowMs: now,
  });
  assert.match(missingActiveMsg, /membershipExpiresAt.*missing or null/i);

  // Valid Firestore Timestamp-like object passes expiry check
  const futureTs = { seconds: Math.floor((now + 86_400_000) / 1000), nanoseconds: 0 };
  const fallbackMsg = diagnosePharmacyFirestoreWriteBlock({
    actionLabel: 'pharmacy profile',
    actorUid: 'u1',
    actorEmail: 'owner@test.com',
    rawPharmacy: {
      ownerUid: 'u1',
      ownerEmail: 'owner@test.com',
      subscriptionStatus: 'active',
      planId: 'professional',
      membershipExpiresAt: futureTs,
    },
    rawMembership: validMem,
    nowMs: now,
  });
  assert.match(fallbackMsg, /latest Firestore security rules are deployed/i);

  const nonSuspendedBrandingMsg = diagnosePharmacyFirestoreWriteBlock({
    actionLabel: 'invoice branding',
    actorUid: 'u1',
    actorEmail: 'owner@test.com',
    rawPharmacy: {
      ownerUid: 'u1',
      ownerEmail: 'owner@test.com',
      subscriptionStatus: 'pending_approval',
    },
    rawMembership: validMem,
    nowMs: now,
    requireOperationalPlan: false,
  });
  assert.doesNotMatch(nonSuspendedBrandingMsg, /subscriptionStatus is/i);

  const suspendedBrandingMsg = diagnosePharmacyFirestoreWriteBlock({
    actionLabel: 'invoice branding',
    actorUid: 'u1',
    actorEmail: 'owner@test.com',
    rawPharmacy: {
      ownerUid: 'u1',
      ownerEmail: 'owner@test.com',
      subscriptionStatus: 'suspended',
    },
    rawMembership: validMem,
    nowMs: now,
    requireOperationalPlan: false,
  });
  assert.match(suspendedBrandingMsg, /suspended/i);

  const badGraceMsg = diagnosePharmacyFirestoreWriteBlock({
    actionLabel: 'sales return',
    actorUid: 'u1',
    actorEmail: 'owner@test.com',
    rawPharmacy: {
      ownerUid: 'u1',
      ownerEmail: 'owner@test.com',
      subscriptionStatus: 'active',
      membershipExpiresAt: futureTs,
      gracePeriodEndsAt: '',
    },
    rawMembership: validMem,
    nowMs: now,
  });
  assert.match(badGraceMsg, /gracePeriodEndsAt.*stored as string/i);
});



