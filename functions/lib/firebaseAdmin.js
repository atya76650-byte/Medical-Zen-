"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.Timestamp = exports.FieldValue = exports.admin = exports.txStore = exports.db = exports.app = exports.firebaseAdminConfig = exports.FirebaseAdminConfigError = void 0;
exports.resolveAdminFirebaseConfig = resolveAdminFirebaseConfig;
exports.getAdminAppAndDb = getAdminAppAndDb;
exports.verifyDatabaseReadWrite = verifyDatabaseReadWrite;
exports.createFirestoreTxStore = createFirestoreTxStore;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const crypto = __importStar(require("crypto"));
const admin = __importStar(require("firebase-admin"));
exports.admin = admin;
const firestore_1 = require("firebase-admin/firestore");
Object.defineProperty(exports, "FieldValue", { enumerable: true, get: function () { return firestore_1.FieldValue; } });
Object.defineProperty(exports, "Timestamp", { enumerable: true, get: function () { return firestore_1.Timestamp; } });
class FirebaseAdminConfigError extends Error {
    invalidFields;
    constructor(message, invalidFields = []) {
        super(`[Medical Zen Admin Firebase Config Error] ${message}`);
        this.name = 'FirebaseAdminConfigError';
        this.invalidFields = invalidFields;
    }
}
exports.FirebaseAdminConfigError = FirebaseAdminConfigError;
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
function isPlaceholder(value) {
    return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}
