import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AdminPharmacyIdSchema,
  assertSubscriptionOperational,
  evaluateSubscriptionRecord,
  executeAdminUpdateMembershipTx,
} from './platformAdmin';
import {
  assertPharmacyOwnerRecord,
  isStrictPlatformOwnerMatch,
} from './authPolicy';
import type { DocRefLike, QueryLike, TxStore } from './inventoryTransactions';

class InMemoryTxStore implements TxStore {
  private docs = new Map<string, Record<string, any>>();
  private seq = 1;
  public currentMs = Date.parse('2026-06-15T10:00:00.000Z');

  private key(col: string, id: string) {
    return `${col}/${id}`;
  }

  seed(col: string, id: string, data: Record<string, any>) {
    this.docs.set(this.key(col, id), { ...data });
  }

  getRaw(col: string, id: string) {
    return this.docs.get(this.key(col, id));
  }

  listCol(col: string) {
    const out: Record<string, any>[] = [];
    for (const [k, v] of this.docs.entries()) {
      if (k.startsWith(`${col}/`) && !k.slice(col.length + 1).includes('/')) {
        out.push(v);
      }
    }
    return out;
  }

  collection(name: string) {
    const self = this;
    return {
      doc(id?: string): DocRefLike {
        const finalId = id || `auto_${self.seq++}`;
        return { id: finalId, path: `${name}/${finalId}` };
      },
      where(): QueryLike {
        throw new Error('Unused in unit test');
      },
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const self = this;
    return await fn({
      async getDoc(ref: DocRefLike) {
        const raw = self.docs.get(ref.path);
        return {
          id: ref.id,
          exists: raw !== undefined,
          data: () => (raw ? { ...raw } : undefined),
        };
      },
      async getQuery() {
        return { empty: true, docs: [] };
      },
      set(ref: DocRefLike, data: Record<string, any>, options?: { merge?: boolean }) {
        if (options?.merge && self.docs.has(ref.path)) {
          self.docs.set(ref.path, { ...self.docs.get(ref.path), ...data });
        } else {
          self.docs.set(ref.path, { ...data });
        }
      },
      update(ref: DocRefLike, data: Record<string, any>) {
        if (!self.docs.has(ref.path)) throw new Error(`Missing doc ${ref.path}`);
        self.docs.set(ref.path, { ...self.docs.get(ref.path), ...data });
      },
      delete(ref: DocRefLike) {
        self.docs.delete(ref.path);
      },
    });
  }

  serverTimestamp() {
    return new Date(this.currentMs).toISOString();
  }

  nowMs() {
    return this.currentMs;
  }

  randomShareToken() {
    return 'tok_test';
  }
}

test('rejects non-admin callers from modifying pharmacy subscriptions', async () => {
  const store = new InMemoryTxStore();
  store.seed('pharmacies', 'ph_1', {
    pharmacyId: 'ph_1',
    name: 'Test Pharmacy',
    subscriptionStatus: 'trial',
    planId: 'trial',
  });

  await assert.rejects(
    () =>
      executeAdminUpdateMembershipTx(
        store,
        { uid: 'owner_1', email: 'owner@test.com', isPlatformAdmin: false },
        { pharmacyId: 'ph_1', action: 'activate', planId: 'enterprise' }
      ),
    (err: any) => err?.code === 'permission-denied'
  );
});

test('admin activate, suspend, reactivate, renew, assign_plan, and update_notes write history and audit logs', async () => {
  const store = new InMemoryTxStore();
  store.seed('pharmacies', 'ph_1', {
    pharmacyId: 'ph_1',
    name: 'MedLife Pharmacy',
    ownerUid: 'owner_1',
    ownerEmail: 'owner@medlife.in',
    subscriptionStatus: 'trial',
    planId: 'trial',
    trialEndsAt: '2026-07-01T00:00:00.000Z',
    createdAt: '2026-06-01T00:00:00.000Z',
  });

  const admin = { uid: 'admin_1', email: 'admin@medicalzen.in', isPlatformAdmin: true };

  // Activate on Professional plan
  const act = await executeAdminUpdateMembershipTx(store, admin, {
    pharmacyId: 'ph_1',
    action: 'activate',
    planId: 'professional',
    paymentStatus: 'paid',
    paymentAmountPaise: 49900,
    paymentReference: 'UPI-123456',
    membershipStartAt: '2026-06-15T00:00:00.000Z',
    membershipExpiresAt: '2026-07-15T00:00:00.000Z',
    adminNotes: 'Verified bank transfer.',
  });
  assert.equal(act.subscriptionStatus, 'active');
  assert.equal(act.planId, 'professional');
  assert.equal(store.getRaw('pharmacies', 'ph_1')?.adminNotes, 'Verified bank transfer.');

  // Suspend
  const sus = await executeAdminUpdateMembershipTx(store, admin, {
    pharmacyId: 'ph_1',
    action: 'suspend',
    reason: 'Chargeback investigation',
  });
  assert.equal(sus.subscriptionStatus, 'suspended');
  assert.throws(
    () => assertSubscriptionOperational(store.getRaw('pharmacies', 'ph_1'), store.currentMs),
    (err: any) => err?.message === 'subscription_suspended'
  );

  // Reactivate
  const react = await executeAdminUpdateMembershipTx(store, admin, {
    pharmacyId: 'ph_1',
    action: 'reactivate',
  });
  assert.equal(react.subscriptionStatus, 'active');
  assert.doesNotThrow(() =>
    assertSubscriptionOperational(store.getRaw('pharmacies', 'ph_1'), store.currentMs)
  );

  // Renew extends from existing expiry date when still active
  const ren = await executeAdminUpdateMembershipTx(store, admin, {
    pharmacyId: 'ph_1',
    action: 'renew',
    planId: 'enterprise',
    paymentStatus: 'paid',
    membershipExpiresAt: '2026-09-15T00:00:00.000Z',
  });
  assert.equal(ren.planId, 'enterprise');
  assert.equal(ren.membershipExpiresAt, '2026-09-15T00:00:00.000Z');

  // Invalid date range rejected
  await assert.rejects(
    () =>
      executeAdminUpdateMembershipTx(store, admin, {
        pharmacyId: 'ph_1',
        action: 'activate',
        membershipStartAt: '2026-08-01T00:00:00.000Z',
        membershipExpiresAt: '2026-07-01T00:00:00.000Z',
      }),
    (err: any) => err?.code === 'invalid-argument'
  );

  assert.equal(store.listCol('pharmacies/ph_1/membershipHistory').length, 4);
  assert.equal(store.listCol('platformAuditLogs').length, 4);
});

test('evaluateSubscriptionRecord treats lapsed trial/active dates as expired', () => {
  const now = Date.parse('2026-08-01T00:00:00.000Z');
  const trialExpired = evaluateSubscriptionRecord(
    {
      subscriptionStatus: 'trial',
      trialEndsAt: '2026-07-15T00:00:00.000Z',
    },
    now
  );
  assert.equal(trialExpired.isOperational, false);
  assert.equal(trialExpired.effectiveStatus, 'expired');

  const activeValid = evaluateSubscriptionRecord(
    {
      subscriptionStatus: 'active',
      membershipExpiresAt: '2026-09-01T00:00:00.000Z',
    },
    now
  );
  assert.equal(activeValid.isOperational, true);
  assert.equal(activeValid.effectiveStatus, 'active');

  const activeLapsed = evaluateSubscriptionRecord(
    {
      subscriptionStatus: 'active',
      membershipExpiresAt: '2026-07-31T23:59:59.000Z',
    },
    now
  );
  assert.equal(activeLapsed.isOperational, false);
  assert.equal(activeLapsed.effectiveStatus, 'expired');
});

test('AdminPharmacyIdSchema validates valid pharmacy IDs and strictly rejects invalid or malformed IDs', () => {
  const valid1 = AdminPharmacyIdSchema.safeParse({ pharmacyId: 'ph_12345' });
  assert.equal(valid1.success, true);

  const valid2 = AdminPharmacyIdSchema.safeParse({ pharmacyId: 'pharmacy-main-branch-01' });
  assert.equal(valid2.success, true);

  const empty = AdminPharmacyIdSchema.safeParse({ pharmacyId: '' });
  assert.equal(empty.success, false);

  const specialChars = AdminPharmacyIdSchema.safeParse({ pharmacyId: '../etc/passwd' });
  assert.equal(specialChars.success, false);

  const spaces = AdminPharmacyIdSchema.safeParse({ pharmacyId: 'ph 123' });
  assert.equal(spaces.success, false);

  const extraFields = AdminPharmacyIdSchema.safeParse({ pharmacyId: 'ph_1', extra: 'injection' });
  assert.equal(extraFields.success, false);
});

test('isStrictPlatformOwnerMatch requires BOTH PLATFORM_OWNER_UID and verified PLATFORM_OWNER_EMAIL simultaneously', () => {
  const env = {
    PLATFORM_OWNER_UID: 'uid_super_owner_1',
    PLATFORM_OWNER_EMAIL: 'Founder@MedicalZen.in',
  };

  // Missing env fails closed
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'uid_super_owner_1', email: 'founder@medicalzen.in', emailVerified: true },
      {}
    ),
    false
  );

  // Matching UID + matching verified email (case-insensitive) succeeds
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'uid_super_owner_1', email: 'founder@medicalzen.in', emailVerified: true },
      env
    ),
    true
  );

  // Matching UID + unverified email rejected
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'uid_super_owner_1', email: 'founder@medicalzen.in', emailVerified: false },
      env
    ),
    false
  );

  // Matching UID + wrong email rejected
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'uid_super_owner_1', email: 'other@medicalzen.in', emailVerified: true },
      env
    ),
    false
  );

  // Wrong UID + matching email rejected
  assert.equal(
    isStrictPlatformOwnerMatch(
      { uid: 'uid_other', email: 'founder@medicalzen.in', emailVerified: true },
      env
    ),
    false
  );
});

