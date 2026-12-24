import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as admin from 'firebase-admin';
import {
  getFirestore,
  Firestore,
  FieldValue,
  Timestamp,
  type Query,
  type WhereFilterOp,
  type DocumentReference,
  type DocumentData,
  type DocumentSnapshot,
} from 'firebase-admin/firestore';
import type {
  TxStore,
  TxLike,
  CollectionRefLike,
  DocRefLike,
  QueryLike,
} from './inventoryTransactions';

export interface AdminFirebaseConfig {
  projectId: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  source: string;
}

export class FirebaseAdminConfigError extends Error {
  public readonly invalidFields: string[];

  constructor(message: string, invalidFields: string[] = []) {
    super(`[Medical Zen Admin Firebase Config Error] ${message}`);
    this.name = 'FirebaseAdminConfigError';
    this.invalidFields = invalidFields;
  }
}

export interface ResolveAdminConfigOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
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

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function findConfigFile(explicitPath?: string): { path: string; raw: Record<string, unknown> } | null {
  const candidates = explicitPath
    ? [explicitPath]
    : [
        path.resolve(__dirname, '../firebase-applet-config.json'),
        path.resolve(__dirname, '../../firebase-applet-config.json'),
        path.resolve(process.cwd(), 'firebase-applet-config.json'),
      ];

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }

    let parsed: unknown;
    try {
      const content = fs.readFileSync(candidate, 'utf8');
      parsed = JSON.parse(content);
    } catch (err) {
      throw new FirebaseAdminConfigError(
        `Failed to parse Firebase config at "${candidate}": ${err instanceof Error ? err.message : String(err)}`,
        ['config']
      );
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new FirebaseAdminConfigError(
        `Firebase config at "${candidate}" must be a JSON object.`,
        ['config']
      );
    }

    return { path: candidate, raw: parsed as Record<string, unknown> };
  }

  return null;
}

