import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areCollectionsReady,
  buildDiagnosticRef,
  canStartOperationalSubscriptions,
  canStartPharmacyDocSubscription,
  computeRetryBackoffMs,
  CORE_WORKSPACE_COLLECTIONS,
  deriveWorkspaceInitPhase,
  deriveWorkspaceSyncStatus,
  getRequiredWorkspaceCollections,
  hasFailedCollection,
  isTransientSyncDiagnosticCode,
  OWNER_WORKSPACE_COLLECTIONS,
  sanitizeCollectionLabel,
  type CollectionLoadStatus,
  type WorkspaceSyncStatus,
} from './syncLifecycle.ts';

function buildReadyOperationalParams() {
  return {
    isDemoMode: false,
    authReady: true,
    uid: 'owner_uid_123',
    email: 'owner@pharmacy.in',
    emailVerified: true,
    membershipsResolvedForUid: 'owner_uid_123',
    activePharmacyId: 'pharm_1',
    currentRole: 'owner',
    hasCanonicalMembership: true,
    activePharmacyDocResolved: true,
    pharmacyDoc: {
      pharmacyId: 'pharm_1',
      ownerUid: 'owner_uid_123',
      ownerEmail: 'owner@pharmacy.in',
    },
    hasPendingCreateCommit: false,
    subscriptionResolved: true,
  };
}

test('canStartPharmacyDocSubscription blocks until auth, verified user, and memberships resolve', () => {
  const valid = {
    isDemoMode: false,
    authReady: true,
    uid: 'u1',
    emailVerified: true,
    membershipsResolvedForUid: 'u1',
    membershipPharmacyIds: ['p1'],
  };
  assert.equal(canStartPharmacyDocSubscription(valid), true);
  assert.equal(canStartPharmacyDocSubscription({ ...valid, isDemoMode: true }), false);
  assert.equal(canStartPharmacyDocSubscription({ ...valid, authReady: false }), false);
  assert.equal(canStartPharmacyDocSubscription({ ...valid, uid: null }), false);
  assert.equal(canStartPharmacyDocSubscription({ ...valid, emailVerified: false }), false);
  assert.equal(canStartPharmacyDocSubscription({ ...valid, membershipsResolvedForUid: 'other' }), false);
  assert.equal(canStartPharmacyDocSubscription({ ...valid, membershipPharmacyIds: [] }), false);
});

test('canStartOperationalSubscriptions enforces every auth, onboarding, ownership, and subscription gate', () => {
  const valid = buildReadyOperationalParams();
  assert.equal(canStartOperationalSubscriptions(valid), true);
  assert.equal(canStartOperationalSubscriptions({ ...valid, isDemoMode: true }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, authReady: false }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, uid: null }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, emailVerified: false }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, membershipsResolvedForUid: 'other_uid' }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, activePharmacyId: null }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, currentRole: 'pharmacist' }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, hasCanonicalMembership: false }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, activePharmacyDocResolved: false }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, hasPendingCreateCommit: true }), false);
  assert.equal(canStartOperationalSubscriptions({ ...valid, subscriptionResolved: false }), false);
  assert.equal(
    canStartOperationalSubscriptions({
      ...valid,
      pharmacyDoc: { ...valid.pharmacyDoc, pharmacyId: 'different_pharm' },
    }),
    false
  );
  assert.equal(
    canStartOperationalSubscriptions({
      ...valid,
      pharmacyDoc: { ...valid.pharmacyDoc, ownerUid: 'different_uid' },
    }),
    false
  );
  assert.equal(
    canStartOperationalSubscriptions({
      ...valid,
      pharmacyDoc: { ...valid.pharmacyDoc, ownerEmail: 'intruder@example.com' },
    }),
    false
  );
});

