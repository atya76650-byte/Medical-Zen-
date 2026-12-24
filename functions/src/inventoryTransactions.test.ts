import test from 'node:test';
import assert from 'node:assert/strict';
import * as crypto from 'crypto';
import {
  TxStore,
  TxLike,
  DocRefLike,
  QueryLike,
  DocSnapLike,
  QuerySnapLike,
  CollectionRefLike,
  roundHalfUpDiv,
  computeGstPaise,
  allocateDiscountLargestRemainder,
  computeRoundOffPaise,
  getIndianFinancialYear,
  computeBatchKey,
  isBatchExpiredAt,
  executePostSaleTx,
  executePostPurchaseTx,
  executeCancelSaleTx,
  executeAddFromCatalogueTx,
  executeChangeBatchStatusTx,
} from './inventoryTransactions';

interface StoredDoc {
  version: number;
  data: Record<string, any>;
}

class AbortedConflictError extends Error {
  readonly code = 'aborted';
  constructor(message: string) {
    super(message);
    this.name = 'AbortedConflictError';
  }
}

interface PendingWrite {
  op: 'set' | 'update' | 'delete';
  collection: string;
  id: string;
  path: string;
  data: Record<string, any>;
  merge?: boolean;
}

class TransactionalTestStore implements TxStore {
  private collections = new Map<string, Map<string, StoredDoc>>();
  private collectionVersions = new Map<string, number>();
  private autoIdCounter = 0;
  private fixedNowMs = Date.UTC(2026, 6, 15, 10, 0, 0); // 15 July 2026 (FY 2026-27)
  private tokenCounter = 0;

  public totalTxAttempts = 0;
  public totalTxRetries = 0;
  public injectConflictsRemaining = 0;
  public onBeforeCommit?: (info: { txAttempt: number; paths: string[] }) => Promise<void>;

  setNowMs(ms: number) {
    this.fixedNowMs = ms;
  }

  private getColMap(name: string): Map<string, StoredDoc> {
    let m = this.collections.get(name);
    if (!m) {
      m = new Map();
      this.collections.set(name, m);
    }
    return m;
  }

  private getColVersion(name: string): number {
    return this.collectionVersions.get(name) ?? 0;
  }

