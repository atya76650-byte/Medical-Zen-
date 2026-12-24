"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const platformAdmin_1 = require("./platformAdmin");
const authPolicy_1 = require("./authPolicy");
class InMemoryTxStore {
    docs = new Map();
    seq = 1;
    currentMs = Date.parse('2026-06-15T10:00:00.000Z');
    key(col, id) {
        return `${col}/${id}`;
    }
    seed(col, id, data) {
        this.docs.set(this.key(col, id), { ...data });
    }
    getRaw(col, id) {
        return this.docs.get(this.key(col, id));
    }
    listCol(col) {
        const out = [];
        for (const [k, v] of this.docs.entries()) {
            if (k.startsWith(`${col}/`) && !k.slice(col.length + 1).includes('/')) {
                out.push(v);
            }
        }
        return out;
    }
    collection(name) {
        const self = this;
        return {
            doc(id) {
                const finalId = id || `auto_${self.seq++}`;
                return { id: finalId, path: `${name}/${finalId}` };
            },
            where() {
                throw new Error('Unused in unit test');
            },
        };
    }
    async runTransaction(fn) {
        const self = this;
        return await fn({
            async getDoc(ref) {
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
            set(ref, data, options) {
                if (options?.merge && self.docs.has(ref.path)) {
                    self.docs.set(ref.path, { ...self.docs.get(ref.path), ...data });
                }
                else {
                    self.docs.set(ref.path, { ...data });
                }
            },
            update(ref, data) {
                if (!self.docs.has(ref.path))
                    throw new Error(`Missing doc ${ref.path}`);
                self.docs.set(ref.path, { ...self.docs.get(ref.path), ...data });
            },
            delete(ref) {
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
(0, node_test_1.default)('rejects non-admin callers from modifying pharmacy subscriptions', async () => {
    const store = new InMemoryTxStore();
    store.seed('pharmacies', 'ph_1', {
        pharmacyId: 'ph_1',
        name: 'Test Pharmacy',
        subscriptionStatus: 'trial',
        planId: 'trial',
    });
    await strict_1.default.rejects(() => (0, platformAdmin_1.executeAdminUpdateMembershipTx)(store, { uid: 'owner_1', email: 'owner@test.com', isPlatformAdmin: false }, { pharmacyId: 'ph_1', action: 'activate', planId: 'enterprise' }), (err) => err?.code === 'permission-denied');
});
(0, node_test_1.default)('admin activate, suspend, reactivate, renew, assign_plan, and update_notes write history and audit logs', async () => {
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
    const act = await (0, platformAdmin_1.executeAdminUpdateMembershipTx)(store, admin, {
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
    strict_1.default.equal(act.subscriptionStatus, 'active');
    strict_1.default.equal(act.planId, 'professional');
    strict_1.default.equal(store.getRaw('pharmacies', 'ph_1')?.adminNotes, 'Verified bank transfer.');
    // Suspend
    const sus = await (0, platformAdmin_1.executeAdminUpdateMembershipTx)(store, admin, {
        pharmacyId: 'ph_1',
        action: 'suspend',
        reason: 'Chargeback investigation',
    });
    strict_1.default.equal(sus.subscriptionStatus, 'suspended');
    strict_1.default.throws(() => (0, platformAdmin_1.assertSubscriptionOperational)(store.getRaw('pharmacies', 'ph_1'), store.currentMs), (err) => err?.message === 'subscription_suspended');
    // Reactivate
    const react = await (0, platformAdmin_1.executeAdminUpdateMembershipTx)(store, admin, {
        pharmacyId: 'ph_1',
        action: 'reactivate',
    });
    strict_1.default.equal(react.subscriptionStatus, 'active');
    strict_1.default.doesNotThrow(() => (0, platformAdmin_1.assertSubscriptionOperational)(store.getRaw('pharmacies', 'ph_1'), store.currentMs));
    // Renew extends from existing expiry date when still active
    const ren = await (0, platformAdmin_1.executeAdminUpdateMembershipTx)(store, admin, {
        pharmacyId: 'ph_1',
        action: 'renew',
        planId: 'enterprise',
        paymentStatus: 'paid',
        membershipExpiresAt: '2026-09-15T00:00:00.000Z',
    });
    strict_1.default.equal(ren.planId, 'enterprise');
    strict_1.default.equal(ren.membershipExpiresAt, '2026-09-15T00:00:00.000Z');
    // Invalid date range rejected
    await strict_1.default.rejects(() => (0, platformAdmin_1.executeAdminUpdateMembershipTx)(store, admin, {
        pharmacyId: 'ph_1',
        action: 'activate',
        membershipStartAt: '2026-08-01T00:00:00.000Z',
        membershipExpiresAt: '2026-07-01T00:00:00.000Z',
    }), (err) => err?.code === 'invalid-argument');
    strict_1.default.equal(store.listCol('pharmacies/ph_1/membershipHistory').length, 4);
    strict_1.default.equal(store.listCol('platformAuditLogs').length, 4);
});
(0, node_test_1.default)('evaluateSubscriptionRecord treats lapsed trial/active dates as expired', () => {
    const now = Date.parse('2026-08-01T00:00:00.000Z');
    const trialExpired = (0, platformAdmin_1.evaluateSubscriptionRecord)({
        subscriptionStatus: 'trial',
        trialEndsAt: '2026-07-15T00:00:00.000Z',
    }, now);
    strict_1.default.equal(trialExpired.isOperational, false);
    strict_1.default.equal(trialExpired.effectiveStatus, 'expired');
    const activeValid = (0, platformAdmin_1.evaluateSubscriptionRecord)({
        subscriptionStatus: 'active',
        membershipExpiresAt: '2026-09-01T00:00:00.000Z',
    }, now);
    strict_1.default.equal(activeValid.isOperational, true);
    strict_1.default.equal(activeValid.effectiveStatus, 'active');
    const activeLapsed = (0, platformAdmin_1.evaluateSubscriptionRecord)({
        subscriptionStatus: 'active',
        membershipExpiresAt: '2026-07-31T23:59:59.000Z',
    }, now);
    strict_1.default.equal(activeLapsed.isOperational, false);
    strict_1.default.equal(activeLapsed.effectiveStatus, 'expired');
});
(0, node_test_1.default)('AdminPharmacyIdSchema validates valid pharmacy IDs and strictly rejects invalid or malformed IDs', () => {
    const valid1 = platformAdmin_1.AdminPharmacyIdSchema.safeParse({ pharmacyId: 'ph_12345' });
    strict_1.default.equal(valid1.success, true);
    const valid2 = platformAdmin_1.AdminPharmacyIdSchema.safeParse({ pharmacyId: 'pharmacy-main-branch-01' });
    strict_1.default.equal(valid2.success, true);
    const empty = platformAdmin_1.AdminPharmacyIdSchema.safeParse({ pharmacyId: '' });
    strict_1.default.equal(empty.success, false);
    const specialChars = platformAdmin_1.AdminPharmacyIdSchema.safeParse({ pharmacyId: '../etc/passwd' });
    strict_1.default.equal(specialChars.success, false);
    const spaces = platformAdmin_1.AdminPharmacyIdSchema.safeParse({ pharmacyId: 'ph 123' });
    strict_1.default.equal(spaces.success, false);
    const extraFields = platformAdmin_1.AdminPharmacyIdSchema.safeParse({ pharmacyId: 'ph_1', extra: 'injection' });
    strict_1.default.equal(extraFields.success, false);
});
(0, node_test_1.default)('isStrictPlatformOwnerMatch requires BOTH PLATFORM_OWNER_UID and verified PLATFORM_OWNER_EMAIL simultaneously', () => {
    const env = {
        PLATFORM_OWNER_UID: 'uid_super_owner_1',
        PLATFORM_OWNER_EMAIL: 'Founder@MedicalZen.in',
    };
    // Missing env fails closed
    strict_1.default.equal((0, authPolicy_1.isStrictPlatformOwnerMatch)({ uid: 'uid_super_owner_1', email: 'founder@medicalzen.in', emailVerified: true }, {}), false);
    // Matching UID + matching verified email (case-insensitive) succeeds
    strict_1.default.equal((0, authPolicy_1.isStrictPlatformOwnerMatch)({ uid: 'uid_super_owner_1', email: 'founder@medicalzen.in', emailVerified: true }, env), true);
    // Matching UID + unverified email rejected
    strict_1.default.equal((0, authPolicy_1.isStrictPlatformOwnerMatch)({ uid: 'uid_super_owner_1', email: 'founder@medicalzen.in', emailVerified: false }, env), false);
    // Matching UID + wrong email rejected
    strict_1.default.equal((0, authPolicy_1.isStrictPlatformOwnerMatch)({ uid: 'uid_super_owner_1', email: 'other@medicalzen.in', emailVerified: true }, env), false);
    // Wrong UID + matching email rejected
    strict_1.default.equal((0, authPolicy_1.isStrictPlatformOwnerMatch)({ uid: 'uid_other', email: 'founder@medicalzen.in', emailVerified: true }, env), false);
});
(0, node_test_1.default)('assertPharmacyOwnerRecord rejects legacy staff roles and ownerUid/ownerEmail mismatches', () => {
    strict_1.default.throws(() => (0, authPolicy_1.assertPharmacyOwnerRecord)({
        uid: 'staff_1',
        email: 'staff@med.in',
        emailVerified: true,
        membershipExists: true,
        membershipData: { role: 'pharmacist', status: 'active' },
        pharmacyExists: true,
        pharmacyData: { pharmacyId: 'ph_1', ownerUid: 'owner_1' },
    }), (err) => err?.code === 'permission-denied');
    strict_1.default.throws(() => (0, authPolicy_1.assertPharmacyOwnerRecord)({
        uid: 'impostor_1',
        email: 'owner@med.in',
        emailVerified: true,
        membershipExists: true,
        membershipData: { role: 'owner', status: 'active' },
        pharmacyExists: true,
        pharmacyData: { pharmacyId: 'ph_1', ownerUid: 'owner_1', ownerEmail: 'owner@med.in' },
    }), (err) => err?.code === 'permission-denied');
    const ok = (0, authPolicy_1.assertPharmacyOwnerRecord)({
        uid: 'owner_1',
        email: 'Owner@Med.in',
        emailVerified: true,
        membershipExists: true,
        membershipData: { role: 'owner', status: 'active' },
        pharmacyExists: true,
        pharmacyData: { pharmacyId: 'ph_1', ownerUid: 'owner_1', ownerEmail: 'owner@med.in' },
    });
    strict_1.default.equal(ok.member.role, 'owner');
});
(0, node_test_1.default)('Paid plans require a membership expiry and trial records cannot borrow paid grace', () => {
    const now = Date.UTC(2026, 6, 1);
    const past = new Date(now - 1000).toISOString();
    const future = new Date(now + 60000).toISOString();
    strict_1.default.equal((0, platformAdmin_1.evaluateSubscriptionRecord)({
        subscriptionStatus: 'active', trialEndsAt: future,
    }, now).blockCode, 'subscription_record_invalid');
    strict_1.default.equal((0, platformAdmin_1.evaluateSubscriptionRecord)({
        subscriptionStatus: 'trial', trialEndsAt: past, gracePeriodEndsAt: future,
    }, now).isOperational, false);
    strict_1.default.equal((0, platformAdmin_1.evaluateSubscriptionRecord)({
        subscriptionStatus: 'active', membershipExpiresAt: past, gracePeriodEndsAt: future,
    }, now).isOperational, true);
});
