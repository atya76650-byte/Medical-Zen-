import test from 'node:test';
import assert from 'node:assert/strict';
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
  executePostSaleTx,
  executePostPurchaseTx,
} from './inventoryTransactions';
import {
  executeConfirmProductPackagingTx,
  executeAdjustInventoryStockTx,
  executeCreateStockAdjustmentRequestTx,
  executeApproveStockAdjustmentRequestTx,
  executeRejectStockAdjustmentRequestTx,
  executeDispatchStockTransferTx,
  executeReceiveStockTransferTx,
  executeCancelStockTransferTx,
  executeApproveReorderDraftPosTx,
  executeRunBranchMigrationTx,
} from './inventoryErp';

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

class ErpTestStore implements TxStore {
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
        if (hasWritten) throw new Error('Firestore read-after-write violation in transaction');
        const { collection, id } = parsePath(ref.path);
        const entry = this.getColMap(collection).get(id);
        return {
          id,
          exists: Boolean(entry),
          data: () => (entry ? structuredClone(entry.data) : undefined),
        };
      },
      getQuery: async (query: QueryLike): Promise<QuerySnapLike> => {
        if (hasWritten) throw new Error('Firestore query-after-write violation in transaction');
        const q = query as unknown as {
          _collection: string;
          _filters: Array<{ field: string; op: string; value: unknown }>;
          _limit?: number;
        };
        const col = this.getColMap(q._collection);
        let docs = Array.from(col.entries())
          .filter(([, entry]) =>
            q._filters.every((f) => {
              const val = entry.data[f.field];
              if (f.op === '==') return val === f.value;
              if (f.op === 'in' && Array.isArray(f.value)) return f.value.includes(val);
              return false;
            })
          )
          .map(([id, entry]): DocSnapLike => ({
            id,
            exists: true,
            data: () => structuredClone(entry.data),
          }));
        if (typeof q._limit === 'number') {
          docs = docs.slice(0, q._limit);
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
      const prev = col.get(w.id);
      if (w.op === 'delete') {
        col.delete(w.id);
      } else if (w.op === 'set' && !w.merge) {
        col.set(w.id, { version: (prev?.version ?? 0) + 1, data: w.data });
      } else if (w.op === 'set' && w.merge) {
        col.set(w.id, {
          version: (prev?.version ?? 0) + 1,
          data: { ...(prev?.data ?? {}), ...w.data },
        });
      } else if (w.op === 'update') {
        if (!prev) throw new Error(`update target ${w.path} does not exist`);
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

function seedBasePharmacy(store: ErpTestStore) {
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

test('packaging confirmation blocks unconfirmed strip sale and deducts exact base units once confirmed', async () => {
  const store = new ErpTestStore();
  seedBasePharmacy(store);

  await assert.rejects(
    executePostSaleTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      {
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
      }
    ),
    /Pack configuration is unconfirmed/
  );

  // Legacy cashier & pharmacist roles are both rejected
  await assert.rejects(
    executeConfirmProductPackagingTx(
      store,
      { uid: 'cashier_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        productId: 'prod_cat_1',
        baseUnit: 'tablet',
        packagingUnits: [{ unitName: 'strip', label: 'Strip of 10', unitsPerPackaging: 10, isDefaultSaleUnit: true }],
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );
  await assert.rejects(
    executeConfirmProductPackagingTx(
      store,
      { uid: 'pharm_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        productId: 'prod_cat_1',
        baseUnit: 'tablet',
        packagingUnits: [{ unitName: 'strip', label: 'Strip of 10', unitsPerPackaging: 10, isDefaultSaleUnit: true }],
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );

  // Owner confirms packaging
  const conf = await executeConfirmProductPackagingTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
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
    }
  );
  assert.equal(conf.packConfigConfirmed, true);

  // Owner sale of 1 strip deducts 10 base units cleanly
  const sale = await executePostSaleTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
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
    }
  );
  assert.equal(sale.totalPaise, 9000);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 40);
  const savedSale = store.getRaw('sales', sale.saleId);
  assert.equal(savedSale?.lines[0]?.packUnit, 'strip');
  assert.equal(savedSale?.lines[0]?.packQty, 1);
});

test('authorized inventory adjustment records movement & audit, enforces role/reason/concurrency/idempotency', async () => {
  const store = new ErpTestStore();
  seedBasePharmacy(store);

  // Legacy cashier & pharmacist denied
  await assert.rejects(
    executeAdjustInventoryStockTx(
      store,
      { uid: 'cashier_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 45,
        reason: 'damage',
        referenceDocument: 'DMG-001',
        idempotencyKey: 'adj-cashier-deny-1',
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );
  await assert.rejects(
    executeAdjustInventoryStockTx(
      store,
      { uid: 'pharm_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 45,
        reason: 'damage',
        referenceDocument: 'DMG-002',
        idempotencyKey: 'adj-pharm-deny-1',
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );

  // Decrease-only reason cannot increase quantity
  await assert.rejects(
    executeAdjustInventoryStockTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 60,
        reason: 'theft_or_loss',
        referenceDocument: 'LOSS-01',
        idempotencyKey: 'adj-inc-deny-1',
      }
    ),
    /cannot increase stock quantity/
  );

  // Concurrency guard rejects stale expectedPreviousQuantity
  await assert.rejects(
    executeAdjustInventoryStockTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        batchId: 'batch_main_1',
        adjustedQuantity: 48,
        expectedPreviousQuantity: 99,
        reason: 'physical_count_mismatch',
        referenceDocument: 'STK-2026-07',
        idempotencyKey: 'adj-stale-1',
      }
    ),
    /Stock changed concurrently/
  );

  // Valid physical count adjustment (+5)
  const adj1 = await executeAdjustInventoryStockTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      adjustedQuantity: 55,
      expectedPreviousQuantity: 50,
      reason: 'physical_count_mismatch',
      referenceDocument: 'STK-2026-07',
      notes: 'Found sealed strip in secondary bin',
      idempotencyKey: 'adj-valid-001',
    }
  );
  assert.equal(adj1.quantityDelta, 5);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 55);

  // Replay is idempotent
  const replay = await executeAdjustInventoryStockTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      adjustedQuantity: 55,
      reason: 'physical_count_mismatch',
      referenceDocument: 'STK-2026-07',
      idempotencyKey: 'adj-valid-001',
    }
  );
  assert.equal(replay.idempotentReplay, true);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 55);

  // Expired stock write-off sets batch status = written_off and quantityOnHand = 0
  const adj2 = await executeAdjustInventoryStockTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      adjustedQuantity: 0,
      reason: 'expired_stock',
      referenceDocument: 'EXP-2026-07',
      idempotencyKey: 'adj-writeoff-002',
    }
  );
  assert.equal(adj2.quantityDelta, -55);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.status, 'written_off');
  assert.equal(store.listRaw('inventoryAdjustments').length, 2);
  assert.equal(store.listRaw('stockMovements').length, 2);
});

