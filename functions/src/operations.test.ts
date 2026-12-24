import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import type {
  TxStore,
  TxLike,
  DocRefLike,
  QueryLike,
  DocSnapLike,
  QuerySnapLike,
  CollectionRefLike,
} from './inventoryTransactions';
import {
  executeSavePurchaseDraftTx,
  executeUpsertBranchTx,
  executeUpdatePharmacySettingsTx,
  executeUpsertCustomerTx,
  executeRecordCustomerPaymentTx,
  executeAdjustCustomerUdhaarTx,
  executeUpsertSupplierTx,
  executeRecordSupplierPaymentTx,
  executeCreateReturnTx,
  executeInspectSalesReturnTx,
  executeParkHeldBillTx,
  executeDeleteHeldBillTx,
  executeRecordOperatingExpenseTx,
  executeVoidOperatingExpenseTx,
  executeLogScanAuditEventTx,
} from './operations';

interface StoredDoc {
  version: number;
  data: Record<string, any>;
}

interface PendingWrite {
  op: 'set' | 'update' | 'delete';
  collection: string;
  id: string;
  path: string;
  data: Record<string, any>;
  merge?: boolean;
}

class OperationsTestStore implements TxStore {
  private collections = new Map<string, Map<string, StoredDoc>>();
  private autoIdCounter = 0;
  private fixedNowMs = Date.UTC(2026, 6, 15, 10, 0, 0);
  private tokenCounter = 0;

  private getColMap(name: string): Map<string, StoredDoc> {
    let m = this.collections.get(name);
    if (!m) {
      m = new Map();
      this.collections.set(name, m);
    }
    return m;
  }

  seed(collection: string, id: string, data: Record<string, any>) {
    const col = this.getColMap(collection);
    col.set(id, {
      version: (col.get(id)?.version ?? 0) + 1,
      data: structuredClone(data),
    });
  }

  getRaw(collection: string, id: string): Record<string, any> | undefined {
    const entry = this.getColMap(collection).get(id);
    return entry ? structuredClone(entry.data) : undefined;
  }

  listRaw(collection: string): Array<Record<string, any> & { _id: string }> {
    const col = this.getColMap(collection);
    return Array.from(col.entries()).map(([id, entry]) => ({
      _id: id,
      ...structuredClone(entry.data),
    }));
  }

  collection(name: string): CollectionRefLike {
    const makeQuery = (
      filters: Array<{ field: string; op: string; value: unknown }>,
      limitCount?: number
    ): QueryLike & {
      _collection: string;
      _filters: Array<{ field: string; op: string; value: unknown }>;
      _limit?: number;
    } => ({
      _collection: name,
      _filters: filters,
      _limit: limitCount,
      where(field: string, op: string, value: unknown) {
        return makeQuery([...filters, { field, op, value }], limitCount);
      },
      limit(n: number) {
        return makeQuery(filters, n);
      },
    });

    return {
      doc: (id?: string): DocRefLike => {
        const resolvedId = id || `auto_${++this.autoIdCounter}`;
        return {
          id: resolvedId,
          path: `${name}/${resolvedId}`,
        };
      },
      where: (field: string, op: string, value: unknown): QueryLike => {
        return makeQuery([{ field, op, value }]);
      },
    };
  }

