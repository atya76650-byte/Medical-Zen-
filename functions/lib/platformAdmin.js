"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getPharmacySubscriptionStatus = exports.adminListUsers = exports.adminListPlatformAuditLogs = exports.adminUpdatePharmacyMembership = exports.adminGetPharmacyDetails = exports.AdminPharmacyIdSchema = exports.adminListPharmacies = exports.adminCheckStatus = exports.AdminUpdateMembershipSchema = exports.PLAN_STAFF_LIMITS = exports.evaluateSubscriptionRecord = exports.assertSubscriptionOperational = void 0;
exports.assertPlatformAdminSnapshot = assertPlatformAdminSnapshot;
exports.executeAdminUpdateMembershipTx = executeAdminUpdateMembershipTx;
exports.runExpiredSubscriptionSweep = runExpiredSubscriptionSweep;
const https_1 = require("firebase-functions/v2/https");
const zod_1 = require("zod");
const firebaseAdmin_1 = require("./firebaseAdmin");
const authPolicy_1 = require("./authPolicy");
Object.defineProperty(exports, "assertSubscriptionOperational", { enumerable: true, get: function () { return authPolicy_1.assertSubscriptionOperational; } });
Object.defineProperty(exports, "evaluateSubscriptionRecord", { enumerable: true, get: function () { return authPolicy_1.evaluateSubscriptionRecord; } });
const FUNCTIONS_REGION = 'asia-northeast1';
const ENFORCE_APP_CHECK = process.env.FUNCTIONS_ENFORCE_APPCHECK === 'true';
exports.PLAN_STAFF_LIMITS = {
    trial: 1,
    starter: 1,
    professional: 1,
    enterprise: 1,
};
const toMillis = authPolicy_1.toServerMillis;
const toIsoString = authPolicy_1.toServerIsoString;
function assertPlatformAdminSnapshot(adminSnap, auth, env = process.env) {
    const emailVerified = auth?.emailVerified === true || auth?.token?.email_verified === true;
    if (!auth?.uid || !emailVerified) {
        throw new https_1.HttpsError('unauthenticated', 'A verified email account is required.');
    }
    if (!(0, authPolicy_1.isStrictPlatformOwnerMatch)(auth, env)) {
        throw new https_1.HttpsError('permission-denied', 'Platform Super Admin authorization requires exact verified UID and email match.');
    }
    if (adminSnap?.exists && adminSnap.data()) {
        const docData = adminSnap.data();
        const docUid = typeof docData.uid === 'string' ? docData.uid.trim() : '';
        const docEmail = typeof docData.email === 'string' ? docData.email.trim().toLowerCase() : '';
        const callerEmail = String(auth.email ?? auth.token?.email ?? '')
            .trim()
            .toLowerCase();
        if (docUid && docUid !== auth.uid) {
            throw new https_1.HttpsError('permission-denied', 'Admin directory record UID mismatch.');
        }
        if (docEmail && docEmail !== callerEmail) {
            throw new https_1.HttpsError('permission-denied', 'Admin directory record email mismatch.');
        }
        if (typeof docData.role === 'string' && docData.role !== 'SUPER_ADMIN' && docData.role !== 'super_admin') {
            throw new https_1.HttpsError('permission-denied', 'Invalid platform admin role configuration.');
        }
    }
}
async function checkRateLimit(uid, funcName, isWrite) {
    const limit = isWrite ? 30 : 60;
    const now = Date.now();
    const windowKey = `${uid}_${funcName}_${Math.floor(now / 60000)}`;
    const ref = firebaseAdmin_1.db.collection('rateLimits').doc(windowKey);
    await firebaseAdmin_1.db.runTransaction(async (t) => {
        const doc = await t.get(ref);
        const count = doc.exists ? doc.data()?.count || 0 : 0;
        if (count >= limit) {
            throw new https_1.HttpsError('resource-exhausted', 'Rate limit exceeded. Try again in a minute.');
        }
        t.set(ref, { count: count + 1, windowStart: Math.floor(now / 60000) * 60000 }, { merge: true });
    });
}
async function verifyPlatformAdmin(auth) {
    if (!auth || !auth.token?.email_verified) {
        throw new https_1.HttpsError('unauthenticated', 'A verified email account is required.');
    }
    const adminSnap = await firebaseAdmin_1.db.collection('admins').doc(auth.uid).get();
    assertPlatformAdminSnapshot({
        id: adminSnap.id,
        exists: adminSnap.exists,
        data: () => adminSnap.data(),
    }, auth);
    return {
        uid: auth.uid,
        email: (auth.token.email || '').trim().toLowerCase(),
    };
}
exports.AdminUpdateMembershipSchema = zod_1.z
    .object({
    pharmacyId: zod_1.z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    action: zod_1.z.enum([
        'activate',
        'suspend',
        'reactivate',
        'deactivate',
        'renew',
        'assign_plan',
        'update_notes',
    ]),
    planId: zod_1.z.enum(['trial', 'starter', 'professional', 'enterprise']).optional(),
    membershipStartAt: zod_1.z.string().datetime().optional().nullable(),
    membershipExpiresAt: zod_1.z.string().datetime().optional().nullable(),
    paymentStatus: zod_1.z
        .enum(['trial', 'pending', 'paid', 'complimentary', 'overdue', 'refunded'])
        .optional(),
    paymentAmountPaise: zod_1.z.number().int().min(0).max(100_000_000_00).optional().nullable(),
    paymentReference: zod_1.z.string().max(120).optional().nullable(),
    reason: zod_1.z.string().max(400).optional().nullable(),
    adminNotes: zod_1.z.string().max(2000).optional().nullable(),
})
    .strict();
