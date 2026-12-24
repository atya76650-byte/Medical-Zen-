import {
  collection,
  documentId,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  startAfter,
  where,
  type Query,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  type DocumentReference,
  type DocumentData,
} from 'firebase/firestore';
import { auth, db, OperationType } from '../../firebase.ts';
import {
  buildDiagnosticRef,
  sanitizeCollectionLabel,
  type CollectionLoadStatus,
  type CollectionSyncMeta,
  type WorkspaceSyncStatus,
} from '../../domain/syncLifecycle.ts';
import {
  collectAllPages,
  createPagedSubscriptionController,
} from '../../domain/pagination.ts';

export type { CollectionLoadStatus, CollectionSyncMeta, WorkspaceSyncStatus };

export type FirestoreSyncDiagnosticCode =
  | 'AUTHENTICATION_REQUIRED'
  | 'EMAIL_NOT_VERIFIED'
  | 'FIRESTORE_LIST_DENIED'
  | 'FIRESTORE_GET_DENIED'
  | 'FIRESTORE_WRITE_DENIED'
  | 'FIRESTORE_INDEX_OR_PRECONDITION'
  | 'FIRESTORE_UNAVAILABLE_OFFLINE'
  | 'FIRESTORE_PERMISSION_DENIED'
  | 'FIRESTORE_UNKNOWN_ERROR';

export interface FirestoreSyncError {
  code: string;
  diagnosticCode: FirestoreSyncDiagnosticCode;
  diagnosticRef: string;
  collection: string;
  message: string;
  path: string;
  operationType: OperationType;
  isPermissionDenied: boolean;
  isOffline: boolean;
}

import {
  normalizeDocData,
  serializeTimestampValue,
} from './firestoreSerialization.ts';

export { normalizeDocData, serializeTimestampValue };