  async runTransaction<T>(fn: (tx: TxLike) => Promise<T>): Promise<T> {
    const pendingWrites: PendingWrite[] = [];
    let hasWritten = false;

    const parsePath = (path: string): { collection: string; id: string } => {
      const idx = path.indexOf('/');
      return { collection: path.slice(0, idx), id: path.slice(idx + 1) };
    };

    const tx: TxLike = {
      getDoc: async (ref: DocRefLike): Promise<DocSnapLike> => {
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
      getQuery: async (query: QueryLike): Promise<QuerySnapLike> => {
        const q = query as QueryLike & {
          _collection: string;
          _filters: Array<{ field: string; op: string; value: unknown }>;
          _limit?: number;
        };
        if (hasWritten) {
          throw new Error(`Firestore transaction violation: query read after write on ${q._collection}`);
        }
        const col = this.getColMap(q._collection);
        const docs: DocSnapLike[] = [];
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
            if (q._limit && docs.length >= q._limit) break;
          }
        }
        return { empty: docs.length === 0, docs };
      },
      set: (ref: DocRefLike, data: Record<string, any>, options?: { merge?: boolean }) => {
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
      update: (ref: DocRefLike, data: Record<string, any>) => {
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
      delete: (ref: DocRefLike) => {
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
      } else if (w.op === 'update') {
        if (!existing) {
          throw new Error(`Cannot update missing document ${w.path}`);
        }
        col.set(w.id, {
          version: existing.version + 1,
          data: { ...structuredClone(existing.data), ...structuredClone(w.data) },
        });
      } else {
        const nextData =
          w.merge && existing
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

  serverTimestamp(): unknown {
    return new Date(this.fixedNowMs).toISOString();
  }

  nowMs(): number {
    return this.fixedNowMs;
  }

  randomShareToken(): string {
    this.tokenCounter++;
    return `share_tok_${this.tokenCounter}_${crypto.randomBytes(4).toString('hex')}`;
  }
}

function seedFixture(store: OperationsTestStore) {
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

test('executeSavePurchaseDraftTx saves draft for owner and blocks legacy staff roles', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);

  for (const deniedCaller of [pharmacist, cashier]) {
    await assert.rejects(
      () =>
        executeSavePurchaseDraftTx(store, deniedCaller, {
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
        }),
      (err: any) => err?.code === 'permission-denied'
    );
  }

  const res = await executeSavePurchaseDraftTx(store, owner, {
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

  assert.equal(res.success, true);
  assert.equal(res.totalPaise, 70000);
  const saved = store.getRaw('purchases', res.purchaseId)!;
  assert.equal(saved.status, 'draft');
  assert.equal(saved.lines.length, 1);
  assert.equal(saved.lines[0].lineTotalPaise, 70000);
});

test('executeUpsertBranchTx creates branch and demotes prior default branch', async () => {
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

  await assert.rejects(
    () =>
      executeUpsertBranchTx(store, pharmacist, {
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
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  const res = await executeUpsertBranchTx(store, owner, {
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

  assert.equal(store.getRaw('branches', 'br_main')!.isDefault, false);
  const created = store.getRaw('branches', res.branchId)!;
  assert.equal(created.code, 'EAST-1');
  assert.equal(created.isDefault, true);
  assert.equal(store.getRaw('settings', pharmacyId)!.defaultBranchId, res.branchId);
  assert.equal(store.getRaw('settings', pharmacyId)!.enableBranches, true);
});

test('executeUpdatePharmacySettingsTx syncs settings and pharmacy profile', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner } = seedFixture(store);

  await executeUpdatePharmacySettingsTx(store, owner, {
    pharmacyId,
    invoicePrefix: 'ZEN',
    roundOffBill: false,
    requireScheduleHDetails: true,
    lowStockDefaultThreshold: 25,
    expiryAlertDays: 60,
    enableBranches: true,
    retentionNote: 'Store 8 years',
  });

  const settings = store.getRaw('settings', pharmacyId)!;
  assert.equal(settings.invoicePrefix, 'ZEN');
  assert.equal(settings.lowStockDefaultThreshold, 25);
  assert.equal(settings.expiryAlertDays, 60);

  const pharmacy = store.getRaw('pharmacies', pharmacyId)!;
  assert.equal(pharmacy.invoicePrefix, 'ZEN');
  assert.equal(pharmacy.roundOffBill, false);
  assert.equal(pharmacy.retentionNote, 'Store 8 years');
});

test('executeUpsertCustomerTx & executeRecordCustomerPaymentTx enforce owner-only access, balance, overpayment & idempotency', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner, cashier } = seedFixture(store);

  const custRes = await executeUpsertCustomerTx(store, owner, {
    pharmacyId,
    name: 'Aarav Sharma',
    phone: '9876543210',
    status: 'active',
  });

  // Seed outstanding udhar balance on the customer record
  store.seed('customers', custRes.customerId, {
    ...store.getRaw('customers', custRes.customerId)!,
    creditBalancePaise: 50000,
  });

  // Legacy cashier rejected
  await assert.rejects(
    () =>
      executeRecordCustomerPaymentTx(store, cashier, {
        pharmacyId,
        customerId: custRes.customerId,
        amountPaise: 10000,
        paymentMode: 'upi',
        idempotencyKey: 'cust-pay-cashier-deny',
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  // Overpayment must fail
  await assert.rejects(
    () =>
      executeRecordCustomerPaymentTx(store, owner, {
        pharmacyId,
        customerId: custRes.customerId,
        amountPaise: 60000,
        paymentMode: 'upi',
        idempotencyKey: 'cust-pay-over-1',
      }),
    /exceeds outstanding credit balance/
  );

  // Valid payment & idempotent replay
  const p1 = await executeRecordCustomerPaymentTx(store, owner, {
    pharmacyId,
    customerId: custRes.customerId,
    amountPaise: 30000,
    paymentMode: 'upi',
    referenceNo: 'UPI123',
    idempotencyKey: 'cust-pay-valid-1',
  });
  assert.equal(p1.newCreditBalancePaise, 20000);
  assert.equal(store.getRaw('customers', custRes.customerId)!.creditBalancePaise, 20000);

  const p2 = await executeRecordCustomerPaymentTx(store, owner, {
    pharmacyId,
    customerId: custRes.customerId,
    amountPaise: 30000,
    paymentMode: 'upi',
    referenceNo: 'UPI123',
    idempotencyKey: 'cust-pay-valid-1',
  });
  assert.equal(p2.idempotentReplay, true);
  assert.equal(p2.paymentId, p1.paymentId);
  assert.equal(store.getRaw('customers', custRes.customerId)!.creditBalancePaise, 20000);
});

test('executeUpsertSupplierTx & executeRecordSupplierPaymentTx enforce owner-only RBAC, payable limits & idempotency', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);

  for (const deniedCaller of [pharmacist, cashier]) {
    await assert.rejects(
      () =>
        executeUpsertSupplierTx(store, deniedCaller, {
          pharmacyId,
          name: 'Medline Agency',
          status: 'active',
        }),
      (err: any) => err?.code === 'permission-denied'
    );
  }

  const supRes = await executeUpsertSupplierTx(store, owner, {
    pharmacyId,
    name: 'Medline Agency',
    phone: '9811122233',
    status: 'active',
  });

  store.seed('suppliers', supRes.supplierId, {
    ...store.getRaw('suppliers', supRes.supplierId)!,
    payableBalancePaise: 80000,
  });

  await assert.rejects(
    () =>
      executeRecordSupplierPaymentTx(store, cashier, {
        pharmacyId,
        supplierId: supRes.supplierId,
        amountPaise: 10000,
        paymentMode: 'bank_transfer',
        idempotencyKey: 'sup-pay-cashier-1',
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  await assert.rejects(
    () =>
      executeRecordSupplierPaymentTx(store, owner, {
        pharmacyId,
        supplierId: supRes.supplierId,
        amountPaise: 90000,
        paymentMode: 'bank_transfer',
        idempotencyKey: 'sup-pay-over-1',
      }),
    /exceeds outstanding supplier payable/
  );

  const pay1 = await executeRecordSupplierPaymentTx(store, owner, {
    pharmacyId,
    supplierId: supRes.supplierId,
    amountPaise: 50000,
    paymentMode: 'bank_transfer',
    referenceNo: 'NEFT88',
    idempotencyKey: 'sup-pay-ok-1',
  });
  assert.equal(pay1.newPayableBalancePaise, 30000);

  const pay2 = await executeRecordSupplierPaymentTx(store, owner, {
    pharmacyId,
    supplierId: supRes.supplierId,
    amountPaise: 50000,
    paymentMode: 'bank_transfer',
    referenceNo: 'NEFT88',
    idempotencyKey: 'sup-pay-ok-1',
  });
  assert.equal(pay2.idempotentReplay, true);
  assert.equal(store.getRaw('suppliers', supRes.supplierId)!.payableBalancePaise, 30000);
});

test('executeCreateReturnTx handles sales_return, purchase_return stock limits & credit/payable adjustments', async () => {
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
    await assert.rejects(
      () =>
        executeCreateReturnTx(store, deniedCaller, {
          pharmacyId,
          type: 'sales_return',
          referenceId: 'sale_1',
          reason: 'Damaged strip',
          refundMode: 'credit_adjustment',
          idempotencyKey: `ret-deny-${deniedCaller.uid}`,
          lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
        }),
      (err: any) => err?.code === 'permission-denied'
    );
  }

  // Reject a refund larger than this bill's due, even if the account owes more.
  const originalSale = store.getRaw('sales', 'sale_1')!;
  store.seed('sales', 'sale_1', { ...originalSale, creditRemainingPaise: 1000, creditPaidPaise: 87000 });
  await assert.rejects(() => executeCreateReturnTx(store, owner, {
    pharmacyId, type: 'sales_return', referenceId: 'sale_1', reason: 'Return item',
    refundMode: 'credit_adjustment', idempotencyKey: 'ret-over-invoice-1',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
  }), /exceeds this invoice/);
  assert.equal(store.getRaw('customers', 'cust_1')!.creditBalancePaise, 50000);
  store.seed('sales', 'sale_1', originalSale);

  // Sales return: NEVER restocks batch_1 directly; enters pending inspection and writes credit note + ledger adjustment
  const sr1 = await executeCreateReturnTx(store, owner, {
    pharmacyId,
    type: 'sales_return',
    referenceId: 'sale_1',
    reason: 'Wrong pack dispensed',
    refundMode: 'credit_adjustment',
    idempotencyKey: 'ret-sale-1',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
  });
  assert.equal(sr1.totalPaise, 44000);
  assert.equal(sr1.inspectionStatus, 'pending');
  assert.ok(sr1.creditNoteNumber?.startsWith('MZ/CN/'));
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 10);
  assert.equal(store.getRaw('customers', 'cust_1')!.creditBalancePaise, 6000);
  assert.equal(store.getRaw('sales', 'sale_1')!.creditRemainingPaise, 44000);
  assert.equal(store.getRaw('sales', 'sale_1')!.hasReturns, true);
  assert.equal(store.getRaw('sales', 'sale_1')!.lastReturnId, sr1.returnId);

  const ledgerEntries = store.listRaw('customerLedger').filter((l) => l.customerId === 'cust_1');
  assert.equal(ledgerEntries.length, 1);
  assert.equal(ledgerEntries[0].entryType, 'return_credit_adjustment');
  assert.equal(ledgerEntries[0].amountDeltaPaise, -44000);
  assert.equal(ledgerEntries[0].balanceAfterPaise, 6000);

  // Idempotent replay does not duplicate credit note or change stock
  const srReplay = await executeCreateReturnTx(store, owner, {
    pharmacyId,
    type: 'sales_return',
    referenceId: 'sale_1',
    reason: 'Wrong pack dispensed',
    refundMode: 'credit_adjustment',
    idempotencyKey: 'ret-sale-1',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2, unitPricePaise: 22000 }],
  });
  assert.equal(srReplay.idempotentReplay, true);
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 10);

  // Legacy cashier & pharmacist blocked from inspecting sales returns
  for (const deniedCaller of [cashier, pharmacist]) {
    await assert.rejects(
      () =>
        executeInspectSalesReturnTx(store, deniedCaller, {
          pharmacyId,
          returnId: sr1.returnId,
          idempotencyKey: `inspect-deny-${deniedCaller.uid}`,
          lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_1', outcome: 'restocked' }],
        }),
      (err: any) => err?.code === 'permission-denied'
    );
  }

  // Owner approves inspection as restocked -> batch_1 increments 10 -> 12 and writes sales_return_in movement
  const inspRes = await executeInspectSalesReturnTx(store, owner, {
    pharmacyId,
    returnId: sr1.returnId,
    inspectionNotes: 'Sealed blister intact',
    idempotencyKey: 'inspect-ok-1',
    lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_1', outcome: 'restocked' }],
  });
  assert.equal(inspRes.restockedCount, 2);
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 12);
  assert.equal(store.getRaw('returns', sr1.returnId)!.inspectionStatus, 'inspected');
  const movs = store.listRaw('stockMovements').filter((m) => m.referenceId === sr1.returnId);
  assert.equal(movs.length, 1);
  assert.equal(movs[0].type, 'sales_return_in');
  assert.equal(movs[0].quantityDelta, 2);

  // Attempting to return 3 more from sale_1 (only 4 - 2 = 2 remain) must fail
  await assert.rejects(
    () =>
      executeCreateReturnTx(store, owner, {
        pharmacyId,
        type: 'sales_return',
        referenceId: 'sale_1',
        reason: 'Over return test',
        refundMode: 'cash',
        idempotencyKey: 'ret-sale-over-qty',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 3 }],
      }),
    /only 2 remain returnable/
  );

  // Purchase return exceeding stock (13 > 12) must fail
  await assert.rejects(
    () =>
      executeCreateReturnTx(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_1',
        reason: 'Short expiry return',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'ret-pur-over-1',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 13, unitPricePaise: 15000 }],
      }),
    /Insufficient stock in batch AUG26/
  );