  seed(collection: string, id: string, data: Record<string, any>) {
    const col = this.getColMap(collection);
    col.set(id, {
      version: (col.get(id)?.version ?? 0) + 1,
      data: structuredClone(data),
    });
    this.collectionVersions.set(collection, this.getColVersion(collection) + 1);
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
    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      this.totalTxAttempts++;
      if (attempt > 1) {
        this.totalTxRetries++;
      }

      const readDocVersions = new Map<string, number>();
      const readCollectionVersions = new Map<string, number>();
      const pendingWrites: PendingWrite[] = [];
      let hasWritten = false;

      const parsePath = (path: string): { collection: string; id: string } => {
        const idx = path.indexOf('/');
        return { collection: path.slice(0, idx), id: path.slice(idx + 1) };
      };

      const tx: TxLike = {
        getDoc: async (ref: DocRefLike): Promise<DocSnapLike> => {
          if (hasWritten) {
            throw new Error(
              `Firestore transaction violation: read after write on ${ref.path}`
            );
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
        getQuery: async (query: QueryLike): Promise<QuerySnapLike> => {
          const q = query as QueryLike & {
            _collection: string;
            _filters: Array<{ field: string; op: string; value: unknown }>;
            _limit?: number;
          };
          if (hasWritten) {
            throw new Error(
              `Firestore transaction violation: query read after write on ${q._collection}`
            );
          }
          if (!readCollectionVersions.has(q._collection)) {
            readCollectionVersions.set(q._collection, this.getColVersion(q._collection));
          }

          const col = this.getColMap(q._collection);
          const docs: DocSnapLike[] = [];
          for (const [id, entry] of col.entries()) {
            const matches = q._filters.every((f) => {
              const val = entry.data[f.field];
              if (f.op === '==') return val === f.value;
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
            throw new AbortedConflictError(
              `Concurrent modification detected on ${path} (${recordedVer} != ${currentVer})`
            );
          }
        }
        for (const [colName, recordedVer] of readCollectionVersions.entries()) {
          const currentVer = this.getColVersion(colName);
          if (currentVer !== recordedVer) {
            throw new AbortedConflictError(
              `Concurrent query modification detected on ${colName}`
            );
          }
        }

        // Commit writes atomically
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
          this.collectionVersions.set(w.collection, this.getColVersion(w.collection) + 1);
        }

        return result;
      } catch (err) {
        if (err instanceof AbortedConflictError && attempt < maxAttempts) {
          continue;
        }
        throw err;
      }
    }

    throw new Error('Transaction exceeded max attempts');
  }

  serverTimestamp(): unknown {
    return new Date(this.fixedNowMs).toISOString();
  }

  nowMs(): number {
    return this.fixedNowMs;
  }

  randomShareToken(): string {
    this.tokenCounter++;
    return `share_tok_${this.tokenCounter}_${crypto.randomBytes(6).toString('hex')}`;
  }
}

function createSeededFixture(store: TransactionalTestStore) {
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

function assertLedgerInvariant(store: TransactionalTestStore, pharmacyId: string) {
  const activeBatchStock = store
    .listRaw('batches')
    .filter((b) => b.pharmacyId === pharmacyId && b.status === 'active')
    .reduce((sum, b) => sum + b.quantityOnHand, 0);
  const movementSum = store
    .listRaw('stockMovements')
    .filter((m) => m.pharmacyId === pharmacyId)
    .reduce((sum, m) => sum + m.quantityDelta, 0);
  assert.equal(activeBatchStock, movementSum);
}

// -----------------------------------------------------------------------------
// Pure Integer Financial Helpers Tests
// -----------------------------------------------------------------------------
test('Pure integer paise math: GST, largest-remainder discount, round-off, FY', () => {
  assert.equal(roundHalfUpDiv(101, 2), 51);
  assert.equal(roundHalfUpDiv(100, 2), 50);

  const gst = computeGstPaise(3400, 12);
  assert.equal(gst.taxablePaise + gst.gstPaise, 3400);
  assert.equal(gst.taxablePaise, 3036);
  assert.equal(gst.gstPaise, 364);

  const alloc = allocateDiscountLargestRemainder([1000, 1000, 1000], 100);
  assert.deepEqual(alloc, [34, 33, 33]);
  assert.equal(
    alloc.reduce((a, b) => a + b, 0),
    100
  );

  assert.deepEqual(computeRoundOffPaise(1050, true), {
    finalTotalPaise: 1100,
    roundOffPaise: 50,
  });
  assert.deepEqual(computeRoundOffPaise(1049, true), {
    finalTotalPaise: 1000,
    roundOffPaise: -49,
  });

  assert.equal(getIndianFinancialYear(Date.UTC(2026, 2, 31, 12, 0, 0)), '2025-26');
  assert.equal(getIndianFinancialYear(Date.UTC(2026, 3, 1, 12, 0, 0)), '2026-27');
});

// -----------------------------------------------------------------------------
// 1. Multiple cart lines using one batch (postSale)
// -----------------------------------------------------------------------------
test('postSale aggregates multiple lines using the same batchId and deducts stock once', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner } = createSeededFixture(store);

  const res = await executePostSaleTx(store, owner, {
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

  assert.equal(res.invoiceNumber, 'MZ/2026-27/00001');
  assert.equal(res.totalPaise, 30500); // 9 * 3400 = 30600 - 100 = 30500

  const batch = store.getRaw('batches', 'batch_a1')!;
  assert.equal(batch.quantityOnHand, 1);

  const movements = store
    .listRaw('stockMovements')
    .filter((m) => m.referenceId === res.saleId);
  assert.equal(movements.length, 3);
  assert.deepEqual(
    movements.map((m) => m.quantityDelta),
    [-2, -3, -4]
  );
  assert.deepEqual(
    movements.map((m) => m.balanceAfter),
    [8, 5, 1]
  );
});

// -----------------------------------------------------------------------------
// 2. Cart quantity greater than available stock (single line & split lines)
// -----------------------------------------------------------------------------
test('postSale rejects when single-line or aggregated multi-line quantity exceeds batch stock', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner } = createSeededFixture(store);

  // Single line exceeding stock (11 > 10)
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        idempotencyKey: '22222222-2222-4222-8222-222222222221',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 11 }],
        paymentMode: 'cash',
        amountPaidPaise: 50000,
      }),
    /Only 10 units of Dolo 650 are available/
  );

  // batch_a1 has 10 units; each line is 6 (<= 10) but sum is 12 (> 10)
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
        lines: [
          { productId: 'prod_a', batchId: 'batch_a1', quantity: 6 },
          { productId: 'prod_a', batchId: 'batch_a1', quantity: 6 },
        ],
        paymentMode: 'cash',
        amountPaidPaise: 50000,
      }),
    /Only 10 units of Dolo 650 are available/
  );

  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 10);
  assert.equal(store.getRaw('pharmacies', pharmacyId)!.nextInvoiceSeq, 1);
  assert.equal(store.listRaw('sales').length, 0);
  assert.equal(store.listRaw('stockMovements').length, 0);
});

