import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  browserLocalPersistence,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  linkWithPopup,
  signOut as firebaseSignOut,
  connectAuthEmulator,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  connectFirestoreEmulator,
} from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import rawFirebaseConfig from '../firebase-applet-config.json';
import { validateClientFirebaseConfig } from './lib/firebaseConfig.ts';

const viteEnv = ((import.meta as unknown as { env?: Record<string, unknown> }).env) || {};

export const firebaseConfig = validateClientFirebaseConfig(rawFirebaseConfig, viteEnv);
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;
export const FIREBASE_STORAGE_BUCKET = firebaseConfig.storageBucket;
export const FIREBASE_FUNCTIONS_REGION = 'asia-northeast1';

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

export const db = getFirestore(app, FIRESTORE_DATABASE_ID);
export const auth = getAuth(app);
export const functions = getFunctions(app, FIREBASE_FUNCTIONS_REGION);
export const storage = (() => {
  try {
    return getStorage(app);
  } catch {
    return null;
  }
})();

let emulatorsConnected = false;
if (
  !emulatorsConnected &&
  viteEnv.VITE_USE_FIREBASE_EMULATORS === 'true' &&
  typeof window !== 'undefined' &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  if (storage) {
    connectStorageEmulator(storage, '127.0.0.1', 9199);
  }
  emulatorsConnected = true;
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });



export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  ref: string;
  code: string;
  operationType: OperationType;
  collection: string;
  authenticated: boolean;
  emailVerified: boolean;
}

function sanitizeFirestoreCollectionName(rawPath: string | null): string {
  if (!rawPath) return 'records';
  const seg = rawPath.split('?')[0].split('/').filter(Boolean)[0] || 'records';
  return /^[a-zA-Z_]{2,40}$/.test(seg) ? seg : 'records';
}

export type FirestoreFailureCategory =
  | 'auth_failure'
  | 'missing_membership'
  | 'permission_denied'
  | 'missing_index'
  | 'offline'
  | 'subscription_restriction'
  | 'backend_unavailable'
  | 'data_sync_failure';

export function classifyFirestoreFailureCategory(params: {
  rawCode: string;
  hasUser: boolean;
  emailVerified: boolean;
  collection: string;
  navigatorOnline: boolean;
}): { category: FirestoreFailureCategory; label: string } {
  const code = (params.rawCode || '').toLowerCase();
  if (!params.navigatorOnline || code.includes('unavailable')) {
    return {
      category: code.includes('unavailable') && params.navigatorOnline ? 'backend_unavailable' : 'offline',
      label: code.includes('unavailable') && params.navigatorOnline
        ? 'Service temporarily unavailable'
        : 'You appear to be offline',
    };
  }
  if (code.includes('unauthenticated') || (!params.hasUser && code.includes('permission-denied'))) {
    return { category: 'auth_failure', label: 'Please sign in again' };
  }
  if (code.includes('permission-denied')) {
    if (!params.emailVerified) {
      return { category: 'auth_failure', label: 'Verify your email address to continue' };
    }
    if (params.collection === 'memberships') {
      return { category: 'missing_membership', label: 'No active pharmacy membership verified' };
    }
    return { category: 'permission_denied', label: 'Access denied for this pharmacy record' };
  }
  if (code.includes('failed-precondition')) {
    return { category: 'missing_index', label: 'A required database query index is missing' };
  }
  if (code.includes('resource-exhausted')) {
    return { category: 'subscription_restriction', label: 'Workspace request limit reached' };
  }
  return { category: 'data_sync_failure', label: 'Data synchronization failed' };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const rawCode = typeof (error as any)?.code === 'string' ? (error as any).code : 'unknown';
  const collection = sanitizeFirestoreCollectionName(path);
  const safeOp = String(operationType || 'OP').toUpperCase().slice(0, 4);
  const safeCode = rawCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'ERR';
  const hasUser = Boolean(auth.currentUser);
  const emailVerified = auth.currentUser?.emailVerified === true;
  const navigatorOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const classification = classifyFirestoreFailureCategory({
    rawCode,
    hasUser,
    emailVerified,
    collection,
    navigatorOnline,
  });
  const errInfo: FirestoreErrorInfo & { category: FirestoreFailureCategory } = {
    ref: `MZ-${safeOp}-${safeCode}`,
    code: rawCode,
    category: classification.category,
    operationType,
    collection,
    authenticated: hasUser,
    emailVerified,
  };
  console.error('[Medical Zen Firestore Error]', JSON.stringify(errInfo));
  throw new Error(
    `${classification.label} while updating ${collection} (${errInfo.ref}).`
  );
}

if (typeof window !== 'undefined') {
  void setPersistence(auth, browserLocalPersistence).catch(() => {
    // Non-fatal in private browsing contexts that restrict IndexedDB/localStorage
  });
}

export async function signInWithGoogle(loginHint?: string) {
  const provider = new GoogleAuthProvider();
  const params: Record<string, string> = { prompt: 'select_account' };
  const cleanedHint = loginHint?.trim();
  if (cleanedHint) {
    params.login_hint = cleanedHint;
  }
  provider.setCustomParameters(params);
  try {
    return await signInWithPopup(auth, provider);
  } catch (err: any) {
    const code = typeof err?.code === 'string' ? err.code : '';
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw err;
  }
}

export async function completeGoogleRedirectResult() {
  return getRedirectResult(auth);
}

export async function reloadCurrentUser() {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}

export async function linkGoogleToCurrentUser() {
  if (!auth.currentUser) {
    throw new Error('Sign in with your existing account first before linking Google.');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return linkWithPopup(auth.currentUser, provider);
}

export async function signOutGoogle() {
  return firebaseSignOut(auth);
}

export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export async function verifyBackendConfigAlignment(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return true;
  try {
    const res = await fetch('/api/health', { method: 'GET', cache: 'no-store' });
    if (!res.ok) return true;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return true;
    const data = (await res.json()) as {
      ok?: boolean;
      projectId?: string;
      firestoreDatabaseId?: string;
    };
    if (
      (data.projectId && data.projectId !== FIREBASE_PROJECT_ID) ||
      (data.firestoreDatabaseId && data.firestoreDatabaseId !== FIRESTORE_DATABASE_ID)
    ) {
      console.error(
        `[Medical Zen Config Mismatch] Backend targets ${data.projectId || '?'} / ${data.firestoreDatabaseId || '?'}, while frontend targets ${FIREBASE_PROJECT_ID} / ${FIRESTORE_DATABASE_ID}.`
      );
      return false;
    }
    return true;
  } catch {
    // Non-fatal offline or static hosting contexts
    return true;
  }
}

if (typeof window !== 'undefined') {
  void verifyBackendConfigAlignment();
  void testConnection();
}
