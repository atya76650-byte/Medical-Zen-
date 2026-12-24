export type CollectionLoadStatus =
  | 'loading'
  | 'loaded'
  | 'empty'
  | 'incomplete'
  | 'permission_denied'
  | 'network_unavailable'
  | 'missing_index'
  | 'subscription_restricted'
  | 'error';

export type WorkspaceSyncStatus = CollectionLoadStatus;

export interface CollectionSyncMeta {
  complete: boolean;
  truncated: boolean;
  fromCache: boolean;
  hasPendingWrites: boolean;
  pagesActive: number;
  syncedAt: string | null;
}

export const CORE_WORKSPACE_COLLECTIONS = [
  'settings',
  'branches',
  'products',
  'productBarcodes',
  'batches',
  'sales',
  'stockMovements',
  'stockTransfers',
  'customers',
  'customerPayments',
  'customerLedger',
  'returns',
  'heldBills',
  'generalItems',
  'generalItemMovements',
  'generalItemReturns',
] as const;

export const OWNER_WORKSPACE_COLLECTIONS = [
  'inventoryAdjustments',
  'stockAdjustmentRequests',
  'purchases',
  'suppliers',
  'supplierPayments',
  'supplierLedger',
  'operatingExpenses',
  'memberships',
  'auditLogs',
] as const;

export function getRequiredWorkspaceCollections(role: string | null): readonly string[] {
  if (role === 'owner') {
    return [...CORE_WORKSPACE_COLLECTIONS, ...OWNER_WORKSPACE_COLLECTIONS];
  }
  return CORE_WORKSPACE_COLLECTIONS;
}

const KNOWN_COLLECTIONS = new Set<string>([
  'pharmacies',
  'memberships',
  'users',
  'admins',
  'settings',
  'branches',
  'products',
  'productBarcodes',
  'batches',
  'purchases',
  'sales',
  'stockMovements',
  'auditLogs',
  'inventoryAdjustments',
  'stockAdjustmentRequests',
  'stockTransfers',
  'customers',
  'suppliers',
  'customerPayments',
  'customerLedger',
  'supplierPayments',
  'supplierLedger',
  'returns',
  'heldBills',
  'operatingExpenses',
  'generalItems',
  'generalItemMovements',
  'generalItemReturns',
  'user_medicines',
  'medicine_catalog',
]);

/**
 * Strips document IDs, query parameters, emails, UIDs, and tokens from Firestore path labels
 * so only safe collection names appear in logs and user-facing diagnostics.
 */
export function sanitizeCollectionLabel(rawPath: string | null | undefined): string {
  if (!rawPath || typeof rawPath !== 'string') return 'records';
  const withoutQuery = rawPath.split('?')[0].trim();
  const segments = withoutQuery.split('/').filter(Boolean);
  if (segments.length === 0) return 'records';
  const first = segments[0];
  if (KNOWN_COLLECTIONS.has(first)) return first;
  if (/^[a-zA-Z_]{2,40}$/.test(first)) return first;
  return 'records';
}

function simpleHash4(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().slice(0, 4).padStart(4, '0');
}

export function buildDiagnosticRef(
  rawCode: string,
  operationType: string,
  collectionLabel: string
): string {
  const safeOp = String(operationType || 'OP').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'OP';
  const safeCode = String(rawCode || 'ERR')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4) || 'ERR';
  const hash = simpleHash4(`${safeOp}:${safeCode}:${collectionLabel}`);
  return `MZ-${safeOp}-${safeCode}-${hash}`;
}

export function mapDiagnosticCodeToCollectionStatus(
  diagnosticCode: string
): Exclude<CollectionLoadStatus, 'loading' | 'loaded' | 'empty'> {
  if (
    diagnosticCode === 'AUTHENTICATION_REQUIRED' ||
    diagnosticCode === 'EMAIL_NOT_VERIFIED' ||
    diagnosticCode === 'FIRESTORE_LIST_DENIED' ||
    diagnosticCode === 'FIRESTORE_GET_DENIED' ||
    diagnosticCode === 'FIRESTORE_WRITE_DENIED' ||
    diagnosticCode === 'FIRESTORE_PERMISSION_DENIED'
  ) {
    return 'permission_denied';
  }
  if (diagnosticCode === 'FIRESTORE_UNAVAILABLE_OFFLINE') {
    return 'network_unavailable';
  }
  if (diagnosticCode === 'FIRESTORE_INDEX_OR_PRECONDITION') {
    return 'missing_index';
  }
  return 'error';
}