async function executeAdminUpdateMembershipTx(store, caller, rawInput, options) {
    if (!caller.isPlatformAdmin) {
        throw new https_1.HttpsError('permission-denied', 'Only authorized Platform Super Admins can modify pharmacy subscriptions.');
    }
    const parsed = exports.AdminUpdateMembershipSchema.parse(rawInput);
    const nowMs = store.nowMs();
    const ts = options?.makeTimestamp || ((ms) => new Date(ms).toISOString());
    return await store.runTransaction(async (tx) => {
        const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
        const pharmacySnap = await tx.getDoc(pharmacyRef);
        if (!pharmacySnap.exists || !pharmacySnap.data()) {
            throw new https_1.HttpsError('not-found', 'Pharmacy not found.');
        }
        const before = pharmacySnap.data();
        const normalizedPrev = (0, authPolicy_1.normalizeServerSubscriptionStatus)(before.subscriptionStatus);
        const prevStatus = normalizedPrev === 'invalid' ? 'inactive' : normalizedPrev;
        const prevPlan = before.planId || (prevStatus === 'active' ? 'starter' : 'trial');
        const startMsInput = parsed.membershipStartAt ? toMillis(parsed.membershipStartAt) : null;
        const expiryMsInput = parsed.membershipExpiresAt ? toMillis(parsed.membershipExpiresAt) : null;
        if (startMsInput !== null &&
            expiryMsInput !== null &&
            expiryMsInput < startMsInput) {
            throw new https_1.HttpsError('invalid-argument', 'Subscription expiry date must be on or after the start date.');
        }
        let nextStatus = prevStatus;
        let nextPlan = parsed.planId || prevPlan;
        let nextPaymentStatus = parsed.paymentStatus || before.paymentStatus || (prevStatus === 'active' ? 'paid' : 'trial');
        let nextStartMs = startMsInput ?? toMillis(before.membershipStartAt) ?? toMillis(before.createdAt) ?? nowMs;
        let nextExpiryMs = expiryMsInput ?? toMillis(before.membershipExpiresAt) ?? toMillis(before.trialEndsAt);
        let nextSuspendedReason = before.suspendedReason || null;
        let nextAdminNotes = parsed.adminNotes !== undefined && parsed.adminNotes !== null
            ? parsed.adminNotes
            : before.adminNotes || '';
        const default30DaysMs = 30 * 24 * 60 * 60 * 1000;
        switch (parsed.action) {
            case 'activate': {
                nextStatus = 'active';
                if (nextPlan === 'trial' && !parsed.planId) {
                    nextPlan = 'starter';
                }
                nextStartMs = startMsInput ?? nowMs;
                nextExpiryMs = expiryMsInput ?? nextStartMs + default30DaysMs;
                nextPaymentStatus = parsed.paymentStatus || 'paid';
                nextSuspendedReason = null;
                break;
            }
            case 'reactivate': {
                nextStatus = 'active';
                if (expiryMsInput !== null) {
                    nextExpiryMs = expiryMsInput;
                }
                else if (nextExpiryMs === null || nextExpiryMs < nowMs) {
                    nextExpiryMs = nowMs + default30DaysMs;
                }
                nextSuspendedReason = null;
                break;
            }
            case 'suspend': {
                nextStatus = 'suspended';
                nextSuspendedReason = parsed.reason || 'Suspended by platform administrator.';
                break;
            }
            case 'deactivate': {
                nextStatus = 'inactive';
                nextSuspendedReason = parsed.reason || 'Deactivated by platform administrator.';
                break;
            }
            case 'renew': {
                nextStatus = 'active';
                if (nextPlan === 'trial' && !parsed.planId) {
                    nextPlan = 'starter';
                }
                const baseStart = nextExpiryMs !== null && nextExpiryMs > nowMs ? nextExpiryMs : nowMs;
                nextStartMs = startMsInput ?? toMillis(before.membershipStartAt) ?? nowMs;
                nextExpiryMs = expiryMsInput ?? baseStart + default30DaysMs;
                nextPaymentStatus = parsed.paymentStatus || 'paid';
                nextSuspendedReason = null;
                break;
            }
            case 'assign_plan': {
                if (!parsed.planId) {
                    throw new https_1.HttpsError('invalid-argument', 'planId is required for assign_plan.');
                }
                nextPlan = parsed.planId;
                if (parsed.membershipExpiresAt) {
                    nextExpiryMs = expiryMsInput;
                }
                break;
            }
            case 'update_notes': {
                if (parsed.adminNotes === undefined) {
                    throw new https_1.HttpsError('invalid-argument', 'adminNotes is required for update_notes.');
                }
                nextAdminNotes = parsed.adminNotes || '';
                break;
            }
        }
        if (nextStartMs !== null &&
            nextExpiryMs !== null &&
            nextExpiryMs < nextStartMs) {
            throw new https_1.HttpsError('invalid-argument', 'Subscription expiry date cannot be earlier than the start date.');
        }
        const nowVal = store.serverTimestamp();
        const pharmacyPatch = {
            subscriptionStatus: nextStatus,
            planId: nextPlan,
            paymentStatus: nextPaymentStatus,
            membershipStartAt: nextStartMs !== null ? ts(nextStartMs) : null,
            membershipExpiresAt: nextExpiryMs !== null ? ts(nextExpiryMs) : null,
            suspendedReason: nextSuspendedReason,
            adminNotes: nextAdminNotes,
            updatedAt: nowVal,
        };
        if (parsed.action === 'activate' || parsed.action === 'reactivate' || parsed.action === 'renew') {
            pharmacyPatch.approvedByUid = caller.uid;
            pharmacyPatch.approvedAt = nowVal;
        }
        if (nextPlan === 'trial' && nextExpiryMs !== null) {
            pharmacyPatch.trialEndsAt = ts(nextExpiryMs);
        }
        else if (nextStatus === 'active' && before.trialEndsAt !== undefined) {
            // Repair any legacy/corrupted trialEndsAt when transitioning to a paid/active term
            pharmacyPatch.trialEndsAt = nextExpiryMs !== null ? ts(nextExpiryMs) : null;
        }
        tx.update(pharmacyRef, pharmacyPatch);
        const historyRef = store
            .collection(`pharmacies/${parsed.pharmacyId}/membershipHistory`)
            .doc();
        const historyRecord = {
            eventId: historyRef.id,
            pharmacyId: parsed.pharmacyId,
            action: parsed.action,
            previousStatus: prevStatus,
            newStatus: nextStatus,
            previousPlanId: prevPlan,
            newPlanId: nextPlan,
            paymentStatus: nextPaymentStatus,
            paymentAmountPaise: parsed.paymentAmountPaise ?? null,
            paymentReference: parsed.paymentReference ?? null,
            membershipStartAt: nextStartMs !== null ? new Date(nextStartMs).toISOString() : null,
            membershipExpiresAt: nextExpiryMs !== null ? new Date(nextExpiryMs).toISOString() : null,
            reason: parsed.reason ?? null,
            notes: parsed.adminNotes ?? null,
            actorUid: caller.uid,
            actorEmail: caller.email,
            createdAt: nowVal,
        };
        tx.set(historyRef, historyRecord);
        const auditRef = store.collection('platformAuditLogs').doc();
        tx.set(auditRef, {
            logId: auditRef.id,
            pharmacyId: parsed.pharmacyId,
            pharmacyName: before.name || parsed.pharmacyId,
            action: `subscription_${parsed.action}`,
            actorUid: caller.uid,
            actorEmail: caller.email,
            before: {
                subscriptionStatus: prevStatus,
                planId: prevPlan,
                paymentStatus: before.paymentStatus || null,
                membershipStartAt: toIsoString(before.membershipStartAt),
                membershipExpiresAt: toIsoString(before.membershipExpiresAt) || toIsoString(before.trialEndsAt),
                suspendedReason: before.suspendedReason || null,
            },
            after: {
                subscriptionStatus: nextStatus,
                planId: nextPlan,
                paymentStatus: nextPaymentStatus,
                membershipStartAt: nextStartMs !== null ? new Date(nextStartMs).toISOString() : null,
                membershipExpiresAt: nextExpiryMs !== null ? new Date(nextExpiryMs).toISOString() : null,
                suspendedReason: nextSuspendedReason,
                paymentAmountPaise: parsed.paymentAmountPaise ?? null,
                paymentReference: parsed.paymentReference ?? null,
            },
            reason: parsed.reason ?? null,
            notes: parsed.adminNotes ?? null,
            createdAt: nowVal,
        });
        return {
            success: true,
            pharmacyId: parsed.pharmacyId,
            subscriptionStatus: nextStatus,
            planId: nextPlan,
            membershipStartAt: nextStartMs !== null ? new Date(nextStartMs).toISOString() : null,
            membershipExpiresAt: nextExpiryMs !== null ? new Date(nextExpiryMs).toISOString() : null,
            historyEventId: historyRef.id,
            auditLogId: auditRef.id,
        };
    });
}
function serializeAdminPharmacy(docId, data, memberCount, ownerEmailFallback, branchCount) {
    const evalResult = (0, authPolicy_1.evaluateSubscriptionRecord)(data);
    const rawSubStatus = evalResult.rawStatus === 'invalid' ? 'inactive' : evalResult.rawStatus;
    return {
        pharmacyId: docId,
        name: data.name || docId,
        ownerUid: data.ownerUid || '',
        ownerEmail: data.ownerEmail || ownerEmailFallback || null,
        phone: data.phone || '',
        city: data.city || '',
        state: data.state || '',
        gstin: data.gstin || null,
        subscriptionStatus: rawSubStatus,
        effectiveStatus: evalResult.effectiveStatus,
        planId: (data.planId || (rawSubStatus === 'active' ? 'starter' : 'trial')),
        paymentStatus: (data.paymentStatus || (rawSubStatus === 'active' ? 'paid' : 'trial')),
        membershipStartAt: toIsoString(data.membershipStartAt) || toIsoString(data.createdAt),
        membershipExpiresAt: evalResult.expiresAtIso,
        trialEndsAt: toIsoString(data.trialEndsAt),
        approvedByUid: data.approvedByUid || null,
        approvedAt: toIsoString(data.approvedAt),
        suspendedReason: data.suspendedReason || null,
        adminNotes: data.adminNotes || '',
        activeMemberCount: memberCount,
        branchCount,
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
    };
}
// ============================================================================
// Callable Cloud Functions
// ============================================================================
exports.adminCheckStatus = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!(0, authPolicy_1.isStrictPlatformOwnerMatch)(request.auth)) {
        return { isPlatformAdmin: false, role: null };
    }
    const adminSnap = await firebaseAdmin_1.db.collection('admins').doc(request.auth.uid).get();
    if (adminSnap.exists && adminSnap.data()) {
        const docData = adminSnap.data();
        const docEmail = typeof docData.email === 'string' ? docData.email.trim().toLowerCase() : '';
        const callerEmail = String(request.auth.token?.email || '')
            .trim()
            .toLowerCase();
        if (docEmail && docEmail !== callerEmail) {
            return { isPlatformAdmin: false, role: null };
        }
        if (typeof docData.role === 'string' &&
            docData.role !== 'SUPER_ADMIN' &&
            docData.role !== 'super_admin') {
            return { isPlatformAdmin: false, role: null };
        }
    }
    return { isPlatformAdmin: true, role: 'SUPER_ADMIN' };
});
const AdminListSchema = zod_1.z
    .object({
    search: zod_1.z.string().max(120).optional(),
    statusFilter: zod_1.z
        .enum(['all', 'pending_approval', 'trial', 'active', 'suspended', 'inactive', 'expired', 'invalid'])
        .optional(),
    planFilter: zod_1.z.enum(['all', 'trial', 'starter', 'professional', 'enterprise']).optional(),
    limit: zod_1.z.number().int().min(1).max(200).optional(),
})
    .strict();