function parseFirebaseConfigEnv(rawEnv?: string): Record<string, unknown> {
  if (!rawEnv || !rawEnv.trim().startsWith('{')) {
    return {};
  }
  try {
    const parsed = JSON.parse(rawEnv);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function resolveAdminFirebaseConfig(options: ResolveAdminConfigOptions = {}): AdminFirebaseConfig {
  const env = options.env ?? process.env;
  const fileConfig = findConfigFile(options.configPath);
  const envFirebaseJson = parseFirebaseConfigEnv(env.FIREBASE_CONFIG);

  const fileProjectId = fileConfig ? cleanString(fileConfig.raw.projectId) : undefined;
  const fileDatabaseId = fileConfig ? cleanString(fileConfig.raw.firestoreDatabaseId) : undefined;
  const fileStorageBucket = fileConfig ? cleanString(fileConfig.raw.storageBucket) : undefined;

  const envProjectId =
    cleanString(env.FIREBASE_PROJECT_ID) ||
    cleanString(env.GCLOUD_PROJECT) ||
    cleanString(env.GOOGLE_CLOUD_PROJECT) ||
    cleanString(envFirebaseJson.projectId);

  const envDatabaseId =
    cleanString(env.FIRESTORE_DATABASE_ID) ||
    cleanString(envFirebaseJson.firestoreDatabaseId) ||
    cleanString(envFirebaseJson.databaseId);

  const explicitEnvStorageBucket = cleanString(env.FIREBASE_STORAGE_BUCKET);
  const envStorageBucket =
    explicitEnvStorageBucket || cleanString(envFirebaseJson.storageBucket);

  const isEmulator = Boolean(
    cleanString(env.FIRESTORE_EMULATOR_HOST) ||
      cleanString(env.FIREBASE_AUTH_EMULATOR_HOST) ||
      cleanString(env.FIREBASE_STORAGE_EMULATOR_HOST) ||
      cleanString(env.FUNCTIONS_EMULATOR) === 'true'
  );
  const isDemoEmulatorOverride =
    isEmulator && Boolean(envProjectId && /^demo-[a-z0-9-]+$/.test(envProjectId));

  const errors: string[] = [];
  const invalidFields: string[] = [];

  if (fileProjectId && envProjectId && fileProjectId !== envProjectId && !isDemoEmulatorOverride) {
    invalidFields.push('projectId');
    errors.push(
      `Project ID mismatch: environment specifies "${envProjectId}" while "${fileConfig!.path}" specifies "${fileProjectId}"`
    );
  }

  if (fileDatabaseId && envDatabaseId && fileDatabaseId !== envDatabaseId) {
    invalidFields.push('firestoreDatabaseId');
    errors.push(
      `Firestore database ID mismatch: environment specifies "${envDatabaseId}" while "${fileConfig!.path}" specifies "${fileDatabaseId}"`
    );
  }

  if (
    fileStorageBucket &&
    explicitEnvStorageBucket &&
    fileStorageBucket !== explicitEnvStorageBucket &&
    !isDemoEmulatorOverride
  ) {
    invalidFields.push('storageBucket');
    errors.push(
      `Storage bucket mismatch: environment specifies "${explicitEnvStorageBucket}" while "${fileConfig!.path}" specifies "${fileStorageBucket}"`
    );
  }

  const projectId = (isDemoEmulatorOverride ? envProjectId : fileProjectId || envProjectId) || '';
  const firestoreDatabaseId = fileDatabaseId || envDatabaseId || '';
  const storageBucket =
    (isDemoEmulatorOverride
      ? envStorageBucket || `${projectId}.appspot.com`
      : fileStorageBucket || envStorageBucket) ||
    (projectId ? `${projectId}.firebasestorage.app` : '');

  if (!projectId) {
    invalidFields.push('projectId');
    errors.push(
      'Firebase "projectId" is missing (set in firebase-applet-config.json or FIREBASE_PROJECT_ID/GCLOUD_PROJECT)'
    );
  } else if (isPlaceholder(projectId)) {
    invalidFields.push('projectId');
    errors.push(`"projectId" still contains placeholder value "${projectId}"`);
  } else if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId)) {
    invalidFields.push('projectId');
    errors.push(`"projectId" ("${projectId}") is not a valid Firebase project ID`);
  }

  if (!firestoreDatabaseId) {
    invalidFields.push('firestoreDatabaseId');
    errors.push(
      'Firestore "firestoreDatabaseId" is missing (set in firebase-applet-config.json or FIRESTORE_DATABASE_ID)'
    );
  } else if (isPlaceholder(firestoreDatabaseId)) {
    invalidFields.push('firestoreDatabaseId');
    errors.push(`"firestoreDatabaseId" still contains placeholder value "${firestoreDatabaseId}"`);
  } else if (
    firestoreDatabaseId !== '(default)' &&
    !/^[a-z][a-z0-9-]{2,62}$/.test(firestoreDatabaseId)
  ) {
    invalidFields.push('firestoreDatabaseId');
    errors.push(`"firestoreDatabaseId" ("${firestoreDatabaseId}") is not a valid Firestore database ID`);
  }

  if (!storageBucket) {
    invalidFields.push('storageBucket');
    errors.push('Firebase "storageBucket" is missing');
  } else if (isPlaceholder(storageBucket)) {
    invalidFields.push('storageBucket');
    errors.push(`"storageBucket" still contains placeholder value "${storageBucket}"`);
  }

  if (errors.length > 0) {
    throw new FirebaseAdminConfigError(
      `Invalid or missing Admin Firebase configuration (${errors.join('; ')}).`,
      Array.from(new Set(invalidFields))
    );
  }

  return {
    projectId,
    firestoreDatabaseId,
    storageBucket,
    source: fileConfig ? fileConfig.path : 'environment',
  };
}

export function getAdminAppAndDb(options: ResolveAdminConfigOptions & { appName?: string } = {}): {
  config: AdminFirebaseConfig;
  app: admin.app.App;
  db: Firestore;
} {
  const config = resolveAdminFirebaseConfig(options);

  let appInstance: admin.app.App;
  if (options.appName) {
    const existing = admin.apps.find((candidate) => candidate?.name === options.appName);
    appInstance =
      existing ??
      admin.initializeApp(
        {
          projectId: config.projectId,
          storageBucket: config.storageBucket,
        },
        options.appName
      );
  } else {
    appInstance = admin.apps.length
      ? admin.app()
      : admin.initializeApp({
          projectId: config.projectId,
          storageBucket: config.storageBucket,
        });
  }

  const firestoreDb = getFirestore(appInstance, config.firestoreDatabaseId);
  return { config, app: appInstance, db: firestoreDb };
}

export interface DiagnosticDocRefLike {
  path: string;
  set(data: Record<string, unknown>): Promise<unknown>;
  get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
  delete(): Promise<unknown>;
}

export interface DiagnosticFirestoreLike {
  databaseId?: string;
  collection(name: string): {
    doc(id: string): DiagnosticDocRefLike;
  };
}

export interface DatabaseRoundTripResult {
  ok: true;
  projectId: string;
  databaseId: string;
  docPath: string;
  writeVerified: true;
  readVerified: true;
  cleanedUp: boolean;
  verifiedAt: string;
}