  // Valid purchase return deducts 4 units (12 -> 8) and reduces supplier payable (90000 -> 30000)
  const pr1 = await executeCreateReturnTx(store, owner, {
    pharmacyId,
    type: 'purchase_return',
    referenceId: 'pur_1',
    reason: 'Short expiry return',
    refundMode: 'credit_adjustment',
    idempotencyKey: 'ret-pur-ok-1',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 4, unitPricePaise: 15000 }],
  });
  assert.equal(pr1.totalPaise, 60000);
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 8);
  assert.equal(store.getRaw('suppliers', 'sup_1')!.payableBalancePaise, 30000);
});

test('executeUpsertCustomerTx deduplicates by Indian phone and enforces strict owner-only access', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner, pharmacist, cashier } = seedFixture(store);

  for (const deniedCaller of [pharmacist, cashier]) {
    await assert.rejects(
      () =>
        executeUpsertCustomerTx(store, deniedCaller, {
          pharmacyId,
          name: 'Kiran Rao',
          phone: '9876543210',
          status: 'active',
        }),
      (err: any) => err?.code === 'permission-denied'
    );
  }

  const c1 = await executeUpsertCustomerTx(store, owner, {
    pharmacyId,
    name: 'Kiran Rao',
    phone: '9876543210',
    creditLimitPaise: 25000,
    udhaarEnabled: true,
    creditPeriodDays: 21,
    status: 'active',
  });
  assert.equal(c1.deduplicated, undefined);

  // Creating again with formatted phone "+91 98765 43210" deduplicates to c1.customerId
  const cDup = await executeUpsertCustomerTx(store, owner, {
    pharmacyId,
    name: 'Kiran Rao Updated',
    phone: '+91 98765 43210',
    status: 'active',
  });
  assert.equal(cDup.customerId, c1.customerId);
  assert.equal(cDup.deduplicated, true);
  assert.equal(store.listRaw('customers').length, 1);

  // Editing second customer to collide with Kiran's phone must reject
  const c2 = await executeUpsertCustomerTx(store, owner, {
    pharmacyId,
    name: 'Sneha Verma',
    phone: '9811122334',
    status: 'active',
  });
  await assert.rejects(
    () =>
      executeUpsertCustomerTx(store, owner, {
        pharmacyId,
        customerId: c2.customerId,
        name: 'Sneha Verma',
        phone: '09876543210',
        status: 'active',
      }),
    /already uses this mobile number/
  );
});

