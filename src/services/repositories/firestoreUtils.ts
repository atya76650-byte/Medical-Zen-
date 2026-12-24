import {
  onSnapshot,
  type Query,
  type DocumentReference,
  type DocumentData,
} from 'firebase/firestore';
import { auth, OperationType, type FirestoreErrorInfo } from '../../firebase.ts';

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
  message: string;
  isPermissionDenied: boolean;
  isOffline: boolean;
} {
  const { rawCode, rawMessage, operationType, path, hasUser, emailVerified, navigatorOnline } =
    params;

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
        message: `Authentication required before accessing "${path}". Sign in again to restore sync.`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    if (!emailVerified) {
      return {
        diagnosticCode: 'EMAIL_NOT_VERIFIED',
        message: `Verified email is required before Firestore allows access to "${path}".`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    if (operationType === OperationType.LIST) {
      return {
        diagnosticCode: 'FIRESTORE_LIST_DENIED',
        message: `Firestore query permission denied for "${path}". Confirm your verified Pharmacy Owner membership matches the pharmacy owner UID/email and deployed Firestore Security Rules allow listing this collection.`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    if (operationType === OperationType.GET) {
      return {
        diagnosticCode: 'FIRESTORE_GET_DENIED',
        message: `Firestore document read denied for "${path}". Confirm the document exists and belongs to your verified Pharmacy Owner account.`,
        isPermissionDenied: true,
        isOffline: false,
      };
    }
    return {
      diagnosticCode: 'FIRESTORE_WRITE_DENIED',
      message: `Firestore write denied at "${path}". Check Pharmacy Owner authorization, subscription entitlement, and branch validity.`,
      isPermissionDenied: true,
      isOffline: false,
    };
  }

  if (isPrecondition) {
    return {
      diagnosticCode: 'FIRESTORE_INDEX_OR_PRECONDITION',
      message: `Firestore index or query precondition failed for "${path}".`,
      isPermissionDenied: false,
      isOffline: false,
    };
  }

  if (isOffline) {
    return {
      diagnosticCode: 'FIRESTORE_UNAVAILABLE_OFFLINE',
      message:
        'Offline or unable to reach Firestore. Cached records may be shown until connection resumes.',
      isPermissionDenied: false,
      isOffline: true,
    };
  }

  return {
    diagnosticCode: 'FIRESTORE_UNKNOWN_ERROR',
    message: rawMessage || `Failed to sync ${path}.`,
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

  const errInfo: FirestoreErrorInfo = {
    error: rawMessage,
    operationType,
    path,
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));

  const diagnosis = diagnoseFirestoreError({
    rawCode,
    rawMessage,
    operationType,
    path,
    hasUser: Boolean(currentUser),
    emailVerified: currentUser?.emailVerified === true,
    navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  });

  return {
    code: rawCode,
    diagnosticCode: diagnosis.diagnosticCode,
    message: diagnosis.message,
    path,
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
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) =>
        normalizeDocData<T>(d.id, d.data(), idField, options)
      );
      onData(items);
    },
    (error) => {
      onError(buildSyncError(error, OperationType.LIST, pathLabel));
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
      onError(buildSyncError(error, OperationType.GET, pathLabel));
    }
  );
}
