"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const pharmacyRegistration_1 = require("./pharmacyRegistration");
class InMemoryTxStore {
    collections = new Map();
    seq = 0;
    lock = Promise.resolve();
    getCol(name) {
        let col = this.collections.get(name);
        if (!col) {
            col = new Map();
            this.collections.set(name, col);
        }
        return col;
    }
    getDocData(colName, id) {
        return this.getCol(colName).get(id);
    }
    countDocs(colName) {
        return this.getCol(colName).size;
    }
    makeDocRef(colName, id) {
        const docId = id || `${colName}_${++this.seq}`;
        return {
            id: docId,
            path: `${colName}/${docId}`,
        };
    }
    makeQuery(colName, filters = [], maxCount) {
        return {
            where: (field, op, value) => this.makeQuery(colName, [...filters, { field, op, value }], maxCount),
            limit: (n) => this.makeQuery(colName, filters, n),
            ...{ _col: colName, _filters: filters, _limit: maxCount },
        };
    }
    collection(name) {
        return {
            doc: (id) => this.makeDocRef(name, id),
            where: (field, op, value) => this.makeQuery(name, [{ field, op, value }]),
        };
    }
    async runTransaction(fn) {
        // Serialize transactions like Firestore optimistic concurrency retry
        const prev = this.lock;
        let release;
        this.lock = new Promise((res) => {
            release = res;
        });
        await prev;
        try {
            const staged = [];
            const tx = {
                getDoc: async (ref) => {
                    const [colName, docId] = ref.path.split('/');
                    const data = this.getCol(colName).get(docId);
                    return {
                        id: docId,
                        exists: data !== undefined,
                        data: () => (data ? { ...data } : undefined),
                    };
                },
                getQuery: async (q) => {
                    const meta = q;
                    const col = this.getCol(meta._col);
                    let docs = Array.from(col.entries())
                        .filter(([, d]) => meta._filters.every((f) => f.op === '==' && d[f.field] === f.value))
                        .map(([id, d]) => ({
                        id,
                        exists: true,
                        data: () => ({ ...d }),
                    }));
                    if (typeof meta._limit === 'number') {
                        docs = docs.slice(0, meta._limit);
                    }
                    return { empty: docs.length === 0, docs };
                },
                set: (ref, data, options) => {
                    const [colName, docId] = ref.path.split('/');
                    staged.push(() => {
                        const col = this.getCol(colName);
                        col.set(docId, options?.merge ? { ...(col.get(docId) || {}), ...data } : { ...data });
                    });
                },
                update: (ref, data) => {
                    const [colName, docId] = ref.path.split('/');
                    staged.push(() => {
                        const col = this.getCol(colName);
                        col.set(docId, { ...(col.get(docId) || {}), ...data });
                    });
                },
                delete: (ref) => {
                    const [colName, docId] = ref.path.split('/');
                    staged.push(() => {
                        this.getCol(colName).delete(docId);
                    });
                },
            };
            const out = await fn(tx);
            for (const apply of staged)
                apply();
            return out;
        }
        finally {
            release();
        }
    }
    serverTimestamp() {
        return new Date().toISOString();
    }
    nowMs() {
        return Date.now();
    }
    randomShareToken() {
        return `tok_${++this.seq}`;
    }
}
const BASE_PAYLOAD = {
    name: 'adi pharmacy',
    addressLine: 'gali no 20',
    city: 'badarpur',
    state: 'Delhi',
    pincode: '110044',
    phone: '09999264159',
    gstin: null,
    drugLicenceNo: null,
    invoicePrefix: 'MZ',
};
const CALLER = {
    uid: 'user-owner-1',
    email: 'Owner.New@Gmail.com',
    emailVerified: true,
};
(0, node_test_1.default)('executeCreatePharmacyTx creates pharmacy, owner membership, and settings atomically', async () => {
    const store = new InMemoryTxStore();
    const res = await (0, pharmacyRegistration_1.executeCreatePharmacyTx)(store, CALLER, { ...BASE_PAYLOAD, requestId: 'req_12345678' }, (nowMs) => new Date(nowMs + 30 * 86400 * 1000).toISOString());
    strict_1.default.equal(res.success, true);
    strict_1.default.ok(res.pharmacyId);
    strict_1.default.equal(res.replayed, undefined);
    const pharmacy = store.getDocData('pharmacies', res.pharmacyId);
    strict_1.default.ok(pharmacy);
    strict_1.default.equal(pharmacy.name, 'adi pharmacy');
    strict_1.default.equal(pharmacy.ownerUid, CALLER.uid);
    strict_1.default.equal(pharmacy.ownerEmail, 'owner.new@gmail.com');
    strict_1.default.equal(pharmacy.subscriptionStatus, 'trial');
    strict_1.default.equal(pharmacy.planId, 'trial');
    const membership = store.getDocData('memberships', `${res.pharmacyId}_${CALLER.uid}`);
    strict_1.default.ok(membership);
    strict_1.default.equal(membership.role, 'owner');
    strict_1.default.equal(membership.status, 'active');
    strict_1.default.equal(membership.email, 'owner.new@gmail.com');
    const settings = store.getDocData('settings', res.pharmacyId);
    strict_1.default.ok(settings);
    strict_1.default.equal(settings.invoicePrefix, 'MZ');
    // Replaying the same requestId returns existing pharmacyId without creating duplicates
    const replay = await (0, pharmacyRegistration_1.executeCreatePharmacyTx)(store, CALLER, { ...BASE_PAYLOAD, requestId: 'req_12345678' }, (nowMs) => new Date(nowMs + 30 * 86400 * 1000).toISOString());
    strict_1.default.equal(replay.pharmacyId, res.pharmacyId);
    strict_1.default.equal(replay.replayed, true);
    strict_1.default.equal(store.countDocs('pharmacies'), 1);
    strict_1.default.equal(store.countDocs('memberships'), 1);
});
(0, node_test_1.default)('executeCreatePharmacyTx rejects unverified users and invalid fields with proper HttpsError codes', async () => {
    const store = new InMemoryTxStore();
    await strict_1.default.rejects(() => (0, pharmacyRegistration_1.executeCreatePharmacyTx)(store, { uid: 'u1', email: 'test@gmail.com', emailVerified: false }, BASE_PAYLOAD, (ms) => ms), (err) => err?.code === 'unauthenticated');
    await strict_1.default.rejects(() => (0, pharmacyRegistration_1.executeCreatePharmacyTx)(store, CALLER, { ...BASE_PAYLOAD, pincode: '00000' }, (ms) => ms), (err) => err?.code === 'invalid-argument' && /pincode/i.test(err?.message || ''));
    strict_1.default.equal(store.countDocs('pharmacies'), 0);
    strict_1.default.equal(store.countDocs('memberships'), 0);
});
(0, node_test_1.default)('executeCreatePharmacyTx blocks duplicate active memberships inside the transaction', async () => {
    const store = new InMemoryTxStore();
    const [r1, r2] = await Promise.allSettled([
        (0, pharmacyRegistration_1.executeCreatePharmacyTx)(store, CALLER, BASE_PAYLOAD, (ms) => ms),
        (0, pharmacyRegistration_1.executeCreatePharmacyTx)(store, CALLER, BASE_PAYLOAD, (ms) => ms),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    strict_1.default.equal(fulfilled.length, 1);
    strict_1.default.equal(rejected.length, 1);
    strict_1.default.equal(rejected[0].reason?.code, 'failed-precondition');
    strict_1.default.equal(store.countDocs('pharmacies'), 1);
    strict_1.default.equal(store.countDocs('memberships'), 1);
});