export function diagnoseFirestoreError(params: {
  rawCode: string;
  rawMessage: string;
  operationType: OperationType;
  path: string;
  hasUser: boolean;
  emailVerified: boolean;
  navigatorOnline: boolean;
}): {
  diagnosticCode: FirestoreSyncDiagnosticCode;
  diagnosticRef: string;
  collection: string;
  message: string;
  isPermissionDenied: boolean;
  isOffline: boolean;
} {
  const { rawCode, rawMessage, operationType, path, hasUser, emailVerified, navigatorOnline } =
    params;
  const collection = sanitizeCollectionLabel(path);
  const diagnosticRef = buildDiagnosticRef(rawCode, operationType, collection);

  const isPermissionDenied =
    rawCode.includes('permission-denied') || /permission[-_ ]denied/i.test(rawMessage);
  const isOffline =
    rawCode.includes('unavailable') ||
    rawMessage.toLowerCase().includes('client is offline') ||
    !navigatorOnline;
  const isPrecondition =
    rawCode.includes('failed-precondition') ||
    rawMessage.toLowerCase().includes('requires an index');

  if (isPermissionDenied) {
    if (!hasUser) {
      return {
        diagnosticCode: 'AUTHENTICATION_REQUIRED',
        diagnosticRef,
        collection,
        message: `Sign in again to load ${collection}. (${diagnosticRef})`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    if (!emailVerified) {
      return {
        diagnosticCode: 'EMAIL_NOT_VERIFIED',
        diagnosticRef,
        collection,
        message: `Verify your email address before loading ${collection}. (${diagnosticRef})`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    if (operationType === OperationType.LIST) {
      return {
        diagnosticCode: 'FIRESTORE_LIST_DENIED',
        diagnosticRef,
        collection,
        message: `Access denied while loading ${collection}. Retry sync or confirm your Pharmacy Owner access. (${diagnosticRef})`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    if (operationType === OperationType.GET) {
      return {
        diagnosticCode: 'FIRESTORE_GET_DENIED',
        diagnosticRef,
        collection,
        message: `Access denied while reading ${collection}. Retry sync or confirm workspace ownership. (${diagnosticRef})`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    return {
      diagnosticCode: 'FIRESTORE_WRITE_DENIED',
      diagnosticRef,
      collection,
      message: `Write access denied for ${collection}. Check owner authorization and subscription status. (${diagnosticRef})`,
      isPermissionDenied: true,
      isOffline: false,
    };
  }

  if (isPrecondition) {
    return {
      diagnosticCode: 'FIRESTORE_INDEX_OR_PRECONDITION',
      diagnosticRef,
      collection,
      message: `A required database index or query condition is unavailable for ${collection}. (${diagnosticRef})`,
      isPermissionDenied: false,
      isOffline: false,
    };
  }

  if (isOffline) {
    return {
      diagnosticCode: 'FIRESTORE_UNAVAILABLE_OFFLINE',
      diagnosticRef,
      collection,
      message: `Network unavailable while loading ${collection}. Reconnect and retry sync. (${diagnosticRef})`,
      isPermissionDenied: false,
      isOffline: true,
    };
  }

  return {
    diagnosticCode: 'FIRESTORE_UNKNOWN_ERROR',
    diagnosticRef,
    collection,
    message: `Unable to synchronize ${collection} right now. Retry sync to try again. (${diagnosticRef})`,
    isPermissionDenied: false,
    isOffline: false,
  };
}

export function buildSyncError(
  error: unknown,
  operationType: OperationType,
  path: string
): FirestoreSyncError {
  const rawCode = typeof (error as any)?.code === 'string' ? (error as any).code : 'unknown';
  const rawMessage = error instanceof Error ? error.message : String(error);
  const currentUser = auth.currentUser;
  const collection = sanitizeCollectionLabel(path);

  const diagnosis = diagnoseFirestoreError({
    rawCode,
    rawMessage,
    operationType,
    path: collection,
    hasUser: Boolean(currentUser),
    emailVerified: currentUser?.emailVerified === true,
    navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  });

  // Privacy-safe structured log: never emit raw UID, email, provider info, tokens, or document IDs.
  console.error(
    '[Medical Zen Sync Error]',
    JSON.stringify({
      ref: diagnosis.diagnosticRef,
      code: rawCode,
      diagnosticCode: diagnosis.diagnosticCode,
      collection: diagnosis.collection,
      operationType,
      authenticated: Boolean(currentUser),
      emailVerified: currentUser?.emailVerified === true,
    })
  );

  return {
    code: rawCode,
    diagnosticCode: diagnosis.diagnosticCode,
    diagnosticRef: diagnosis.diagnosticRef,
    collection: diagnosis.collection,
    message: diagnosis.message,
    path: diagnosis.collection,
    operationType,
    isPermissionDenied: diagnosis.isPermissionDenied,
    isOffline: diagnosis.isOffline,
  };
}

export function subscribeQuery<T extends Record<string, unknown>>(
  q: Query<DocumentData>,
  pathLabel: string,
  idField: keyof T | undefined,
  onData: (items: T[]) => void,
  onError: (err: FirestoreSyncError) => void,
  options?: { forceDocId?: boolean }
): () => void {
  const safeLabel = sanitizeCollectionLabel(pathLabel);
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) =>
        normalizeDocData<T>(d.id, d.data(), idField, options)
      );
      onData(items);
    },
    (error) => {
      onError(buildSyncError(error, OperationType.LIST, safeLabel));
    }
  );
}

export function subscribeDocument<T extends Record<string, unknown>>(
  docRef: DocumentReference<DocumentData>,
  pathLabel: string,
  idField: keyof T | undefined,
  onData: (item: T | null) => void,
  onError: (err: FirestoreSyncError) => void,
  options?: { forceDocId?: boolean }
): () => void {
  const safeLabel = sanitizeCollectionLabel(pathLabel);
  return onSnapshot(
    docRef,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData(normalizeDocData<T>(snap.id, snap.data(), idField, options));
    },
    (error) => {
      onError(buildSyncError(error, OperationType.GET, safeLabel));
    }
  );
}

/**
 * Fetches all matching documents deterministically using cursor pagination
 * (`orderBy(documentId())` + `startAfter(lastDoc)`). Requires zero custom composite
 * indexes because Firestore implicitly appends `__name__` to single-field indexes.
 */
export async function fetchAllPaginatedDocs<T extends Record<string, unknown>>(
  collectionName: string,
  constraints: QueryConstraint[],
  idField: keyof T | undefined,
  options?: {
    pageSize?: number;
    maxPages?: number;
    forceDocId?: boolean;
  }
): Promise<{ items: T[]; truncated: boolean; pagesFetched: number }> {
  const pageSize = Math.max(1, Math.min(500, options?.pageSize ?? 500));
  const maxPages = Math.max(1, options?.maxPages ?? 40);

  const result = await collectAllPages<T, QueryDocumentSnapshot<DocumentData>>({
    pageSize,
    maxPages,
    getId: (item) => String((idField ? item[idField] : (item as any).id) ?? ''),
    fetchPage: async (cursor, size) => {
      const q = cursor
        ? query(
            collection(db, collectionName),
            ...constraints,
            orderBy(documentId()),
            startAfter(cursor),
            limit(size)
          )
        : query(
            collection(db, collectionName),
            ...constraints,
            orderBy(documentId()),
            limit(size)
          );
      const snap = await getDocs(q);
      const items = snap.docs.map((d) =>
        normalizeDocData<T>(d.id, d.data(), idField, { forceDocId: options?.forceDocId })
      );
      const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return {
        items,
        nextCursor: lastDoc,
        hasMore: snap.docs.length === size && lastDoc !== null,
      };
    },
  });

  return {
    items: result.items,
    truncated: result.truncated,
    pagesFetched: result.pagesFetched,
  };
}

/**
 * Live tenant-scoped subscription using bounded cursor-chained snapshot listeners.
 * Normal pharmacies (<= pageSize docs) use 1 listener; larger collections keep every
 * page live up to maxLivePages, re-anchor automatically on boundary inserts/deletes,
 * deduplicate by document ID, and explicitly report truncated/incomplete syncs instead
 * of publishing partial merges as complete.
 */
export function subscribeAllByPharmacy<T extends Record<string, unknown>>(
  collectionName: string,
  pharmacyId: string,
  idField: keyof T,
  onData: (items: T[]) => void,
  onError: (err: FirestoreSyncError) => void,
  options?: {
    pageSize?: number;
    maxLivePages?: number;
    maxPages?: number;
    forceDocId?: boolean;
    sort?: (items: T[]) => T[];
    onMeta?: (meta: CollectionSyncMeta) => void;
  }
): () => void {
  const safeLabel = sanitizeCollectionLabel(`${collectionName}?pharmacyId=${pharmacyId}`);
  const pageSize = Math.max(1, Math.min(500, options?.pageSize ?? 500));
  const maxLivePages = Math.max(1, Math.min(20, options?.maxLivePages ?? 12));
  const maxPages = Math.max(maxLivePages, options?.maxPages ?? 40);

  return createPagedSubscriptionController<T, QueryDocumentSnapshot<DocumentData>>({
    pageSize,
    maxLivePages,
    maxPages,
    getId: (item) => String(item[idField] ?? ''),
    subscribePage: (_pageIndex, anchorCursor, size, onPageSnapshot, onPageError) => {
      const pageQuery = anchorCursor
        ? query(
            collection(db, collectionName),
            where('pharmacyId', '==', pharmacyId),
            orderBy(documentId()),
            startAfter(anchorCursor),
            limit(size)
          )
        : query(
            collection(db, collectionName),
            where('pharmacyId', '==', pharmacyId),
            orderBy(documentId()),
            limit(size)
          );

      return onSnapshot(
        pageQuery,
        (snapshot) => {
          const items = snapshot.docs.map((d) =>
            normalizeDocData<T>(d.id, d.data(), idField, { forceDocId: options?.forceDocId })
          );
          const lastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : null;
          onPageSnapshot({
            items,
            lastCursor: lastDoc,
            lastCursorId: lastDoc ? lastDoc.id : null,
            hasMore: snapshot.docs.length === size && lastDoc !== null,
            fromCache: snapshot.metadata?.fromCache === true,
            hasPendingWrites: snapshot.metadata?.hasPendingWrites === true,
          });
        },
        (error) => {
          onPageError(error);
        }
      );
    },
    fetchOverflowPages: async (anchorCursor, size, remainingPages) =>
      collectAllPages<T, QueryDocumentSnapshot<DocumentData>>({
        pageSize: size,
        maxPages: remainingPages,
        getId: (item) => String(item[idField] ?? ''),
        fetchPage: async (cursor, pageLimit) => {
          const anchor = cursor ?? anchorCursor;
          const tailQuery = query(
            collection(db, collectionName),
            where('pharmacyId', '==', pharmacyId),
            orderBy(documentId()),
            startAfter(anchor),
            limit(pageLimit)
          );
          const tailSnap = await getDocs(tailQuery);
          const tailItems = tailSnap.docs.map((d) =>
            normalizeDocData<T>(d.id, d.data(), idField, { forceDocId: options?.forceDocId })
          );
          const nextAnchor = tailSnap.docs.length > 0 ? tailSnap.docs[tailSnap.docs.length - 1] : null;
          return {
            items: tailItems,
            nextCursor: nextAnchor,
            hasMore: tailSnap.docs.length === pageLimit && nextAnchor !== null,
          };
        },
      }),
    onData: (rows, meta) => {
      options?.onMeta?.(meta);
      onData(options?.sort ? options.sort(rows) : rows);
    },
    onTruncated: (partialCount, meta) => {
      options?.onMeta?.(meta);
      console.warn(
        '[Medical Zen Sync Warning]',
        JSON.stringify({ collection: safeLabel, truncated: true, count: partialCount })
      );
      onError({
        code: 'resource-exhausted',
        diagnosticCode: 'FIRESTORE_UNKNOWN_ERROR',
        diagnosticRef: buildDiagnosticRef('TRUN', 'LIST', safeLabel),
        collection: safeLabel,
        message: `Incomplete data loaded for ${safeLabel} (exceeded safe page limit). Reports may be unavailable until narrowed or synced.`,
        path: safeLabel,
        operationType: OperationType.LIST,
        isPermissionDenied: false,
        isOffline: false,
      });
    },
    onError: (err) => {
      onError(buildSyncError(err, OperationType.LIST, safeLabel));
    },
  });
}


