export interface RawFirebaseAppletConfig {
  projectId?: unknown;
  appId?: unknown;
  apiKey?: unknown;
  authDomain?: unknown;
  firestoreDatabaseId?: unknown;
  storageBucket?: unknown;
  messagingSenderId?: unknown;
  measurementId?: unknown;
  oAuthClientId?: unknown;
  recaptchaSiteKey?: unknown;
}

export interface ValidatedFirebaseConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId?: string;
  measurementId?: string;
  oAuthClientId?: string;
  recaptchaSiteKey?: string;
}

export class FirebaseConfigError extends Error {
  public readonly invalidFields: string[];

  constructor(message: string, invalidFields: string[] = []) {
    super(`[Medical Zen Firebase Config Error] ${message}`);
    this.name = 'FirebaseConfigError';
    this.invalidFields = invalidFields;
  }
}

const PLACEHOLDER_PATTERNS = [
  /^remixed-/i,
  /^your[_-]/i,
  /^my[_-]/i,
  /^replace[_-]/i,
  /^placeholder/i,
  /^example/i,
  /^changeme/i,
  /^todo/i,
];

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}

function readRequiredString(
  obj: Record<string, unknown>,
  key: keyof ValidatedFirebaseConfig,
  errors: string[],
  invalidFields: string[]
): string {
  const raw = obj[key];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    invalidFields.push(String(key));
    errors.push(`"${String(key)}" is missing or empty`);
    return '';
  }
  const trimmed = raw.trim();
  if (isPlaceholder(trimmed)) {
    invalidFields.push(String(key));
    errors.push(`"${String(key)}" still contains placeholder value "${trimmed}"`);
    return '';
  }
  return trimmed;
}

function readOptionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const raw = obj[key];
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

export function validateClientFirebaseConfig(
  raw: unknown,
  env?: Record<string, unknown>
): ValidatedFirebaseConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FirebaseConfigError(
      'firebase-applet-config.json is missing or not a JSON object. Provision Firebase before starting the app.',
      ['config']
    );
  }

  const obj = raw as Record<string, unknown>;
  const errors: string[] = [];
  const invalidFields: string[] = [];

  const projectId = readRequiredString(obj, 'projectId', errors, invalidFields);
  if (projectId && !/^[a-z][a-z0-9-]{4,29}$/.test(projectId)) {
    invalidFields.push('projectId');
    errors.push(`"projectId" ("${projectId}") is not a valid Firebase project ID`);
  }

  const firestoreDatabaseId = readRequiredString(obj, 'firestoreDatabaseId', errors, invalidFields);
  if (
    firestoreDatabaseId &&
    firestoreDatabaseId !== '(default)' &&
    !/^[a-z][a-z0-9-]{2,62}$/.test(firestoreDatabaseId)
  ) {
    invalidFields.push('firestoreDatabaseId');
    errors.push(`"firestoreDatabaseId" ("${firestoreDatabaseId}") is not a valid Firestore database ID`);
  }

  const apiKey = readRequiredString(obj, 'apiKey', errors, invalidFields);
  const appId = readRequiredString(obj, 'appId', errors, invalidFields);
  const authDomain = readRequiredString(obj, 'authDomain', errors, invalidFields);
  const storageBucket = readRequiredString(obj, 'storageBucket', errors, invalidFields);

  if (env) {
    const envProjectId = readOptionalString(env, 'VITE_FIREBASE_PROJECT_ID');
    if (envProjectId && projectId && envProjectId !== projectId) {
      invalidFields.push('projectId');
      errors.push(
        `Inconsistent projectId: VITE_FIREBASE_PROJECT_ID ("${envProjectId}") does not match firebase-applet-config.json ("${projectId}")`
      );
    }

    const envDatabaseId = readOptionalString(env, 'VITE_FIRESTORE_DATABASE_ID');
    if (envDatabaseId && firestoreDatabaseId && envDatabaseId !== firestoreDatabaseId) {
      invalidFields.push('firestoreDatabaseId');
      errors.push(
        `Inconsistent firestoreDatabaseId: VITE_FIRESTORE_DATABASE_ID ("${envDatabaseId}") does not match firebase-applet-config.json ("${firestoreDatabaseId}")`
      );
    }

    const envStorageBucket = readOptionalString(env, 'VITE_FIREBASE_STORAGE_BUCKET');
    if (envStorageBucket && storageBucket && envStorageBucket !== storageBucket) {
      invalidFields.push('storageBucket');
      errors.push(
        `Inconsistent storageBucket: VITE_FIREBASE_STORAGE_BUCKET ("${envStorageBucket}") does not match firebase-applet-config.json ("${storageBucket}")`
      );
    }

    const envAuthDomain = readOptionalString(env, 'VITE_FIREBASE_AUTH_DOMAIN');
    if (envAuthDomain && authDomain && envAuthDomain !== authDomain) {
      invalidFields.push('authDomain');
      errors.push(
        `Inconsistent authDomain: VITE_FIREBASE_AUTH_DOMAIN ("${envAuthDomain}") does not match firebase-applet-config.json ("${authDomain}")`
      );
    }

    const envApiKey = readOptionalString(env, 'VITE_FIREBASE_API_KEY');
    if (envApiKey && apiKey && envApiKey !== apiKey) {
      invalidFields.push('apiKey');
      errors.push(
        'Inconsistent apiKey: VITE_FIREBASE_API_KEY does not match firebase-applet-config.json'
      );
    }
  }

  if (errors.length > 0) {
    throw new FirebaseConfigError(
      `Invalid or missing Firebase configuration (${errors.join('; ')}). Check firebase-applet-config.json.`,
      Array.from(new Set(invalidFields))
    );
  }

  return {
    projectId,
    appId,
    apiKey,
    authDomain,
    firestoreDatabaseId,
    storageBucket,
    messagingSenderId: readOptionalString(obj, 'messagingSenderId'),
    measurementId: readOptionalString(obj, 'measurementId'),
    oAuthClientId: readOptionalString(obj, 'oAuthClientId'),
    recaptchaSiteKey: readOptionalString(obj, 'recaptchaSiteKey'),
  };
}

function sanitizeKeySegment(value: string | null | undefined, fallback: string): string {
  const cleaned = typeof value === 'string' ? value.trim().replace(/[^a-zA-Z0-9_-]/g, '_') : '';
  return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}

/**
 * Namespaces client cache/preference keys by Firebase project, Firestore database,
 * and optional user ID so remixed projects or account switches never leak stale state.
 */
export function getScopedStorageKey(
  baseKey: string,
  scope: { projectId: string; databaseId: string; uid?: string | null }
): string {
  const p = sanitizeKeySegment(scope.projectId, 'unknown_proj');
  const d = sanitizeKeySegment(scope.databaseId, 'unknown_db');
  const u = scope.uid ? `_${sanitizeKeySegment(scope.uid, 'anon')}` : '';
  const k = sanitizeKeySegment(baseKey, 'key');
  return `mz_${p}_${d}${u}_${k}`;
}