export async function verifyDatabaseReadWrite(
  firestoreDb: DiagnosticFirestoreLike,
  expectedConfig: Pick<AdminFirebaseConfig, 'projectId' | 'firestoreDatabaseId'>,
  actorUid: string,
  options: { keepRecord?: boolean; nonce?: string } = {}
): Promise<DatabaseRoundTripResult> {
  if (
    typeof firestoreDb.databaseId === 'string' &&
    firestoreDb.databaseId !== expectedConfig.firestoreDatabaseId
  ) {
    throw new Error(
      `Firestore instance targets database "${firestoreDb.databaseId}" instead of expected "${expectedConfig.firestoreDatabaseId}".`
    );
  }

  const safeUid = (actorUid || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const nonce = options.nonce || crypto.randomBytes(8).toString('hex');
  const docId = `cf_verify_${safeUid}_${nonce}`;
  const docRef = firestoreDb.collection('_diagnostics').doc(docId);
  const verifiedAt = new Date().toISOString();

  await docRef.set({
    kind: 'stage0_roundtrip_verification',
    projectId: expectedConfig.projectId,
    databaseId: expectedConfig.firestoreDatabaseId,
    actorUid,
    nonce,
    verifiedAt,
  });

  const snap = await docRef.get();
  const data = snap.data();

  if (!snap.exists || !data) {
    throw new Error(
      `Database verification read failed: document "${docRef.path}" was not found after write.`
    );
  }

  if (data.nonce !== nonce || data.databaseId !== expectedConfig.firestoreDatabaseId) {
    throw new Error(
      `Database verification payload mismatch at "${docRef.path}".`
    );
  }

  const shouldCleanup = options.keepRecord !== true;
  if (shouldCleanup) {
    await docRef.delete();
  }

  return {
    ok: true,
    projectId: expectedConfig.projectId,
    databaseId: expectedConfig.firestoreDatabaseId,
    docPath: docRef.path,
    writeVerified: true,
    readVerified: true,
    cleanedUp: shouldCleanup,
    verifiedAt,
  };
}

function wrapQuery(query: Query): QueryLike {
  return {
    where(field: string, op: string, value: unknown): QueryLike {
      return wrapQuery(query.where(field, op as WhereFilterOp, value));
    },
    limit(n: number): QueryLike {
      return wrapQuery(query.limit(n));
    },
    // Expose underlying query via symbol-like hidden property
    ...({ _raw: query } as Record<string, unknown>),
  } as QueryLike;
}

export function createFirestoreTxStore(firestoreDb: Firestore): TxStore {
  return {
    collection(name: string): CollectionRefLike {
      const col = firestoreDb.collection(name);
      return {
        doc(id?: string): DocRefLike {
          const ref = id ? col.doc(id) : col.doc();
          return {
            id: ref.id,
            path: ref.path,
            _raw: ref,
          } as DocRefLike & { _raw: DocumentReference };
        },
        where(field: string, op: string, value: unknown): QueryLike {
          return wrapQuery(col.where(field, op as WhereFilterOp, value));
        },
      };
    },
    async runTransaction<T>(fn: (tx: TxLike) => Promise<T>): Promise<T> {
      return await firestoreDb.runTransaction(async (t) => {
        return await fn({
          async getDoc(ref: DocRefLike) {
            const rawRef = (ref as DocRefLike & { _raw: DocumentReference })._raw;
            const snap = await t.get(rawRef);
            return {
              id: snap.id,
              exists: snap.exists,
              data: () => snap.data(),
            };
          },
          async getQuery(q: QueryLike) {
            const rawQuery = (q as QueryLike & { _raw: Query })._raw;
            const snap = await t.get(rawQuery);
            return {
              empty: snap.empty,
              docs: snap.docs.map((d) => ({
                id: d.id,
                exists: d.exists,
                data: () => d.data(),
              })),
            };
          },
          set(ref: DocRefLike, data: Record<string, any>, options?: { merge?: boolean }) {
            const rawRef = (ref as DocRefLike & { _raw: DocumentReference })._raw;
            if (options?.merge) {
              t.set(rawRef, data, { merge: true });
            } else {
              t.set(rawRef, data);
            }
          },
          update(ref: DocRefLike, data: Record<string, any>) {
            const rawRef = (ref as DocRefLike & { _raw: DocumentReference })._raw;
            t.update(rawRef, data);
          },
          delete(ref: DocRefLike) {
            const rawRef = (ref as DocRefLike & { _raw: DocumentReference })._raw;
            t.delete(rawRef);
          },
        });
      });
    },
    serverTimestamp() {
      return FieldValue.serverTimestamp();
    },
    nowMs() {
      return Date.now();
    },
    randomShareToken() {
      return crypto.randomBytes(24).toString('base64url');
    },
  };
}

const initialized = getAdminAppAndDb();

export const firebaseAdminConfig = initialized.config;
export const app = initialized.app;
export const db = initialized.db;
export const txStore = createFirestoreTxStore(db);
export { admin, FieldValue, Timestamp };
export type { DocumentData, DocumentSnapshot };