// -----------------------------------------------------------------------------
// 3. Multiple purchase lines using one batch & multi-line purchases (postPurchase)
// -----------------------------------------------------------------------------
test('postPurchase handles multi-line purchases, aggregates same-batch lines, and merges cleanly', async () => {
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

  const res1 = await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_1',
    idempotencyKey: 'pur-idemp-1',
  });
  assert.equal(res1.totalPaise, 226000);

  const batchKeyA = computeBatchKey('NEWBATCH1');
  const batchIdA = `${pharmacyId}_prod_a_${batchKeyA}`;
  assert.equal(store.getRaw('batches', batchIdA)!.quantityOnHand, 35);

  const batchIdB = `${pharmacyId}_prod_b_${computeBatchKey('PAN99')}`;
  assert.equal(store.getRaw('batches', batchIdB)!.quantityOnHand, 12);

  const mA = store.listRaw('stockMovements').filter((m) => m.batchId === batchIdA);
  assert.deepEqual(
    mA.map((m) => m.balanceAfter),
    [20, 35]
  );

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
  await assert.rejects(
    () => executePostPurchaseTx(store, owner, { purchaseId: 'pur_2', mergeLines: false }),
    /batch_exists:NEWBATCH1/
  );
  assert.equal(store.getRaw('batches', batchIdA)!.quantityOnHand, 35);

  // With mergeLines: true -> 35 + 10 + 5 = 50
  await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_2',
    mergeLines: true,
    idempotencyKey: 'pur-idemp-2',
  });
  assert.equal(store.getRaw('batches', batchIdA)!.quantityOnHand, 50);

  const allMA = store.listRaw('stockMovements').filter((m) => m.batchId === batchIdA);
  assert.deepEqual(
    allMA.map((m) => m.balanceAfter),
    [20, 35, 45, 50]
  );
});

// -----------------------------------------------------------------------------
// 4. Concurrent sales against the same batch (never negative stock)
// -----------------------------------------------------------------------------
test('Concurrent sales against the same batch prevent overselling via transaction retry', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner } = createSeededFixture(store);
  // Set batch_a1 to 5 units; two concurrent sales each try to buy 4 units
  store.seed('batches', 'batch_a1', {
    ...store.getRaw('batches', 'batch_a1')!,
    quantityOnHand: 5,
  });

  let entered = 0;
  let releaseBoth!: () => void;
  const bothEntered = new Promise<void>((resolve) => {
    releaseBoth = resolve;
  });

  store.onBeforeCommit = async ({ txAttempt }) => {
    if (txAttempt === 1) {
      entered++;
      if (entered === 2) {
        // Detach barrier after releasing the two racing first attempts so retries proceed
        store.onBeforeCommit = undefined;
        releaseBoth();
      } else {
        await bothEntered;
      }
    }
  };

  const results = await Promise.allSettled([
    executePostSaleTx(store, owner, {
      pharmacyId,
      idempotencyKey: '33333333-3333-4333-8333-333333333331',
      lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 4 }],
      paymentMode: 'cash',
      amountPaidPaise: 20000,
    }),
    executePostSaleTx(store, owner, {
      pharmacyId,
      idempotencyKey: '33333333-3333-4333-8333-333333333332',
      lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 4 }],
      paymentMode: 'cash',
      amountPaidPaise: 20000,
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match((rejected[0] as PromiseRejectedResult).reason.message, /Only 1 units/);
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 1);
  assert.equal(store.listRaw('sales').length, 1);
  assert.ok(store.totalTxRetries >= 1, 'Expected second transaction to conflict and retry');
});

// -----------------------------------------------------------------------------
// 5. Duplicate requests and retries (idempotency across all operations)
// -----------------------------------------------------------------------------
test('Duplicate retries return idempotent replay without double stock or ledger mutations', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner } = createSeededFixture(store);

  // postSale retry
  const saleReq = {
    pharmacyId,
    idempotencyKey: '44444444-4444-4444-8444-444444444444',
    lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 3 }],
    paymentMode: 'upi' as const,
    amountPaidPaise: 10200,
  };
  const s1 = await executePostSaleTx(store, owner, saleReq);
  const s2 = await executePostSaleTx(store, owner, saleReq);
  assert.equal(s2.idempotentReplay, true);
  assert.equal(s2.saleId, s1.saleId);
  assert.equal(s2.invoiceNumber, s1.invoiceNumber);
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 7);
  assert.equal(store.getRaw('pharmacies', pharmacyId)!.nextInvoiceSeq, 2);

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
  await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_dup',
    idempotencyKey: 'dup-pur-key-1234',
  });
  const pReplay = await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_dup',
    idempotencyKey: 'dup-pur-key-1234',
  });
  assert.equal(pReplay.idempotentReplay, true);
  const dupBatchId = `${pharmacyId}_prod_a_${computeBatchKey('DUP1')}`;
  assert.equal(store.getRaw('batches', dupBatchId)!.quantityOnHand, 5);

  // cancelSale retry with same idempotencyKey vs new key
  const c1 = await executeCancelSaleTx(store, owner, {
    saleId: s1.saleId,
    reason: 'Customer changed mind',
    idempotencyKey: 'cancel-key-1234',
  });
  const c2 = await executeCancelSaleTx(store, owner, {
    saleId: s1.saleId,
    reason: 'Customer changed mind',
    idempotencyKey: 'cancel-key-1234',
  });
  assert.equal(c1.restoredBatches.length, 1);
  assert.equal(c2.idempotentReplay, true);
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 10);

  // Different key must reject duplicate cancellation
  await assert.rejects(
    () =>
      executeCancelSaleTx(store, owner, {
        saleId: s1.saleId,
        reason: 'Trying again',
        idempotencyKey: 'cancel-key-other',
      }),
    /already cancelled/
  );

  // changeBatchStatus retry
  const st1 = await executeChangeBatchStatusTx(store, owner, {
    batchId: 'batch_b1',
    action: 'quarantine',
    reason: 'Seal damaged',
    idempotencyKey: 'batch-stat-1234',
  });
  const st2 = await executeChangeBatchStatusTx(store, owner, {
    batchId: 'batch_b1',
    action: 'quarantine',
    reason: 'Seal damaged',
    idempotencyKey: 'batch-stat-1234',
  });
  assert.equal(st1.quantityRemoved, 8);
  assert.equal(st2.idempotentReplay, true);
  assert.equal(store.getRaw('batches', 'batch_b1')!.quantityOnHand, 0);
});