function cleanString(value) {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}
function findConfigFile(explicitPath) {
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
        let parsed;
        try {
            const content = fs.readFileSync(candidate, 'utf8');
            parsed = JSON.parse(content);
        }
        catch (err) {
            throw new FirebaseAdminConfigError(`Failed to parse Firebase config at "${candidate}": ${err instanceof Error ? err.message : String(err)}`, ['config']);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new FirebaseAdminConfigError(`Firebase config at "${candidate}" must be a JSON object.`, ['config']);
        }
        return { path: candidate, raw: parsed };
    }
    return null;
}
function parseFirebaseConfigEnv(rawEnv) {
    if (!rawEnv || !rawEnv.trim().startsWith('{')) {
        return {};
    }
    try {
        const parsed = JSON.parse(rawEnv);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed
            : {};
    }
    catch {
        return {};
    }
}
function resolveAdminFirebaseConfig(options = {}) {
    const env = options.env ?? process.env;
    const fileConfig = findConfigFile(options.configPath);
    const envFirebaseJson = parseFirebaseConfigEnv(env.FIREBASE_CONFIG);
    const fileProjectId = fileConfig ? cleanString(fileConfig.raw.projectId) : undefined;
    const fileDatabaseId = fileConfig ? cleanString(fileConfig.raw.firestoreDatabaseId) : undefined;
    const fileStorageBucket = fileConfig ? cleanString(fileConfig.raw.storageBucket) : undefined;
    const envProjectId = cleanString(env.FIREBASE_PROJECT_ID) ||
        cleanString(env.GCLOUD_PROJECT) ||
        cleanString(env.GOOGLE_CLOUD_PROJECT) ||
        cleanString(envFirebaseJson.projectId);
    const envDatabaseId = cleanString(env.FIRESTORE_DATABASE_ID) ||
        cleanString(envFirebaseJson.firestoreDatabaseId) ||
        cleanString(envFirebaseJson.databaseId);
    const explicitEnvStorageBucket = cleanString(env.FIREBASE_STORAGE_BUCKET);
    const envStorageBucket = explicitEnvStorageBucket || cleanString(envFirebaseJson.storageBucket);
    const isEmulator = Boolean(cleanString(env.FIRESTORE_EMULATOR_HOST) ||
        cleanString(env.FIREBASE_AUTH_EMULATOR_HOST) ||
        cleanString(env.FIREBASE_STORAGE_EMULATOR_HOST) ||
        cleanString(env.FUNCTIONS_EMULATOR) === 'true');
    const isDemoEmulatorOverride = isEmulator && Boolean(envProjectId && /^demo-[a-z0-9-]+$/.test(envProjectId));
    const errors = [];
    const invalidFields = [];
    if (fileProjectId && envProjectId && fileProjectId !== envProjectId && !isDemoEmulatorOverride) {
        invalidFields.push('projectId');
        errors.push(`Project ID mismatch: environment specifies "${envProjectId}" while "${fileConfig.path}" specifies "${fileProjectId}"`);
    }
    if (fileDatabaseId && envDatabaseId && fileDatabaseId !== envDatabaseId) {
        invalidFields.push('firestoreDatabaseId');
        errors.push(`Firestore database ID mismatch: environment specifies "${envDatabaseId}" while "${fileConfig.path}" specifies "${fileDatabaseId}"`);
    }
    if (fileStorageBucket &&
        explicitEnvStorageBucket &&
        fileStorageBucket !== explicitEnvStorageBucket &&
        !isDemoEmulatorOverride) {
        invalidFields.push('storageBucket');
        errors.push(`Storage bucket mismatch: environment specifies "${explicitEnvStorageBucket}" while "${fileConfig.path}" specifies "${fileStorageBucket}"`);
    }
    const projectId = (isDemoEmulatorOverride ? envProjectId : fileProjectId || envProjectId) || '';
    const firestoreDatabaseId = fileDatabaseId || envDatabaseId || '';
    const storageBucket = (isDemoEmulatorOverride
        ? envStorageBucket || `${projectId}.appspot.com`
        : fileStorageBucket || envStorageBucket) ||
        (projectId ? `${projectId}.firebasestorage.app` : '');
    if (!projectId) {
        invalidFields.push('projectId');
        errors.push('Firebase "projectId" is missing (set in firebase-applet-config.json or FIREBASE_PROJECT_ID/GCLOUD_PROJECT)');
    }
    else if (isPlaceholder(projectId)) {
        invalidFields.push('projectId');
        errors.push(`"projectId" still contains placeholder value "${projectId}"`);
    }
    else if (!/^[a-z][a-z0-9-]{4,29}$/.test(projectId)) {
        invalidFields.push('projectId');
        errors.push(`"projectId" ("${projectId}") is not a valid Firebase project ID`);
    }
    if (!firestoreDatabaseId) {
        invalidFields.push('firestoreDatabaseId');
        errors.push('Firestore "firestoreDatabaseId" is missing (set in firebase-applet-config.json or FIRESTORE_DATABASE_ID)');
    }
    else if (isPlaceholder(firestoreDatabaseId)) {
        invalidFields.push('firestoreDatabaseId');
        errors.push(`"firestoreDatabaseId" still contains placeholder value "${firestoreDatabaseId}"`);
    }
    else if (firestoreDatabaseId !== '(default)' &&
        !/^[a-z][a-z0-9-]{2,62}$/.test(firestoreDatabaseId)) {
        invalidFields.push('firestoreDatabaseId');
        errors.push(`"firestoreDatabaseId" ("${firestoreDatabaseId}") is not a valid Firestore database ID`);
    }
    if (!storageBucket) {
        invalidFields.push('storageBucket');
        errors.push('Firebase "storageBucket" is missing');
    }
    else if (isPlaceholder(storageBucket)) {
        invalidFields.push('storageBucket');
        errors.push(`"storageBucket" still contains placeholder value "${storageBucket}"`);
    }
    if (errors.length > 0) {
        throw new FirebaseAdminConfigError(`Invalid or missing Admin Firebase configuration (${errors.join('; ')}).`, Array.from(new Set(invalidFields)));
    }
    return {
        projectId,
        firestoreDatabaseId,
        storageBucket,
        source: fileConfig ? fileConfig.path : 'environment',
    };
}
function getAdminAppAndDb(options = {}) {
    const config = resolveAdminFirebaseConfig(options);
    let appInstance;
    if (options.appName) {
        const existing = admin.apps.find((candidate) => candidate?.name === options.appName);
        appInstance =
            existing ??
                admin.initializeApp({
                    projectId: config.projectId,
                    storageBucket: config.storageBucket,
                }, options.appName);
    }
    else {
        appInstance = admin.apps.length
            ? admin.app()
            : admin.initializeApp({
                projectId: config.projectId,
                storageBucket: config.storageBucket,
            });
    }
    const firestoreDb = (0, firestore_1.getFirestore)(appInstance, config.firestoreDatabaseId);
    return { config, app: appInstance, db: firestoreDb };
}
async function verifyDatabaseReadWrite(firestoreDb, expectedConfig, actorUid, options = {}) {
    if (typeof firestoreDb.databaseId === 'string' &&
        firestoreDb.databaseId !== expectedConfig.firestoreDatabaseId) {
        throw new Error(`Firestore instance targets database "${firestoreDb.databaseId}" instead of expected "${expectedConfig.firestoreDatabaseId}".`);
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
        throw new Error(`Database verification read failed: document "${docRef.path}" was not found after write.`);
    }
    if (data.nonce !== nonce || data.databaseId !== expectedConfig.firestoreDatabaseId) {
        throw new Error(`Database verification payload mismatch at "${docRef.path}".`);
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
function wrapQuery(query) {
    return {
        where(field, op, value) {
            return wrapQuery(query.where(field, op, value));
        },
        limit(n) {
            return wrapQuery(query.limit(n));
        },
        // Expose underlying query via symbol-like hidden property
        ...{ _raw: query },
    };
}
function createFirestoreTxStore(firestoreDb) {
    return {
        collection(name) {
            const col = firestoreDb.collection(name);
            return {
                doc(id) {
                    const ref = id ? col.doc(id) : col.doc();
                    return {
                        id: ref.id,
                        path: ref.path,
                        _raw: ref,
                    };
                },
                where(field, op, value) {
                    return wrapQuery(col.where(field, op, value));
                },
            };
        },
        async runTransaction(fn) {
            return await firestoreDb.runTransaction(async (t) => {
                return await fn({
                    async getDoc(ref) {
                        const rawRef = ref._raw;
                        const snap = await t.get(rawRef);
                        return {
                            id: snap.id,
                            exists: snap.exists,
                            data: () => snap.data(),
                        };
                    },
                    async getQuery(q) {
                        const rawQuery = q._raw;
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
                    set(ref, data, options) {
                        const rawRef = ref._raw;
                        if (options?.merge) {
                            t.set(rawRef, data, { merge: true });
                        }
                        else {
                            t.set(rawRef, data);
                        }
                    },
                    update(ref, data) {
                        const rawRef = ref._raw;
                        t.update(rawRef, data);
                    },
                    delete(ref) {
                        const rawRef = ref._raw;
                        t.delete(rawRef);
                    },
                });
            });
        },
        serverTimestamp() {
            return firestore_1.FieldValue.serverTimestamp();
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
exports.firebaseAdminConfig = initialized.config;
exports.app = initialized.app;
exports.db = initialized.db;
exports.txStore = createFirestoreTxStore(exports.db);
