import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  CollectionRefLike,
  DocRefLike,
  DocSnapLike,
  QueryLike,
  QuerySnapLike,
  TxLike,
  TxStore,
} from './inventoryTransactions';
import { executeCreatePharmacyTx } from './pharmacyRegistration';

class InMemoryTxStore implements TxStore {
  private collections = new Map<string, Map<string, Record<string, any>>>();
  private seq = 0;
  private lock: Promise<void> = Promise.resolve();

  private getCol(name: string) {
    let col = this.collections.get(name);
    if (!col) {
      col = new Map();
      this.collections.set(name, col);
    }
    return col;
  }

  getDocData(colName: string, id: string) {
    return this.getCol(colName).get(id);
  }

  countDocs(colName: string) {
    return this.getCol(colName).size;
  }

  private makeDocRef(colName: string, id?: string): DocRefLike {
    const docId = id || `${colName}_${++this.seq}`;
    return {
      id: docId,
      path: `${colName}/${docId}`,
    };
  }

  private makeQuery(
    colName: string,
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    maxCount?: number
  ): QueryLike {
    return {
      where: (field: string, op: string, value: unknown) =>
        this.makeQuery(colName, [...filters, { field, op, value }], maxCount),
      limit: (n: number) => this.makeQuery(colName, filters, n),
      ...({ _col: colName, _filters: filters, _limit: maxCount } as any),
    } as QueryLike;
  }

  collection(name: string): CollectionRefLike {
    return {
      doc: (id?: string) => this.makeDocRef(name, id),
      where: (field: string, op: string, value: unknown) =>
        this.makeQuery(name, [{ field, op, value }]),
    };
  }

  async runTransaction<T>(fn: (tx: TxLike) => Promise<T>): Promise<T> {
    // Serialize transactions like Firestore optimistic concurrency retry
    const prev = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      const staged: Array<() => void> = [];
      const tx: TxLike = {
        getDoc: async (ref: DocRefLike): Promise<DocSnapLike> => {
          const [colName, docId] = ref.path.split('/');
          const data = this.getCol(colName).get(docId);
          return {
            id: docId,
            exists: data !== undefined,
            data: () => (data ? { ...data } : undefined),
          };
        },
        getQuery: async (q: QueryLike): Promise<QuerySnapLike> => {
          const meta = q as any;
          const col = this.getCol(meta._col);
          let docs = Array.from(col.entries())
            .filter(([, d]) =>
              (meta._filters as Array<{ field: string; op: string; value: unknown }>).every(
                (f) => f.op === '==' && d[f.field] === f.value
              )
            )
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
        set: (ref: DocRefLike, data: Record<string, any>, options?: { merge?: boolean }) => {
          const [colName, docId] = ref.path.split('/');
          staged.push(() => {
            const col = this.getCol(colName);
            col.set(docId, options?.merge ? { ...(col.get(docId) || {}), ...data } : { ...data });
          });
        },
        update: (ref: DocRefLike, data: Record<string, any>) => {
          const [colName, docId] = ref.path.split('/');
          staged.push(() => {
            const col = this.getCol(colName);
            col.set(docId, { ...(col.get(docId) || {}), ...data });
          });
        },
        delete: (ref: DocRefLike) => {
          const [colName, docId] = ref.path.split('/');
          staged.push(() => {
            this.getCol(colName).delete(docId);
          });
        },
      };

      const out = await fn(tx);
      for (const apply of staged) apply();
      return out;
    } finally {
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

test('executeCreatePharmacyTx creates pharmacy, owner membership, and settings atomically', async () => {
  const store = new InMemoryTxStore();
  const res = await executeCreatePharmacyTx(
    store,
    CALLER,
    { ...BASE_PAYLOAD, requestId: 'req_12345678' },
    (nowMs) => new Date(nowMs + 30 * 86400 * 1000).toISOString()
  );

  assert.equal(res.success, true);
  assert.ok(res.pharmacyId);
  assert.equal(res.replayed, undefined);

  const pharmacy = store.getDocData('pharmacies', res.pharmacyId);
  assert.ok(pharmacy);
  assert.equal(pharmacy.name, 'adi pharmacy');
  assert.equal(pharmacy.ownerUid, CALLER.uid);
  assert.equal(pharmacy.ownerEmail, 'owner.new@gmail.com');
  assert.equal(pharmacy.subscriptionStatus, 'trial');
  assert.equal(pharmacy.planId, 'trial');

  const membership = store.getDocData('memberships', `${res.pharmacyId}_${CALLER.uid}`);
  assert.ok(membership);
  assert.equal(membership.role, 'owner');
  assert.equal(membership.status, 'active');
  assert.equal(membership.email, 'owner.new@gmail.com');

  const settings = store.getDocData('settings', res.pharmacyId);
  assert.ok(settings);
  assert.equal(settings.invoicePrefix, 'MZ');

  // Replaying the same requestId returns existing pharmacyId without creating duplicates
  const replay = await executeCreatePharmacyTx(
    store,
    CALLER,
    { ...BASE_PAYLOAD, requestId: 'req_12345678' },
    (nowMs) => new Date(nowMs + 30 * 86400 * 1000).toISOString()
  );
  assert.equal(replay.pharmacyId, res.pharmacyId);
  assert.equal(replay.replayed, true);
  assert.equal(store.countDocs('pharmacies'), 1);
  assert.equal(store.countDocs('memberships'), 1);
});

test('executeCreatePharmacyTx rejects unverified users and invalid fields with proper HttpsError codes', async () => {
  const store = new InMemoryTxStore();

  await assert.rejects(
    () =>
      executeCreatePharmacyTx(
        store,
        { uid: 'u1', email: 'test@gmail.com', emailVerified: false },
        BASE_PAYLOAD,
        (ms) => ms
      ),
    (err: any) => err?.code === 'unauthenticated'
  );

  await assert.rejects(
    () =>
      executeCreatePharmacyTx(
        store,
        CALLER,
        { ...BASE_PAYLOAD, pincode: '00000' },
        (ms) => ms
      ),
    (err: any) => err?.code === 'invalid-argument' && /pincode/i.test(err?.message || '')
  );

  assert.equal(store.countDocs('pharmacies'), 0);
  assert.equal(store.countDocs('memberships'), 0);
});

test('executeCreatePharmacyTx blocks duplicate active memberships inside the transaction', async () => {
  const store = new InMemoryTxStore();

  const [r1, r2] = await Promise.allSettled([
    executeCreatePharmacyTx(store, CALLER, BASE_PAYLOAD, (ms) => ms),
    executeCreatePharmacyTx(store, CALLER, BASE_PAYLOAD, (ms) => ms),
  ]);

  const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
  const rejected = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason?.code, 'failed-precondition');
  assert.equal(store.countDocs('pharmacies'), 1);
  assert.equal(store.countDocs('memberships'), 1);
});