exports.adminListPharmacies = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const admin = await verifyPlatformAdmin(request.auth);
    await checkRateLimit(admin.uid, 'adminListPharmacies', false);
    const parsed = AdminListSchema.parse(request.data || {});
    const [pharmaciesSnap, membershipsSnap, branchesSnap] = await Promise.all([
        firebaseAdmin_1.db.collection('pharmacies').limit(500).get(),
        firebaseAdmin_1.db.collection('memberships').where('status', '==', 'active').limit(2000).get(),
        firebaseAdmin_1.db.collection('branches').where('status', '==', 'active').limit(2000).get(),
    ]);
    const memberCounts = new Map();
    const ownerEmailByPharmacy = new Map();
    for (const mDoc of membershipsSnap.docs) {
        const m = mDoc.data();
        if (!m.pharmacyId || m.role !== 'owner')
            continue;
        memberCounts.set(m.pharmacyId, (memberCounts.get(m.pharmacyId) || 0) + 1);
        if (m.email && !ownerEmailByPharmacy.has(m.pharmacyId)) {
            ownerEmailByPharmacy.set(m.pharmacyId, m.email);
        }
    }
    const branchCounts = new Map();
    for (const bDoc of branchesSnap.docs) {
        const b = bDoc.data();
        if (!b.pharmacyId)
            continue;
        branchCounts.set(b.pharmacyId, (branchCounts.get(b.pharmacyId) || 0) + 1);
    }
    const q = (parsed.search || '').trim().toLowerCase();
    const statusFilter = parsed.statusFilter || 'all';
    const planFilter = parsed.planFilter || 'all';
    const maxItems = parsed.limit || 200;
    let items = pharmaciesSnap.docs.map((pDoc) => serializeAdminPharmacy(pDoc.id, pDoc.data(), memberCounts.get(pDoc.id) || 0, ownerEmailByPharmacy.get(pDoc.id) || null, branchCounts.get(pDoc.id) || 0));
    items = items.filter((item) => {
        if (statusFilter !== 'all' && item.effectiveStatus !== statusFilter)
            return false;
        if (planFilter !== 'all' && item.planId !== planFilter)
            return false;
        if (!q)
            return true;
        return (item.pharmacyId.toLowerCase().includes(q) ||
            item.name.toLowerCase().includes(q) ||
            (item.ownerEmail || '').toLowerCase().includes(q) ||
            item.city.toLowerCase().includes(q));
    });
    items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    return {
        pharmacies: items.slice(0, maxItems),
        totalCount: items.length,
    };
});
exports.AdminPharmacyIdSchema = zod_1.z
    .object({
    pharmacyId: zod_1.z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
})
    .strict();