test('sanitizeCollectionLabel strips document IDs, query params, emails, and UIDs', () => {
  assert.equal(sanitizeCollectionLabel('memberships?pharmacyId=abc123_secret'), 'memberships');
  assert.equal(sanitizeCollectionLabel('pharmacies/pharm_999'), 'pharmacies');
  assert.equal(sanitizeCollectionLabel('settings/pharm_999'), 'settings');
  assert.equal(sanitizeCollectionLabel('branches?pharmacyId=xyz'), 'branches');
  assert.equal(sanitizeCollectionLabel('owner@gmail.com/secret'), 'records');
  assert.equal(sanitizeCollectionLabel(''), 'records');
});

test('buildDiagnosticRef produces non-PII stable diagnostic references', () => {
  const ref = buildDiagnosticRef('permission-denied', 'list', 'memberships');
  assert.match(ref, /^MZ-LIST-PERM-[A-Z0-9]{4}$/);
  assert.equal(ref, buildDiagnosticRef('permission-denied', 'list', 'memberships'));
  assert.notEqual(ref, buildDiagnosticRef('permission-denied', 'list', 'sales'));
});

test('deriveWorkspaceSyncStatus reports explicit states and never marks failed reads ready', () => {
  const required = getRequiredWorkspaceCollections('owner');
  assert.equal(
    required.length,
    CORE_WORKSPACE_COLLECTIONS.length + OWNER_WORKSPACE_COLLECTIONS.length
  );

  const allEmpty = Object.fromEntries(required.map((name) => [name, 'empty'])) as Record<
    string,
    CollectionLoadStatus
  >;
  const emptyResult = deriveWorkspaceSyncStatus({
    isDemoMode: false,
    isOnline: true,
    pharmacyLoading: false,
    dataLoading: false,
    hasGlobalError: false,
    subscriptionResolved: true,
    subscriptionOperational: true,
    requiredCollections: required,
    collectionStates: allEmpty,
  });
  assert.equal(emptyResult.status, 'empty');
  assert.equal(emptyResult.isDataReady, true);

  const loadedStates = { ...allEmpty, products: 'loaded' as const };
  assert.equal(
    deriveWorkspaceSyncStatus({
      isDemoMode: false,
      isOnline: true,
      pharmacyLoading: false,
      dataLoading: false,
      hasGlobalError: false,
      subscriptionResolved: true,
      subscriptionOperational: true,
      requiredCollections: required,
      collectionStates: loadedStates,
    }).status,
    'loaded'
  );

  assert.equal(
    deriveWorkspaceSyncStatus({
      isDemoMode: false,
      isOnline: true,
      pharmacyLoading: false,
      dataLoading: false,
      hasGlobalError: false,
      subscriptionResolved: true,
      subscriptionOperational: false,
      requiredCollections: required,
      collectionStates: loadedStates,
    }).status,
    'subscription_restricted'
  );

  const denied = deriveWorkspaceSyncStatus({
    isDemoMode: false,
    isOnline: true,
    pharmacyLoading: false,
    dataLoading: false,
    hasGlobalError: false,
    subscriptionResolved: true,
    subscriptionOperational: true,
    requiredCollections: required,
    collectionStates: { ...allEmpty, sales: 'permission_denied' },
  });
  assert.equal(denied.status, 'permission_denied');
  assert.equal(denied.isDataReady, false);
  assert.deepEqual(denied.failedCollections, ['sales']);
  assert.equal(hasFailedCollection({ sales: 'permission_denied' }, ['products', 'sales']), true);
  assert.equal(areCollectionsReady({ products: 'loaded', sales: 'permission_denied' }, ['products', 'sales']), false);

  const offline = deriveWorkspaceSyncStatus({
    isDemoMode: false,
    isOnline: false,
    pharmacyLoading: false,
    dataLoading: false,
    hasGlobalError: false,
    subscriptionResolved: true,
    subscriptionOperational: true,
    requiredCollections: required,
    collectionStates: allEmpty,
  });
  assert.equal(offline.status, 'network_unavailable');
  assert.equal(offline.isDataReady, false);

  const missingIndex = deriveWorkspaceSyncStatus({
    isDemoMode: false,
    isOnline: true,
    pharmacyLoading: false,
    dataLoading: false,
    hasGlobalError: false,
    subscriptionResolved: true,
    subscriptionOperational: true,
    requiredCollections: required,
    collectionStates: { ...allEmpty, batches: 'missing_index' },
  });
  assert.equal(missingIndex.status, 'missing_index');
  assert.equal(missingIndex.isDataReady, false);
});

