"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const firebaseAdmin_1 = require("./firebaseAdmin");
const ROOT_DIR = node_path_1.default.resolve(__dirname, '../..');
const CLIENT_APPLET_CONFIG = JSON.parse(node_fs_1.default.readFileSync(node_path_1.default.join(ROOT_DIR, 'firebase-applet-config.json'), 'utf8'));
(0, node_test_1.default)('resolveAdminFirebaseConfig matches client firebase-applet-config.json project and database', () => {
    const adminConfig = (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({
        configPath: node_path_1.default.join(ROOT_DIR, 'firebase-applet-config.json'),
        env: {},
    });
    strict_1.default.equal(adminConfig.projectId, CLIENT_APPLET_CONFIG.projectId);
    strict_1.default.equal(adminConfig.firestoreDatabaseId, CLIENT_APPLET_CONFIG.firestoreDatabaseId);
    strict_1.default.equal(adminConfig.storageBucket, CLIENT_APPLET_CONFIG.storageBucket);
});
(0, node_test_1.default)('resolveAdminFirebaseConfig supports runtime env vars when file is absent', () => {
    const missingPath = node_path_1.default.join(node_os_1.default.tmpdir(), `nonexistent-${Date.now()}.json`);
    const adminConfig = (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({
        configPath: missingPath,
        env: {
            FIREBASE_CONFIG: JSON.stringify({
                projectId: CLIENT_APPLET_CONFIG.projectId,
                storageBucket: CLIENT_APPLET_CONFIG.storageBucket,
            }),
            FIRESTORE_DATABASE_ID: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
        },
    });
    strict_1.default.equal(adminConfig.projectId, CLIENT_APPLET_CONFIG.projectId);
    strict_1.default.equal(adminConfig.firestoreDatabaseId, CLIENT_APPLET_CONFIG.firestoreDatabaseId);
    strict_1.default.equal(adminConfig.source, 'environment');
});
(0, node_test_1.default)('resolveAdminFirebaseConfig throws clear startup errors on missing, placeholder, or conflicting config', () => {
    const missingPath = node_path_1.default.join(node_os_1.default.tmpdir(), `missing-${Date.now()}.json`);
    // Missing both file and env
    strict_1.default.throws(() => (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({ configPath: missingPath, env: {} }), (err) => err instanceof firebaseAdmin_1.FirebaseAdminConfigError &&
        err.message.includes('[Medical Zen Admin Firebase Config Error]') &&
        err.invalidFields.includes('projectId') &&
        err.invalidFields.includes('firestoreDatabaseId'));
    // Placeholder projectId
    strict_1.default.throws(() => (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({
        configPath: missingPath,
        env: {
            FIREBASE_PROJECT_ID: 'remixed-medical-zen',
            FIRESTORE_DATABASE_ID: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
        },
    }), (err) => err instanceof firebaseAdmin_1.FirebaseAdminConfigError &&
        err.message.includes('placeholder') &&
        err.invalidFields.includes('projectId'));
    // Mismatch between env and firebase-applet-config.json
    strict_1.default.throws(() => (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({
        configPath: node_path_1.default.join(ROOT_DIR, 'firebase-applet-config.json'),
        env: {
            FIRESTORE_DATABASE_ID: '(default)',
        },
    }), (err) => err instanceof firebaseAdmin_1.FirebaseAdminConfigError &&
        err.message.includes('mismatch') &&
        err.invalidFields.includes('firestoreDatabaseId'));
    // Non-emulator mismatch between env projectId and firebase-applet-config.json still throws
    strict_1.default.throws(() => (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({
        configPath: node_path_1.default.join(ROOT_DIR, 'firebase-applet-config.json'),
        env: {
            GCLOUD_PROJECT: 'demo-medicalzen',
        },
    }), (err) => err instanceof firebaseAdmin_1.FirebaseAdminConfigError &&
        err.message.includes('mismatch') &&
        err.invalidFields.includes('projectId'));
    // Emulator mode allows demo-* projectId override while preserving named firestoreDatabaseId
    const emuConfig = (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({
        configPath: node_path_1.default.join(ROOT_DIR, 'firebase-applet-config.json'),
        env: {
            FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
            GCLOUD_PROJECT: 'demo-medicalzen',
            FIREBASE_CONFIG: JSON.stringify({
                projectId: 'demo-medicalzen',
                storageBucket: 'demo-medicalzen.appspot.com',
            }),
        },
    });
    strict_1.default.equal(emuConfig.projectId, 'demo-medicalzen');
    strict_1.default.equal(emuConfig.firestoreDatabaseId, CLIENT_APPLET_CONFIG.firestoreDatabaseId);
    strict_1.default.equal(emuConfig.storageBucket, 'demo-medicalzen.appspot.com');
    // Malformed JSON config file
    const badJsonPath = node_path_1.default.join(node_os_1.default.tmpdir(), `bad-firebase-${Date.now()}.json`);
    node_fs_1.default.writeFileSync(badJsonPath, '{not-valid-json', 'utf8');
    try {
        strict_1.default.throws(() => (0, firebaseAdmin_1.resolveAdminFirebaseConfig)({ configPath: badJsonPath, env: {} }), (err) => err instanceof firebaseAdmin_1.FirebaseAdminConfigError &&
            err.message.includes('Failed to parse'));
    }
    finally {
        node_fs_1.default.unlinkSync(badJsonPath);
    }
});
(0, node_test_1.default)('verifyDatabaseReadWrite writes, reads, validates databaseId, and cleans up', async () => {
    const store = new Map();
    const fakeDb = {
        databaseId: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
        collection(colName) {
            return {
                doc(docId) {
                    const docPath = `${colName}/${docId}`;
                    return {
                        path: docPath,
                        async set(data) {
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
    const result = await (0, firebaseAdmin_1.verifyDatabaseReadWrite)(fakeDb, {
        projectId: CLIENT_APPLET_CONFIG.projectId,
        firestoreDatabaseId: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
    }, 'uid_test_123', { nonce: 'deadbeefcafebabe' });
    strict_1.default.equal(result.ok, true);
    strict_1.default.equal(result.projectId, CLIENT_APPLET_CONFIG.projectId);
    strict_1.default.equal(result.databaseId, CLIENT_APPLET_CONFIG.firestoreDatabaseId);
    strict_1.default.equal(result.writeVerified, true);
    strict_1.default.equal(result.readVerified, true);
    strict_1.default.equal(result.cleanedUp, true);
    strict_1.default.equal(store.size, 0, 'Diagnostic test document should be cleaned up after read');
    // Rejects mismatched database instance
    const wrongDb = {
        ...fakeDb,
        databaseId: '(default)',
    };
    await strict_1.default.rejects(() => (0, firebaseAdmin_1.verifyDatabaseReadWrite)(wrongDb, {
        projectId: CLIENT_APPLET_CONFIG.projectId,
        firestoreDatabaseId: CLIENT_APPLET_CONFIG.firestoreDatabaseId,
    }, 'uid_test_123'), /instead of expected/);
});
(0, node_test_1.default)('Cloud Functions modules exclusively use ./firebaseAdmin instead of raw admin.firestore()', () => {
    const indexSrc = node_fs_1.default.readFileSync(node_path_1.default.join(ROOT_DIR, 'functions/src/index.ts'), 'utf8');
    const catalogueSrc = node_fs_1.default.readFileSync(node_path_1.default.join(ROOT_DIR, 'functions/src/catalogue.ts'), 'utf8');
    for (const [name, src] of [
        ['functions/src/index.ts', indexSrc],
        ['functions/src/catalogue.ts', catalogueSrc],
    ]) {
        strict_1.default.ok(!src.includes('admin.firestore()') && !src.includes('admin.firestore.'), `${name} must not call admin.firestore() or admin.firestore.* (use ./firebaseAdmin exports)`);
        strict_1.default.ok(!src.includes('admin.initializeApp('), `${name} must not call admin.initializeApp() directly`);
        strict_1.default.ok(src.includes("from './firebaseAdmin'"), `${name} must import shared Admin SDK from ./firebaseAdmin`);
    }
});
