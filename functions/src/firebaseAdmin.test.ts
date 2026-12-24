import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveAdminFirebaseConfig,
  FirebaseAdminConfigError,
  verifyDatabaseReadWrite,
  type DiagnosticFirestoreLike,
} from './firebaseAdmin';

const ROOT_DIR = path.resolve(__dirname, '../..');
const CLIENT_APPLET_CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8')
);

test('resolveAdminFirebaseConfig matches client firebase-applet-config.json project and database', () => {
  const adminConfig = resolveAdminFirebaseConfig({
    configPath: path.join(ROOT_DIR, 'firebase-applet-config.json'),
    env: {},
  });

  assert.equal(adminConfig.projectId, CLIENT_APPLET_CONFIG.projectId);
  assert.equal(
    adminConfig.firestoreDatabaseId,
    CLIENT_APPLET_CONFIG.firestoreDatabaseId
  );
  assert.equal(adminConfig.storageBucket, CLIENT_APPLET_CONFIG.storageBucket);
});

test('resolveAdminFirebaseConfig supports runtime env vars when file is absent', () => {
  const missingPath = path.join(os.tmpdir(), `nonexistent-${Date.now()}.json`);
  const adminConfig = resolveAdminFirebaseConfig({
    configPath: missingPath,
    env: {
      FIREBASE_CONFIG: JSON.stringify({
        projectId: CLIENT_APPLET_CONFIG.projectId,
        storageBucket: CLIENT_APPLET_CONFIG.storageBucket,
      }),
      FIRESTORE_DATABASE_ID: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
    },
  });

  assert.equal(adminConfig.projectId, CLIENT_APPLET_CONFIG.projectId);
  assert.equal(
    adminConfig.firestoreDatabaseId,
    CLIENT_APPLET_CONFIG.firestoreDatabaseId
  );
  assert.equal(adminConfig.source, 'environment');
});

test('resolveAdminFirebaseConfig throws clear startup errors on missing, placeholder, or conflicting config', () => {
  const missingPath = path.join(os.tmpdir(), `missing-${Date.now()}.json`);

  // Missing both file and env
  assert.throws(
    () => resolveAdminFirebaseConfig({ configPath: missingPath, env: {} }),
    (err: unknown) =>
      err instanceof FirebaseAdminConfigError &&
      err.message.includes('[Medical Zen Admin Firebase Config Error]') &&
      err.invalidFields.includes('projectId') &&
      err.invalidFields.includes('firestoreDatabaseId')
  );

  // Placeholder projectId
  assert.throws(
    () =>
      resolveAdminFirebaseConfig({
        configPath: missingPath,
        env: {
          FIREBASE_PROJECT_ID: 'remixed-medical-zen',
          FIRESTORE_DATABASE_ID: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
        },
      }),
    (err: unknown) =>
      err instanceof FirebaseAdminConfigError &&
      err.message.includes('placeholder') &&
      err.invalidFields.includes('projectId')
  );

  // Mismatch between env and firebase-applet-config.json
  assert.throws(
    () =>
      resolveAdminFirebaseConfig({
        configPath: path.join(ROOT_DIR, 'firebase-applet-config.json'),
        env: {
          FIRESTORE_DATABASE_ID: '(default)',
        },
      }),
    (err: unknown) =>
      err instanceof FirebaseAdminConfigError &&
      err.message.includes('mismatch') &&
      err.invalidFields.includes('firestoreDatabaseId')
  );

  // Non-emulator mismatch between env projectId and firebase-applet-config.json still throws
  assert.throws(
    () =>
      resolveAdminFirebaseConfig({
        configPath: path.join(ROOT_DIR, 'firebase-applet-config.json'),
        env: {
          GCLOUD_PROJECT: 'demo-medicalzen',
        },
      }),
    (err: unknown) =>
      err instanceof FirebaseAdminConfigError &&
      err.message.includes('mismatch') &&
      err.invalidFields.includes('projectId')
  );

  // Emulator mode allows demo-* projectId override while preserving named firestoreDatabaseId
  const emuConfig = resolveAdminFirebaseConfig({
    configPath: path.join(ROOT_DIR, 'firebase-applet-config.json'),
    env: {
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
      GCLOUD_PROJECT: 'demo-medicalzen',
      FIREBASE_CONFIG: JSON.stringify({
        projectId: 'demo-medicalzen',
        storageBucket: 'demo-medicalzen.appspot.com',
      }),
    },
  });
  assert.equal(emuConfig.projectId, 'demo-medicalzen');
  assert.equal(emuConfig.firestoreDatabaseId, CLIENT_APPLET_CONFIG.firestoreDatabaseId);
  assert.equal(emuConfig.storageBucket, 'demo-medicalzen.appspot.com');

  // Malformed JSON config file
  const badJsonPath = path.join(os.tmpdir(), `bad-firebase-${Date.now()}.json`);
  fs.writeFileSync(badJsonPath, '{not-valid-json', 'utf8');
  try {
    assert.throws(
      () => resolveAdminFirebaseConfig({ configPath: badJsonPath, env: {} }),
      (err: unknown) =>
        err instanceof FirebaseAdminConfigError &&
        err.message.includes('Failed to parse')
    );
  } finally {
    fs.unlinkSync(badJsonPath);
  }
});