export function isCollectionFailureStatus(status: CollectionLoadStatus | undefined): boolean {
  return (
    status === 'incomplete' ||
    status === 'permission_denied' ||
    status === 'network_unavailable' ||
    status === 'missing_index' ||
    status === 'subscription_restricted' ||
    status === 'error'
  );
}

export function hasFailedCollection(
  collectionStates: Record<string, CollectionLoadStatus>,
  names: readonly string[]
): boolean {
  return names.some((name) => isCollectionFailureStatus(collectionStates[name]));
}

export function areCollectionsReady(
  collectionStates: Record<string, CollectionLoadStatus>,
  names: readonly string[]
): boolean {
  if (names.length === 0) return false;
  return names.every((name) => {
    const status = collectionStates[name];
    return status === 'loaded' || status === 'empty';
  });
}

export function areCollectionsComplete(
  collectionStates: Record<string, CollectionLoadStatus>,
  collectionMeta: Record<string, CollectionSyncMeta | undefined>,
  names: readonly string[]
): boolean {
  if (!areCollectionsReady(collectionStates, names)) return false;
  return names.every((name) => {
    const meta = collectionMeta[name];
    if (!meta) return true;
    return meta.complete && !meta.truncated;
  });
}

export function canStartPharmacyDocSubscription(params: {
  isDemoMode: boolean;
  authReady: boolean;
  uid: string | null | undefined;
  emailVerified: boolean;
  membershipsResolvedForUid: string | null;
  membershipPharmacyIds: readonly string[];
}): boolean {
  if (params.isDemoMode) return false;
  if (!params.authReady) return false;
  if (!params.uid || !params.emailVerified) return false;
  if (params.membershipsResolvedForUid !== params.uid) return false;
  return params.membershipPharmacyIds.length > 0;
}

export function canStartOperationalSubscriptions(params: {
  isDemoMode: boolean;
  authReady: boolean;
  uid: string | null | undefined;
  email: string | null | undefined;
  emailVerified: boolean;
  membershipsResolvedForUid: string | null;
  activePharmacyId: string | null;
  currentRole: string | null;
  hasCanonicalMembership: boolean;
  activePharmacyDocResolved: boolean;
  pharmacyDoc: {
    pharmacyId?: string | null;
    ownerUid?: string | null;
    ownerEmail?: string | null;
  } | null;
  hasPendingCreateCommit: boolean;
  subscriptionResolved: boolean;
}): boolean {
  if (params.isDemoMode) return false;
  if (!params.authReady) return false;
  if (!params.uid || !params.emailVerified) return false;
  if (params.membershipsResolvedForUid !== params.uid) return false;
  if (!params.activePharmacyId) return false;
  if (params.currentRole !== 'owner') return false;
  if (!params.hasCanonicalMembership) return false;
  if (!params.activePharmacyDocResolved) return false;
  if (!params.pharmacyDoc || params.pharmacyDoc.pharmacyId !== params.activePharmacyId) return false;
  if (params.hasPendingCreateCommit) return false;
  if (!params.subscriptionResolved) return false;

  const ownerUid = typeof params.pharmacyDoc.ownerUid === 'string' ? params.pharmacyDoc.ownerUid.trim() : '';
  if (!ownerUid || ownerUid !== params.uid) return false;

  const ownerEmail =
    typeof params.pharmacyDoc.ownerEmail === 'string'
      ? params.pharmacyDoc.ownerEmail.trim().toLowerCase()
      : '';
  const actorEmail = (params.email || '').trim().toLowerCase();
  if (ownerEmail && (!actorEmail || ownerEmail !== actorEmail)) return false;

  return true;
}

