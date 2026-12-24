import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  validateClientFirebaseConfig,
  FirebaseConfigError,
  getScopedStorageKey,
} from './firebaseConfig.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '../..');
const rawAppletConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8')
);

const OLD_PROJECT_ID = 'magnificent-handbook-15wls';
const OLD_DATABASE_ID = 'ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f';

test('validateClientFirebaseConfig accepts canonical firebase-applet-config.json', () => {
  const cfg = validateClientFirebaseConfig(rawAppletConfig);
  assert.equal(cfg.projectId, rawAppletConfig.projectId);
  assert.equal(cfg.firestoreDatabaseId, rawAppletConfig.firestoreDatabaseId);
  assert.equal(cfg.storageBucket, rawAppletConfig.storageBucket);
  assert.notEqual(cfg.projectId, OLD_PROJECT_ID);
  assert.notEqual(cfg.firestoreDatabaseId, OLD_DATABASE_ID);
  assert.ok(cfg.apiKey.length > 10);
  assert.ok(cfg.appId.length > 10);
  assert.ok(cfg.authDomain.length > 5);
});

test('validateClientFirebaseConfig throws clear FirebaseConfigError on missing, placeholder, or invalid fields', () => {
  assert.throws(
    () => validateClientFirebaseConfig(null),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.message.includes('[Medical Zen Firebase Config Error]')
  );

  assert.throws(
    () => validateClientFirebaseConfig({}),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.invalidFields.includes('projectId') &&
      err.invalidFields.includes('firestoreDatabaseId')
  );

  assert.throws(
    () =>
      validateClientFirebaseConfig({
        ...rawAppletConfig,
        projectId: 'remixed-medical-zen',
      }),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.message.includes('placeholder') &&
      err.invalidFields.includes('projectId')
  );

  assert.throws(
    () =>
      validateClientFirebaseConfig({
        ...rawAppletConfig,
        firestoreDatabaseId: '',
      }),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.invalidFields.includes('firestoreDatabaseId')
  );

  assert.throws(
    () =>
      validateClientFirebaseConfig({
        ...rawAppletConfig,
        projectId: 'BAD_ID',
      }),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.invalidFields.includes('projectId')
  );

  assert.throws(
    () =>
      validateClientFirebaseConfig(rawAppletConfig, {
        VITE_FIREBASE_PROJECT_ID: 'medical-zen',
        VITE_FIRESTORE_DATABASE_ID: '(default)',
      }),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.message.includes('Inconsistent projectId') &&
      err.message.includes('Inconsistent firestoreDatabaseId') &&
      err.invalidFields.includes('projectId') &&
      err.invalidFields.includes('firestoreDatabaseId')
  );

  assert.throws(
    () =>
      validateClientFirebaseConfig(rawAppletConfig, {
        VITE_FIREBASE_AUTH_DOMAIN: 'other-project.firebaseapp.com',
        VITE_FIREBASE_API_KEY: 'AIzaSyOtherKeyValue1234567890',
      }),
    (err: unknown) =>
      err instanceof FirebaseConfigError &&
      err.message.includes('Inconsistent authDomain') &&
      err.message.includes('Inconsistent apiKey') &&
      err.invalidFields.includes('authDomain') &&
      err.invalidFields.includes('apiKey')
  );
});

test('getScopedStorageKey namespaces keys by project, database, and uid', () => {
  const keyA = getScopedStorageKey('selected_pharmacy_id', {
    projectId: rawAppletConfig.projectId,
    databaseId: rawAppletConfig.firestoreDatabaseId,
    uid: 'user-1',
  });
  const keyB = getScopedStorageKey('selected_pharmacy_id', {
    projectId: rawAppletConfig.projectId,
    databaseId: rawAppletConfig.firestoreDatabaseId,
    uid: 'user-2',
  });
  const keyOld = getScopedStorageKey('selected_pharmacy_id', {
    projectId: OLD_PROJECT_ID,
    databaseId: OLD_DATABASE_ID,
    uid: 'user-1',
  });

  assert.notEqual(keyA, keyB);
  assert.notEqual(keyA, keyOld);
  assert.ok(keyA.includes(rawAppletConfig.projectId));
  assert.ok(keyA.includes(rawAppletConfig.firestoreDatabaseId));
  assert.ok(keyA.includes('user-1'));
});

test('project rules and config files stay aligned and contain no stale previous identifiers', () => {
  const expectedProjectId = rawAppletConfig.projectId;
  const expectedDatabaseId = rawAppletConfig.firestoreDatabaseId;

  const functionsAppletConfig = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'functions/firebase-applet-config.json'), 'utf8')
  );
  assert.deepEqual(functionsAppletConfig, rawAppletConfig);

  const storageRules = fs.readFileSync(path.join(ROOT_DIR, 'storage.rules'), 'utf8');
  assert.ok(
    storageRules.includes(`/databases/${expectedDatabaseId}/documents/memberships/`),
    'storage.rules must reference the configured named Firestore database'
  );
  assert.ok(
    !storageRules.includes('/databases/(default)/'),
    'storage.rules must not reference (default) database'
  );
  assert.ok(!storageRules.includes(OLD_DATABASE_ID));
  assert.ok(!storageRules.includes(OLD_PROJECT_ID));

  const firebaseJson = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'firebase.json'), 'utf8')
  );
  assert.equal(firebaseJson.firestore?.database, expectedDatabaseId);
  assert.ok(!JSON.stringify(firebaseJson).includes(OLD_DATABASE_ID));
  assert.ok(!JSON.stringify(firebaseJson).includes(OLD_PROJECT_ID));

  const firebaserc = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, '.firebaserc'), 'utf8')
  );
  assert.equal(firebaserc.projects?.default, expectedProjectId);
  assert.ok(!JSON.stringify(firebaserc).includes(OLD_PROJECT_ID));

  const catalogueApi = fs.readFileSync(
    path.join(ROOT_DIR, 'src/lib/catalogueApi.ts'),
    'utf8'
  );
  assert.ok(
    !catalogueApi.includes("'medical-zen'"),
    'catalogueApi.ts must not fall back to hardcoded medical-zen project ID'
  );
  assert.ok(
    catalogueApi.includes('callBackend'),
    'catalogueApi.ts must delegate callable calls through callBackend'
  );
  const firebaseTs = fs.readFileSync(path.join(ROOT_DIR, 'src/firebase.ts'), 'utf8');
  assert.ok(firebaseTs.includes('FIREBASE_PROJECT_ID'));
  assert.ok(firebaseTs.includes('FIRESTORE_DATABASE_ID'));

  const importScript = fs.readFileSync(
    path.join(ROOT_DIR, 'scripts/import-catalogue.ts'),
    'utf8'
  );
  assert.ok(!importScript.includes('admin.firestore()'));
  assert.ok(importScript.includes('getFirestore(app, databaseId)'));
});