// -----------------------------------------------------------------------------
// 6. Cancellation with multiple batches & multi-line same batch
// -----------------------------------------------------------------------------
test('cancelSale restores multiple batches and multi-line same batch cleanly', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner } = createSeededFixture(store);

  const sale = await executePostSaleTx(store, owner, {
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

  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 5);
  assert.equal(store.getRaw('batches', 'batch_b1')!.quantityOnHand, 4);

  const cancelRes = await executeCancelSaleTx(store, owner, {
    saleId: sale.saleId,
    reason: 'Wrong billing entry',
    idempotencyKey: 'cancel-multi-1234',
  });

  assert.deepEqual(cancelRes.restoredBatches.sort(), ['batch_a1', 'batch_b1']);
  assert.equal(cancelRes.skippedBatches.length, 0);
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 10);
  assert.equal(store.getRaw('batches', 'batch_b1')!.quantityOnHand, 8);
  assert.equal(store.getRaw('sales', sale.saleId)!.shareRevoked, true);

  const cancelMovementsA = store
    .listRaw('stockMovements')
    .filter((m) => m.batchId === 'batch_a1' && m.type === 'sale_cancel_in');
  assert.deepEqual(
    cancelMovementsA.map((m) => m.balanceAfter),
    [7, 10]
  );
});

// -----------------------------------------------------------------------------
// 7. Write-off followed by cancellation + quarantine/return/write_off accounting
// -----------------------------------------------------------------------------
test('changeBatchStatus zeros stock on quarantine/return/write_off and cancelSale skips written-off batch', async () => {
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

  const sale = await executePostSaleTx(store, owner, {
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
  const qRes = await executeChangeBatchStatusTx(store, owner, {
    batchId: 'batch_a1',
    action: 'quarantine',
    reason: 'Suspected damage',
  });
  assert.equal(qRes.status, 'quarantined');
  assert.equal(qRes.quantityRemoved, 6);
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 0);
  assertLedgerInvariant(store, pharmacyId);

  const wRes = await executeChangeBatchStatusTx(store, owner, {
    batchId: 'batch_a1',
    action: 'write_off',
    reason: 'Confirmed damaged',
  });
  assert.equal(wRes.status, 'written_off');
  assert.equal(wRes.quantityRemoved, 0);
  assertLedgerInvariant(store, pharmacyId);

  // Cannot transition away from terminal written_off
  await assert.rejects(
    () =>
      executeChangeBatchStatusTx(store, owner, {
        batchId: 'batch_a1',
        action: 'return',
        reason: 'Try return',
      }),
    /terminal status written_off/
  );

  // Cancel sale: must skip batch_a1 (written_off) and restore batch_b1 (6 -> 8)
  const cancelRes = await executeCancelSaleTx(store, owner, {
    saleId: sale.saleId,
    reason: 'Partial batch write-off case',
    idempotencyKey: 'cancel-writeoff-1',
  });

  assert.deepEqual(cancelRes.restoredBatches, ['batch_b1']);
  assert.deepEqual(cancelRes.skippedBatches, [
    { batchId: 'batch_a1', reason: 'batch_written_off' },
  ]);
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 0);
  assert.equal(store.getRaw('batches', 'batch_b1')!.quantityOnHand, 8);
  assertLedgerInvariant(store, pharmacyId);

  // Also verify 'return' zeroes stock & keeps ledger balanced
  const rRes = await executeChangeBatchStatusTx(store, owner, {
    batchId: 'batch_b1',
    action: 'return',
    reason: 'Near expiry return to distributor',
  });
  assert.equal(rRes.status, 'returned');
  assert.equal(rRes.quantityRemoved, 8);
  assert.equal(store.getRaw('batches', 'batch_b1')!.quantityOnHand, 0);
  assertLedgerInvariant(store, pharmacyId);
});