test('executeRecordCustomerPaymentTx generates sequential receiptNumber and appends customerLedger', async () => {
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

  const payRes = await executeRecordCustomerPaymentTx(store, owner, {
    pharmacyId,
    customerId: 'cust_pay',
    amountPaise: 20000,
    paymentMode: 'cash',
    notes: 'Counter settlement',
    idempotencyKey: 'pay-ledger-test-1',
  });

  assert.ok(payRes.receiptNumber?.startsWith('MZ/RCPT/'));
  assert.equal(payRes.newCreditBalancePaise, 25000);

  const ledger = store.listRaw('customerLedger').filter((l) => l.customerId === 'cust_pay');
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].entryType, 'payment');
  assert.equal(ledger[0].amountDeltaPaise, -20000);
  assert.equal(ledger[0].balanceAfterPaise, 25000);
  assert.equal(ledger[0].referenceNumber, payRes.receiptNumber);
});

test('executeInspectSalesReturnTx supports quarantine, write_off, and rejects restocking expired batch', async () => {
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

  const ret = await executeCreateReturnTx(store, owner, {
    pharmacyId,
    type: 'sales_return',
    referenceId: 'sale_exp',
    reason: 'Near expiry customer return',
    refundMode: 'cash',
    idempotencyKey: 'ret-exp-batch-1',
    lines: [{ productId: 'prod_1', batchId: 'batch_exp', quantity: 2, disposition: 'quarantined' }],
  });

  // Attempting to restock expired batch fails
  await assert.rejects(
    () =>
      executeInspectSalesReturnTx(store, owner, {
        pharmacyId,
        returnId: ret.returnId,
        idempotencyKey: 'insp-exp-fail',
        lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_exp', outcome: 'restocked' }],
      }),
    /expired and must be quarantined or written off/
  );

  // Quarantining updates quarantinedQuantity without modifying saleable quantityOnHand
  const qInsp = await executeInspectSalesReturnTx(store, owner, {
    pharmacyId,
    returnId: ret.returnId,
    idempotencyKey: 'insp-exp-quar',
    lineOutcomes: [{ productId: 'prod_1', batchId: 'batch_exp', outcome: 'quarantined' }],
  });
  assert.equal(qInsp.quarantinedCount, 2);
  assert.equal(store.getRaw('batches', 'batch_exp')!.quantityOnHand, 5);
  assert.equal(store.getRaw('batches', 'batch_exp')!.quarantinedQuantity, 2);
});