test('inter-branch transfer dispatches, isolates stock, receives into destination, and supports cancel restoration', async () => {
  const store = new ErpTestStore();
  seedBasePharmacy(store);

  // Dispatch 15 units from Main -> Bandra
  const disp = await executeDispatchStockTransferTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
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
    }
  );
  assert.match(disp.transferNumber, /^ZM\/TRF\//);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 35);

  // Receive at Bandra
  const rec = await executeReceiveStockTransferTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      transferId: disp.transferId,
      receiveNotes: 'Verified intact',
      idempotencyKey: 'tr-rec-1',
    }
  );
  assert.equal(rec.status, 'received');

  const bandraBatches = store
    .listRaw('batches')
    .filter((b) => b.branchId === 'br_bandra' && b.productId === 'prod_cat_1');
  assert.equal(bandraBatches.length, 1);
  assert.equal(bandraBatches[0].quantityOnHand, 15);
  assert.equal(bandraBatches[0].batchNumber, 'AMX-01');

  // Legacy non-owner roles cannot transact on any branch
  await assert.rejects(
    executePostSaleTx(
      store,
      { uid: 'cashier_1', emailVerified: true },
      {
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
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );

  // Owner also cannot bill br_bandra batch while active branch is br_main
  await assert.rejects(
    executePostSaleTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      {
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
      }
    ),
    /belongs to another branch/
  );

  // Dispatch another 10 units then cancel before receipt -> restores Main Store stock
  const disp2 = await executeDispatchStockTransferTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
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
    }
  );
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 25);

  await executeCancelStockTransferTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      transferId: disp2.transferId,
      cancelReason: 'Courier unavailable today',
      idempotencyKey: 'tr-cancel-2',
    }
  );
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 35);
  assert.equal(store.getRaw('stockTransfers', disp2.transferId)?.status, 'cancelled');
});

