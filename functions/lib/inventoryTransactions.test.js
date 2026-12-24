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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const crypto = __importStar(require("crypto"));
const inventoryTransactions_1 = require("./inventoryTransactions");
class AbortedConflictError extends Error {
    code = 'aborted';
    constructor(message) {
        super(message);
        this.name = 'AbortedConflictError';
    }
}
class TransactionalTestStore {
    collections = new Map();
    collectionVersions = new Map();
    autoIdCounter = 0;
    fixedNowMs = Date.UTC(2026, 6, 15, 10, 0, 0); // 15 July 2026 (FY 2026-27)
    tokenCounter = 0;
    totalTxAttempts = 0;
    totalTxRetries = 0;
    injectConflictsRemaining = 0;
    onBeforeCommit;
    setNowMs(ms) {
        this.fixedNowMs = ms;
    }
    getColMap(name) {
        let m = this.collections.get(name);
        if (!m) {
            m = new Map();
            this.collections.set(name, m);
        }
        return m;
    }
    getColVersion(name) {
        return this.collectionVersions.get(name) ?? 0;
    }
    seed(collection, id, data) {
        const col = this.getColMap(collection);
        col.set(id, {
            version: (col.get(id)?.version ?? 0) + 1,
            data: structuredClone(data),
        });
        this.collectionVersions.set(collection, this.getColVersion(collection) + 1);
    }
    getRaw(collection, id) {
        const entry = this.getColMap(collection).get(id);
        return entry ? structuredClone(entry.data) : undefined;
    }
    listRaw(collection) {
        const col = this.getColMap(collection);
        return Array.from(col.entries()).map(([id, entry]) => ({
            _id: id,
            ...structuredClone(entry.data),
        }));
    }
    collection(name) {
        const makeQuery = (filters, limitCount) => ({
            _collection: name,
            _filters: filters,
            _limit: limitCount,
            where(field, op, value) {
                return makeQuery([...filters, { field, op, value }], limitCount);
            },
            limit(n) {
                return makeQuery(filters, n);
            },
        });
        return {
            doc: (id) => {
                const resolvedId = id || `auto_${++this.autoIdCounter}`;
                return {
                    id: resolvedId,
                    path: `${name}/${resolvedId}`,
                };
            },
            where: (field, op, value) => {
                return makeQuery([{ field, op, value }]);
            },
        };
    }
    async runTransaction(fn) {
        const maxAttempts = 5;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            this.totalTxAttempts++;
            if (attempt > 1) {
                this.totalTxRetries++;
            }
            const readDocVersions = new Map();
            const readCollectionVersions = new Map();
            const pendingWrites = [];
            let hasWritten = false;
            const parsePath = (path) => {
                const idx = path.indexOf('/');
                return { collection: path.slice(0, idx), id: path.slice(idx + 1) };
            };
            const tx = {
                getDoc: async (ref) => {
                    if (hasWritten) {
                        throw new Error(`Firestore transaction violation: read after write on ${ref.path}`);
                    }
                    const { collection, id } = parsePath(ref.path);
                    const stored = this.getColMap(collection).get(id);
                    if (!readDocVersions.has(ref.path)) {
                        readDocVersions.set(ref.path, stored?.version ?? 0);
                    }
                    return {
                        id,
                        exists: Boolean(stored),
                        data: () => (stored ? structuredClone(stored.data) : undefined),
                    };
                },
                getQuery: async (query) => {
                    const q = query;
                    if (hasWritten) {
                        throw new Error(`Firestore transaction violation: query read after write on ${q._collection}`);
                    }
                    if (!readCollectionVersions.has(q._collection)) {
                        readCollectionVersions.set(q._collection, this.getColVersion(q._collection));
                    }
                    const col = this.getColMap(q._collection);
                    const docs = [];
                    for (const [id, entry] of col.entries()) {
                        const matches = q._filters.every((f) => {
                            const val = entry.data[f.field];
                            if (f.op === '==')
                                return val === f.value;
                            return false;
                        });
                        if (matches) {
                            if (!readDocVersions.has(`${q._collection}/${id}`)) {
                                readDocVersions.set(`${q._collection}/${id}`, entry.version);
                            }
                            docs.push({
                                id,
                                exists: true,
                                data: () => structuredClone(entry.data),
                            });
                            if (q._limit && docs.length >= q._limit)
                                break;
                        }
                    }
                    return { empty: docs.length === 0, docs };
                },
                set: (ref, data, options) => {
                    hasWritten = true;
                    const { collection, id } = parsePath(ref.path);
                    pendingWrites.push({
                        op: 'set',
                        collection,
                        id,
                        path: ref.path,
                        data: structuredClone(data),
                        merge: options?.merge,
                    });
                },
                update: (ref, data) => {
                    hasWritten = true;
                    const { collection, id } = parsePath(ref.path);
                    pendingWrites.push({
                        op: 'update',
                        collection,
                        id,
                        path: ref.path,
                        data: structuredClone(data),
                    });
                },
                delete: (ref) => {
                    hasWritten = true;
                    const { collection, id } = parsePath(ref.path);
                    pendingWrites.push({
                        op: 'delete',
                        collection,
                        id,
                        path: ref.path,
                        data: {},
                    });
                },
            };
            try {
                const result = await fn(tx);
                if (this.onBeforeCommit && pendingWrites.length > 0) {
                    await this.onBeforeCommit({
                        txAttempt: attempt,
                        paths: pendingWrites.map((w) => w.path),
                    });
                }
                if (this.injectConflictsRemaining > 0 && pendingWrites.length > 0) {
                    this.injectConflictsRemaining--;
                    throw new AbortedConflictError('Simulated transient Firestore transaction conflict');
                }
                // Optimistic concurrency check across all read documents & queries
                for (const [path, recordedVer] of readDocVersions.entries()) {
                    const { collection, id } = parsePath(path);
                    const currentVer = this.getColMap(collection).get(id)?.version ?? 0;
                    if (currentVer !== recordedVer) {
                        throw new AbortedConflictError(`Concurrent modification detected on ${path} (${recordedVer} != ${currentVer})`);
                    }
                }
                for (const [colName, recordedVer] of readCollectionVersions.entries()) {
                    const currentVer = this.getColVersion(colName);
                    if (currentVer !== recordedVer) {
                        throw new AbortedConflictError(`Concurrent query modification detected on ${colName}`);
                    }
                }
                // Commit writes atomically
                for (const w of pendingWrites) {
                    const col = this.getColMap(w.collection);
                    const existing = col.get(w.id);
                    if (w.op === 'delete') {
                        col.delete(w.id);
                    }
                    else if (w.op === 'update') {
                        if (!existing) {
                            throw new Error(`Cannot update missing document ${w.path}`);
                        }
                        col.set(w.id, {
                            version: existing.version + 1,
                            data: { ...structuredClone(existing.data), ...structuredClone(w.data) },
                        });
                    }
                    else {
                        const nextData = w.merge && existing
                            ? { ...structuredClone(existing.data), ...structuredClone(w.data) }
                            : structuredClone(w.data);
                        col.set(w.id, {
                            version: (existing?.version ?? 0) + 1,
                            data: nextData,
                        });
                    }
                    this.collectionVersions.set(w.collection, this.getColVersion(w.collection) + 1);
                }
                return result;
            }
            catch (err) {
                if (err instanceof AbortedConflictError && attempt < maxAttempts) {
                    continue;
                }
                throw err;
            }
        }
        throw new Error('Transaction exceeded max attempts');
    }
    serverTimestamp() {
        return new Date(this.fixedNowMs).toISOString();
    }
    nowMs() {
        return this.fixedNowMs;
    }
    randomShareToken() {
        this.tokenCounter++;
        return `share_tok_${this.tokenCounter}_${crypto.randomBytes(6).toString('hex')}`;
    }
}
function createSeededFixture(store) {
    const pharmacyId = 'ph_1';
    const owner = { uid: 'u_owner', emailVerified: true };
    const pharmacist = { uid: 'u_pharm', emailVerified: true };
    const cashier = { uid: 'u_cash', emailVerified: true };
    store.seed('pharmacies', pharmacyId, {
        pharmacyId,
        name: 'Zen Medico',
        invoicePrefix: 'MZ',
        nextInvoiceSeq: 1,
        roundOffBill: true,
        requireScheduleHDetails: false,
        subscriptionStatus: 'active',
        membershipExpiresAt: '2030-01-01T00:00:00.000Z',
    });
    store.seed('memberships', `${pharmacyId}_${owner.uid}`, {
        id: `${pharmacyId}_${owner.uid}`,
        pharmacyId,
        uid: owner.uid,
        role: 'owner',
        status: 'active',
    });
    store.seed('memberships', `${pharmacyId}_${pharmacist.uid}`, {
        id: `${pharmacyId}_${pharmacist.uid}`,
        pharmacyId,
        uid: pharmacist.uid,
        role: 'pharmacist',
        status: 'active',
    });
    store.seed('memberships', `${pharmacyId}_${cashier.uid}`, {
        id: `${pharmacyId}_${cashier.uid}`,
        pharmacyId,
        uid: cashier.uid,
        role: 'cashier',
        status: 'active',
    });
    store.seed('products', 'prod_a', {
        productId: 'prod_a',
        pharmacyId,
        name: 'Dolo 650',
        strength: '650 mg',
        mrpPaise: 3400,
        gstPercent: 12,
        isScheduleH: false,
        status: 'active',
    });
    store.seed('products', 'prod_b', {
        productId: 'prod_b',
        pharmacyId,
        name: 'Pan-D',
        strength: '40 mg',
        mrpPaise: 19900,
        gstPercent: 12,
        isScheduleH: false,
        status: 'active',
    });
    store.seed('batches', 'batch_a1', {
        batchId: 'batch_a1',
        pharmacyId,
        productId: 'prod_a',
        batchNumber: 'DL26A',
        expiryDate: '2028-12-31T23:59:59.999Z',
        quantityOnHand: 10,
        purchasePricePaise: 2200,
        sellingPricePaise: 3400,
        status: 'active',
    });
    store.seed('batches', 'batch_b1', {
        batchId: 'batch_b1',
        pharmacyId,
        productId: 'prod_b',
        batchNumber: 'PD26B',
        expiryDate: '2028-12-31T23:59:59.999Z',
        quantityOnHand: 8,
        purchasePricePaise: 14000,
        sellingPricePaise: 19900,
        status: 'active',
    });
    return { pharmacyId, owner, pharmacist, cashier };
}
function assertLedgerInvariant(store, pharmacyId) {
    const activeBatchStock = store
        .listRaw('batches')
        .filter((b) => b.pharmacyId === pharmacyId && b.status === 'active')
        .reduce((sum, b) => sum + b.quantityOnHand, 0);
    const movementSum = store
        .listRaw('stockMovements')
        .filter((m) => m.pharmacyId === pharmacyId)
        .reduce((sum, m) => sum + m.quantityDelta, 0);
    strict_1.default.equal(activeBatchStock, movementSum);
}
// -----------------------------------------------------------------------------
// Pure Integer Financial Helpers Tests
// -----------------------------------------------------------------------------
(0, node_test_1.default)('Pure integer paise math: GST, largest-remainder discount, round-off, FY', () => {
    strict_1.default.equal((0, inventoryTransactions_1.roundHalfUpDiv)(101, 2), 51);
    strict_1.default.equal((0, inventoryTransactions_1.roundHalfUpDiv)(100, 2), 50);
    const gst = (0, inventoryTransactions_1.computeGstPaise)(3400, 12);
    strict_1.default.equal(gst.taxablePaise + gst.gstPaise, 3400);
    strict_1.default.equal(gst.taxablePaise, 3036);
    strict_1.default.equal(gst.gstPaise, 364);
    const alloc = (0, inventoryTransactions_1.allocateDiscountLargestRemainder)([1000, 1000, 1000], 100);
    strict_1.default.deepEqual(alloc, [34, 33, 33]);
    strict_1.default.equal(alloc.reduce((a, b) => a + b, 0), 100);
    strict_1.default.deepEqual((0, inventoryTransactions_1.computeRoundOffPaise)(1050, true), {
        finalTotalPaise: 1100,
        roundOffPaise: 50,
    });
    strict_1.default.deepEqual((0, inventoryTransactions_1.computeRoundOffPaise)(1049, true), {
        finalTotalPaise: 1000,
        roundOffPaise: -49,
    });
    strict_1.default.equal((0, inventoryTransactions_1.getIndianFinancialYear)(Date.UTC(2026, 2, 31, 12, 0, 0)), '2025-26');
    strict_1.default.equal((0, inventoryTransactions_1.getIndianFinancialYear)(Date.UTC(2026, 3, 1, 12, 0, 0)), '2026-27');
});
// -----------------------------------------------------------------------------
// 1. Multiple cart lines using one batch (postSale)
// -----------------------------------------------------------------------------
(0, node_test_1.default)('postSale aggregates multiple lines using the same batchId and deducts stock once', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    const res = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
        lines: [
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 2 },
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 3 },
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 4 },
        ],
        paymentMode: 'cash',
        amountPaidPaise: 31000,
        discountPaise: 100,
    });
    strict_1.default.equal(res.invoiceNumber, 'MZ/2026-27/00001');
    strict_1.default.equal(res.totalPaise, 30500); // 9 * 3400 = 30600 - 100 = 30500
    const batch = store.getRaw('batches', 'batch_a1');
    strict_1.default.equal(batch.quantityOnHand, 1);
    const movements = store
        .listRaw('stockMovements')
        .filter((m) => m.referenceId === res.saleId);
    strict_1.default.equal(movements.length, 3);
    strict_1.default.deepEqual(movements.map((m) => m.quantityDelta), [-2, -3, -4]);
    strict_1.default.deepEqual(movements.map((m) => m.balanceAfter), [8, 5, 1]);
});
// -----------------------------------------------------------------------------
// 2. Cart quantity greater than available stock (single line & split lines)
// -----------------------------------------------------------------------------
(0, node_test_1.default)('postSale rejects when single-line or aggregated multi-line quantity exceeds batch stock', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // Single line exceeding stock (11 > 10)
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '22222222-2222-4222-8222-222222222221',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 11 }],
        paymentMode: 'cash',
        amountPaidPaise: 50000,
    }), /Only 10 units of Dolo 650 are available/);
    // batch_a1 has 10 units; each line is 6 (<= 10) but sum is 12 (> 10)
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
        lines: [
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 6 },
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 6 },
        ],
        paymentMode: 'cash',
        amountPaidPaise: 50000,
    }), /Only 10 units of Dolo 650 are available/);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 10);
    strict_1.default.equal(store.getRaw('pharmacies', pharmacyId).nextInvoiceSeq, 1);
    strict_1.default.equal(store.listRaw('sales').length, 0);
    strict_1.default.equal(store.listRaw('stockMovements').length, 0);
});
// -----------------------------------------------------------------------------
// 3. Multiple purchase lines using one batch & multi-line purchases (postPurchase)
// -----------------------------------------------------------------------------
(0, node_test_1.default)('postPurchase handles multi-line purchases, aggregates same-batch lines, and merges cleanly', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // Two-line purchase with SAME batch for prod_a + third line for prod_b
    store.seed('purchases', 'pur_1', {
        purchaseId: 'pur_1',
        pharmacyId,
        supplierName: 'Apex Pharma',
        supplierInvoiceNo: 'INV-100',
        status: 'draft',
        idempotencyKey: 'pur-idemp-1',
        lines: [
            {
                productId: 'prod_a',
                batchNumber: 'NEWBATCH1',
                expiryDate: '2029-05-31T23:59:59.999Z',
                quantity: 20,
                purchasePricePaise: 2000,
                sellingPricePaise: 3400,
                lineTotalPaise: 40000,
            },
            {
                productId: 'prod_a',
                batchNumber: ' newbatch1 ',
                expiryDate: '2029-05-31T23:59:59.999Z',
                quantity: 15,
                purchasePricePaise: 2000,
                sellingPricePaise: 3400,
                lineTotalPaise: 30000,
            },
            {
                productId: 'prod_b',
                batchNumber: 'PAN99',
                expiryDate: '2029-06-30T23:59:59.999Z',
                quantity: 12,
                purchasePricePaise: 13000,
                sellingPricePaise: 19900,
                lineTotalPaise: 156000,
            },
        ],
    });
    const res1 = await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_1',
        idempotencyKey: 'pur-idemp-1',
    });
    strict_1.default.equal(res1.totalPaise, 226000);
    const batchKeyA = (0, inventoryTransactions_1.computeBatchKey)('NEWBATCH1');
    const batchIdA = `${pharmacyId}_prod_a_${batchKeyA}`;
    strict_1.default.equal(store.getRaw('batches', batchIdA).quantityOnHand, 35);
    const batchIdB = `${pharmacyId}_prod_b_${(0, inventoryTransactions_1.computeBatchKey)('PAN99')}`;
    strict_1.default.equal(store.getRaw('batches', batchIdB).quantityOnHand, 12);
    const mA = store.listRaw('stockMovements').filter((m) => m.batchId === batchIdA);
    strict_1.default.deepEqual(mA.map((m) => m.balanceAfter), [20, 35]);
    // Merge two more lines into EXISTING batch NEWBATCH1
    store.seed('purchases', 'pur_2', {
        purchaseId: 'pur_2',
        pharmacyId,
        supplierName: 'Apex Pharma',
        supplierInvoiceNo: 'INV-101',
        status: 'draft',
        lines: [
            {
                productId: 'prod_a',
                batchNumber: 'NEWBATCH1',
                expiryDate: '2029-05-31T23:59:59.999Z',
                quantity: 10,
                purchasePricePaise: 2100,
                sellingPricePaise: 3400,
                lineTotalPaise: 21000,
            },
            {
                productId: 'prod_a',
                batchNumber: 'NEWBATCH1',
                expiryDate: '2029-05-31T23:59:59.999Z',
                quantity: 5,
                purchasePricePaise: 2100,
                sellingPricePaise: 3400,
                lineTotalPaise: 10500,
            },
        ],
    });
    // Without mergeLines -> throws batch_exists
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, { purchaseId: 'pur_2', mergeLines: false }), /batch_exists:NEWBATCH1/);
    strict_1.default.equal(store.getRaw('batches', batchIdA).quantityOnHand, 35);
    // With mergeLines: true -> 35 + 10 + 5 = 50
    await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_2',
        mergeLines: true,
        idempotencyKey: 'pur-idemp-2',
    });
    strict_1.default.equal(store.getRaw('batches', batchIdA).quantityOnHand, 50);
    const allMA = store.listRaw('stockMovements').filter((m) => m.batchId === batchIdA);
    strict_1.default.deepEqual(allMA.map((m) => m.balanceAfter), [20, 35, 45, 50]);
});
// -----------------------------------------------------------------------------
// 4. Concurrent sales against the same batch (never negative stock)
// -----------------------------------------------------------------------------
(0, node_test_1.default)('Concurrent sales against the same batch prevent overselling via transaction retry', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // Set batch_a1 to 5 units; two concurrent sales each try to buy 4 units
    store.seed('batches', 'batch_a1', {
        ...store.getRaw('batches', 'batch_a1'),
        quantityOnHand: 5,
    });
    let entered = 0;
    let releaseBoth;
    const bothEntered = new Promise((resolve) => {
        releaseBoth = resolve;
    });
    store.onBeforeCommit = async ({ txAttempt }) => {
        if (txAttempt === 1) {
            entered++;
            if (entered === 2) {
                // Detach barrier after releasing the two racing first attempts so retries proceed
                store.onBeforeCommit = undefined;
                releaseBoth();
            }
            else {
                await bothEntered;
            }
        }
    };
    const results = await Promise.allSettled([
        (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
            pharmacyId,
            idempotencyKey: '33333333-3333-4333-8333-333333333331',
            lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 4 }],
            paymentMode: 'cash',
            amountPaidPaise: 20000,
        }),
        (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
            pharmacyId,
            idempotencyKey: '33333333-3333-4333-8333-333333333332',
            lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 4 }],
            paymentMode: 'cash',
            amountPaidPaise: 20000,
        }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    strict_1.default.equal(fulfilled.length, 1);
    strict_1.default.equal(rejected.length, 1);
    strict_1.default.match(rejected[0].reason.message, /Only 1 units/);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 1);
    strict_1.default.equal(store.listRaw('sales').length, 1);
    strict_1.default.ok(store.totalTxRetries >= 1, 'Expected second transaction to conflict and retry');
});
// -----------------------------------------------------------------------------
// 5. Duplicate requests and retries (idempotency across all operations)
// -----------------------------------------------------------------------------
(0, node_test_1.default)('Duplicate retries return idempotent replay without double stock or ledger mutations', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // postSale retry
    const saleReq = {
        pharmacyId,
        idempotencyKey: '44444444-4444-4444-8444-444444444444',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 3 }],
        paymentMode: 'upi',
        amountPaidPaise: 10200,
    };
    const s1 = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, saleReq);
    const s2 = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, saleReq);
    strict_1.default.equal(s2.idempotentReplay, true);
    strict_1.default.equal(s2.saleId, s1.saleId);
    strict_1.default.equal(s2.invoiceNumber, s1.invoiceNumber);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 7);
    strict_1.default.equal(store.getRaw('pharmacies', pharmacyId).nextInvoiceSeq, 2);
    // postPurchase retry
    store.seed('purchases', 'pur_dup', {
        purchaseId: 'pur_dup',
        pharmacyId,
        supplierName: 'Sun',
        supplierInvoiceNo: 'S-1',
        status: 'draft',
        idempotencyKey: 'dup-pur-key-1234',
        lines: [
            {
                productId: 'prod_a',
                batchNumber: 'DUP1',
                expiryDate: '2029-12-31T23:59:59.999Z',
                quantity: 5,
                purchasePricePaise: 2000,
                sellingPricePaise: 3400,
                lineTotalPaise: 10000,
            },
        ],
    });
    await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_dup',
        idempotencyKey: 'dup-pur-key-1234',
    });
    const pReplay = await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_dup',
        idempotencyKey: 'dup-pur-key-1234',
    });
    strict_1.default.equal(pReplay.idempotentReplay, true);
    const dupBatchId = `${pharmacyId}_prod_a_${(0, inventoryTransactions_1.computeBatchKey)('DUP1')}`;
    strict_1.default.equal(store.getRaw('batches', dupBatchId).quantityOnHand, 5);
    // cancelSale retry with same idempotencyKey vs new key
    const c1 = await (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: s1.saleId,
        reason: 'Customer changed mind',
        idempotencyKey: 'cancel-key-1234',
    });
    const c2 = await (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: s1.saleId,
        reason: 'Customer changed mind',
        idempotencyKey: 'cancel-key-1234',
    });
    strict_1.default.equal(c1.restoredBatches.length, 1);
    strict_1.default.equal(c2.idempotentReplay, true);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 10);
    // Different key must reject duplicate cancellation
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: s1.saleId,
        reason: 'Trying again',
        idempotencyKey: 'cancel-key-other',
    }), /already cancelled/);
    // changeBatchStatus retry
    const st1 = await (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, owner, {
        batchId: 'batch_b1',
        action: 'quarantine',
        reason: 'Seal damaged',
        idempotencyKey: 'batch-stat-1234',
    });
    const st2 = await (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, owner, {
        batchId: 'batch_b1',
        action: 'quarantine',
        reason: 'Seal damaged',
        idempotencyKey: 'batch-stat-1234',
    });
    strict_1.default.equal(st1.quantityRemoved, 8);
    strict_1.default.equal(st2.idempotentReplay, true);
    strict_1.default.equal(store.getRaw('batches', 'batch_b1').quantityOnHand, 0);
});
// -----------------------------------------------------------------------------
// 6. Cancellation with multiple batches & multi-line same batch
// -----------------------------------------------------------------------------
(0, node_test_1.default)('cancelSale restores multiple batches and multi-line same batch cleanly', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    const sale = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '55555555-5555-4555-8555-555555555555',
        lines: [
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 2 },
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 3 },
            { productId: 'prod_b', batchId: 'batch_b1', quantity: 4 },
        ],
        paymentMode: 'card',
        amountPaidPaise: 96600,
    });
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 5);
    strict_1.default.equal(store.getRaw('batches', 'batch_b1').quantityOnHand, 4);
    const cancelRes = await (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: sale.saleId,
        reason: 'Wrong billing entry',
        idempotencyKey: 'cancel-multi-1234',
    });
    strict_1.default.deepEqual(cancelRes.restoredBatches.sort(), ['batch_a1', 'batch_b1']);
    strict_1.default.equal(cancelRes.skippedBatches.length, 0);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 10);
    strict_1.default.equal(store.getRaw('batches', 'batch_b1').quantityOnHand, 8);
    strict_1.default.equal(store.getRaw('sales', sale.saleId).shareRevoked, true);
    const cancelMovementsA = store
        .listRaw('stockMovements')
        .filter((m) => m.batchId === 'batch_a1' && m.type === 'sale_cancel_in');
    strict_1.default.deepEqual(cancelMovementsA.map((m) => m.balanceAfter), [7, 10]);
});
// -----------------------------------------------------------------------------
// 7. Write-off followed by cancellation + quarantine/return/write_off accounting
// -----------------------------------------------------------------------------
(0, node_test_1.default)('changeBatchStatus zeros stock on quarantine/return/write_off and cancelSale skips written-off batch', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // Seed initial purchase movements matching initial fixture stock (10 + 8 = 18) for ledger check
    store.seed('stockMovements', 'init_a', {
        id: 'init_a',
        pharmacyId,
        batchId: 'batch_a1',
        productId: 'prod_a',
        type: 'purchase_in',
        quantityDelta: 10,
        balanceAfter: 10,
    });
    store.seed('stockMovements', 'init_b', {
        id: 'init_b',
        pharmacyId,
        batchId: 'batch_b1',
        productId: 'prod_b',
        type: 'purchase_in',
        quantityDelta: 8,
        balanceAfter: 8,
    });
    const sale = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '66666666-6666-4666-8666-666666666666',
        lines: [
            { productId: 'prod_a', batchId: 'batch_a1', quantity: 4 },
            { productId: 'prod_b', batchId: 'batch_b1', quantity: 2 },
        ],
        paymentMode: 'cash',
        amountPaidPaise: 53400,
    });
    assertLedgerInvariant(store, pharmacyId);
    // Quarantine batch_a1 (remaining 6 units -> 0), then transition quarantined -> written_off
    const qRes = await (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, owner, {
        batchId: 'batch_a1',
        action: 'quarantine',
        reason: 'Suspected damage',
    });
    strict_1.default.equal(qRes.status, 'quarantined');
    strict_1.default.equal(qRes.quantityRemoved, 6);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 0);
    assertLedgerInvariant(store, pharmacyId);
    const wRes = await (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, owner, {
        batchId: 'batch_a1',
        action: 'write_off',
        reason: 'Confirmed damaged',
    });
    strict_1.default.equal(wRes.status, 'written_off');
    strict_1.default.equal(wRes.quantityRemoved, 0);
    assertLedgerInvariant(store, pharmacyId);
    // Cannot transition away from terminal written_off
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, owner, {
        batchId: 'batch_a1',
        action: 'return',
        reason: 'Try return',
    }), /terminal status written_off/);
    // Cancel sale: must skip batch_a1 (written_off) and restore batch_b1 (6 -> 8)
    const cancelRes = await (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: sale.saleId,
        reason: 'Partial batch write-off case',
        idempotencyKey: 'cancel-writeoff-1',
    });
    strict_1.default.deepEqual(cancelRes.restoredBatches, ['batch_b1']);
    strict_1.default.deepEqual(cancelRes.skippedBatches, [
        { batchId: 'batch_a1', reason: 'batch_written_off' },
    ]);
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 0);
    strict_1.default.equal(store.getRaw('batches', 'batch_b1').quantityOnHand, 8);
    assertLedgerInvariant(store, pharmacyId);
    // Also verify 'return' zeroes stock & keeps ledger balanced
    const rRes = await (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, owner, {
        batchId: 'batch_b1',
        action: 'return',
        reason: 'Near expiry return to distributor',
    });
    strict_1.default.equal(rRes.status, 'returned');
    strict_1.default.equal(rRes.quantityRemoved, 8);
    strict_1.default.equal(store.getRaw('batches', 'batch_b1').quantityOnHand, 0);
    assertLedgerInvariant(store, pharmacyId);
});
// -----------------------------------------------------------------------------
// 8. Existing catalogue products & concurrent addFromCatalogue
// -----------------------------------------------------------------------------
(0, node_test_1.default)('addFromCatalogue returns existing productId and alreadyExisted:true, even under concurrency', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    store.seed('medicineCatalogue', 'cat_dolo', {
        name: 'Dolo 650mg',
        genericName: 'Paracetamol',
        strength: '650 mg',
        dosageForm: 'tablet',
        manufacturer: 'Micro Labs',
        packSize: '15 tablets',
        unitsPerPack: 15,
        mrpPaise: 3400,
        barcodes: ['8901234567890'],
        verified: true,
    });
    // Concurrent calls for same catalogue item
    let entered = 0;
    let release;
    const barrier = new Promise((resolve) => {
        release = resolve;
    });
    store.onBeforeCommit = async ({ txAttempt }) => {
        if (txAttempt === 1) {
            entered++;
            if (entered === 2) {
                store.onBeforeCommit = undefined;
                release();
            }
            else {
                await barrier;
            }
        }
    };
    const [r1, r2] = await Promise.all([
        (0, inventoryTransactions_1.executeAddFromCatalogueTx)(store, owner, { pharmacyId, catalogueId: 'cat_dolo', overrides: { mrpPaise: 3400 } }),
        (0, inventoryTransactions_1.executeAddFromCatalogueTx)(store, owner, { pharmacyId, catalogueId: 'cat_dolo', overrides: { mrpPaise: 3400 } }),
    ]);
    const created = [r1, r2].filter((r) => !r.alreadyExisted);
    const reused = [r1, r2].filter((r) => r.alreadyExisted);
    strict_1.default.equal(created.length, 1);
    strict_1.default.equal(reused.length, 1);
    strict_1.default.equal(reused[0].productId, created[0].productId);
    strict_1.default.equal(reused[0].alreadyExisted, true);
    // Sequential call returns the exact existing productId and alreadyExisted: true
    const r3 = await (0, inventoryTransactions_1.executeAddFromCatalogueTx)(store, owner, {
        pharmacyId,
        catalogueId: 'cat_dolo',
    });
    strict_1.default.equal(r3.alreadyExisted, true);
    strict_1.default.equal(r3.productId, created[0].productId);
    // Legacy existing product without link doc still returns actual existing productId
    store.seed('medicineCatalogue', 'cat_legacy', {
        name: 'Crocin Advance',
        mrpPaise: 2500,
        verified: true,
    });
    store.seed('products', 'legacy_prod_99', {
        productId: 'legacy_prod_99',
        pharmacyId,
        catalogueId: 'cat_legacy',
        name: 'Crocin Advance',
        status: 'active',
    });
    const legacyRes = await (0, inventoryTransactions_1.executeAddFromCatalogueTx)(store, owner, {
        pharmacyId,
        catalogueId: 'cat_legacy',
    });
    strict_1.default.equal(legacyRes.alreadyExisted, true);
    strict_1.default.equal(legacyRes.productId, 'legacy_prod_99');
});
// -----------------------------------------------------------------------------
// 9. Explicit Firestore transaction retries & cross-tenant rejection
// -----------------------------------------------------------------------------
(0, node_test_1.default)('Transaction retries cleanly on transient ABORTED conflict and enforces tenant isolation', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // Force 2 transient ABORTED conflicts before commit succeeds on attempt 3
    store.injectConflictsRemaining = 2;
    const sale = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '77777777-7777-4777-8777-777777777777',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 2 }],
        paymentMode: 'cash',
        amountPaidPaise: 7000,
    });
    strict_1.default.equal(store.totalTxRetries, 2);
    strict_1.default.equal(sale.invoiceNumber, 'MZ/2026-27/00001');
    strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, 8);
    strict_1.default.equal(store.getRaw('pharmacies', pharmacyId).nextInvoiceSeq, 2);
    // Cross-pharmacy product/batch access rejected
    store.seed('products', 'other_prod', {
        productId: 'other_prod',
        pharmacyId: 'ph_other',
        name: 'Other Drug',
        gstPercent: 12,
        status: 'active',
    });
    store.seed('batches', 'other_batch', {
        batchId: 'other_batch',
        pharmacyId: 'ph_other',
        productId: 'other_prod',
        batchNumber: 'OTH1',
        expiryDate: '2029-01-01T00:00:00.000Z',
        quantityOnHand: 50,
        purchasePricePaise: 1000,
        sellingPricePaise: 1500,
        status: 'active',
    });
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '88888888-8888-4888-8888-888888888888',
        lines: [{ productId: 'other_prod', batchId: 'other_batch', quantity: 1 }],
        paymentMode: 'cash',
        amountPaidPaise: 2000,
    }), /does not belong to this pharmacy/);
});
// -----------------------------------------------------------------------------
// 10. IST end-of-month expiry & expired purchase exception workflow
// -----------------------------------------------------------------------------
(0, node_test_1.default)('isBatchExpiredAt evaluates declared expiry month using Asia/Kolkata month-end', () => {
    // End of March 2026 in IST = 2026-03-31 18:29:59.999Z
    strict_1.default.equal((0, inventoryTransactions_1.isBatchExpiredAt)('2026-03-31T18:29:59.999Z', Date.UTC(2026, 2, 31, 18, 29, 59, 999)), false);
    strict_1.default.equal((0, inventoryTransactions_1.isBatchExpiredAt)('2026-03-31T18:29:59.999Z', Date.UTC(2026, 2, 31, 18, 30, 0, 0)), true);
    strict_1.default.equal((0, inventoryTransactions_1.isBatchExpiredAt)('03/2026', Date.UTC(2026, 2, 31, 18, 29, 59, 999)), false);
});
(0, node_test_1.default)('postPurchase rejects expired batches unless explicitly authorized with exception reason', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    // Fixed store clock is 15 July 2026 -> 03/2026 is expired
    store.seed('purchases', 'pur_exp_1', {
        purchaseId: 'pur_exp_1',
        pharmacyId,
        supplierName: 'Apex Pharma',
        supplierInvoiceNo: 'EXP-100',
        status: 'draft',
        lines: [
            {
                productId: 'prod_a',
                batchNumber: 'OLDEXP1',
                expiryDate: '2026-03-31T18:29:59.999Z',
                quantity: 5,
                purchasePricePaise: 1000,
                sellingPricePaise: 1500,
                lineTotalPaise: 5000,
            },
        ],
    });
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, { purchaseId: 'pur_exp_1' }), /expired_batch_not_allowed/);
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_exp_1',
        allowExpiredException: true,
        expiredExceptionReason: 'bad',
    }), /expired_batch_not_allowed/);
    const res = await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_exp_1',
        allowExpiredException: true,
        expiredExceptionReason: 'Quarantine audit entry for manufacturer return claim',
        idempotencyKey: 'exp-pur-authorized-01',
    });
    strict_1.default.equal(res.success, true);
    strict_1.default.equal(store.getRaw('purchases', 'pur_exp_1').expiredExceptionReason, 'Quarantine audit entry for manufacturer return claim');
});
// -----------------------------------------------------------------------------
// 11. Split-tender POS, credit limits, archived customer & Udhar ledger reversal
// -----------------------------------------------------------------------------
(0, node_test_1.default)('postSale handles split tenders, cash+credit Udhar ledger, credit limit checks, and cancel reversal', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    store.seed('customers', 'cust_active', {
        customerId: 'cust_active',
        pharmacyId,
        name: 'Meera Iyer',
        phone: '+919876500111',
        status: 'active',
        creditBalancePaise: 5000,
        creditLimitPaise: 20000,
        totalSpentPaise: 10000,
        totalInvoicesCount: 1,
    });
    store.seed('customers', 'cust_archived', {
        customerId: 'cust_archived',
        pharmacyId,
        name: 'Archived Buyer',
        phone: '+919876500222',
        status: 'archived',
        creditBalancePaise: 0,
    });
    // Archived customer rejected even on cash sale if linked
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_archived',
        idempotencyKey: '99999999-1111-4111-8111-111111111111',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'cash',
        amountPaidPaise: 3400,
    }), /archived/);
    // Credit sale without customer rejected
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '99999999-2222-4222-8222-222222222222',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
    }), /active customer profile must be selected/);
    // Split tender exceeding creditLimitPaise (5000 existing + 16500 credit > 20000 limit) rejected
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_active',
        idempotencyKey: '99999999-3333-4333-8333-333333333333',
        lines: [{ productId: 'prod_b', batchId: 'batch_b1', quantity: 1 }], // 19900
        paymentMode: 'split',
        paymentComponents: [
            { mode: 'upi', amountPaise: 3400 },
            { mode: 'credit', amountPaise: 16500 },
        ],
    }), /exceeds customer credit limit/);
    // Valid split tender: total 19900 -> Cash 5000 + UPI 5000 + Credit 9900 (collected 10000, creditDue 9900, status 'partial')
    const splitSale = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_active',
        idempotencyKey: '99999999-4444-4444-8444-444444444444',
        lines: [{ productId: 'prod_b', batchId: 'batch_b1', quantity: 1 }],
        paymentMode: 'split',
        paymentComponents: [
            { mode: 'cash', amountPaise: 5000 },
            { mode: 'upi', amountPaise: 5000, reference: 'UTR777' },
            { mode: 'credit', amountPaise: 9900 },
        ],
    });
    const storedSale = store.getRaw('sales', splitSale.saleId);
    strict_1.default.equal(storedSale.paymentMode, 'split');
    strict_1.default.equal(storedSale.paymentStatus, 'partial');
    strict_1.default.equal(storedSale.collectedPaise, 10000);
    strict_1.default.equal(storedSale.creditDuePaise, 9900);
    strict_1.default.equal(storedSale.changePaise, 0);
    strict_1.default.ok(storedSale.shareExpiresAt);
    const custAfterSale = store.getRaw('customers', 'cust_active');
    strict_1.default.equal(custAfterSale.creditBalancePaise, 14900); // 5000 + 9900
    strict_1.default.equal(custAfterSale.totalSpentPaise, 29900); // 10000 + 19900
    strict_1.default.equal(custAfterSale.totalInvoicesCount, 2);
    strict_1.default.ok(custAfterSale.lastPurchaseAt);
    const saleLedger = store
        .listRaw('customerLedger')
        .filter((e) => e.customerId === 'cust_active' && e.entryType === 'sale_credit');
    strict_1.default.equal(saleLedger.length, 1);
    strict_1.default.equal(saleLedger[0].amountDeltaPaise, 9900);
    strict_1.default.equal(saleLedger[0].balanceAfterPaise, 14900);
    // Cancel the split sale -> reverses credit 9900 back to 5000 and records sale_cancel_reversal
    await (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: splitSale.saleId,
        reason: 'Returned immediately before dispatch',
        idempotencyKey: 'cancel-split-udhar-1',
    });
    const custAfterCancel = store.getRaw('customers', 'cust_active');
    strict_1.default.equal(custAfterCancel.creditBalancePaise, 5000);
    strict_1.default.equal(store.getRaw('sales', splitSale.saleId).paymentStatus, 'cancelled');
    const reversalLedger = store
        .listRaw('customerLedger')
        .filter((e) => e.customerId === 'cust_active' && e.entryType === 'sale_cancel_reversal');
    strict_1.default.equal(reversalLedger.length, 1);
    strict_1.default.equal(reversalLedger[0].amountDeltaPaise, -9900);
    strict_1.default.equal(reversalLedger[0].balanceAfterPaise, 5000);
});
// -----------------------------------------------------------------------------
// 12. Supplier GRN posting: bonus qty, GST/discount/ITC, due date & ledger
// -----------------------------------------------------------------------------
(0, node_test_1.default)('postPurchase handles bonus qty, exclusive/inclusive GST, ITC eligibility, weighted batch cost, and supplierLedger', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    store.seed('suppliers', 'sup_gst', {
        supplierId: 'sup_gst',
        pharmacyId,
        supplierCode: 'SUP-01',
        name: 'Apex Lifesciences',
        gstin: '29AABCU9603R1ZM',
        paymentTermsDays: 30,
        payableBalancePaise: 10000,
        totalPurchasedPaise: 10000,
        status: 'active',
    });
    store.seed('suppliers', 'sup_unreg', {
        supplierId: 'sup_unreg',
        pharmacyId,
        supplierCode: 'SUP-02',
        name: 'Local Trader',
        gstin: null,
        paymentTermsDays: 15,
        payableBalancePaise: 0,
        totalPurchasedPaise: 0,
        status: 'active',
    });
    store.seed('suppliers', 'sup_arch', {
        supplierId: 'sup_arch',
        pharmacyId,
        supplierCode: 'SUP-99',
        name: 'Old Wholesaler',
        status: 'archived',
    });
    // Archived supplier cannot be posted
    store.seed('purchases', 'pur_arch', {
        purchaseId: 'pur_arch',
        pharmacyId,
        supplierId: 'sup_arch',
        supplierName: 'Old Wholesaler',
        supplierInvoiceNo: 'OLD-1',
        status: 'draft',
        lines: [
            {
                productId: 'prod_a',
                batchNumber: 'ARCH1',
                expiryDate: '2029-12-31T23:59:59.999Z',
                quantity: 5,
                purchasePricePaise: 1000,
                sellingPricePaise: 2000,
            },
        ],
    });
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, { purchaseId: 'pur_arch' }), /archived and cannot receive new GRNs/);
    // Registered supplier GRN: 10 paid + 2 free @ 2000 paise/unit, 12% GST exclusive, line discount 1000, invoice discount 500
    // Gross = 20000, after line disc = 19000, after inv disc = 18500 taxable, 12% GST = 2220 (1110 CGST + 1110 SGST), total = 20720
    // Physical units = 12 -> effectiveUnitCostPaise = roundHalfUp(18500 / 12) = 1542
    store.seed('purchases', 'pur_gst', {
        purchaseId: 'pur_gst',
        pharmacyId,
        supplierId: 'sup_gst',
        supplierName: 'Apex Lifesciences',
        supplierGstin: '29AABCU9603R1ZM',
        supplierInvoiceNo: 'APX-2026-01',
        purchaseDate: '2026-07-15',
        paymentTermsDays: 30,
        supplyType: 'intra_state',
        taxMode: 'exclusive',
        invoiceDiscountPaise: 500,
        itcEligibility: 'eligible',
        status: 'draft',
        lines: [
            {
                productId: 'prod_a',
                batchNumber: 'BONUS01',
                mfgDate: '2026-01-01',
                expiryDate: '2029-05-31T23:59:59.999Z',
                quantity: 10,
                freeQuantity: 2,
                purchasePricePaise: 2000,
                sellingPricePaise: 3400,
                discountPaise: 1000,
                gstPercent: 12,
                taxMode: 'exclusive',
            },
        ],
    });
    const postRes = await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_gst',
        receivedDate: '2026-07-15',
        idempotencyKey: 'grn-bonus-gst-001',
    });
    strict_1.default.equal(postRes.grnNumber, 'MZ/GRN/2026-27/00001');
    strict_1.default.equal(postRes.totalPaise, 20720);
    const postedDoc = store.getRaw('purchases', 'pur_gst');
    strict_1.default.equal(postedDoc.taxablePaise, 18500);
    strict_1.default.equal(postedDoc.gstPaise, 2220);
    strict_1.default.equal(postedDoc.cgstPaise, 1110);
    strict_1.default.equal(postedDoc.sgstPaise, 1110);
    strict_1.default.equal(postedDoc.igstPaise, 0);
    strict_1.default.equal(postedDoc.itcEligibility, 'eligible');
    strict_1.default.equal(postedDoc.itcEligiblePaise, 2220);
    strict_1.default.equal(postedDoc.dueDate, '2026-08-14');
    strict_1.default.equal(postedDoc.lines[0].effectiveUnitCostPaise, 1542);
    const bonusBatchId = `${pharmacyId}_prod_a_${(0, inventoryTransactions_1.computeBatchKey)('BONUS01')}`;
    const bonusBatch = store.getRaw('batches', bonusBatchId);
    strict_1.default.equal(bonusBatch.quantityOnHand, 12); // 10 paid + 2 free
    strict_1.default.equal(bonusBatch.purchasePricePaise, 1542);
    strict_1.default.equal(bonusBatch.supplierId, 'sup_gst');
    const supAfter = store.getRaw('suppliers', 'sup_gst');
    strict_1.default.equal(supAfter.payableBalancePaise, 30720); // 10000 + 20720
    strict_1.default.equal(supAfter.totalPurchasedPaise, 30720);
    const supLedger = store
        .listRaw('supplierLedger')
        .filter((l) => l.supplierId === 'sup_gst' && l.entryType === 'purchase_invoice');
    strict_1.default.equal(supLedger.length, 1);
    strict_1.default.equal(supLedger[0].amountDeltaPaise, 20720);
    strict_1.default.equal(supLedger[0].balanceAfterPaise, 30720);
    strict_1.default.equal(supLedger[0].referenceNumber, 'MZ/GRN/2026-27/00001');
    strict_1.default.equal(supLedger[0].dueDate, '2026-08-14');
    // Unregistered supplier forces itcEligibility = 'ineligible' and itcEligiblePaise = 0 even if requested 'eligible'
    store.seed('purchases', 'pur_unreg', {
        purchaseId: 'pur_unreg',
        pharmacyId,
        supplierId: 'sup_unreg',
        supplierName: 'Local Trader',
        supplierInvoiceNo: 'LOC-10',
        purchaseDate: '2026-07-15',
        supplyType: 'inter_state',
        taxMode: 'inclusive',
        itcEligibility: 'eligible',
        status: 'draft',
        lines: [
            {
                productId: 'prod_b',
                batchNumber: 'UNREG1',
                expiryDate: '2029-05-31T23:59:59.999Z',
                quantity: 2,
                freeQuantity: 0,
                purchasePricePaise: 11200,
                sellingPricePaise: 19900,
                gstPercent: 12,
                taxMode: 'inclusive',
            },
        ],
    });
    const unregRes = await (0, inventoryTransactions_1.executePostPurchaseTx)(store, owner, {
        purchaseId: 'pur_unreg',
        idempotencyKey: 'grn-unreg-002',
    });
    strict_1.default.equal(unregRes.grnNumber, 'MZ/GRN/2026-27/00002');
    strict_1.default.equal(unregRes.totalPaise, 22400);
    const unregDoc = store.getRaw('purchases', 'pur_unreg');
    strict_1.default.equal(unregDoc.itcEligibility, 'ineligible');
    strict_1.default.equal(unregDoc.itcEligiblePaise, 0);
    strict_1.default.equal(unregDoc.igstPaise, 2400);
    strict_1.default.equal(unregDoc.cgstPaise, 0);
    strict_1.default.equal(unregDoc.dueDate, '2026-07-30');
});
(0, node_test_1.default)('postSale snapshots buyer GSTIN, inter-state IGST split, HSN codes, and exempt 0% lines', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    store.seed('products', 'prod_exempt', {
        productId: 'prod_exempt',
        pharmacyId,
        name: 'Notified Exempt Item',
        strength: '1 Kit',
        hsnCode: '300290',
        taxCategory: 'exempt',
        gstPercent: 12, // Should be overridden to 0 because taxCategory is exempt
        isScheduleH: false,
        status: 'active',
    });
    store.seed('batches', 'batch_exempt', {
        batchId: 'batch_exempt',
        pharmacyId,
        productId: 'prod_exempt',
        batchNumber: 'EXM01',
        expiryDate: '2029-05-31T23:59:59.999Z',
        quantityOnHand: 5,
        purchasePricePaise: 5000,
        sellingPricePaise: 10000,
        status: 'active',
    });
    const saleRes = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        idempotencyKey: '99999999-9999-4999-8999-999999999999',
        customerName: 'Apollo Clinic B2B',
        customerGstin: '29AABCU9603R1ZM',
        supplyType: 'inter_state',
        placeOfSupplyState: 'Karnataka',
        lines: [
            {
                productId: 'prod_b',
                batchId: 'batch_b1',
                quantity: 1,
                hsnCodeSnapshot: '30049099',
                taxCategorySnapshot: 'taxable',
            },
            {
                productId: 'prod_exempt',
                batchId: 'batch_exempt',
                quantity: 1,
            },
        ],
        paymentMode: 'upi',
        amountPaidPaise: 29900,
    });
    const saved = store.getRaw('sales', saleRes.saleId);
    strict_1.default.equal(saved.customerGstin, '29AABCU9603R1ZM');
    strict_1.default.equal(saved.supplyType, 'inter_state');
    strict_1.default.equal(saved.placeOfSupplyState, 'Karnataka');
    const taxableLine = saved.lines.find((l) => l.productId === 'prod_b');
    strict_1.default.equal(taxableLine.hsnCodeSnapshot, '30049099');
    strict_1.default.equal(taxableLine.taxCategorySnapshot, 'taxable');
    strict_1.default.equal(taxableLine.cgstPaise, 0);
    strict_1.default.equal(taxableLine.sgstPaise, 0);
    strict_1.default.ok(taxableLine.igstPaise > 0);
    strict_1.default.equal(taxableLine.igstPaise, taxableLine.gstPaise);
    const exemptLine = saved.lines.find((l) => l.productId === 'prod_exempt');
    strict_1.default.equal(exemptLine.taxCategorySnapshot, 'exempt');
    strict_1.default.equal(exemptLine.gstPercent, 0);
    strict_1.default.equal(exemptLine.gstPaise, 0);
    strict_1.default.equal(exemptLine.igstPaise, 0);
    strict_1.default.equal(exemptLine.hsnCodeSnapshot, '300290');
});
// -----------------------------------------------------------------------------
// 13. Strict two-role rejection & Pharmacy/Customer Udhaar policy enforcement
// -----------------------------------------------------------------------------
(0, node_test_1.default)('inventoryTransactions strictly reject legacy staff roles and enforce pharmacy & customer Udhaar policy', async () => {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner, pharmacist, cashier } = createSeededFixture(store);
    // Legacy pharmacist & cashier rejected across core inventory transactions
    for (const legacyCaller of [pharmacist, cashier]) {
        await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, legacyCaller, {
            pharmacyId,
            idempotencyKey: legacyCaller.uid === pharmacist.uid
                ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
                : 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
            lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
            paymentMode: 'cash',
            amountPaidPaise: 3400,
        }), (err) => err?.code === 'permission-denied');
        await strict_1.default.rejects(() => (0, inventoryTransactions_1.executeChangeBatchStatusTx)(store, legacyCaller, {
            batchId: 'batch_a1',
            action: 'quarantine',
            reason: 'Unauthorized check',
        }), (err) => err?.code === 'permission-denied');
    }
    store.seed('customers', 'cust_udhaar', {
        customerId: 'cust_udhaar',
        pharmacyId,
        name: 'Ramesh Gupta',
        phone: '+919876543211',
        status: 'active',
        udhaarEnabled: true,
        creditBalancePaise: 0,
        creditLimitPaise: null,
        creditPeriodDays: 15,
    });
    // Pharmacy Udhaar disabled blocks credit sale
    store.seed('settings', pharmacyId, {
        pharmacyId,
        udhaarEnabled: false,
        allowNewCreditSales: true,
        defaultCreditLimitPaise: 10000,
        defaultCreditPeriodDays: 30,
    });
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
    }), /disabled in Pharmacy Settings/);
    // Paused new credit sales blocks credit sale
    store.seed('settings', pharmacyId, {
        pharmacyId,
        udhaarEnabled: true,
        allowNewCreditSales: false,
        defaultCreditLimitPaise: 10000,
        defaultCreditPeriodDays: 30,
    });
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
    }), /paused in Pharmacy Settings/);
    // Re-enable pharmacy Udhaar, disable customer Udhaar -> rejected
    store.seed('settings', pharmacyId, {
        pharmacyId,
        udhaarEnabled: true,
        allowNewCreditSales: true,
        defaultCreditLimitPaise: 10000,
        defaultCreditPeriodDays: 30,
    });
    store.seed('customers', 'cust_udhaar', {
        ...store.getRaw('customers', 'cust_udhaar'),
        udhaarEnabled: false,
    });
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
    }), /disabled/);
    // Enable customer Udhaar -> inherits defaultCreditLimitPaise (10000) & uses customer creditPeriodDays (15)
    store.seed('customers', 'cust_udhaar', {
        ...store.getRaw('customers', 'cust_udhaar'),
        udhaarEnabled: true,
    });
    // Exceeds pharmacy default limit (6 * 3400 = 20400 > 10000)
    await strict_1.default.rejects(() => (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 6 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
    }), /exceeds customer credit limit/);
    const okCredit = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 2 }], // 6800
        paymentMode: 'credit',
        amountPaidPaise: 0,
    });
    const storedCreditSale = store.getRaw('sales', okCredit.saleId);
    strict_1.default.equal(storedCreditSale.creditDuePaise, 6800);
    strict_1.default.equal(storedCreditSale.creditPaidPaise, 0);
    strict_1.default.equal(storedCreditSale.creditRemainingPaise, 6800);
    strict_1.default.equal(storedCreditSale.creditDueDate, '2026-07-30'); // 2026-07-15 + 15 days
    const custUpdated = store.getRaw('customers', 'cust_udhaar');
    strict_1.default.equal(custUpdated.creditBalancePaise, 6800);
    strict_1.default.equal(custUpdated.totalCreditSalesPaise, 6800);
    // Cancelling settles remaining credit on sale to 0
    await (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
        saleId: okCredit.saleId,
        reason: 'Cancelled credit invoice test',
        idempotencyKey: 'udhaar-cancel-credit-1',
    });
    strict_1.default.equal(store.getRaw('sales', okCredit.saleId).creditRemainingPaise, 0);
    strict_1.default.equal(store.getRaw('customers', 'cust_udhaar').creditBalancePaise, 0);
});
(0, node_test_1.default)('cancellation cannot restore a sale with a pending or inspected return', async () => {
    for (const inspectionStatus of ['pending', 'inspected']) {
        const store = new TransactionalTestStore();
        const { pharmacyId, owner } = createSeededFixture(store);
        const sale = await (0, inventoryTransactions_1.executePostSaleTx)(store, owner, {
            pharmacyId, idempotencyKey: '55555555-5555-4555-8555-555555555555',
            lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 2 }],
            paymentMode: 'card', amountPaidPaise: 6800,
        });
        const batch = store.getRaw('batches', 'batch_a1');
        strict_1.default.equal(batch.quantityOnHand, 8);
        const quantityOnHand = inspectionStatus === 'inspected' ? 9 : 8;
        store.seed('returns', 'ret1', {
            pharmacyId, type: 'sales_return', referenceId: sale.saleId, inspectionStatus,
            lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        });
        store.seed('batches', 'batch_a1', { ...batch, quantityOnHand });
        await strict_1.default.rejects(() => (0, inventoryTransactions_1.executeCancelSaleTx)(store, owner, {
            saleId: sale.saleId, reason: 'Wrong billing entry', idempotencyKey: 'cancel-after-return',
        }), /invoice has a return/);
        strict_1.default.equal(store.getRaw('batches', 'batch_a1').quantityOnHand, quantityOnHand);
        strict_1.default.equal(store.getRaw('sales', sale.saleId).status, 'completed');
    }
});