test('executeParkHeldBillTx & executeDeleteHeldBillTx park, update, enforce owner-only tenant boundary, and delete bills', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner, cashier } = seedFixture(store);

  await assert.rejects(
    () =>
      executeParkHeldBillTx(store, cashier, {
        pharmacyId,
        label: 'Counter #1 - Rahul',
        customerName: 'Rahul',
        discountPaise: 100,
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  const parked = await executeParkHeldBillTx(store, owner, {
    pharmacyId,
    label: 'Counter #1 - Rahul',
    customerName: 'Rahul',
    discountPaise: 100,
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
  });
  assert.equal(store.listRaw('heldBills').length, 1);

  await assert.rejects(
    () =>
      executeDeleteHeldBillTx(store, owner, {
        pharmacyId: 'other_ph',
        heldBillId: parked.heldBillId,
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  await executeDeleteHeldBillTx(store, owner, {
    pharmacyId,
    heldBillId: parked.heldBillId,
  });
  assert.equal(store.listRaw('heldBills').length, 0);
});

test('executeUpsertSupplierTx enforces opening_balance ledger & duplicate guards across code/GSTIN/phone/canonicalNameKey', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner } = seedFixture(store);

  const sup1 = await executeUpsertSupplierTx(store, owner, {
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

  const saved1 = store.getRaw('suppliers', sup1.supplierId)!;
  assert.equal(saved1.supplierCode, 'SUP-ALPHA');
  assert.equal(saved1.openingBalancePaise, 25000);
  assert.equal(saved1.payableBalancePaise, 25000);
  assert.equal(saved1.paymentTermsDays, 45);

  const openLedger = store
    .listRaw('supplierLedger')
    .filter((l) => l.supplierId === sup1.supplierId);
  assert.equal(openLedger.length, 1);
  assert.equal(openLedger[0].entryType, 'opening_balance');
  assert.equal(openLedger[0].amountDeltaPaise, 25000);
  assert.equal(openLedger[0].balanceAfterPaise, 25000);

  // Editing supplier cannot overwrite openingBalancePaise or payableBalancePaise
  await executeUpsertSupplierTx(store, owner, {
    pharmacyId,
    supplierId: sup1.supplierId,
    supplierCode: 'SUP-ALPHA',
    name: 'Apollo Distributors Pvt. Ltd.',
    phone: '9822001100',
    gstin: '27AABCA1234D1Z5',
    openingBalancePaise: 999999,
    status: 'active',
  });
  assert.equal(store.getRaw('suppliers', sup1.supplierId)!.openingBalancePaise, 25000);
  assert.equal(store.getRaw('suppliers', sup1.supplierId)!.payableBalancePaise, 25000);

  // Duplicate code blocked
  await assert.rejects(
    () =>
      executeUpsertSupplierTx(store, owner, {
        pharmacyId,
        supplierCode: ' sup-alpha ',
        name: 'Different Name',
        status: 'active',
      }),
    /Duplicate supplier code/
  );

  // Duplicate GSTIN blocked
  await assert.rejects(
    () =>
      executeUpsertSupplierTx(store, owner, {
        pharmacyId,
        name: 'Different Name',
        gstin: '27AABCA1234D1Z5',
        status: 'active',
      }),
    /Duplicate GSTIN/
  );

  // Duplicate phone blocked (+91 formatting normalized)
  await assert.rejects(
    () =>
      executeUpsertSupplierTx(store, owner, {
        pharmacyId,
        name: 'Different Name',
        phone: '+91 98220 01100',
        status: 'active',
      }),
    /Duplicate phone/
  );

  // Spelling fragmentation ("Apollo Distributors" vs "Apollo Distributors Pvt. Ltd.") blocked
  await assert.rejects(
    () =>
      executeUpsertSupplierTx(store, owner, {
        pharmacyId,
        name: 'Apollo   Distributors',
        status: 'active',
      }),
    /normalized name match/
  );
});

test('Draft PO generates poNumber without touching stock or ledger, payment generates voucherNumber, and purchase return issues Debit Note', async () => {
  const store = new OperationsTestStore();
  const { pharmacyId, owner } = seedFixture(store);

  const sup = await executeUpsertSupplierTx(store, owner, {
    pharmacyId,
    supplierCode: 'SUP-DN1',
    name: 'Cipla Care',
    gstin: '27AABCC1234D1Z5',
    paymentTermsDays: 30,
    openingBalancePaise: 0,
    status: 'active',
  });

  // Save draft PO -> gets sequential poNumber, preserves 0 stock/ledger mutation
  const draft = await executeSavePurchaseDraftTx(store, owner, {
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
  assert.equal(draft.poNumber, 'MZ/PO/2026-27/00001');
  assert.equal(draft.totalPaise, 44800); // 40000 + 12% GST
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 10);
  assert.equal(store.listRaw('supplierLedger').length, 0);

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
    ...store.getRaw('suppliers', sup.supplierId)!,
    payableBalancePaise: 44800,
    totalPurchasedPaise: 44800,
  });

  // Partial purchase return of 2 out of 5 physical units -> 2/5 * 44800 = 17920, 2/5 * 4800 = 1920 tax/ITC reversal
  const dn1 = await executeCreateReturnTx(store, owner, {
    pharmacyId,
    type: 'purchase_return',
    referenceId: 'pur_posted_1',
    reason: 'Damaged blister pack',
    refundMode: 'credit_adjustment',
    idempotencyKey: 'dn-partial-1',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 2 }],
  });
  assert.equal(dn1.debitNoteNumber, 'MZ/DN/2026-27/00001');
  assert.equal(dn1.totalPaise, 17920);
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 8);
  assert.equal(store.getRaw('suppliers', sup.supplierId)!.payableBalancePaise, 26880);

  const dnDoc = store.getRaw('returns', dn1.returnId)!;
  assert.equal(dnDoc.taxAdjustedPaise, 1920);
  assert.equal(dnDoc.itcReversalPaise, 1920);

  // Over-returning 4 more units (only 5 - 2 = 3 remain) must fail
  await assert.rejects(
    () =>
      executeCreateReturnTx(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_posted_1',
        reason: 'Too many',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'dn-over-qty',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 4 }],
      }),
    /only 3 remain returnable/
  );

  // Record payment of 20000 against remaining 26880 payable -> voucher MZ/PAY/2026-27/00001
  const payRes = await executeRecordSupplierPaymentTx(store, owner, {
    pharmacyId,
    supplierId: sup.supplierId,
    purchaseId: 'pur_posted_1',
    paymentDate: '2026-07-15',
    amountPaise: 20000,
    paymentMode: 'bank_transfer',
    referenceNo: 'NEFT-909',
    idempotencyKey: 'sup-pay-dn-1',
  });
  assert.equal(payRes.voucherNumber, 'MZ/PAY/2026-27/00001');
  assert.equal(payRes.newPayableBalancePaise, 6880);
  assert.equal(store.getRaw('suppliers', sup.supplierId)!.totalPaidPaise, 20000);

  // Attempting to issue a credit_adjustment debit note for remaining 3 units (26880 > 6880 payable) must reject
  await assert.rejects(
    () =>
      executeCreateReturnTx(store, owner, {
        pharmacyId,
        type: 'purchase_return',
        referenceId: 'pur_posted_1',
        reason: 'Settled already',
        refundMode: 'credit_adjustment',
        idempotencyKey: 'dn-exceeds-payable',
        lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 3 }],
      }),
    /exceeds outstanding supplier payable/
  );

  // Cash/bank refund works even when payable is lower
  const dnCash = await executeCreateReturnTx(store, owner, {
    pharmacyId,
    type: 'purchase_return',
    referenceId: 'pur_posted_1',
    reason: 'Cash settlement return',
    refundMode: 'cash',
    idempotencyKey: 'dn-cash-remaining',
    lines: [{ productId: 'prod_1', batchId: 'batch_1', quantity: 3 }],
  });
  assert.equal(dnCash.debitNoteNumber, 'MZ/DN/2026-27/00002');
  assert.equal(dnCash.totalPaise, 26880);
  assert.equal(store.getRaw('batches', 'batch_1')!.quantityOnHand, 5);
  assert.equal(store.getRaw('suppliers', sup.supplierId)!.payableBalancePaise, 6880);

  const supLedgerEntries = store
    .listRaw('supplierLedger')
    .filter((l) => l.supplierId === sup.supplierId);
  assert.equal(supLedgerEntries.length, 2); // 1 debit_note + 1 payment
  assert.deepEqual(
    supLedgerEntries.map((l) => l.entryType),
    ['debit_note', 'payment']
  );
});