exports.adminGetPharmacyDetails = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const admin = await verifyPlatformAdmin(request.auth);
    await checkRateLimit(admin.uid, 'adminGetPharmacyDetails', false);
    const parsed = exports.AdminPharmacyIdSchema.parse(request.data);
    const [pharmacySnap, membersSnap, branchesSnap, historySnap, auditSnap] = await Promise.all([
        firebaseAdmin_1.db.collection('pharmacies').doc(parsed.pharmacyId).get(),
        firebaseAdmin_1.db.collection('memberships').where('pharmacyId', '==', parsed.pharmacyId).limit(200).get(),
        firebaseAdmin_1.db.collection('branches').where('pharmacyId', '==', parsed.pharmacyId).limit(100).get(),
        firebaseAdmin_1.db
            .collection(`pharmacies/${parsed.pharmacyId}/membershipHistory`)
            .orderBy('createdAt', 'desc')
            .limit(100)
            .get(),
        firebaseAdmin_1.db
            .collection('platformAuditLogs')
            .where('pharmacyId', '==', parsed.pharmacyId)
            .orderBy('createdAt', 'desc')
            .limit(100)
            .get(),
    ]);
    if (!pharmacySnap.exists || !pharmacySnap.data()) {
        throw new https_1.HttpsError('not-found', 'Pharmacy not found.');
    }
    const activeMembers = membersSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((m) => m.status === 'active');
    const ownerMem = activeMembers.find((m) => m.role === 'owner');
    return {
        pharmacy: serializeAdminPharmacy(pharmacySnap.id, pharmacySnap.data(), activeMembers.length, ownerMem?.email || null, branchesSnap.docs.filter((d) => d.data().status === 'active').length),
        members: membersSnap.docs.map((d) => {
            const m = d.data();
            return {
                id: d.id,
                uid: m.uid,
                email: m.email,
                role: m.role,
                status: m.status,
                createdAt: toIsoString(m.createdAt),
            };
        }),
        membershipHistory: historySnap.docs.map((d) => {
            const h = d.data();
            return {
                ...h,
                eventId: d.id,
                createdAt: toIsoString(h.createdAt),
            };
        }),
        auditLogs: auditSnap.docs.map((d) => {
            const a = d.data();
            return {
                ...a,
                logId: d.id,
                createdAt: toIsoString(a.createdAt),
            };
        }),
    };
});
exports.adminUpdatePharmacyMembership = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const admin = await verifyPlatformAdmin(request.auth);
    await checkRateLimit(admin.uid, 'adminUpdatePharmacyMembership', true);
    return await executeAdminUpdateMembershipTx(firebaseAdmin_1.txStore, { uid: admin.uid, email: admin.email, isPlatformAdmin: true }, request.data, { makeTimestamp: (ms) => firebaseAdmin_1.Timestamp.fromMillis(ms) });
});
exports.adminListPlatformAuditLogs = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const admin = await verifyPlatformAdmin(request.auth);
    await checkRateLimit(admin.uid, 'adminListPlatformAuditLogs', false);
    const snap = await firebaseAdmin_1.db
        .collection('platformAuditLogs')
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get();
    return {
        logs: snap.docs.map((d) => {
            const data = d.data();
            return {
                ...data,
                logId: d.id,
                createdAt: toIsoString(data.createdAt),
            };
        }),
    };
});
exports.adminListUsers = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const admin = await verifyPlatformAdmin(request.auth);
    await checkRateLimit(admin.uid, 'adminListUsers', false);
    const snap = await firebaseAdmin_1.db
        .collection('users')
        .orderBy('lastLoginAt', 'desc')
        .limit(200)
        .get();
    return {
        users: snap.docs.map((d) => {
            const data = d.data();
            return {
                uid: data.uid || d.id,
                email: data.email || '',
                emailVerified: Boolean(data.emailVerified),
                displayName: data.displayName || null,
                photoURL: data.photoURL || null,
                providerIds: Array.isArray(data.providerIds) ? data.providerIds : [],
                activePharmacyId: data.activePharmacyId || null,
                activeRole: data.activeRole || null,
                createdAt: toIsoString(data.createdAt),
                updatedAt: toIsoString(data.updatedAt),
                lastLoginAt: toIsoString(data.lastLoginAt),
            };
        }),
    };
});
// Owner-readable billing status endpoint (never returns private adminNotes)
exports.getPharmacySubscriptionStatus = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    try {
        if (!request.auth || !request.auth.token?.email_verified) {
            throw new https_1.HttpsError('unauthenticated', 'Verified email is required.');
        }
        const uid = request.auth.uid;
        const parsedResult = exports.AdminPharmacyIdSchema.safeParse(request.data);
        if (!parsedResult.success) {
            throw new https_1.HttpsError('invalid-argument', 'Valid pharmacyId is required.');
        }
        const parsed = parsedResult.data;
        try {
            await checkRateLimit(uid, 'getPharmacySubscriptionStatus', false);
        }
        catch (rlErr) {
            if (rlErr instanceof https_1.HttpsError)
                throw rlErr;
            console.warn('[getPharmacySubscriptionStatus] Rate limit bypassed due to storage error:', rlErr);
        }
        const memSnap = await firebaseAdmin_1.db.collection('memberships').doc(`${parsed.pharmacyId}_${uid}`).get();
        if (!memSnap.exists || memSnap.data()?.status !== 'active' || memSnap.data()?.role !== 'owner') {
            throw new https_1.HttpsError('permission-denied', 'Access revoked: only the verified Pharmacy Owner may view billing status.');
        }
        const pharmacySnap = await firebaseAdmin_1.db.collection('pharmacies').doc(parsed.pharmacyId).get();
        if (!pharmacySnap.exists || !pharmacySnap.data()) {
            throw new https_1.HttpsError('not-found', 'Pharmacy not found.');
        }
        const data = pharmacySnap.data();
        const callerEmail = String(request.auth.token?.email || '').trim().toLowerCase();
        if (data.ownerUid && data.ownerUid !== uid) {
            throw new https_1.HttpsError('permission-denied', 'Pharmacy owner UID mismatch.');
        }
        if (data.ownerEmail && callerEmail && String(data.ownerEmail).trim().toLowerCase() !== callerEmail) {
            throw new https_1.HttpsError('permission-denied', 'Pharmacy owner email mismatch.');
        }
        const evalResult = (0, authPolicy_1.evaluateSubscriptionRecord)(data);
        const isOwner = true;
        let history = [];
        if (isOwner) {
            try {
                const hSnap = await firebaseAdmin_1.db
                    .collection(`pharmacies/${parsed.pharmacyId}/membershipHistory`)
                    .orderBy('createdAt', 'desc')
                    .limit(50)
                    .get();
                history = hSnap.docs.map((d) => {
                    const h = d.data();
                    return {
                        eventId: d.id,
                        action: h.action,
                        previousStatus: h.previousStatus,
                        newStatus: h.newStatus,
                        previousPlanId: h.previousPlanId,
                        newPlanId: h.newPlanId,
                        paymentStatus: h.paymentStatus,
                        paymentAmountPaise: h.paymentAmountPaise ?? null,
                        paymentReference: h.paymentReference ?? null,
                        membershipStartAt: h.membershipStartAt || null,
                        membershipExpiresAt: h.membershipExpiresAt || null,
                        reason: h.reason || null,
                        createdAt: toIsoString(h.createdAt),
                    };
                });
            }
            catch {
                // If orderBy index is unavailable or subcollection is unindexed, query with fallback and sort in-memory
                try {
                    const hSnap = await firebaseAdmin_1.db
                        .collection(`pharmacies/${parsed.pharmacyId}/membershipHistory`)
                        .limit(50)
                        .get();
                    history = hSnap.docs
                        .map((d) => {
                        const h = d.data();
                        return {
                            eventId: d.id,
                            action: h.action,
                            previousStatus: h.previousStatus,
                            newStatus: h.newStatus,
                            previousPlanId: h.previousPlanId,
                            newPlanId: h.newPlanId,
                            paymentStatus: h.paymentStatus,
                            paymentAmountPaise: h.paymentAmountPaise ?? null,
                            paymentReference: h.paymentReference ?? null,
                            membershipStartAt: h.membershipStartAt || null,
                            membershipExpiresAt: h.membershipExpiresAt || null,
                            reason: h.reason || null,
                            createdAt: toIsoString(h.createdAt),
                        };
                    })
                        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
                }
                catch {
                    history = [];
                }
            }
        }
        return {
            pharmacyId: pharmacySnap.id,
            name: data.name || pharmacySnap.id,
            subscriptionStatus: evalResult.rawStatus === 'invalid' ? 'inactive' : evalResult.rawStatus,
            effectiveStatus: evalResult.effectiveStatus,
            isOperational: evalResult.isOperational,
            planId: data.planId ||
                (evalResult.rawStatus === 'active' ? 'starter' : 'trial'),
            paymentStatus: data.paymentStatus ||
                (evalResult.rawStatus === 'active' ? 'paid' : 'trial'),
            membershipStartAt: toIsoString(data.membershipStartAt) || toIsoString(data.createdAt),
            membershipExpiresAt: evalResult.expiresAtIso,
            suspendedReason: data.suspendedReason || null,
            history,
        };
    }
    catch (err) {
        if (err instanceof https_1.HttpsError)
            throw err;
        console.error('[getPharmacySubscriptionStatus internal failure]', err);
        throw new https_1.HttpsError('internal', err?.message || 'Unable to retrieve subscription status.');
    }
});
async function runExpiredSubscriptionSweep() {
    const nowMs = Date.now();
    const snap = await firebaseAdmin_1.db
        .collection('pharmacies')
        .where('subscriptionStatus', 'in', ['trial', 'active'])
        .get();
    let expiredCount = 0;
    for (const pDoc of snap.docs) {
        const data = pDoc.data();
        const res = (0, authPolicy_1.evaluateSubscriptionRecord)(data, nowMs);
        if (res.effectiveStatus === 'expired' && data.subscriptionStatus !== 'expired') {
            const nowVal = firebaseAdmin_1.FieldValue.serverTimestamp();
            const batch = firebaseAdmin_1.db.batch();
            batch.update(pDoc.ref, {
                subscriptionStatus: 'expired',
                updatedAt: nowVal,
            });
            const hRef = pDoc.ref.collection('membershipHistory').doc();
            batch.set(hRef, {
                eventId: hRef.id,
                pharmacyId: pDoc.id,
                action: 'expire',
                previousStatus: data.subscriptionStatus,
                newStatus: 'expired',
                previousPlanId: data.planId || 'trial',
                newPlanId: data.planId || 'trial',
                paymentStatus: data.paymentStatus || 'overdue',
                membershipExpiresAt: res.expiresAtIso,
                reason: 'Subscription term elapsed automatically.',
                actorUid: 'system_scheduler',
                actorEmail: 'system@medicalzen.internal',
                createdAt: nowVal,
            });
            const aRef = firebaseAdmin_1.db.collection('platformAuditLogs').doc();
            batch.set(aRef, {
                logId: aRef.id,
                pharmacyId: pDoc.id,
                pharmacyName: data.name || pDoc.id,
                action: 'subscription_auto_expired',
                actorUid: 'system_scheduler',
                actorEmail: 'system@medicalzen.internal',
                before: { subscriptionStatus: data.subscriptionStatus },
                after: { subscriptionStatus: 'expired', membershipExpiresAt: res.expiresAtIso },
                createdAt: nowVal,
            });
            await batch.commit();
            expiredCount++;
        }
    }
    return { expiredCount };
}
