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
const operations_1 = require("./operations");
class OperationsTestStore {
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
                if (hasWritten) {
                    throw new Error(`Firestore transaction violation: read after write on ${ref.path}`);
                }
                const { collection, id } = parsePath(ref.path);
                const stored = this.getColMap(collection).get(id);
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
                const col = this.getColMap(q._collection);
                const docs = [];
                for (const [id, entry] of col.entries()) {
                    const matches = q._filters.every((f) => {
                        const val = entry.data[f.field];
                        return f.op === '==' ? val === f.value : false;
                    });
                    if (matches) {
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
        const result = await fn(tx);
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
        this.tokenCounter++;
        return `share_tok_${this.tokenCounter}_${crypto.randomBytes(4).toString('hex')}`;
    }
}
function seedFixture(store) {
    const pharmacyId = 'ph_ops_1';
    const owner = { uid: 'u_owner', emailVerified: true };
    const pharmacist = { uid: 'u_pharm', emailVerified: true };
    const cashier = { uid: 'u_cash', emailVerified: true };
    store.seed('pharmacies', pharmacyId, {
        pharmacyId,
        name: 'Zen Ops Medico',
        invoicePrefix: 'MZ',
        roundOffBill: true,
        requireScheduleHDetails: true,
        subscriptionStatus: 'active',
        membershipExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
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
    store.seed('products', 'prod_1', {
        productId: 'prod_1',
        pharmacyId,
        name: 'Augmentin 625 Duo',
        mrpPaise: 22000,
        gstPercent: 12,
        status: 'active',
    });
    store.seed('batches', 'batch_1', {
        batchId: 'batch_1',
        pharmacyId,
        productId: 'prod_1',
        batchNumber: 'AUG26',
        expiryDate: '2028-10-31T00:00:00.000Z',
        quantityOnHand: 10,
        purchasePricePaise: 15000,
        sellingPricePaise: 22000,
        status: 'active',
    });
    return { pharmacyId, owner, pharmacist, cashier };
}
(0, node_test_1.default)('executeSavePurchaseDraftTx saves draft for owner and blocks legacy staff roles', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);
    for (const deniedCaller of [pharmacist, cashier]) {
        await strict_1.default.rejects(() => (0, operations_1.executeSavePurchaseDraftTx)(store, deniedCaller, {
            pharmacyId,
            supplierName: 'Apollo Distributors',
            supplierInvoiceNo: 'SUP-001',
            purchaseDate: '2026-07-15',
            lines: [
                {
                    productId: 'prod_1',
                    batchNumber: 'AUG27',
                    expiryDate: '2029-05-01',
                    quantity: 5,
                    purchasePricePaise: 14000,
                    sellingPricePaise: 22000,
                },
            ],
        }), (err) => err?.code === 'permission-denied');
    }
    const res = await (0, operations_1.executeSavePurchaseDraftTx)(store, owner, {
        pharmacyId,
        supplierName: 'Apollo Distributors',
        supplierInvoiceNo: 'SUP-001',
        purchaseDate: '2026-07-15',
        lines: [
            {
                productId: 'prod_1',
                batchNumber: 'AUG27',
                expiryDate: '2029-05-01',
                quantity: 5,
                purchasePricePaise: 14000,
                sellingPricePaise: 22000,
            },
        ],
    });
    strict_1.default.equal(res.success, true);
    strict_1.default.equal(res.totalPaise, 70000);
    const saved = store.getRaw('purchases', res.purchaseId);
    strict_1.default.equal(saved.status, 'draft');
    strict_1.default.equal(saved.lines.length, 1);
    strict_1.default.equal(saved.lines[0].lineTotalPaise, 70000);
});
(0, node_test_1.default)('executeUpsertBranchTx creates branch and demotes prior default branch', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, pharmacist } = seedFixture(store);
    store.seed('branches', 'br_main', {
        branchId: 'br_main',
        pharmacyId,
        name: 'Main Store',
        code: 'MAIN',
        isDefault: true,
        status: 'active',
    });
    await strict_1.default.rejects(() => (0, operations_1.executeUpsertBranchTx)(store, pharmacist, {
        pharmacyId,
        name: 'East Branch',
        code: 'EAST1',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001',
        phone: '9876543210',
        isDefault: true,
        status: 'active',
    }), (err) => err?.code === 'permission-denied');
    const res = await (0, operations_1.executeUpsertBranchTx)(store, owner, {
        pharmacyId,
        name: 'East Branch',
        code: 'east-1',
        addressLine: '12 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001',
        phone: '9876543210',
        isDefault: true,
        status: 'active',
    });
    strict_1.default.equal(store.getRaw('branches', 'br_main').isDefault, false);
    const created = store.getRaw('branches', res.branchId);
    strict_1.default.equal(created.code, 'EAST-1');
    strict_1.default.equal(created.isDefault, true);
    strict_1.default.equal(store.getRaw('settings', pharmacyId).defaultBranchId, res.branchId);
    strict_1.default.equal(store.getRaw('settings', pharmacyId).enableBranches, true);
});
(0, node_test_1.default)('executeUpdatePharmacySettingsTx syncs settings and pharmacy profile', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner } = seedFixture(store);
    await (0, operations_1.executeUpdatePharmacySettingsTx)(store, owner, {
        pharmacyId,
        invoicePrefix: 'ZEN',
        roundOffBill: false,
        requireScheduleHDetails: true,
        lowStockDefaultThreshold: 25,
        expiryAlertDays: 60,
        enableBranches: true,
        retentionNote: 'Store 8 years',
    });
    const settings = store.getRaw('settings', pharmacyId);
    strict_1.default.equal(settings.invoicePrefix, 'ZEN');
    strict_1.default.equal(settings.lowStockDefaultThreshold, 25);
    strict_1.default.equal(settings.expiryAlertDays, 60);
    const pharmacy = store.getRaw('pharmacies', pharmacyId);
    strict_1.default.equal(pharmacy.invoicePrefix, 'ZEN');
    strict_1.default.equal(pharmacy.roundOffBill, false);
    strict_1.default.equal(pharmacy.retentionNote, 'Store 8 years');
});
(0, node_test_1.default)('executeUpsertCustomerTx & executeRecordCustomerPaymentTx enforce owner-only access, balance, overpayment & idempotency', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, cashier } = seedFixture(store);
    const custRes = await (0, operations_1.executeUpsertCustomerTx)(store, owner, {
        pharmacyId,
        name: 'Aarav Sharma',
        phone: '9876543210',
        status: 'active',
    });
    // Seed outstanding udhar balance on the customer record
    store.seed('customers', custRes.customerId, {
        ...store.getRaw('customers', custRes.customerId),
        creditBalancePaise: 50000,
    });
    // Legacy cashier rejected
    await strict_1.default.rejects(() => (0, operations_1.executeRecordCustomerPaymentTx)(store, cashier, {
        pharmacyId,
        customerId: custRes.customerId,
        amountPaise: 10000,
        paymentMode: 'upi',
        idempotencyKey: 'cust-pay-cashier-deny',
    }), (err) => err?.code === 'permission-denied');
    // Overpayment must fail
    await strict_1.default.rejects(() => (0, operations_1.executeRecordCustomerPaymentTx)(store, owner, {
        pharmacyId,
        customerId: custRes.customerId,
        amountPaise: 60000,
        paymentMode: 'upi',
        idempotencyKey: 'cust-pay-over-1',
    }), /exceeds outstanding credit balance/);
    // Valid payment & idempotent replay
    const p1 = await (0, operations_1.executeRecordCustomerPaymentTx)(store, owner, {
        pharmacyId,
        customerId: custRes.customerId,
        amountPaise: 30000,
        paymentMode: 'upi',
        referenceNo: 'UPI123',
        idempotencyKey: 'cust-pay-valid-1',
    });
    strict_1.default.equal(p1.newCreditBalancePaise, 20000);
    strict_1.default.equal(store.getRaw('customers', custRes.customerId).creditBalancePaise, 20000);
    const p2 = await (0, operations_1.executeRecordCustomerPaymentTx)(store, owner, {
        pharmacyId,
        customerId: custRes.customerId,
        amountPaise: 30000,
        paymentMode: 'upi',
        referenceNo: 'UPI123',
        idempotencyKey: 'cust-pay-valid-1',
    });
    strict_1.default.equal(p2.idempotentReplay, true);
    strict_1.default.equal(p2.paymentId, p1.paymentId);
    strict_1.default.equal(store.getRaw('customers', custRes.customerId).creditBalancePaise, 20000);
});
(0, node_test_1.default)('executeUpsertSupplierTx & executeRecordSupplierPaymentTx enforce owner-only RBAC, payable limits & idempotency', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);
    for (const deniedCaller of [pharmacist, cashier]) {
        await strict_1.default.rejects(() => (0, operations_1.executeUpsertSupplierTx)(store, deniedCaller, {
            pharmacyId,
            name: 'Medline Agency',
            status: 'active',
        }), (err) => err?.code === 'permission-denied');
    }
    const supRes = await (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        name: 'Medline Agency',
        phone: '9811122233',
        status: 'active',
    });
    store.seed('suppliers', supRes.supplierId, {
        ...store.getRaw('suppliers', supRes.supplierId),
        payableBalancePaise: 80000,
    });
    await strict_1.default.rejects(() => (0, operations_1.executeRecordSupplierPaymentTx)(store, cashier, {
        pharmacyId,
        supplierId: supRes.supplierId,
        amountPaise: 10000,
        paymentMode: 'bank_transfer',
        idempotencyKey: 'sup-pay-cashier-1',
    }), (err) => err?.code === 'permission-denied');
    await strict_1.default.rejects(() => (0, operations_1.executeRecordSupplierPaymentTx)(store, owner, {
        pharmacyId,
        supplierId: supRes.supplierId,
        amountPaise: 90000,
        paymentMode: 'bank_transfer',
        idempotencyKey: 'sup-pay-over-1',
    }), /exceeds outstanding supplier payable/);
    const pay1 = await (0, operations_1.executeRecordSupplierPaymentTx)(store, owner, {
        pharmacyId,
        supplierId: supRes.supplierId,
        amountPaise: 50000,
        paymentMode: 'bank_transfer',
        referenceNo: 'NEFT88',
        idempotencyKey: 'sup-pay-ok-1',
    });
    strict_1.default.equal(pay1.newPayableBalancePaise, 30000);
    const pay2 = await (0, operations_1.executeRecordSupplierPaymentTx)(store, owner, {
        pharmacyId,
        supplierId: supRes.supplierId,
        amountPaise: 50000,
        paymentMode: 'bank_transfer',
        referenceNo: 'NEFT88',
        idempotencyKey: 'sup-pay-ok-1',
    });
    strict_1.default.equal(pay2.idempotentReplay, true);
    strict_1.default.equal(store.getRaw('suppliers', supRes.supplierId).payableBalancePaise, 30000);
});
(0, node_test_1.default)('executeCreateReturnTx handles sales_return, purchase_return stock limits & credit/payable adjustments', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);
    store.seed('customers', 'cust_1', {
        customerId: 'cust_1',
        pharmacyId,
        name: 'Riya Patel',
        creditBalancePaise: 50000,
        status: 'active',
    });
    store.seed('suppliers', 'sup_1', {
        supplierId: 'sup_1',
        pharmacyId,
        name: 'Cipla Care',
        payableBalancePaise: 90000,
        status: 'active',
    });
    store.seed('sales', 'sale_1', {
        saleId: 'sale_1',
        pharmacyId,
        invoiceNumber: 'MZ/2026-27/00001',
        customerId: 'cust_1',
        customerName: 'Riya Patel',
        status: 'completed',
        paymentMode: 'credit',
        paymentStatus: 'credit',
        totalPaise: 88000,
        creditDuePaise: 88000,
        creditPaidPaise: 0,
        creditRemainingPaise: 88000,
        lines: [
            {
                productId: 'prod_1',
                productNameSnapshot: 'Augmentin 625 Duo',
                batchId: 'batch_1',
                batchNumberSnapshot: 'AUG26',
                quantity: 4,
                unitPricePaise: 22000,
                lineTotalPaise: 88000,
                gstPercent: 12,
                gstPaise: 9429,
            },
        ],
    });
    store.seed('purchases', 'pur_1', {
        purchaseId: 'pur_1',
        pharmacyId,
        supplierId: 'sup_1',
        supplierName: 'Cipla Care',
        supplierInvoiceNo: 'INV-99',
        status: 'posted',
    });
    // Legacy cashier & pharmacist blocked from creating returns
    for (const deniedCaller of [cashier, pharmacist]) {
        await strict_1.default.rejects(() => (0, operations_1.executeCreateReturnTx)(store, deniedCaller, {
            pharmacyId,
            type: 'sales_return',
            referenceId: 'sale_1',
            reason: 'Damaged strip',
            refundMode: 'credit_adjustment',
            idempotencyKey: `ret-deny-${deniedCaller.uid}`,
            lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
        }), (err) => err?.code === 'permission-denied');
    }
    // Reject a refund larger than this bill's due, even if the account owes more.
    const originalSale = store.getRaw('sales', 'sale_1');
    store.seed('sales', 'sale_1', { ...originalSale, creditRemainingPaise: 1000, creditPaidPaise: 87000 });
    await strict_1.default.rejects(() => (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId, type: 'sales_return', referenceId: 'sale_1', reason: 'Return item',
        refundMode: 'credit_adjustment', idempotencyKey: 'ret-over-invoice-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
    }), /exceeds this invoice/);
    strict_1.default.equal(store.getRaw('customers', 'cust_1').creditBalancePaise, 50000);
    store.seed('sales', 'sale_1', originalSale);
    // Sales return: NEVER restocks batch_1 directly; enters pending inspection and writes credit note + ledger adjustment
    const sr1 = await (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'sales_return',
        referenceId: 'sale_1',
        reason: 'Wrong pack dispensed',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'ret-sale-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
    });
    strict_1.default.equal(sr1.totalPaise, 44000);
    strict_1.default.equal(sr1.inspectionStatus, 'pending');
    strict_1.default.ok(sr1.creditNoteNumber?.startsWith('MZ/CN/'));
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 10);
    strict_1.default.equal(store.getRaw('customers', 'cust_1').creditBalancePaise, 6000);
    strict_1.default.equal(store.getRaw('sales', 'sale_1').creditRemainingPaise, 44000);
    strict_1.default.equal(store.getRaw('sales', 'sale_1').hasReturns, true);
    strict_1.default.equal(store.getRaw('sales', 'sale_1').lastReturnId, sr1.returnId);
    const ledgerEntries = store.listRaw('customerLedger').filter((l) => l.customerId === 'cust_1');
    strict_1.default.equal(ledgerEntries.length, 1);
    strict_1.default.equal(ledgerEntries[0].entryType, 'return_credit_adjustment');
    strict_1.default.equal(ledgerEntries[0].amountDeltaPaise, -44000);
    strict_1.default.equal(ledgerEntries[0].balanceAfterPaise, 6000);
    // Idempotent replay does not duplicate credit note or change stock
    const srReplay = await (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'sales_return',
        referenceId: 'sale_1',
        reason: 'Wrong pack dispensed',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'ret-sale-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
    });
    strict_1.default.equal(srReplay.idempotentReplay, true);
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 10);
    // Legacy cashier & pharmacist blocked from inspecting sales returns
    for (const deniedCaller of [cashier, pharmacist]) {
        await strict_1.default.rejects(() => (0, operations_1.executeInspectSalesReturnTx)(store, deniedCaller, {
            pharmacyId,
            returnId: sr1.returnId,
            idempotencyKey: `inspect-deny-${deniedCaller.uid}`,
            lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_1', outcome: 'restocked' }],
        }), (err) => err?.code === 'permission-denied');
    }
    // Owner approves inspection as restocked -> batch_1 increments 10 -> 12 and writes sales_return_in movement
    const inspRes = await (0, operations_1.executeInspectSalesReturnTx)(store, owner, {
        pharmacyId,
        returnId: sr1.returnId,
        inspectionNotes: 'Sealed blister intact',
        idempotencyKey: 'inspect-ok-1',
        lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_1', outcome: 'restocked' }],
    });
    strict_1.default.equal(inspRes.restockedCount, 2);
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 12);
    strict_1.default.equal(store.getRaw('returns', sr1.returnId).inspectionStatus, 'inspected');
    const movs = store.listRaw('stockMovements').filter((m) => m.referenceId === sr1.returnId);
    strict_1.default.equal(movs.length, 1);
    strict_1.default.equal(movs[0].type, 'sales_return_in');
    strict_1.default.equal(movs[0].quantityDelta, 2);
    // Attempting to return 3 more from sale_1 (only 4 - 2 = 2 remain) must fail
    await strict_1.default.rejects(() => (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'sales_return',
        referenceId: 'sale_1',
        reason: 'Over return test',
        refundMode: 'cash',
        idempotencyKey: 'ret-sale-over-qty',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 3 }],
    }), /only 2 remain returnable/);
    // Purchase return exceeding stock (13 > 12) must fail
    await strict_1.default.rejects(() => (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_1',
        reason: 'Short expiry return',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'ret-pur-over-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 13, unitPricePaise: 15000 }],
    }), /Insufficient stock in batch AUG26/);
    // Valid purchase return deducts 4 units (12 -> 8) and reduces supplier payable (90000 -> 30000)
    const pr1 = await (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_1',
        reason: 'Short expiry return',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'ret-pur-ok-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 4, unitPricePaise: 15000 }],
    });
    strict_1.default.equal(pr1.totalPaise, 60000);
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 8);
    strict_1.default.equal(store.getRaw('suppliers', 'sup_1').payableBalancePaise, 30000);
});
(0, node_test_1.default)('executeUpsertCustomerTx deduplicates by Indian phone and enforces strict owner-only access', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);
    for (const deniedCaller of [pharmacist, cashier]) {
        await strict_1.default.rejects(() => (0, operations_1.executeUpsertCustomerTx)(store, deniedCaller, {
            pharmacyId,
            name: 'Kiran Rao',
            phone: '9876543210',
            status: 'active',
        }), (err) => err?.code === 'permission-denied');
    }
    const c1 = await (0, operations_1.executeUpsertCustomerTx)(store, owner, {
        pharmacyId,
        name: 'Kiran Rao',
        phone: '9876543210',
        creditLimitPaise: 25000,
        udhaarEnabled: true,
        creditPeriodDays: 21,
        status: 'active',
    });
    strict_1.default.equal(c1.deduplicated, undefined);
    // Creating again with formatted phone "+91 98765 43210" deduplicates to c1.customerId
    const cDup = await (0, operations_1.executeUpsertCustomerTx)(store, owner, {
        pharmacyId,
        name: 'Kiran Rao Updated',
        phone: '+91 98765 43210',
        status: 'active',
    });
    strict_1.default.equal(cDup.customerId, c1.customerId);
    strict_1.default.equal(cDup.deduplicated, true);
    strict_1.default.equal(store.listRaw('customers').length, 1);
    // Editing second customer to collide with Kiran's phone must reject
    const c2 = await (0, operations_1.executeUpsertCustomerTx)(store, owner, {
        pharmacyId,
        name: 'Sneha Verma',
        phone: '9811122334',
        status: 'active',
    });
    await strict_1.default.rejects(() => (0, operations_1.executeUpsertCustomerTx)(store, owner, {
        pharmacyId,
        customerId: c2.customerId,
        name: 'Sneha Verma',
        phone: '09876543210',
        status: 'active',
    }), /already uses this mobile number/);
});
(0, node_test_1.default)('executeRecordCustomerPaymentTx generates sequential receiptNumber and appends customerLedger', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner } = seedFixture(store);
    store.seed('customers', 'cust_pay', {
        customerId: 'cust_pay',
        pharmacyId,
        name: 'Devendra Joshi',
        phone: '+919900112233',
        creditBalancePaise: 45000,
        status: 'active',
    });
    const payRes = await (0, operations_1.executeRecordCustomerPaymentTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_pay',
        amountPaise: 20000,
        paymentMode: 'cash',
        notes: 'Counter settlement',
        idempotencyKey: 'pay-ledger-test-1',
    });
    strict_1.default.ok(payRes.receiptNumber?.startsWith('MZ/RCPT/'));
    strict_1.default.equal(payRes.newCreditBalancePaise, 25000);
    const ledger = store.listRaw('customerLedger').filter((l) => l.customerId === 'cust_pay');
    strict_1.default.equal(ledger.length, 1);
    strict_1.default.equal(ledger[0].entryType, 'payment');
    strict_1.default.equal(ledger[0].amountDeltaPaise, -20000);
    strict_1.default.equal(ledger[0].balanceAfterPaise, 25000);
    strict_1.default.equal(ledger[0].referenceNumber, payRes.receiptNumber);
});
(0, node_test_1.default)('executeInspectSalesReturnTx supports quarantine, write_off, and rejects restocking expired batch', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner } = seedFixture(store);
    store.seed('batches', 'batch_exp', {
        batchId: 'batch_exp',
        pharmacyId,
        productId: 'prod_1',
        batchNumber: 'EXP01',
        expiryDate: '2026-01-31T18:29:59.999Z', // expired vs store clock 2026-07-15
        quantityOnHand: 5,
        quarantinedQuantity: 0,
        status: 'active',
    });
    store.seed('sales', 'sale_exp', {
        saleId: 'sale_exp',
        pharmacyId,
        invoiceNumber: 'MZ/2026-27/00002',
        status: 'completed',
        lines: [
            {
                productId: 'prod_1',
                productNameSnapshot: 'Augmentin 625 Duo',
                batchId: 'batch_exp',
                batchNumberSnapshot: 'EXP01',
                quantity: 3,
                unitPricePaise: 20000,
                lineTotalPaise: 60000,
                gstPercent: 12,
                gstPaise: 6429,
            },
        ],
    });
    const ret = await (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'sales_return',
        referenceId: 'sale_exp',
        reason: 'Near expiry customer return',
        refundMode: 'cash',
        idempotencyKey: 'ret-exp-batch-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_exp', quantity: 2, disposition: 'quarantined' }],
    });
    // Attempting to restock expired batch fails
    await strict_1.default.rejects(() => (0, operations_1.executeInspectSalesReturnTx)(store, owner, {
        pharmacyId,
        returnId: ret.returnId,
        idempotencyKey: 'insp-exp-fail',
        lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_exp', outcome: 'restocked' }],
    }), /expired and must be quarantined or written off/);
    // Quarantining updates quarantinedQuantity without modifying saleable quantityOnHand
    const qInsp = await (0, operations_1.executeInspectSalesReturnTx)(store, owner, {
        pharmacyId,
        returnId: ret.returnId,
        idempotencyKey: 'insp-exp-quar',
        lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_exp', outcome: 'quarantined' }],
    });
    strict_1.default.equal(qInsp.quarantinedCount, 2);
    strict_1.default.equal(store.getRaw('batches', 'batch_exp').quantityOnHand, 5);
    strict_1.default.equal(store.getRaw('batches', 'batch_exp').quarantinedQuantity, 2);
});
(0, node_test_1.default)('executeParkHeldBillTx & executeDeleteHeldBillTx park, update, enforce owner-only tenant boundary, and delete bills', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, cashier } = seedFixture(store);
    await strict_1.default.rejects(() => (0, operations_1.executeParkHeldBillTx)(store, cashier, {
        pharmacyId,
        label: 'Counter #1 - Rahul',
        customerName: 'Rahul',
        discountPaise: 100,
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
    }), (err) => err?.code === 'permission-denied');
    const parked = await (0, operations_1.executeParkHeldBillTx)(store, owner, {
        pharmacyId,
        label: 'Counter #1 - Rahul',
        customerName: 'Rahul',
        discountPaise: 100,
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
    });
    strict_1.default.equal(store.listRaw('heldBills').length, 1);
    await strict_1.default.rejects(() => (0, operations_1.executeDeleteHeldBillTx)(store, owner, {
        pharmacyId: 'other_ph',
        heldBillId: parked.heldBillId,
    }), (err) => err?.code === 'permission-denied');
    await (0, operations_1.executeDeleteHeldBillTx)(store, owner, {
        pharmacyId,
        heldBillId: parked.heldBillId,
    });
    strict_1.default.equal(store.listRaw('heldBills').length, 0);
});
(0, node_test_1.default)('executeUpsertSupplierTx enforces opening_balance ledger & duplicate guards across code/GSTIN/phone/canonicalNameKey', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner } = seedFixture(store);
    const sup1 = await (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        supplierCode: 'sup-alpha',
        name: 'Apollo Distributors Pvt. Ltd.',
        contactPerson: 'Vikram Nair',
        phone: '9822001100',
        email: 'vikram@apollo-dist.in',
        gstin: '27AABCA1234D1Z5',
        drugLicenceNo: 'DL-MH-4421',
        paymentTermsDays: 45,
        openingBalancePaise: 25000,
        status: 'active',
    });
    const saved1 = store.getRaw('suppliers', sup1.supplierId);
    strict_1.default.equal(saved1.supplierCode, 'SUP-ALPHA');
    strict_1.default.equal(saved1.openingBalancePaise, 25000);
    strict_1.default.equal(saved1.payableBalancePaise, 25000);
    strict_1.default.equal(saved1.paymentTermsDays, 45);
    const openLedger = store
        .listRaw('supplierLedger')
        .filter((l) => l.supplierId === sup1.supplierId);
    strict_1.default.equal(openLedger.length, 1);
    strict_1.default.equal(openLedger[0].entryType, 'opening_balance');
    strict_1.default.equal(openLedger[0].amountDeltaPaise, 25000);
    strict_1.default.equal(openLedger[0].balanceAfterPaise, 25000);
    // Editing supplier cannot overwrite openingBalancePaise or payableBalancePaise
    await (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        supplierId: sup1.supplierId,
        supplierCode: 'SUP-ALPHA',
        name: 'Apollo Distributors Pvt. Ltd.',
        phone: '9822001100',
        gstin: '27AABCA1234D1Z5',
        openingBalancePaise: 999999,
        status: 'active',
    });
    strict_1.default.equal(store.getRaw('suppliers', sup1.supplierId).openingBalancePaise, 25000);
    strict_1.default.equal(store.getRaw('suppliers', sup1.supplierId).payableBalancePaise, 25000);
    // Duplicate code blocked
    await strict_1.default.rejects(() => (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        supplierCode: ' sup-alpha ',
        name: 'Different Name',
        status: 'active',
    }), /Duplicate supplier code/);
    // Duplicate GSTIN blocked
    await strict_1.default.rejects(() => (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        name: 'Different Name',
        gstin: '27AABCA1234D1Z5',
        status: 'active',
    }), /Duplicate GSTIN/);
    // Duplicate phone blocked (+91 formatting normalized)
    await strict_1.default.rejects(() => (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        name: 'Different Name',
        phone: '+91 98220 01100',
        status: 'active',
    }), /Duplicate phone/);
    // Spelling fragmentation ("Apollo Distributors" vs "Apollo Distributors Pvt. Ltd.") blocked
    await strict_1.default.rejects(() => (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        name: 'Apollo   Distributors',
        status: 'active',
    }), /normalized name match/);
});
(0, node_test_1.default)('Draft PO generates poNumber without touching stock or ledger, payment generates voucherNumber, and purchase return issues Debit Note', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner } = seedFixture(store);
    const sup = await (0, operations_1.executeUpsertSupplierTx)(store, owner, {
        pharmacyId,
        supplierCode: 'SUP-DN1',
        name: 'Cipla Care',
        gstin: '27AABCC1234D1Z5',
        paymentTermsDays: 30,
        openingBalancePaise: 0,
        status: 'active',
    });
    // Save draft PO -> gets sequential poNumber, preserves 0 stock/ledger mutation
    const draft = await (0, operations_1.executeSavePurchaseDraftTx)(store, owner, {
        pharmacyId,
        supplierId: sup.supplierId,
        supplierName: 'Cipla Care',
        supplierInvoiceNo: 'CIP-88',
        purchaseDate: '2026-07-15',
        supplyType: 'intra_state',
        taxMode: 'exclusive',
        itcEligibility: 'eligible',
        lines: [
            {
                productId: 'prod_1',
                batchNumber: 'AUG26',
                expiryDate: '2028-10-31',
                quantity: 4,
                freeQuantity: 1,
                purchasePricePaise: 10000,
                sellingPricePaise: 22000,
                gstPercent: 12,
            },
        ],
    });
    strict_1.default.equal(draft.poNumber, 'MZ/PO/2026-27/00001');
    strict_1.default.equal(draft.totalPaise, 44800); // 40000 + 12% GST
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 10);
    strict_1.default.equal(store.listRaw('supplierLedger').length, 0);
    // Seed a posted purchase with lines + payable so we can test partial return & debit note + payment voucher
    store.seed('purchases', 'pur_posted_1', {
        purchaseId: 'pur_posted_1',
        pharmacyId,
        supplierId: sup.supplierId,
        supplierName: 'Cipla Care',
        supplierInvoiceNo: 'CIP-88',
        grnNumber: 'MZ/GRN/2026-27/00001',
        status: 'posted',
        itcEligibility: 'eligible',
        totalPaise: 44800,
        lines: [
            {
                productId: 'prod_1',
                batchNumber: 'AUG26',
                quantity: 4,
                freeQuantity: 1,
                purchasePricePaise: 10000,
                sellingPricePaise: 22000,
                gstPercent: 12,
                gstPaise: 4800,
                lineTotalPaise: 44800,
            },
        ],
    });
    store.seed('suppliers', sup.supplierId, {
        ...store.getRaw('suppliers', sup.supplierId),
        payableBalancePaise: 44800,
        totalPurchasedPaise: 44800,
    });
    // Partial purchase return of 2 out of 5 physical units -> 2/5 * 44800 = 17920, 2/5 * 4800 = 1920 tax/ITC reversal
    const dn1 = await (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_posted_1',
        reason: 'Damaged blister pack',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'dn-partial-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
    });
    strict_1.default.equal(dn1.debitNoteNumber, 'MZ/DN/2026-27/00001');
    strict_1.default.equal(dn1.totalPaise, 17920);
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 8);
    strict_1.default.equal(store.getRaw('suppliers', sup.supplierId).payableBalancePaise, 26880);
    const dnDoc = store.getRaw('returns', dn1.returnId);
    strict_1.default.equal(dnDoc.taxAdjustedPaise, 1920);
    strict_1.default.equal(dnDoc.itcReversalPaise, 1920);
    // Over-returning 4 more units (only 5 - 2 = 3 remain) must fail
    await strict_1.default.rejects(() => (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_posted_1',
        reason: 'Too many',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'dn-over-qty',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 4 }],
    }), /only 3 remain returnable/);
    // Record payment of 20000 against remaining 26880 payable -> voucher MZ/PAY/2026-27/00001
    const payRes = await (0, operations_1.executeRecordSupplierPaymentTx)(store, owner, {
        pharmacyId,
        supplierId: sup.supplierId,
        purchaseId: 'pur_posted_1',
        paymentDate: '2026-07-15',
        amountPaise: 20000,
        paymentMode: 'bank_transfer',
        referenceNo: 'NEFT-909',
        idempotencyKey: 'sup-pay-dn-1',
    });
    strict_1.default.equal(payRes.voucherNumber, 'MZ/PAY/2026-27/00001');
    strict_1.default.equal(payRes.newPayableBalancePaise, 6880);
    strict_1.default.equal(store.getRaw('suppliers', sup.supplierId).totalPaidPaise, 20000);
    // Attempting to issue a credit_adjustment debit note for remaining 3 units (26880 > 6880 payable) must reject
    await strict_1.default.rejects(() => (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_posted_1',
        reason: 'Settled already',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'dn-exceeds-payable',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 3 }],
    }), /exceeds outstanding supplier payable/);
    // Cash/bank refund works even when payable is lower
    const dnCash = await (0, operations_1.executeCreateReturnTx)(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_posted_1',
        reason: 'Cash settlement return',
        refundMode: 'cash',
        idempotencyKey: 'dn-cash-remaining',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 3 }],
    });
    strict_1.default.equal(dnCash.debitNoteNumber, 'MZ/DN/2026-27/00002');
    strict_1.default.equal(dnCash.totalPaise, 26880);
    strict_1.default.equal(store.getRaw('batches', 'batch_1').quantityOnHand, 5);
    strict_1.default.equal(store.getRaw('suppliers', sup.supplierId).payableBalancePaise, 6880);
    const supLedgerEntries = store
        .listRaw('supplierLedger')
        .filter((l) => l.supplierId === sup.supplierId);
    strict_1.default.equal(supLedgerEntries.length, 2); // 1 debit_note + 1 payment
    strict_1.default.deepEqual(supLedgerEntries.map((l) => l.entryType), ['debit_note', 'payment']);
});
(0, node_test_1.default)('Operating Expenses & GST Settings: atomic expense recording, idempotency, owner-only voiding, and tax rule settings update', async () => {
    const store = new OperationsTestStore();
    const pharmacyId = 'ph_exp';
    const owner = { uid: 'uid_owner', emailVerified: true };
    const pharmacist = { uid: 'uid_pharm', emailVerified: true };
    const cashier = { uid: 'uid_cashier', emailVerified: true };
    store.seed('pharmacies', pharmacyId, {
        pharmacyId,
        name: 'Zen Care',
        invoicePrefix: 'MZ',
        nextExpenseSeq: 1,
        subscriptionStatus: 'active',
        membershipExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
    store.seed('memberships', `${pharmacyId}_${owner.uid}`, {
        pharmacyId,
        uid: owner.uid,
        role: 'owner',
        status: 'active',
    });
    store.seed('memberships', `${pharmacyId}_${pharmacist.uid}`, {
        pharmacyId,
        uid: pharmacist.uid,
        role: 'pharmacist',
        status: 'active',
    });
    store.seed('memberships', `${pharmacyId}_${cashier.uid}`, {
        pharmacyId,
        uid: cashier.uid,
        role: 'cashier',
        status: 'active',
    });
    // Legacy cashier & pharmacist denied from recording operating expenses
    for (const deniedCaller of [cashier, pharmacist]) {
        await strict_1.default.rejects(() => (0, operations_1.executeRecordOperatingExpenseTx)(store, deniedCaller, {
            pharmacyId,
            expenseDate: '2026-07-15',
            category: 'rent',
            description: 'Unauthorized rent entry',
            amountPaise: 50000,
            paymentMode: 'cash',
            idempotencyKey: `exp-deny-${deniedCaller.uid}`,
        }), (err) => err?.code === 'permission-denied');
    }
    // Owner records operating expense -> generates MZ/EXP/2026-27/00001
    const exp1 = await (0, operations_1.executeRecordOperatingExpenseTx)(store, owner, {
        pharmacyId,
        expenseDate: '2026-07-15',
        category: 'utilities',
        description: 'Shop Electricity Bill July',
        vendorName: 'MSEDCL',
        amountPaise: 325000,
        paymentMode: 'upi',
        referenceNo: 'UPI-ELEC-01',
        idempotencyKey: 'exp-elec-july-01',
    });
    strict_1.default.equal(exp1.voucherNumber, 'MZ/EXP/2026-27/00001');
    strict_1.default.equal(exp1.amountPaise, 325000);
    // Idempotent replay returns same voucher without incrementing sequence
    const expReplay = await (0, operations_1.executeRecordOperatingExpenseTx)(store, owner, {
        pharmacyId,
        expenseDate: '2026-07-15',
        category: 'utilities',
        description: 'Shop Electricity Bill July',
        vendorName: 'MSEDCL',
        amountPaise: 325000,
        paymentMode: 'upi',
        referenceNo: 'UPI-ELEC-01',
        idempotencyKey: 'exp-elec-july-01',
    });
    strict_1.default.equal(expReplay.idempotentReplay, true);
    strict_1.default.equal(expReplay.expenseId, exp1.expenseId);
    strict_1.default.equal(store.getRaw('pharmacies', pharmacyId).nextExpenseSeq, 2);
    // Pharmacist cannot void an expense (owner-only)
    await strict_1.default.rejects(() => (0, operations_1.executeVoidOperatingExpenseTx)(store, pharmacist, {
        pharmacyId,
        expenseId: exp1.expenseId,
        voidReason: 'Wrong vendor',
    }), (err) => err?.code === 'permission-denied');
    // Owner voids expense cleanly
    const voidRes = await (0, operations_1.executeVoidOperatingExpenseTx)(store, owner, {
        pharmacyId,
        expenseId: exp1.expenseId,
        voidReason: 'Entered against wrong account',
    });
    strict_1.default.equal(voidRes.status, 'voided');
    const expDoc = store.getRaw('operatingExpenses', exp1.expenseId);
    strict_1.default.equal(expDoc.status, 'voided');
    strict_1.default.equal(expDoc.voidReason, 'Entered against wrong account');
    // Owner updates taxClassificationRules & defaultSupplyState + Udhaar settings in settings
    await (0, operations_1.executeUpdatePharmacySettingsTx)(store, owner, {
        pharmacyId,
        defaultSupplyState: 'Karnataka',
        udhaarEnabled: true,
        allowNewCreditSales: false,
        defaultCreditLimitPaise: 150000,
        defaultCreditPeriodDays: 45,
        taxClassificationRules: [
            {
                ruleId: 'rule_custom_5',
                name: 'Custom Life-Saving Rule 5%',
                hsnCode: '300490',
                taxCategory: 'taxable',
                gstPercent: 5,
                effectiveFrom: '2026-04-01',
                effectiveTo: null,
                isDefault: false,
            },
        ],
    });
    const savedSettings = store.getRaw('settings', pharmacyId);
    strict_1.default.equal(savedSettings.defaultSupplyState, 'Karnataka');
    strict_1.default.equal(savedSettings.allowNewCreditSales, false);
    strict_1.default.equal(savedSettings.defaultCreditLimitPaise, 150000);
    strict_1.default.equal(savedSettings.defaultCreditPeriodDays, 45);
    strict_1.default.equal(savedSettings.taxClassificationRules.length, 1);
    strict_1.default.equal(savedSettings.taxClassificationRules[0].hsnCode, '300490');
});
(0, node_test_1.default)('Scan Audit Logging: logs structured scan decision without raw URL credentials and enforces owner & tenant rules', async () => {
    const store = new OperationsTestStore();
    const pharmacyId = 'pharm_scan_audit_1';
    const owner = { uid: 'uid_owner', emailVerified: true };
    const cashier = { uid: 'uid_cashier', emailVerified: true };
    const outsider = { uid: 'uid_outsider', emailVerified: true };
    store.seed('pharmacies', pharmacyId, {
        pharmacyId,
        name: 'Audit Test Pharmacy',
        subscriptionStatus: 'active',
        membershipExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    });
    store.seed('memberships', `${pharmacyId}_${owner.uid}`, {
        pharmacyId,
        uid: owner.uid,
        role: 'owner',
        status: 'active',
    });
    store.seed('memberships', `${pharmacyId}_${cashier.uid}`, {
        pharmacyId,
        uid: cashier.uid,
        role: 'cashier',
        status: 'active',
    });
    const digest = crypto
        .createHash('sha256')
        .update('https://user:secretpass@example.org/01/08901030386763')
        .digest('hex');
    await strict_1.default.rejects(() => (0, operations_1.executeLogScanAuditEventTx)(store, cashier, {
        pharmacyId,
        captureMethod: 'camera',
        symbology: 'QR_CODE',
        classification: 'qr_url',
        parserVersion: '2.0.0',
        payloadHashSha256: digest,
        sanitizedPreview: 'https://user:secretpass@example.org/01/08901030386763',
        verificationStatus: 'parsed',
        verificationProvider: 'none_configured',
        catalogueMatchOutcome: 'url_or_text',
        staffDecision: 'opened_url_blocked',
        notes: 'Legacy cashier denied',
    }), (err) => err?.code === 'permission-denied');
    const ownerRes = await (0, operations_1.executeLogScanAuditEventTx)(store, owner, {
        pharmacyId,
        captureMethod: 'camera',
        symbology: 'QR_CODE',
        classification: 'qr_url',
        parserVersion: '2.0.0',
        payloadHashSha256: digest,
        sanitizedPreview: 'https://user:secretpass@example.org/01/08901030386763',
        verificationStatus: 'parsed',
        verificationProvider: 'none_configured',
        catalogueMatchOutcome: 'url_or_text',
        staffDecision: 'opened_url_blocked',
        notes: 'Blocked credentialed URL',
    });
    strict_1.default.equal(ownerRes.success, true);
    const savedAudit = store.getRaw('auditLogs', ownerRes.auditLogId);
    strict_1.default.equal(savedAudit.action, 'scan_opened_url_blocked');
    strict_1.default.equal(savedAudit.actorUid, owner.uid);
    strict_1.default.equal(savedAudit.after.payloadHashSha256, digest);
    strict_1.default.ok(!String(savedAudit.after.sanitizedPreview).includes('secretpass'));
    strict_1.default.ok(String(savedAudit.after.sanitizedPreview).includes('[redacted]@example.org'));
    await strict_1.default.rejects(() => (0, operations_1.executeLogScanAuditEventTx)(store, outsider, {
        pharmacyId,
        captureMethod: 'manual',
        classification: 'traditional_barcode',
        parserVersion: '2.0.0',
        payloadHashSha256: digest,
        sanitizedPreview: '8901030386763',
        verificationStatus: 'verification_unavailable',
        verificationProvider: 'none_configured',
        catalogueMatchOutcome: 'unmatched',
        staffDecision: 'cancelled',
    }), (err) => err?.code === 'permission-denied');
});
(0, node_test_1.default)('Udhaar FIFO repayment allocation, full dues clearance, and owner manual adjustments/reversals', async () => {
    const store = new OperationsTestStore();
    const { pharmacyId, owner, cashier } = seedFixture(store);
    store.seed('customers', 'cust_fifo', {
        customerId: 'cust_fifo',
        pharmacyId,
        name: 'Vikram Sethi',
        phone: '+919800001122',
        udhaarEnabled: true,
        creditBalancePaise: 30000,
        totalRepaymentsPaise: 0,
        status: 'active',
    });
    // Two open credit sales ordered chronologically
    store.seed('sales', 'sale_old', {
        saleId: 'sale_old',
        pharmacyId,
        invoiceNumber: 'MZ/2026-27/00101',
        customerId: 'cust_fifo',
        status: 'completed',
        paymentMode: 'credit',
        paymentStatus: 'credit',
        totalPaise: 12000,
        collectedPaise: 0,
        creditDuePaise: 12000,
        creditPaidPaise: 0,
        creditRemainingPaise: 12000,
        createdAt: '2026-07-01T10:00:00.000Z',
    });
    store.seed('sales', 'sale_new', {
        saleId: 'sale_new',
        pharmacyId,
        invoiceNumber: 'MZ/2026-27/00102',
        customerId: 'cust_fifo',
        status: 'completed',
        paymentMode: 'credit',
        paymentStatus: 'credit',
        totalPaise: 18000,
        collectedPaise: 0,
        creditDuePaise: 18000,
        creditPaidPaise: 0,
        creditRemainingPaise: 18000,
        createdAt: '2026-07-10T10:00:00.000Z',
    });
    // Pay 20000 FIFO -> fully clears sale_old (12000) and partially settles sale_new (8000, leaving 10000)
    const p1 = await (0, operations_1.executeRecordCustomerPaymentTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_fifo',
        amountPaise: 20000,
        paymentMode: 'upi',
        referenceNo: 'UTR-FIFO-1',
        idempotencyKey: 'fifo-pay-1',
    });
    strict_1.default.equal(p1.newCreditBalancePaise, 10000);
    strict_1.default.equal((p1.allocations || []).length, 2);
    strict_1.default.deepEqual((p1.allocations || []).map((a) => ({ id: a.saleId, amt: a.appliedPaise })), [
        { id: 'sale_old', amt: 12000 },
        { id: 'sale_new', amt: 8000 },
    ]);
    const oldAfter = store.getRaw('sales', 'sale_old');
    strict_1.default.equal(oldAfter.creditRemainingPaise, 0);
    strict_1.default.equal(oldAfter.paymentStatus, 'paid');
    strict_1.default.ok(oldAfter.creditSettledAt);
    const newAfter = store.getRaw('sales', 'sale_new');
    strict_1.default.equal(newAfter.creditPaidPaise, 8000);
    strict_1.default.equal(newAfter.creditRemainingPaise, 10000);
    strict_1.default.equal(newAfter.paymentStatus, 'partial');
    // Clear remaining 10000 -> newCreditBalancePaise === 0
    const p2 = await (0, operations_1.executeRecordCustomerPaymentTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_fifo',
        amountPaise: 10000,
        paymentMode: 'cash',
        idempotencyKey: 'fifo-pay-2',
    });
    strict_1.default.equal(p2.newCreditBalancePaise, 0);
    strict_1.default.equal(store.getRaw('sales', 'sale_new').paymentStatus, 'paid');
    strict_1.default.equal(store.getRaw('customers', 'cust_fifo').totalRepaymentsPaise, 30000);
    // Manual Udhaar adjustment (owner-only): legacy cashier rejected, owner records payment reversal (+10000)
    await strict_1.default.rejects(() => (0, operations_1.executeAdjustCustomerUdhaarTx)(store, cashier, {
        pharmacyId,
        customerId: 'cust_fifo',
        direction: 'debit',
        amountPaise: 5000,
        reason: 'Unauthorized',
        idempotencyKey: 'adj-udhaar-deny',
    }), (err) => err?.code === 'permission-denied');
    const rev = await (0, operations_1.executeAdjustCustomerUdhaarTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_fifo',
        saleId: 'sale_new',
        direction: 'reversal',
        amountPaise: 10000,
        reason: 'UPI transfer reversed by bank',
        idempotencyKey: 'adj-udhaar-rev-1',
    });
    strict_1.default.equal(rev.newCreditBalancePaise, 10000);
    strict_1.default.equal(store.getRaw('sales', 'sale_new').creditRemainingPaise, 10000);
    strict_1.default.equal(store.getRaw('sales', 'sale_new').paymentStatus, 'partial');
    const adjWriteOff = await (0, operations_1.executeAdjustCustomerUdhaarTx)(store, owner, {
        pharmacyId,
        customerId: 'cust_fifo',
        saleId: 'sale_new',
        direction: 'credit',
        amountPaise: 10000,
        reason: 'Owner settled balance via goodwill waiver',
        idempotencyKey: 'adj-udhaar-dec-1',
    });
    strict_1.default.equal(adjWriteOff.newCreditBalancePaise, 0);
    strict_1.default.equal(store.getRaw('sales', 'sale_new').creditRemainingPaise, 0);
    strict_1.default.equal(store.getRaw('sales', 'sale_new').paymentStatus, 'paid');
});