test('duplicate manufacturer batch numbers in separate branches remain branch-isolated in postPurchase', async () => {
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

  await executePostPurchaseTx(store, { uid: 'owner_1', emailVerified: true }, {
    purchaseId: 'pur_main',
    idempotencyKey: 'post-pur-main-1',
  });
  await executePostPurchaseTx(store, { uid: 'owner_1', emailVerified: true }, {
    purchaseId: 'pur_bandra',
    idempotencyKey: 'post-pur-bandra-1',
  });

  const dupBatches = store
    .listRaw('batches')
    .filter((b) => b.batchNumber === 'DUP-999');
  assert.equal(dupBatches.length, 2);
  const mainB = dupBatches.find((b) => b.branchId === 'br_main');
  const bandraB = dupBatches.find((b) => b.branchId === 'br_bandra');
  assert.equal(mainB?.quantityOnHand, 20);
  assert.equal(bandraB?.quantityOnHand, 30);
});

test('reorder draft PO approval requires Owner role and only creates draft POs', async () => {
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

  await assert.rejects(
    executeApproveReorderDraftPosTx(
      store,
      { uid: 'pharm_1', emailVerified: true },
      {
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
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );

  const res = await executeApproveReorderDraftPosTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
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
    }
  );
  assert.equal(res.createdPurchaseIds.length, 1);
  const draftPo = store.getRaw('purchases', res.createdPurchaseIds[0]);
  assert.equal(draftPo?.status, 'draft');
  // Stock must NOT increase until GRN is posted
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 50);
});

test('reversible branch migration plans, applies tags, and rolls back cleanly', async () => {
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

  const planRes = await executeRunBranchMigrationTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      action: 'plan',
      defaultBranchId: 'br_main',
    }
  );
  assert.equal(planRes.counts.batches, 1);
  assert.equal(planRes.counts.sales, 1);

  const applyRes = await executeRunBranchMigrationTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      action: 'apply',
      defaultBranchId: 'br_main',
    }
  );
  assert.ok(applyRes.migrationId);
  assert.equal(store.getRaw('batches', 'legacy_batch_1')?.branchId, 'br_main');
  assert.equal(store.getRaw('sales', 'legacy_sale_1')?.branchId, 'br_main');

  const rbRes = await executeRunBranchMigrationTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      action: 'rollback',
      migrationId: applyRes.migrationId,
    }
  );
  assert.equal(rbRes.counts.batches, 1);
  assert.equal(store.getRaw('batches', 'legacy_batch_1')?.branchId, null);
  assert.equal(store.getRaw('sales', 'legacy_sale_1')?.branchId, null);
});