test('deriveWorkspaceInitPhase transitions cleanly across all 10 lifecycle states', () => {
  const base = {
    isDemoMode: false,
    authReady: true,
    isOnline: true,
    isAuthenticated: true,
    emailVerified: true,
    membershipsResolved: true,
    hasActivePharmacyId: true,
    activePharmacyDocResolved: true,
    hasActivePharmacyDoc: true,
    canSubscribeOperational: true,
    dataLoading: false,
    syncStatus: 'loaded' as WorkspaceSyncStatus,
  };
  assert.equal(deriveWorkspaceInitPhase({ ...base, authReady: false }), 'AUTH_INITIALIZING');
  assert.equal(deriveWorkspaceInitPhase({ ...base, isAuthenticated: false }), 'AUTH_INITIALIZING');
  assert.equal(deriveWorkspaceInitPhase({ ...base, emailVerified: false }), 'AUTHENTICATED');
  assert.equal(deriveWorkspaceInitPhase({ ...base, membershipsResolved: false }), 'MEMBERSHIP_LOADING');
  assert.equal(deriveWorkspaceInitPhase({ ...base, activePharmacyDocResolved: false }), 'PHARMACY_LOADING');
  assert.equal(deriveWorkspaceInitPhase({ ...base, hasActivePharmacyId: false }), 'WORKSPACE_READY');
  assert.equal(deriveWorkspaceInitPhase({ ...base, canSubscribeOperational: false }), 'PHARMACY_LOADING');
  assert.equal(deriveWorkspaceInitPhase({ ...base, dataLoading: true }), 'OPERATIONAL_DATA_LOADING');
  assert.equal(deriveWorkspaceInitPhase(base), 'READY');
  assert.equal(deriveWorkspaceInitPhase({ ...base, isOnline: false }), 'OFFLINE');
  assert.equal(deriveWorkspaceInitPhase({ ...base, syncStatus: 'permission_denied' }), 'ACCESS_DENIED');
  assert.equal(deriveWorkspaceInitPhase({ ...base, syncStatus: 'missing_index' }), 'ERROR');
  assert.equal(deriveWorkspaceInitPhase({ ...base, hasActivePharmacyDoc: false }), 'ERROR');
  assert.equal(deriveWorkspaceInitPhase({ ...base, isDemoMode: true, authReady: false }), 'READY');
});

test('isTransientSyncDiagnosticCode never retries permission denials or missing indexes', () => {
  assert.equal(isTransientSyncDiagnosticCode('FIRESTORE_UNAVAILABLE_OFFLINE'), true);
  assert.equal(isTransientSyncDiagnosticCode('FIRESTORE_UNKNOWN_ERROR'), true);
  assert.equal(isTransientSyncDiagnosticCode('FIRESTORE_LIST_DENIED'), false);
  assert.equal(isTransientSyncDiagnosticCode('FIRESTORE_GET_DENIED'), false);
  assert.equal(isTransientSyncDiagnosticCode('FIRESTORE_WRITE_DENIED'), false);
  assert.equal(isTransientSyncDiagnosticCode('AUTHENTICATION_REQUIRED'), false);
  assert.equal(isTransientSyncDiagnosticCode('EMAIL_NOT_VERIFIED'), false);
  assert.equal(isTransientSyncDiagnosticCode('FIRESTORE_INDEX_OR_PRECONDITION'), false);
  assert.equal(computeRetryBackoffMs(0), 1500);
  assert.equal(computeRetryBackoffMs(1), 3000);
  assert.equal(computeRetryBackoffMs(2), 6000);
  assert.equal(computeRetryBackoffMs(10), 15000);
});