test('verifyDatabaseReadWrite writes, reads, validates databaseId, and cleans up', async () => {
  const store = new Map<string, Record<string, unknown>>();
  const fakeDb: DiagnosticFirestoreLike = {
    databaseId: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
    collection(colName: string) {
      return {
        doc(docId: string) {
          const docPath = `${colName}/${docId}`;
          return {
            path: docPath,
            async set(data: Record<string, unknown>) {
              store.set(docPath, { ...data });
            },
            async get() {
              const found = store.get(docPath);
              return {
                exists: Boolean(found),
                data: () => (found ? { ...found } : undefined),
              };
            },
            async delete() {
              store.delete(docPath);
            },
          };
        },
      };
    },
  };

  const result = await verifyDatabaseReadWrite(
    fakeDb,
    {
      projectId: CLIENT_APPLET_CONFIG.projectId,
      firestoreDatabaseId: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
    },
    'uid_test_123',
    { nonce: 'deadbeefcafebabe' }
  );

  assert.equal(result.ok, true);
  assert.equal(result.projectId, CLIENT_APPLET_CONFIG.projectId);
  assert.equal(result.databaseId, CLIENT_APPLET_CONFIG.firestoreDatabaseId);
  assert.equal(result.writeVerified, true);
  assert.equal(result.readVerified, true);
  assert.equal(result.cleanedUp, true);
  assert.equal(store.size, 0, 'Diagnostic test document should be cleaned up after read');

  // Rejects mismatched database instance
  const wrongDb: DiagnosticFirestoreLike = {
    ...fakeDb,
    databaseId: '(default)',
  };
  await assert.rejects(
    () =>
      verifyDatabaseReadWrite(
        wrongDb,
        {
          projectId: CLIENT_APPLET_CONFIG.projectId,
          firestoreDatabaseId: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
        },
        'uid_test_123'
      ),
    /instead of expected/
  );
});

test('Cloud Functions modules exclusively use ./firebaseAdmin instead of raw admin.firestore()', () => {
  const indexSrc = fs.readFileSync(path.join(ROOT_DIR, 'functions/src/index.ts'), 'utf8');
  const catalogueSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'functions/src/catalogue.ts'),
    'utf8'
  );

  for (const [name, src] of [
    ['functions/src/index.ts', indexSrc],
    ['functions/src/catalogue.ts', catalogueSrc],
  ] as const) {
    assert.ok(
      !src.includes('admin.firestore()') && !src.includes('admin.firestore.'),
      `${name} must not call admin.firestore() or admin.firestore.* (use ./firebaseAdmin exports)`
    );
    assert.ok(
      !src.includes('admin.initializeApp('),
      `${name} must not call admin.initializeApp() directly`
    );
    assert.ok(
      src.includes("from './firebaseAdmin'"),
      `${name} must import shared Admin SDK from ./firebaseAdmin`
    );
  }
});
