import { httpsCallable } from 'firebase/functions';
import {
  auth,
  FIREBASE_FUNCTIONS_REGION,
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  functions,
} from '../firebase.ts';
import {
  BackendCallError,
  mapFirebaseCallableError,
  type BackendCallContext,
  type BackendCallDiagnostics,
} from '../domain/callableErrors.ts';

export { BackendCallError, mapFirebaseCallableError };
export type { BackendCallContext, BackendCallDiagnostics };

export interface BackendCallOptions {
  allowUnauthenticated?: boolean;
  silent?: boolean;
}

const CALL_CONTEXT: BackendCallContext = {
  projectId: FIREBASE_PROJECT_ID,
  region: FIREBASE_FUNCTIONS_REGION,
  databaseId: FIRESTORE_DATABASE_ID,
};

export async function callBackend<TReq, TRes>(
  functionName: string,
  payload: TReq,
  options: BackendCallOptions = {}
): Promise<TRes> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new BackendCallError(
      'offline',
      'You are offline. Reconnect to the internet before saving or posting records.',
      undefined,
      {
        functionName,
        code: 'offline',
        rawCode: 'offline',
        projectId: CALL_CONTEXT.projectId,
        region: CALL_CONTEXT.region,
        databaseId: CALL_CONTEXT.databaseId,
      }
    );
  }

  if (!options.allowUnauthenticated) {
    const user = auth.currentUser;
    if (!user) {
      throw new BackendCallError('unauthenticated', 'Please sign in to continue.', undefined, {
        functionName,
        code: 'unauthenticated',
        rawCode: 'unauthenticated',
      });
    }
    if (!user.emailVerified) {
      throw new BackendCallError(
        'unauthenticated',
        'A verified email account is required.',
        undefined,
        {
          functionName,
          code: 'unauthenticated',
          rawCode: 'unauthenticated',
        }
      );
    }
  }

  try {
    const callable = httpsCallable<TReq, TRes>(functions, functionName);
    const result = await callable(payload);
    return result.data;
  } catch (err) {
    const mapped = mapFirebaseCallableError(err, functionName, CALL_CONTEXT);
    if (!options.silent) {
      // Log structured non-sensitive diagnostics only (never tokens, passwords, or request payloads).
      console.error('[Medical Zen Callable Error]', {
        functionName,
        code: mapped.code,
        rawCode: mapped.diagnostics?.rawCode,
        projectId: mapped.diagnostics?.projectId,
        region: mapped.diagnostics?.region,
        databaseId: mapped.diagnostics?.databaseId,
        endpointHint: mapped.diagnostics?.endpointHint,
      });
    }
    throw mapped;
  }
}