// -----------------------------------------------------------------------------
// 8. Existing catalogue products & concurrent addFromCatalogue
// -----------------------------------------------------------------------------
test('addFromCatalogue returns existing productId and alreadyExisted:true, even under concurrency', async () => {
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
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });

  store.onBeforeCommit = async ({ txAttempt }) => {
    if (txAttempt === 1) {
      entered++;
      if (entered === 2) {
        store.onBeforeCommit = undefined;
        release();
      } else {
        await barrier;
      }
    }
  };

  const [r1, r2] = await Promise.all([
    executeAddFromCatalogueTx(store, owner, { pharmacyId, catalogueId: 'cat_dolo', overrides: { mrpPaise: 3400 } }),
    executeAddFromCatalogueTx(store, owner, { pharmacyId, catalogueId: 'cat_dolo', overrides: { mrpPaise: 3400 } }),
  ]);

  const created = [r1, r2].filter((r) => !r.alreadyExisted);
  const reused = [r1, r2].filter((r) => r.alreadyExisted);
  assert.equal(created.length, 1);
  assert.equal(reused.length, 1);
  assert.equal(reused[0].productId, created[0].productId);
  assert.equal(reused[0].alreadyExisted, true);

  // Sequential call returns the exact existing productId and alreadyExisted: true
  const r3 = await executeAddFromCatalogueTx(store, owner, {
    pharmacyId,
    catalogueId: 'cat_dolo',
  });
  assert.equal(r3.alreadyExisted, true);
  assert.equal(r3.productId, created[0].productId);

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

  const legacyRes = await executeAddFromCatalogueTx(store, owner, {
    pharmacyId,
    catalogueId: 'cat_legacy',
  });
  assert.equal(legacyRes.alreadyExisted, true);
  assert.equal(legacyRes.productId, 'legacy_prod_99');
});

// -----------------------------------------------------------------------------
// 9. Explicit Firestore transaction retries & cross-tenant rejection
// -----------------------------------------------------------------------------
test('Transaction retries cleanly on transient ABORTED conflict and enforces tenant isolation', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner } = createSeededFixture(store);

  // Force 2 transient ABORTED conflicts before commit succeeds on attempt 3
  store.injectConflictsRemaining = 2;

  const sale = await executePostSaleTx(store, owner, {
    pharmacyId,
    idempotencyKey: '77777777-7777-4777-8777-777777777777',
    lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 2 }],
    paymentMode: 'cash',
    amountPaidPaise: 7000,
  });

  assert.equal(store.totalTxRetries, 2);
  assert.equal(sale.invoiceNumber, 'MZ/2026-27/00001');
  assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, 8);
  assert.equal(store.getRaw('pharmacies', pharmacyId)!.nextInvoiceSeq, 2);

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

  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        idempotencyKey: '88888888-8888-4888-8888-888888888888',
        lines: [{ productId: 'other_prod', batchId: 'other_batch', quantity: 1 }],
        paymentMode: 'cash',
        amountPaidPaise: 2000,
      }),
    /does not belong to this pharmacy/
  );
});

// -----------------------------------------------------------------------------
// 10. IST end-of-month expiry & expired purchase exception workflow
// -----------------------------------------------------------------------------
test('isBatchExpiredAt evaluates declared expiry month using Asia/Kolkata month-end', () => {
  // End of March 2026 in IST = 2026-03-31 18:29:59.999Z
  assert.equal(
    isBatchExpiredAt('2026-03-31T18:29:59.999Z', Date.UTC(2026, 2, 31, 18, 29, 59, 999)),
    false
  );
  assert.equal(
    isBatchExpiredAt('2026-03-31T18:29:59.999Z', Date.UTC(2026, 2, 31, 18, 30, 0, 0)),
    true
  );
  assert.equal(
    isBatchExpiredAt('03/2026', Date.UTC(2026, 2, 31, 18, 29, 59, 999)),
    false
  );
});