export function deriveWorkspaceSyncStatus(params: {
  isDemoMode: boolean;
  isOnline: boolean;
  pharmacyLoading: boolean;
  dataLoading: boolean;
  hasGlobalError: boolean;
  globalErrorDiagnosticCode?: string | null;
  subscriptionResolved: boolean;
  subscriptionOperational: boolean;
  requiredCollections: readonly string[];
  collectionStates: Record<string, CollectionLoadStatus>;
}): {
  status: WorkspaceSyncStatus;
  failedCollections: string[];
  isDataReady: boolean;
} {
  if (params.isDemoMode) {
    return { status: 'loaded', failedCollections: [], isDataReady: true };
  }

  const failedCollections = params.requiredCollections.filter((name) =>
    isCollectionFailureStatus(params.collectionStates[name])
  );

  if (!params.isOnline) {
    return { status: 'network_unavailable', failedCollections, isDataReady: false };
  }

  if (params.pharmacyLoading) {
    return { status: 'loading', failedCollections, isDataReady: false };
  }

  if (failedCollections.length > 0 || params.hasGlobalError) {
    const statuses = failedCollections.map((name) => params.collectionStates[name]);
    if (params.globalErrorDiagnosticCode) {
      statuses.push(mapDiagnosticCodeToCollectionStatus(params.globalErrorDiagnosticCode));
    }
    if (statuses.includes('permission_denied')) {
      return { status: 'permission_denied', failedCollections, isDataReady: false };
    }
    if (statuses.includes('missing_index')) {
      return { status: 'missing_index', failedCollections, isDataReady: false };
    }
    if (statuses.includes('network_unavailable')) {
      return { status: 'network_unavailable', failedCollections, isDataReady: false };
    }
    if (statuses.includes('incomplete')) {
      return { status: 'incomplete', failedCollections, isDataReady: false };
    }
    return { status: 'error', failedCollections, isDataReady: false };
  }

  const allRequiredSettled = areCollectionsReady(
    params.collectionStates,
    params.requiredCollections
  );

  if (params.dataLoading || !allRequiredSettled) {
    return { status: 'loading', failedCollections: [], isDataReady: false };
  }

  if (params.subscriptionResolved && !params.subscriptionOperational) {
    return { status: 'subscription_restricted', failedCollections: [], isDataReady: true };
  }

  const hasAnyNonEmpty = params.requiredCollections.some(
    (name) => params.collectionStates[name] === 'loaded'
  );
  return {
    status: hasAnyNonEmpty ? 'loaded' : 'empty',
    failedCollections: [],
    isDataReady: true,
  };
}

export type WorkspaceInitPhase =
  | 'AUTH_INITIALIZING'
  | 'AUTHENTICATED'
  | 'MEMBERSHIP_LOADING'
  | 'PHARMACY_LOADING'
  | 'WORKSPACE_READY'
  | 'OPERATIONAL_DATA_LOADING'
  | 'READY'
  | 'OFFLINE'
  | 'ACCESS_DENIED'
  | 'ERROR';

export function isTransientSyncDiagnosticCode(diagnosticCode: string | null | undefined): boolean {
  return (
    diagnosticCode === 'FIRESTORE_UNAVAILABLE_OFFLINE' ||
    diagnosticCode === 'FIRESTORE_UNKNOWN_ERROR'
  );
}

export function computeRetryBackoffMs(attempt: number, baseMs = 1500, maxMs = 15000): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(maxMs, baseMs * Math.pow(2, safeAttempt));
}

export function deriveWorkspaceInitPhase(params: {
  isDemoMode: boolean;
  authReady: boolean;
  isOnline: boolean;
  isAuthenticated: boolean;
  emailVerified: boolean;
  membershipsResolved: boolean;
  hasActivePharmacyId: boolean;
  activePharmacyDocResolved: boolean;
  hasActivePharmacyDoc: boolean;
  canSubscribeOperational: boolean;
  dataLoading: boolean;
  syncStatus: WorkspaceSyncStatus;
}): WorkspaceInitPhase {
  if (params.isDemoMode) return 'READY';
  if (!params.authReady) return 'AUTH_INITIALIZING';
  if (!params.isOnline) return 'OFFLINE';
  if (params.syncStatus === 'permission_denied') return 'ACCESS_DENIED';
  if (params.syncStatus === 'missing_index' || params.syncStatus === 'error') return 'ERROR';
  if (!params.isAuthenticated) return 'AUTH_INITIALIZING';
  if (!params.emailVerified) return 'AUTHENTICATED';
  if (!params.membershipsResolved) return 'MEMBERSHIP_LOADING';
  if (params.hasActivePharmacyId && !params.activePharmacyDocResolved) return 'PHARMACY_LOADING';
  if (params.hasActivePharmacyId && !params.hasActivePharmacyDoc) return 'ERROR';
  if (!params.hasActivePharmacyId) return 'WORKSPACE_READY';
  if (!params.canSubscribeOperational) return 'PHARMACY_LOADING';
  if (params.dataLoading || params.syncStatus === 'loading') return 'OPERATIONAL_DATA_LOADING';
  if (params.syncStatus === 'network_unavailable') return 'OFFLINE';
  return 'READY';
}