test('stock adjustment request workflow auto-generates ID, approves atomically, rejects with reason, and prevents duplicate/concurrent conflicts', async () => {
  const store = new ErpTestStore();
  seedBasePharmacy(store);

  // 1. Direct adjustInventoryStock works even when referenceDocument is omitted
  const direct = await executeAdjustInventoryStockTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      adjustedQuantity: 48,
      reason: 'damage',
      idempotencyKey: 'adj-auto-ref-1',
    }
  );
  assert.equal(direct.quantityDelta, -2);
  const directRec = store.getRaw('inventoryAdjustments', direct.adjustmentId);
  assert.match(String(directRec?.referenceDocument || ''), /^ADJ-\d{8}-[A-Z0-9]{6}$/);

  // 2. Create pending request (auto-generates ID & referenceNumber)
  const created = await executeCreateStockAdjustmentRequestTx(
    store,
    { uid: 'owner_1', email: 'owner@ph1.test', name: 'Owner One', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      requestedQuantity: 40,
      reason: 'physical_count_mismatch',
      notes: 'Bin recount variance of 8 units',
      selectedBranchId: 'br_main',
      defaultBranchId: 'br_main',
      idempotencyKey: 'req-0001-key',
    }
  );
  assert.equal(created.status, 'pending');
  assert.equal(created.currentQuantitySnapshot, 48);
  assert.equal(created.quantityDelta, -8);
  assert.match(created.requestNumber, /^ADJ-\d{8}-[A-Z0-9]{6}$/);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 48);

  // Replay is idempotent
  const createdReplay = await executeCreateStockAdjustmentRequestTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      requestedQuantity: 40,
      reason: 'physical_count_mismatch',
      selectedBranchId: 'br_main',
      defaultBranchId: 'br_main',
      idempotencyKey: 'req-0001-key',
    }
  );
  assert.equal(createdReplay.idempotentReplay, true);
  assert.equal(createdReplay.requestId, created.requestId);

  // Cross-branch approval blocked
  await assert.rejects(
    executeApproveStockAdjustmentRequestTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      {
        pharmacyId: 'ph_1',
        requestId: created.requestId,
        selectedBranchId: 'br_bandra',
        defaultBranchId: 'br_main',
      }
    ),
    (err: any) => err?.code === 'permission-denied'
  );

  // Approve using internal requestId
  const approved = await executeApproveStockAdjustmentRequestTx(
    store,
    { uid: 'owner_1', email: 'owner@ph1.test', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      requestId: created.requestId,
      selectedBranchId: 'br_main',
      defaultBranchId: 'br_main',
    }
  );
  assert.equal(approved.previousQuantity, 48);
  assert.equal(approved.adjustedQuantity, 40);
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 40);
  const reqAfterApprove = store.getRaw('stockAdjustmentRequests', created.requestId);
  assert.equal(reqAfterApprove?.status, 'approved');
  assert.equal(reqAfterApprove?.approvedAdjustmentId, approved.adjustmentId);

  // Duplicate approval rejected
  await assert.rejects(
    executeApproveStockAdjustmentRequestTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      { pharmacyId: 'ph_1', requestId: created.requestId }
    ),
    (err: any) => err?.code === 'already-exists'
  );

  // Concurrent stock change conflict guard
  const reqConcurrent = await executeCreateStockAdjustmentRequestTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      requestedQuantity: 35,
      reason: 'damage',
      idempotencyKey: 'req-concurrent-2',
    }
  );
  await executeAdjustInventoryStockTx(
    store,
    { uid: 'owner_1', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      batchId: 'batch_main_1',
      adjustedQuantity: 38,
      reason: 'damage',
      idempotencyKey: 'adj-concurrent-side',
    }
  );
  await assert.rejects(
    executeApproveStockAdjustmentRequestTx(
      store,
      { uid: 'owner_1', emailVerified: true },
      { pharmacyId: 'ph_1', requestId: reqConcurrent.requestId }
    ),
    (err: any) => err?.code === 'aborted'
  );

  // Reject preserves request and records reason without touching stock
  const rejected = await executeRejectStockAdjustmentRequestTx(
    store,
    { uid: 'owner_1', email: 'owner@ph1.test', emailVerified: true },
    {
      pharmacyId: 'ph_1',
      requestId: reqConcurrent.requestId,
      rejectionReason: 'Stock already updated via separate breakage log.',
    }
  );
  assert.equal(rejected.status, 'rejected');
  assert.equal(store.getRaw('batches', 'batch_main_1')?.quantityOnHand, 38);
  const reqAfterReject = store.getRaw('stockAdjustmentRequests', reqConcurrent.requestId);
  assert.equal(reqAfterReject?.status, 'rejected');
  assert.equal(
    reqAfterReject?.rejectionReason,
    'Stock already updated via separate breakage log.'
  );
});