test('postPurchase rejects expired batches unless explicitly authorized with exception reason', async () => {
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

  await assert.rejects(
    () => executePostPurchaseTx(store, owner, { purchaseId: 'pur_exp_1' }),
    /expired_batch_not_allowed/
  );

  await assert.rejects(
    () =>
      executePostPurchaseTx(store, owner, {
        purchaseId: 'pur_exp_1',
        allowExpiredException: true,
        expiredExceptionReason: 'bad',
      }),
    /expired_batch_not_allowed/
  );

  const res = await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_exp_1',
    allowExpiredException: true,
    expiredExceptionReason: 'Quarantine audit entry for manufacturer return claim',
    idempotencyKey: 'exp-pur-authorized-01',
  });
  assert.equal(res.success, true);
  assert.equal(
    store.getRaw('purchases', 'pur_exp_1')!.expiredExceptionReason,
    'Quarantine audit entry for manufacturer return claim'
  );
});

// -----------------------------------------------------------------------------
// 11. Split-tender POS, credit limits, archived customer & Udhar ledger reversal
// -----------------------------------------------------------------------------
test('postSale handles split tenders, cash+credit Udhar ledger, credit limit checks, and cancel reversal', async () => {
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
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        customerId: 'cust_archived',
        idempotencyKey: '99999999-1111-4111-8111-111111111111',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'cash',
        amountPaidPaise: 3400,
      }),
    /archived/
  );

  // Credit sale without customer rejected
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        idempotencyKey: '99999999-2222-4222-8222-222222222222',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
      }),
    /active customer profile must be selected/
  );

  // Split tender exceeding creditLimitPaise (5000 existing + 16500 credit > 20000 limit) rejected
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        customerId: 'cust_active',
        idempotencyKey: '99999999-3333-4333-8333-333333333333',
        lines: [{ productId: 'prod_b', batchId: 'batch_b1', quantity: 1 }], // 19900
        paymentMode: 'split',
        paymentComponents: [
          { mode: 'upi', amountPaise: 3400 },
          { mode: 'credit', amountPaise: 16500 },
        ],
      }),
    /exceeds customer credit limit/
  );

  // Valid split tender: total 19900 -> Cash 5000 + UPI 5000 + Credit 9900 (collected 10000, creditDue 9900, status 'partial')
  const splitSale = await executePostSaleTx(store, owner, {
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

  const storedSale = store.getRaw('sales', splitSale.saleId)!;
  assert.equal(storedSale.paymentMode, 'split');
  assert.equal(storedSale.paymentStatus, 'partial');
  assert.equal(storedSale.collectedPaise, 10000);
  assert.equal(storedSale.creditDuePaise, 9900);
  assert.equal(storedSale.changePaise, 0);
  assert.ok(storedSale.shareExpiresAt);

  const custAfterSale = store.getRaw('customers', 'cust_active')!;
  assert.equal(custAfterSale.creditBalancePaise, 14900); // 5000 + 9900
  assert.equal(custAfterSale.totalSpentPaise, 29900); // 10000 + 19900
  assert.equal(custAfterSale.totalInvoicesCount, 2);
  assert.ok(custAfterSale.lastPurchaseAt);

  const saleLedger = store
    .listRaw('customerLedger')
    .filter((e) => e.customerId === 'cust_active' && e.entryType === 'sale_credit');
  assert.equal(saleLedger.length, 1);
  assert.equal(saleLedger[0].amountDeltaPaise, 9900);
  assert.equal(saleLedger[0].balanceAfterPaise, 14900);

  // Cancel the split sale -> reverses credit 9900 back to 5000 and records sale_cancel_reversal
  await executeCancelSaleTx(store, owner, {
    saleId: splitSale.saleId,
    reason: 'Returned immediately before dispatch',
    idempotencyKey: 'cancel-split-udhar-1',
  });

  const custAfterCancel = store.getRaw('customers', 'cust_active')!;
  assert.equal(custAfterCancel.creditBalancePaise, 5000);
  assert.equal(store.getRaw('sales', splitSale.saleId)!.paymentStatus, 'cancelled');

  const reversalLedger = store
    .listRaw('customerLedger')
    .filter((e) => e.customerId === 'cust_active' && e.entryType === 'sale_cancel_reversal');
  assert.equal(reversalLedger.length, 1);
  assert.equal(reversalLedger[0].amountDeltaPaise, -9900);
  assert.equal(reversalLedger[0].balanceAfterPaise, 5000);
});