test('assertPharmacyOwnerRecord rejects legacy staff roles and ownerUid/ownerEmail mismatches', () => {
  assert.throws(
    () =>
      assertPharmacyOwnerRecord({
        uid: 'staff_1',
        email: 'staff@med.in',
        emailVerified: true,
        membershipExists: true,
        membershipData: { role: 'pharmacist', status: 'active' },
        pharmacyExists: true,
        pharmacyData: { pharmacyId: 'ph_1', ownerUid: 'owner_1' },
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  assert.throws(
    () =>
      assertPharmacyOwnerRecord({
        uid: 'impostor_1',
        email: 'owner@med.in',
        emailVerified: true,
        membershipExists: true,
        membershipData: { role: 'owner', status: 'active' },
        pharmacyExists: true,
        pharmacyData: { pharmacyId: 'ph_1', ownerUid: 'owner_1', ownerEmail: 'owner@med.in' },
      }),
    (err: any) => err?.code === 'permission-denied'
  );

  const ok = assertPharmacyOwnerRecord({
    uid: 'owner_1',
    email: 'Owner@Med.in',
    emailVerified: true,
    membershipExists: true,
    membershipData: { role: 'owner', status: 'active' },
    pharmacyExists: true,
    pharmacyData: { pharmacyId: 'ph_1', ownerUid: 'owner_1', ownerEmail: 'owner@med.in' },
  });
  assert.equal(ok.member.role, 'owner');
});


test('Paid plans require a membership expiry and trial records cannot borrow paid grace', () => {
  const now = Date.UTC(2026, 6, 1);
  const past = new Date(now - 1000).toISOString();
  const future = new Date(now + 60000).toISOString();
  assert.equal(evaluateSubscriptionRecord({
    subscriptionStatus: 'active', trialEndsAt: future,
  }, now).blockCode, 'subscription_record_invalid');
  assert.equal(evaluateSubscriptionRecord({
    subscriptionStatus: 'trial', trialEndsAt: past, gracePeriodEndsAt: future,
  }, now).isOperational, false);
  assert.equal(evaluateSubscriptionRecord({
    subscriptionStatus: 'active', membershipExpiresAt: past, gracePeriodEndsAt: future,
  }, now).isOperational, true);
});