test('Operating Expenses & GST Settings: atomic expense recording, idempotency, owner-only voiding, and tax rule settings update', async () => {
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
    await assert.rejects(
      () =>
        executeRecordOperatingExpenseTx(store, deniedCaller, {
          pharmacyId,
          expenseDate: '2026-07-15',
          category: 'rent',
          description: 'Unauthorized rent entry',
          amountPaise: 50000,
          paymentMode: 'cash',
          idempotencyKey: `exp-deny-${deniedCaller.uid}`,
        }),
      (err: any) => err?.code === 'permission-denied'
    );
  }

  // Owner records operating expense -> generates MZ/EXP/2026-27/00001
  const exp1 = await executeRecordOperatingExpenseTx(store, owner, {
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
  assert.equal(exp1.voucherNumber, 'MZ/EXP/2026-27/00001');
  assert.equal(exp1.amountPaise, 325000);

  // Idempotent replay returns same voucher without incrementing sequence
  const expReplay = await executeRecordOperatingExpenseTx(store, owner, {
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
  assert.equal(expReplay.idempotentReplay, true);
  assert.equal(expReplay.expenseId, exp1.expenseId);
  assert.equal(store.getRaw('pharmacies', pharmacyId)!.nextExpenseSeq, 2);

  // Pharmacist cannot void an expense (owner-only)
  await assert.rejects(
    () =>
      executeVoidOperatingExpenseTx(store, pharmacist, {
        pharmacyId,
        expenseId: exp1.expenseId,
        voidReason: 'Wrong vendor',
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  // Owner voids expense cleanly
  const voidRes = await executeVoidOperatingExpenseTx(store, owner, {
    pharmacyId,
    expenseId: exp1.expenseId,
    voidReason: 'Entered against wrong account',
  });
  assert.equal(voidRes.status, 'voided');
  const expDoc = store.getRaw('operatingExpenses', exp1.expenseId)!;
  assert.equal(expDoc.status, 'voided');
  assert.equal(expDoc.voidReason, 'Entered against wrong account');

  // Owner updates taxClassificationRules & defaultSupplyState + Udhaar settings in settings
  await executeUpdatePharmacySettingsTx(store, owner, {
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
  const savedSettings = store.getRaw('settings', pharmacyId)!;
  assert.equal(savedSettings.defaultSupplyState, 'Karnataka');
  assert.equal(savedSettings.allowNewCreditSales, false);
  assert.equal(savedSettings.defaultCreditLimitPaise, 150000);
  assert.equal(savedSettings.defaultCreditPeriodDays, 45);
  assert.equal(savedSettings.taxClassificationRules.length, 1);
  assert.equal(savedSettings.taxClassificationRules[0].hsnCode, '300490');
});

test('Scan Audit Logging: logs structured scan decision without raw URL credentials and enforces owner & tenant rules', async () => {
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

  await assert.rejects(
    () =>
      executeLogScanAuditEventTx(store, cashier, {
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
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  const ownerRes = await executeLogScanAuditEventTx(store, owner, {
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
  assert.equal(ownerRes.success, true);

  const savedAudit = store.getRaw('auditLogs', ownerRes.auditLogId)!;
  assert.equal(savedAudit.action, 'scan_opened_url_blocked');
  assert.equal(savedAudit.actorUid, owner.uid);
  assert.equal(savedAudit.after.payloadHashSha256, digest);
  assert.ok(!String(savedAudit.after.sanitizedPreview).includes('secretpass'));
  assert.ok(String(savedAudit.after.sanitizedPreview).includes('[redacted]@example.org'));

  await assert.rejects(
    () =>
      executeLogScanAuditEventTx(store, outsider, {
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
      }),
    (err: any) => err?.code === 'permission-denied'
  );
});

test('Udhaar FIFO repayment allocation, full dues clearance, and owner manual adjustments/reversals', async () => {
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
  const p1 = await executeRecordCustomerPaymentTx(store, owner, {
    pharmacyId,
    customerId: 'cust_fifo',
    amountPaise: 20000,
    paymentMode: 'upi',
    referenceNo: 'UTR-FIFO-1',
    idempotencyKey: 'fifo-pay-1',
  });
  assert.equal(p1.newCreditBalancePaise, 10000);
  assert.equal((p1.allocations || []).length, 2);
  assert.deepEqual(
    (p1.allocations || []).map((a) => ({ id: a.saleId, amt: a.appliedPaise })),
    [
      { id: 'sale_old', amt: 12000 },
      { id: 'sale_new', amt: 8000 },
    ]
  );

  const oldAfter = store.getRaw('sales', 'sale_old')!;
  assert.equal(oldAfter.creditRemainingPaise, 0);
  assert.equal(oldAfter.paymentStatus, 'paid');
  assert.ok(oldAfter.creditSettledAt);

  const newAfter = store.getRaw('sales', 'sale_new')!;
  assert.equal(newAfter.creditPaidPaise, 8000);
  assert.equal(newAfter.creditRemainingPaise, 10000);
  assert.equal(newAfter.paymentStatus, 'partial');

  // Clear remaining 10000 -> newCreditBalancePaise === 0
  const p2 = await executeRecordCustomerPaymentTx(store, owner, {
    pharmacyId,
    customerId: 'cust_fifo',
    amountPaise: 10000,
    paymentMode: 'cash',
    idempotencyKey: 'fifo-pay-2',
  });
  assert.equal(p2.newCreditBalancePaise, 0);
  assert.equal(store.getRaw('sales', 'sale_new')!.paymentStatus, 'paid');
  assert.equal(store.getRaw('customers', 'cust_fifo')!.totalRepaymentsPaise, 30000);

  // Manual Udhaar adjustment (owner-only): legacy cashier rejected, owner records payment reversal (+10000)
  await assert.rejects(
    () =>
      executeAdjustCustomerUdhaarTx(store, cashier, {
        pharmacyId,
        customerId: 'cust_fifo',
        direction: 'debit',
        amountPaise: 5000,
        reason: 'Unauthorized',
        idempotencyKey: 'adj-udhaar-deny',
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  const rev = await executeAdjustCustomerUdhaarTx(store, owner, {
    pharmacyId,
    customerId: 'cust_fifo',
    saleId: 'sale_new',
    direction: 'reversal',
    amountPaise: 10000,
    reason: 'UPI transfer reversed by bank',
    idempotencyKey: 'adj-udhaar-rev-1',
  });
  assert.equal(rev.newCreditBalancePaise, 10000);
  assert.equal(store.getRaw('sales', 'sale_new')!.creditRemainingPaise, 10000);
  assert.equal(store.getRaw('sales', 'sale_new')!.paymentStatus, 'partial');

  const adjWriteOff = await executeAdjustCustomerUdhaarTx(store, owner, {
    pharmacyId,
    customerId: 'cust_fifo',
    saleId: 'sale_new',
    direction: 'credit',
    amountPaise: 10000,
    reason: 'Owner settled balance via goodwill waiver',
    idempotencyKey: 'adj-udhaar-dec-1',
  });
  assert.equal(adjWriteOff.newCreditBalancePaise, 0);
  assert.equal(store.getRaw('sales', 'sale_new')!.creditRemainingPaise, 0);
  assert.equal(store.getRaw('sales', 'sale_new')!.paymentStatus, 'paid');
});