// -----------------------------------------------------------------------------
// 12. Supplier GRN posting: bonus qty, GST/discount/ITC, due date & ledger
// -----------------------------------------------------------------------------
test('postPurchase handles bonus qty, exclusive/inclusive GST, ITC eligibility, weighted batch cost, and supplierLedger', async () => {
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
  await assert.rejects(
    () => executePostPurchaseTx(store, owner, { purchaseId: 'pur_arch' }),
    /archived and cannot receive new GRNs/
  );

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

  const postRes = await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_gst',
    receivedDate: '2026-07-15',
    idempotencyKey: 'grn-bonus-gst-001',
  });
  assert.equal(postRes.grnNumber, 'MZ/GRN/2026-27/00001');
  assert.equal(postRes.totalPaise, 20720);

  const postedDoc = store.getRaw('purchases', 'pur_gst')!;
  assert.equal(postedDoc.taxablePaise, 18500);
  assert.equal(postedDoc.gstPaise, 2220);
  assert.equal(postedDoc.cgstPaise, 1110);
  assert.equal(postedDoc.sgstPaise, 1110);
  assert.equal(postedDoc.igstPaise, 0);
  assert.equal(postedDoc.itcEligibility, 'eligible');
  assert.equal(postedDoc.itcEligiblePaise, 2220);
  assert.equal(postedDoc.dueDate, '2026-08-14');
  assert.equal(postedDoc.lines[0].effectiveUnitCostPaise, 1542);

  const bonusBatchId = `${pharmacyId}_prod_a_${computeBatchKey('BONUS01')}`;
  const bonusBatch = store.getRaw('batches', bonusBatchId)!;
  assert.equal(bonusBatch.quantityOnHand, 12); // 10 paid + 2 free
  assert.equal(bonusBatch.purchasePricePaise, 1542);
  assert.equal(bonusBatch.supplierId, 'sup_gst');

  const supAfter = store.getRaw('suppliers', 'sup_gst')!;
  assert.equal(supAfter.payableBalancePaise, 30720); // 10000 + 20720
  assert.equal(supAfter.totalPurchasedPaise, 30720);

  const supLedger = store
    .listRaw('supplierLedger')
    .filter((l) => l.supplierId === 'sup_gst' && l.entryType === 'purchase_invoice');
  assert.equal(supLedger.length, 1);
  assert.equal(supLedger[0].amountDeltaPaise, 20720);
  assert.equal(supLedger[0].balanceAfterPaise, 30720);
  assert.equal(supLedger[0].referenceNumber, 'MZ/GRN/2026-27/00001');
  assert.equal(supLedger[0].dueDate, '2026-08-14');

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

  const unregRes = await executePostPurchaseTx(store, owner, {
    purchaseId: 'pur_unreg',
    idempotencyKey: 'grn-unreg-002',
  });
  assert.equal(unregRes.grnNumber, 'MZ/GRN/2026-27/00002');
  assert.equal(unregRes.totalPaise, 22400);
  const unregDoc = store.getRaw('purchases', 'pur_unreg')!;
  assert.equal(unregDoc.itcEligibility, 'ineligible');
  assert.equal(unregDoc.itcEligiblePaise, 0);
  assert.equal(unregDoc.igstPaise, 2400);
  assert.equal(unregDoc.cgstPaise, 0);
  assert.equal(unregDoc.dueDate, '2026-07-30');
});

