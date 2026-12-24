"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const inventoryTransactions_1 = require("./inventoryTransactions");
const inventoryErp_1 = require("./inventoryErp");
class ErpTestStore {
    collections = new Map();
    autoIdCounter = 0;
    fixedNowMs = Date.UTC(2026, 6, 15, 10, 0, 0);
    tokenCounter = 0;
    getColMap(name) {
        let m = this.collections.get(name);
        if (!m) {
            m = new Map();
            this.collections.set(name, m);
        }
        return m;
    }
    seed(collection, id, data) {
        const col = this.getColMap(collection);
        col.set(id, {
            version: (col.get(id)?.version ?? 0) + 1,
            data: structuredClone(data),
        });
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
        const pendingWrites = [];
        let hasWritten = false;
        const parsePath = (path) => {
            const idx = path.indexOf('/');
            return { collection: path.slice(0, idx), id: path.slice(idx + 1) };
        };
        const tx = {
            getDoc: async (ref) => {
                if (hasWritten)
                    throw new Error('Firestore read-after-write violation in transaction');
                const { collection, id } = parsePath(ref.path);
                const entry = this.getColMap(collection).get(id);
                return {
                    id,
                    exists: Boolean(entry),
                    data: () => (entry ? structuredClone(entry.data) : undefined),
                };
            },
            getQuery: async (query) => {
                if (hasWritten)
                    throw new Error('Firestore query-after-write violation in transaction');
                const q = query;
                const col = this.getColMap(q._collection);
                let docs = Array.from(col.entries())
                    .filter(([, entry]) => q._filters.every((f) => {
                    const val = entry.data[f.field];
                    if (f.op === '==')
                        return val === f.value;
                    if (f.op === 'in' && Array.isArray(f.value))
                        return f.value.includes(val);
                    return false;
                }))
                    .map(([id, entry]) => ({
                    id,
                    exists: true,
                    data: () => structuredClone(entry.data),
                }));
                if (typeof q._limit === 'number') {
                    docs = docs.slice(0, q._limit);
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
        const result = await fn(tx);
        for (const w of pendingWrites) {
            const col = this.getColMap(w.collection);
            const prev = col.get(w.id);
            if (w.op === 'delete') {
                col.delete(w.id);
            }
            else if (w.op === 'set' && !w.merge) {
                col.set(w.id, { version: (prev?.version ?? 0) + 1, data: w.data });
            }
            else if (w.op === 'set' && w.merge) {
                col.set(w.id, {
                    version: (prev?.version ?? 0) + 1,
                    data: { ...(prev?.data ?? {}), ...w.data },
                });
            }
            else if (w.op === 'update') {
                if (!prev)
                    throw new Error(`update target ${w.path} does not exist`);
                col.set(w.id, {
                    version: prev.version + 1,
                    data: { ...prev.data, ...w.data },
                });
            }
        }
        return result;
    }
    serverTimestamp() {
        return new Date(this.fixedNowMs).toISOString();
    }
    nowMs() {
        return this.fixedNowMs;
    }
    randomShareToken() {
        this.tokenCounter += 1;
        return `tok_erp_${this.tokenCounter}_abcdefghijklmnop`;
    }
}
function seedBasePharmacy(store) {
    store.seed('pharmacies', 'ph_1', {
        pharmacyId: 'ph_1',
        name: 'Zen Meds',
        invoicePrefix: 'ZM',
        nextInvoiceSeq: 1,
        nextGrnSeq: 1,
        nextPurchaseOrderSeq: 1,
        nextTransferSeq: 1,
        subscriptionStatus: 'active',
        membershipExpiresAt: '2030-01-01T00:00:00.000Z',
    });
    store.seed('settings', 'ph_1', {
        pharmacyId: 'ph_1',
        enableBranches: true,
        defaultBranchId: 'br_main',
    });
    store.seed('branches', 'br_main', {
        branchId: 'br_main',
        pharmacyId: 'ph_1',
        name: 'Main Store',
        code: 'MAIN',
        isDefault: true,
        status: 'active',
    });
    store.seed('branches', 'br_bandra', {
        branchId: 'br_bandra',
        pharmacyId: 'ph_1',
        name: 'Bandra Clinic',
        code: 'BANDRA',
        isDefault: false,
        status: 'active',
    });
    store.seed('memberships', 'ph_1_owner_1', {
        pharmacyId: 'ph_1',
        uid: 'owner_1',
        role: 'owner',
        status: 'active',
    });
    store.seed('memberships', 'ph_1_pharm_1', {
        pharmacyId: 'ph_1',
        uid: 'pharm_1',
        role: 'pharmacist',
        status: 'active',
        allowedBranchIds: ['br_main'],
        defaultBranchId: 'br_main',
    });
    store.seed('memberships', 'ph_1_cashier_1', {
        pharmacyId: 'ph_1',
        uid: 'cashier_1',
        role: 'cashier',
        status: 'active',
        allowedBranchIds: ['br_main'],
        defaultBranchId: 'br_main',
    });
    store.seed('products', 'prod_cat_1', {
        productId: 'prod_cat_1',
        pharmacyId: 'ph_1',
        name: 'Amoxicillin 500mg',
        strength: '500mg',
        gstPercent: 12,
        unitsPerPack: 10,
        baseUnit: 'tablet',
        packagingUnits: [],
        packConfigConfirmed: false,
        status: 'active',
    });
    store.seed('batches', 'batch_main_1', {
        batchId: 'batch_main_1',
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        productId: 'prod_cat_1',
        batchNumber: 'AMX-01',
        expiryDate: '2027-12-31',
        quantityOnHand: 50,
        purchasePricePaise: 500,
        sellingPricePaise: 900,
        status: 'active',
    });
}
(0, node_test_1.default)('packaging confirmation blocks unconfirmed strip sale and deducts exact base units once confirmed', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    await strict_1.default.rejects((0, inventoryTransactions_1.executePostSaleTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        paymentMode: 'cash',
        amountPaidPaise: 9000,
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
        lines: [
            {
                productId: 'prod_cat_1',
                batchId: 'batch_main_1',
                quantity: 10,
                packUnit: 'strip',
                packQty: 1,
            },
        ],
    }), /Pack configuration is unconfirmed/);
    // Legacy cashier & pharmacist roles are both rejected
    await strict_1.default.rejects((0, inventoryErp_1.executeConfirmProductPackagingTx)(store, { uid: 'cashier_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        productId: 'prod_cat_1',
        baseUnit: 'tablet',
        packagingUnits: [{ unitName: 'strip', label: 'Strip of 10', unitsPerPackaging: 10, isDefaultSaleUnit: true }],
    }), (err) => err?.code === 'permission-denied');
    await strict_1.default.rejects((0, inventoryErp_1.executeConfirmProductPackagingTx)(store, { uid: 'pharm_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        productId: 'prod_cat_1',
        baseUnit: 'tablet',
        packagingUnits: [{ unitName: 'strip', label: 'Strip of 10', unitsPerPackaging: 10, isDefaultSaleUnit: true }],
    }), (err) => err?.code === 'permission-denied');
    // Owner confirms packaging
    const conf = await (0, inventoryErp_1.executeConfirmProductPackagingTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        productId: 'prod_cat_1',
        baseUnit: 'tablet',
        packagingUnits: [
            { unitName: 'tablet', label: 'Tablet', unitsPerPackaging: 1 },
            { unitName: 'strip', label: 'Strip of 10', unitsPerPackaging: 10, isDefaultSaleUnit: true },
            { unitName: 'box', label: 'Box of 10 Strips', unitsPerPackaging: 100, isDefaultPurchaseUnit: true },
        ],
        minStockUnits: 20,
        maxStockUnits: 200,
    });
    strict_1.default.equal(conf.packConfigConfirmed, true);
    // Owner sale of 1 strip deducts 10 base units cleanly
    const sale = await (0, inventoryTransactions_1.executePostSaleTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        paymentMode: 'cash',
        amountPaidPaise: 9000,
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
        lines: [
            {
                productId: 'prod_cat_1',
                batchId: 'batch_main_1',
                quantity: 10,
                packUnit: 'strip',
                packQty: 1,
            },
        ],
    });
    strict_1.default.equal(sale.totalPaise, 9000);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 40);
    const savedSale = store.getRaw('sales', sale.saleId);
    strict_1.default.equal(savedSale?.lines[0]?.packUnit, 'strip');
    strict_1.default.equal(savedSale?.lines[0]?.packQty, 1);
});
(0, node_test_1.default)('authorized inventory adjustment records movement & audit, enforces role/reason/concurrency/idempotency', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    // Legacy cashier & pharmacist denied
    await strict_1.default.rejects((0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'cashier_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 45,
        reason: 'damage',
        referenceDocument: 'DMG-001',
        idempotencyKey: 'adj-cashier-deny-1',
    }), (err) => err?.code === 'permission-denied');
    await strict_1.default.rejects((0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'pharm_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 45,
        reason: 'damage',
        referenceDocument: 'DMG-002',
        idempotencyKey: 'adj-pharm-deny-1',
    }), (err) => err?.code === 'permission-denied');
    // Decrease-only reason cannot increase quantity
    await strict_1.default.rejects((0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 60,
        reason: 'theft_or_loss',
        referenceDocument: 'LOSS-01',
        idempotencyKey: 'adj-inc-deny-1',
    }), /cannot increase stock quantity/);
    // Concurrency guard rejects stale expectedPreviousQuantity
    await strict_1.default.rejects((0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 48,
        expectedPreviousQuantity: 99,
        reason: 'physical_count_mismatch',
        referenceDocument: 'STK-2026-07',
        idempotencyKey: 'adj-stale-1',
    }), /Stock changed concurrently/);
    // Valid physical count adjustment (+5)
    const adj1 = await (0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 55,
        expectedPreviousQuantity: 50,
        reason: 'physical_count_mismatch',
        referenceDocument: 'STK-2026-07',
        notes: 'Found sealed strip in secondary bin',
        idempotencyKey: 'adj-valid-001',
    });
    strict_1.default.equal(adj1.quantityDelta, 5);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 55);
    // Replay is idempotent
    const replay = await (0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 55,
        reason: 'physical_count_mismatch',
        referenceDocument: 'STK-2026-07',
        idempotencyKey: 'adj-valid-001',
    });
    strict_1.default.equal(replay.idempotentReplay, true);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 55);
    // Expired stock write-off sets batch status = written_off and quantityOnHand = 0
    const adj2 = await (0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 0,
        reason: 'expired_stock',
        referenceDocument: 'EXP-2026-07',
        idempotencyKey: 'adj-writeoff-002',
    });
    strict_1.default.equal(adj2.quantityDelta, -55);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.status, 'written_off');
    strict_1.default.equal(store.listRaw('inventoryAdjustments').length, 2);
    strict_1.default.equal(store.listRaw('stockMovements').length, 2);
});
(0, node_test_1.default)('inter-branch transfer dispatches, isolates stock, receives into destination, and supports cancel restoration', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    // Dispatch 15 units from Main -> Bandra
    const disp = await (0, inventoryErp_1.executeDispatchStockTransferTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        sourceBranchId: 'br_main',
        destBranchId: 'br_bandra',
        dispatchNotes: 'Bandra clinic replenishment',
        idempotencyKey: 'tr-disp-1',
        lines: [
            {
                productId: 'prod_cat_1',
                sourceBatchId: 'batch_main_1',
                quantity: 15,
            },
        ],
    });
    strict_1.default.match(disp.transferNumber, /^ZM\/TRF\//);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 35);
    // Receive at Bandra
    const rec = await (0, inventoryErp_1.executeReceiveStockTransferTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        transferId: disp.transferId,
        receiveNotes: 'Verified intact',
        idempotencyKey: 'tr-rec-1',
    });
    strict_1.default.equal(rec.status, 'received');
    const bandraBatches = store
        .listRaw('batches')
        .filter((b) => b.branchId === 'br_bandra' && b.productId === 'prod_cat_1');
    strict_1.default.equal(bandraBatches.length, 1);
    strict_1.default.equal(bandraBatches[0].quantityOnHand, 15);
    strict_1.default.equal(bandraBatches[0].batchNumber, 'AMX-01');
    // Legacy non-owner roles cannot transact on any branch
    await strict_1.default.rejects((0, inventoryTransactions_1.executePostSaleTx)(store, { uid: 'cashier_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        branchId: 'br_bandra',
        paymentMode: 'cash',
        amountPaidPaise: 900,
        idempotencyKey: '33333333-3333-4333-8333-333333333333',
        lines: [
            {
                productId: 'prod_cat_1',
                batchId: bandraBatches[0].batchId,
                quantity: 1,
            },
        ],
    }), (err) => err?.code === 'permission-denied');
    // Owner also cannot bill br_bandra batch while active branch is br_main
    await strict_1.default.rejects((0, inventoryTransactions_1.executePostSaleTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        paymentMode: 'cash',
        amountPaidPaise: 900,
        idempotencyKey: '44444444-4444-4444-8444-444444444444',
        lines: [
            {
                productId: 'prod_cat_1',
                batchId: bandraBatches[0].batchId,
                quantity: 1,
            },
        ],
    }), /belongs to another branch/);
    // Dispatch another 10 units then cancel before receipt -> restores Main Store stock
    const disp2 = await (0, inventoryErp_1.executeDispatchStockTransferTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        sourceBranchId: 'br_main',
        destBranchId: 'br_bandra',
        idempotencyKey: 'tr-disp-2',
        lines: [
            {
                productId: 'prod_cat_1',
                sourceBatchId: 'batch_main_1',
                quantity: 10,
            },
        ],
    });
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 25);
    await (0, inventoryErp_1.executeCancelStockTransferTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        transferId: disp2.transferId,
        cancelReason: 'Courier unavailable today',
        idempotencyKey: 'tr-cancel-2',
    });
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 35);
    strict_1.default.equal(store.getRaw('stockTransfers', disp2.transferId)?.status, 'cancelled');
});
(0, node_test_1.default)('duplicate manufacturer batch numbers in separate branches remain branch-isolated in postPurchase', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    store.seed('purchases', 'pur_main', {
        purchaseId: 'pur_main',
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        supplierName: 'Apollo Dist',
        supplierInvoiceNo: 'INV-M1',
        status: 'draft',
        lines: [
            {
                productId: 'prod_cat_1',
                batchNumber: 'DUP-999',
                expiryDate: '2028-05-31',
                quantity: 20,
                purchasePricePaise: 400,
                sellingPricePaise: 900,
            },
        ],
    });
    store.seed('purchases', 'pur_bandra', {
        purchaseId: 'pur_bandra',
        pharmacyId: 'ph_1',
        branchId: 'br_bandra',
        supplierName: 'Apollo Dist',
        supplierInvoiceNo: 'INV-B1',
        status: 'draft',
        lines: [
            {
                productId: 'prod_cat_1',
                batchNumber: 'DUP-999',
                expiryDate: '2028-05-31',
                quantity: 30,
                purchasePricePaise: 420,
                sellingPricePaise: 900,
            },
        ],
    });
    await (0, inventoryTransactions_1.executePostPurchaseTx)(store, { uid: 'owner_1', emailVerified: true }, {
        purchaseId: 'pur_main',
        idempotencyKey: 'post-pur-main-1',
    });
    await (0, inventoryTransactions_1.executePostPurchaseTx)(store, { uid: 'owner_1', emailVerified: true }, {
        purchaseId: 'pur_bandra',
        idempotencyKey: 'post-pur-bandra-1',
    });
    const dupBatches = store
        .listRaw('batches')
        .filter((b) => b.batchNumber === 'DUP-999');
    strict_1.default.equal(dupBatches.length, 2);
    const mainB = dupBatches.find((b) => b.branchId === 'br_main');
    const bandraB = dupBatches.find((b) => b.branchId === 'br_bandra');
    strict_1.default.equal(mainB?.quantityOnHand, 20);
    strict_1.default.equal(bandraB?.quantityOnHand, 30);
});
(0, node_test_1.default)('reorder draft PO approval requires Owner role and only creates draft POs', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    store.seed('suppliers', 'sup_1', {
        supplierId: 'sup_1',
        pharmacyId: 'ph_1',
        name: 'Medisupply',
        paymentTermsDays: 30,
        leadTimeDays: 4,
        status: 'active',
    });
    await strict_1.default.rejects((0, inventoryErp_1.executeApproveReorderDraftPosTx)(store, { uid: 'pharm_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        idempotencyKey: 'reord-nonowner-1',
        items: [
            {
                productId: 'prod_cat_1',
                supplierId: 'sup_1',
                quantity: 100,
                purchasePricePaise: 400,
            },
        ],
    }), (err) => err?.code === 'permission-denied');
    const res = await (0, inventoryErp_1.executeApproveReorderDraftPosTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        branchId: 'br_main',
        idempotencyKey: 'reord-owner-1',
        items: [
            {
                productId: 'prod_cat_1',
                supplierId: 'sup_1',
                quantity: 100,
                purchasePricePaise: 400,
                notes: '30d velocity 3.3/day + 4d lead',
            },
        ],
    });
    strict_1.default.equal(res.createdPurchaseIds.length, 1);
    const draftPo = store.getRaw('purchases', res.createdPurchaseIds[0]);
    strict_1.default.equal(draftPo?.status, 'draft');
    // Stock must NOT increase until GRN is posted
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 50);
});
(0, node_test_1.default)('reversible branch migration plans, applies tags, and rolls back cleanly', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    // Seed legacy null-branch records
    store.seed('batches', 'legacy_batch_1', {
        batchId: 'legacy_batch_1',
        pharmacyId: 'ph_1',
        productId: 'prod_cat_1',
        batchNumber: 'LEG-1',
        expiryDate: '2027-06-30',
        quantityOnHand: 25,
        status: 'active',
    });
    store.seed('sales', 'legacy_sale_1', {
        saleId: 'legacy_sale_1',
        pharmacyId: 'ph_1',
        status: 'completed',
        totalPaise: 1000,
    });
    const planRes = await (0, inventoryErp_1.executeRunBranchMigrationTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        action: 'plan',
        defaultBranchId: 'br_main',
    });
    strict_1.default.equal(planRes.counts.batches, 1);
    strict_1.default.equal(planRes.counts.sales, 1);
    const applyRes = await (0, inventoryErp_1.executeRunBranchMigrationTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        action: 'apply',
        defaultBranchId: 'br_main',
    });
    strict_1.default.ok(applyRes.migrationId);
    strict_1.default.equal(store.getRaw('batches', 'legacy_batch_1')?.branchId, 'br_main');
    strict_1.default.equal(store.getRaw('sales', 'legacy_sale_1')?.branchId, 'br_main');
    const rbRes = await (0, inventoryErp_1.executeRunBranchMigrationTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        action: 'rollback',
        migrationId: applyRes.migrationId,
    });
    strict_1.default.equal(rbRes.counts.batches, 1);
    strict_1.default.equal(store.getRaw('batches', 'legacy_batch_1')?.branchId, null);
    strict_1.default.equal(store.getRaw('sales', 'legacy_sale_1')?.branchId, null);
});
(0, node_test_1.default)('stock adjustment request workflow auto-generates ID, approves atomically, rejects with reason, and prevents duplicate/concurrent conflicts', async () => {
    const store = new ErpTestStore();
    seedBasePharmacy(store);
    // 1. Direct adjustInventoryStock works even when referenceDocument is omitted
    const direct = await (0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 48,
        reason: 'damage',
        idempotencyKey: 'adj-auto-ref-1',
    });
    strict_1.default.equal(direct.quantityDelta, -2);
    const directRec = store.getRaw('inventoryAdjustments', direct.adjustmentId);
    strict_1.default.match(String(directRec?.referenceDocument || ''), /^ADJ-\d{8}-[A-Z0-9]{6}$/);
    // 2. Create pending request (auto-generates ID & referenceNumber)
    const created = await (0, inventoryErp_1.executeCreateStockAdjustmentRequestTx)(store, { uid: 'owner_1', email: 'owner@ph1.test', name: 'Owner One', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        requestedQuantity: 40,
        reason: 'physical_count_mismatch',
        notes: 'Bin recount variance of 8 units',
        selectedBranchId: 'br_main',
        defaultBranchId: 'br_main',
        idempotencyKey: 'req-0001-key',
    });
    strict_1.default.equal(created.status, 'pending');
    strict_1.default.equal(created.currentQuantitySnapshot, 48);
    strict_1.default.equal(created.quantityDelta, -8);
    strict_1.default.match(created.requestNumber, /^ADJ-\d{8}-[A-Z0-9]{6}$/);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 48);
    // Replay is idempotent
    const createdReplay = await (0, inventoryErp_1.executeCreateStockAdjustmentRequestTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        requestedQuantity: 40,
        reason: 'physical_count_mismatch',
        selectedBranchId: 'br_main',
        defaultBranchId: 'br_main',
        idempotencyKey: 'req-0001-key',
    });
    strict_1.default.equal(createdReplay.idempotentReplay, true);
    strict_1.default.equal(createdReplay.requestId, created.requestId);
    // Cross-branch approval blocked
    await strict_1.default.rejects((0, inventoryErp_1.executeApproveStockAdjustmentRequestTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        requestId: created.requestId,
        selectedBranchId: 'br_bandra',
        defaultBranchId: 'br_main',
    }), (err) => err?.code === 'permission-denied');
    // Approve using internal requestId
    const approved = await (0, inventoryErp_1.executeApproveStockAdjustmentRequestTx)(store, { uid: 'owner_1', email: 'owner@ph1.test', emailVerified: true }, {
        pharmacyId: 'ph_1',
        requestId: created.requestId,
        selectedBranchId: 'br_main',
        defaultBranchId: 'br_main',
    });
    strict_1.default.equal(approved.previousQuantity, 48);
    strict_1.default.equal(approved.adjustedQuantity, 40);
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 40);
    const reqAfterApprove = store.getRaw('stockAdjustmentRequests', created.requestId);
    strict_1.default.equal(reqAfterApprove?.status, 'approved');
    strict_1.default.equal(reqAfterApprove?.approvedAdjustmentId, approved.adjustmentId);
    // Duplicate approval rejected
    await strict_1.default.rejects((0, inventoryErp_1.executeApproveStockAdjustmentRequestTx)(store, { uid: 'owner_1', emailVerified: true }, { pharmacyId: 'ph_1', requestId: created.requestId }), (err) => err?.code === 'already-exists');
    // Concurrent stock change conflict guard
    const reqConcurrent = await (0, inventoryErp_1.executeCreateStockAdjustmentRequestTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        requestedQuantity: 35,
        reason: 'damage',
        idempotencyKey: 'req-concurrent-2',
    });
    await (0, inventoryErp_1.executeAdjustInventoryStockTx)(store, { uid: 'owner_1', emailVerified: true }, {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 38,
        reason: 'damage',
        idempotencyKey: 'adj-concurrent-side',
    });
    await strict_1.default.rejects((0, inventoryErp_1.executeApproveStockAdjustmentRequestTx)(store, { uid: 'owner_1', emailVerified: true }, { pharmacyId: 'ph_1', requestId: reqConcurrent.requestId }), (err) => err?.code === 'aborted');
    // Reject preserves request and records reason without touching stock
    const rejected = await (0, inventoryErp_1.executeRejectStockAdjustmentRequestTx)(store, { uid: 'owner_1', email: 'owner@ph1.test', emailVerified: true }, {
        pharmacyId: 'ph_1',
        requestId: reqConcurrent.requestId,
        rejectionReason: 'Stock already updated via separate breakage log.',
    });
    strict_1.default.equal(rejected.status, 'rejected');
    strict_1.default.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 38);
    const reqAfterReject = store.getRaw('stockAdjustmentRequests', reqConcurrent.requestId);
    strict_1.default.equal(reqAfterReject?.status, 'rejected');
    strict_1.default.equal(reqAfterReject?.rejectionReason, 'Stock already updated via separate breakage log.');
});