test('postSale snapshots buyer GSTIN, inter-state IGST split, HSN codes, and exempt 0% lines', async () => {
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

  const saleRes = await executePostSaleTx(store, owner, {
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

  const saved = store.getRaw('sales', saleRes.saleId)!;
  assert.equal(saved.customerGstin, '29AABCU9603R1ZM');
  assert.equal(saved.supplyType, 'inter_state');
  assert.equal(saved.placeOfSupplyState, 'Karnataka');

  const taxableLine = saved.lines.find((l: any) => l.productId === 'prod_b');
  assert.equal(taxableLine.hsnCodeSnapshot, '30049099');
  assert.equal(taxableLine.taxCategorySnapshot, 'taxable');
  assert.equal(taxableLine.cgstPaise, 0);
  assert.equal(taxableLine.sgstPaise, 0);
  assert.ok(taxableLine.igstPaise > 0);
  assert.equal(taxableLine.igstPaise, taxableLine.gstPaise);

  const exemptLine = saved.lines.find((l: any) => l.productId === 'prod_exempt');
  assert.equal(exemptLine.taxCategorySnapshot, 'exempt');
  assert.equal(exemptLine.gstPercent, 0);
  assert.equal(exemptLine.gstPaise, 0);
  assert.equal(exemptLine.igstPaise, 0);
  assert.equal(exemptLine.hsnCodeSnapshot, '300290');
});

// -----------------------------------------------------------------------------
// 13. Strict two-role rejection & Pharmacy/Customer Udhaar policy enforcement
// -----------------------------------------------------------------------------
test('inventoryTransactions strictly reject legacy staff roles and enforce pharmacy & customer Udhaar policy', async () => {
  const store = new TransactionalTestStore();
  const { pharmacyId, owner, pharmacist, cashier } = createSeededFixture(store);

  // Legacy pharmacist & cashier rejected across core inventory transactions
  for (const legacyCaller of [pharmacist, cashier]) {
    await assert.rejects(
      () =>
        executePostSaleTx(store, legacyCaller, {
          pharmacyId,
          idempotencyKey:
            legacyCaller.uid === pharmacist.uid
              ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
              : 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
          lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
          paymentMode: 'cash',
          amountPaidPaise: 3400,
        }),
      (err: any) => err?.code === 'permission-denied'
    );
    await assert.rejects(
      () =>
        executeChangeBatchStatusTx(store, legacyCaller, {
          batchId: 'batch_a1',
          action: 'quarantine',
          reason: 'Unauthorized check',
        }),
      (err: any) => err?.code === 'permission-denied'
    );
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
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
      }),
    /disabled in Pharmacy Settings/
  );

  // Paused new credit sales blocks credit sale
  store.seed('settings', pharmacyId, {
    pharmacyId,
    udhaarEnabled: true,
    allowNewCreditSales: false,
    defaultCreditLimitPaise: 10000,
    defaultCreditPeriodDays: 30,
  });
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
      }),
    /paused in Pharmacy Settings/
  );

  // Re-enable pharmacy Udhaar, disable customer Udhaar -> rejected
  store.seed('settings', pharmacyId, {
    pharmacyId,
    udhaarEnabled: true,
    allowNewCreditSales: true,
    defaultCreditLimitPaise: 10000,
    defaultCreditPeriodDays: 30,
  });
  store.seed('customers', 'cust_udhaar', {
    ...store.getRaw('customers', 'cust_udhaar')!,
    udhaarEnabled: false,
  });
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
      }),
    /disabled/
  );

  // Enable customer Udhaar -> inherits defaultCreditLimitPaise (10000) & uses customer creditPeriodDays (15)
  store.seed('customers', 'cust_udhaar', {
    ...store.getRaw('customers', 'cust_udhaar')!,
    udhaarEnabled: true,
  });
  // Exceeds pharmacy default limit (6 * 3400 = 20400 > 10000)
  await assert.rejects(
    () =>
      executePostSaleTx(store, owner, {
        pharmacyId,
        customerId: 'cust_udhaar',
        idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',
        lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 6 }],
        paymentMode: 'credit',
        amountPaidPaise: 0,
      }),
    /exceeds customer credit limit/
  );

  const okCredit = await executePostSaleTx(store, owner, {
    pharmacyId,
    customerId: 'cust_udhaar',
    idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
    lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 2 }], // 6800
    paymentMode: 'credit',
    amountPaidPaise: 0,
  });
  const storedCreditSale = store.getRaw('sales', okCredit.saleId)!;
  assert.equal(storedCreditSale.creditDuePaise, 6800);
  assert.equal(storedCreditSale.creditPaidPaise, 0);
  assert.equal(storedCreditSale.creditRemainingPaise, 6800);
  assert.equal(storedCreditSale.creditDueDate, '2026-07-30'); // 2026-07-15 + 15 days

  const custUpdated = store.getRaw('customers', 'cust_udhaar')!;
  assert.equal(custUpdated.creditBalancePaise, 6800);
  assert.equal(custUpdated.totalCreditSalesPaise, 6800);

  // Cancelling settles remaining credit on sale to 0
  await executeCancelSaleTx(store, owner, {
    saleId: okCredit.saleId,
    reason: 'Cancelled credit invoice test',
    idempotencyKey: 'udhaar-cancel-credit-1',
  });
  assert.equal(store.getRaw('sales', okCredit.saleId)!.creditRemainingPaise, 0);
  assert.equal(store.getRaw('customers', 'cust_udhaar')!.creditBalancePaise, 0);
});

test('cancellation cannot restore a sale with a pending or inspected return', async () => {
  for (const inspectionStatus of ['pending', 'inspected']) {
    const store = new TransactionalTestStore();
    const { pharmacyId, owner } = createSeededFixture(store);
    const sale = await executePostSaleTx(store, owner, {
      pharmacyId, idempotencyKey: '55555555-5555-4555-8555-555555555555',
      lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 2 }],
      paymentMode: 'card', amountPaidPaise: 6800,
    });
    const batch = store.getRaw('batches', 'batch_a1')!;
    assert.equal(batch.quantityOnHand, 8);
    const quantityOnHand = inspectionStatus === 'inspected' ? 9 : 8;
    store.seed('returns', 'ret1', {
      pharmacyId, type: 'sales_return', referenceId: sale.saleId, inspectionStatus,
      lines: [{ productId: 'prod_a', batchId: 'batch_a1', quantity: 1 }],
    });
    store.seed('batches', 'batch_a1', { ...batch, quantityOnHand });
    await assert.rejects(() => executeCancelSaleTx(store, owner, {
      saleId: sale.saleId, reason: 'Wrong billing entry', idempotencyKey: 'cancel-after-return',
    }), /invoice has a return/);
    assert.equal(store.getRaw('batches', 'batch_a1')!.quantityOnHand, quantityOnHand);
    assert.equal(store.getRaw('sales', sale.saleId)!.status, 'completed');
  }
});

