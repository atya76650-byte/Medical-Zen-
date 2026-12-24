import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../firebase.ts';
import type {
  AdminPharmacyRecord,
  MembershipHistoryEntry,
  PlatformAuditLog,
  SubscriptionPaymentStatus,
  SubscriptionPlanId,
  SubscriptionStatus,
  UserProfile,
} from '../../types/pharmacy.ts';
import {
  computeAdminMembershipTransition,
  normalizePlanId,
  normalizeSubscriptionStatus,
  normalizeTimestampToIso,
  resolvePharmacyEntitlement,
  type EffectiveSubscriptionStatus,
  type SubscriptionAdminAction,
} from '../../domain/subscription.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import { normalizeDocData } from './firestoreSerialization.ts';

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

function mapPharmacyDocToAdminRecord(
  docId: string,
  raw: Record<string, any>,
  stats?: {
    activeMemberCount?: number;
    ownerEmailFallback?: string | null;
    branchCount?: number;
  }
): AdminPharmacyRecord {
  const data = normalizeDocData(docId, raw, 'pharmacyId') as Record<string, any>;
  const evaluation = resolvePharmacyEntitlement(data);
  const rawPaymentStatus = String(data.paymentStatus || '').toLowerCase();
  const paymentStatus: SubscriptionPaymentStatus =
    rawPaymentStatus === 'paid' ||
    rawPaymentStatus === 'pending' ||
    rawPaymentStatus === 'complimentary' ||
    rawPaymentStatus === 'overdue' ||
    rawPaymentStatus === 'refunded' ||
    rawPaymentStatus === 'trial'
      ? rawPaymentStatus
      : evaluation.rawStatus === 'active'
      ? 'paid'
      : 'trial';

  return {
    pharmacyId: String(data.pharmacyId || docId),
    name: String(data.name || 'Unnamed Pharmacy'),
    ownerUid: String(data.ownerUid || ''),
    ownerEmail:
      typeof data.ownerEmail === 'string'
        ? data.ownerEmail
        : stats?.ownerEmailFallback || null,
    phone: String(data.phone || ''),
    city: String(data.city || ''),
    state: String(data.state || ''),
    gstin: typeof data.gstin === 'string' ? data.gstin : null,
    subscriptionStatus: normalizeSubscriptionStatus(data.subscriptionStatus),
    effectiveStatus: evaluation.effectiveStatus,
    planId: normalizePlanId(data.planId, data.subscriptionStatus),
    paymentStatus,
    membershipStartAt:
      normalizeTimestampToIso(data.membershipStartAt) ||
      normalizeTimestampToIso(data.createdAt),
    membershipExpiresAt: evaluation.expiresAtIso,
    trialEndsAt: normalizeTimestampToIso(data.trialEndsAt),
    approvedByUid: typeof data.approvedByUid === 'string' ? data.approvedByUid : null,
    approvedAt: normalizeTimestampToIso(data.approvedAt),
    suspendedReason: typeof data.suspendedReason === 'string' ? data.suspendedReason : null,
    adminNotes: typeof data.adminNotes === 'string' ? data.adminNotes : '',
    activeMemberCount:
      typeof stats?.activeMemberCount === 'number'
        ? stats.activeMemberCount
        : typeof data.activeMemberCount === 'number'
        ? data.activeMemberCount
        : 0,
    branchCount:
      typeof stats?.branchCount === 'number'
        ? stats.branchCount
        : typeof data.branchCount === 'number'
        ? data.branchCount
        : 0,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : null,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
  };
}

function buildAdminFallbackDeniedError(resource: string): BackendCallError {
  return new BackendCallError(
    'permission-denied',
    `Access to "${resource}" was denied by Firestore rules. Verify your account has an /admins/{uid} document and updated firestore.rules are deployed.`
  );
}

export async function adminCheckStatusRemote(): Promise<{ isPlatformAdmin: boolean }> {
  return callBackend<Record<string, never>, { isPlatformAdmin: boolean }>(
    'adminCheckStatus',
    {},
    { silent: true }
  );
}

export interface AdminListPharmaciesParams {
  search?: string;
  statusFilter?: EffectiveSubscriptionStatus | 'all';
  planFilter?: SubscriptionPlanId | 'all';
  limit?: number;
}

export async function adminListPharmaciesRemote(
  params: AdminListPharmaciesParams = {}
): Promise<{ pharmacies: AdminPharmacyRecord[]; totalCount: number }> {
  try {
    return await callBackend<
      AdminListPharmaciesParams,
      { pharmacies: AdminPharmacyRecord[]; totalCount: number }
    >('adminListPharmacies', params, { silent: true });
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;
    try {
      const [pharmaciesSnap, membershipsSnap, branchesSnap] = await Promise.all([
        getDocs(query(collection(db, 'pharmacies'), limit(params.limit || 200))),
        getDocs(
          query(collection(db, 'memberships'), where('status', '==', 'active'), limit(1000))
        ),
        getDocs(
          query(collection(db, 'branches'), where('status', '==', 'active'), limit(1000))
        ),
      ]);

      const memberCounts = new Map<string, number>();
      const ownerEmailByPharmacy = new Map<string, string>();
      for (const mDoc of membershipsSnap.docs) {
        const m = mDoc.data();
        if (typeof m.pharmacyId !== 'string' || !m.pharmacyId) continue;
        memberCounts.set(m.pharmacyId, (memberCounts.get(m.pharmacyId) || 0) + 1);
        if (m.role === 'owner' && typeof m.email === 'string' && !ownerEmailByPharmacy.has(m.pharmacyId)) {
          ownerEmailByPharmacy.set(m.pharmacyId, m.email);
        }
      }

      const branchCounts = new Map<string, number>();
      for (const bDoc of branchesSnap.docs) {
        const b = bDoc.data();
        if (typeof b.pharmacyId !== 'string' || !b.pharmacyId) continue;
        branchCounts.set(b.pharmacyId, (branchCounts.get(b.pharmacyId) || 0) + 1);
      }

      const pharmacies = pharmaciesSnap.docs
        .map((d) =>
          mapPharmacyDocToAdminRecord(d.id, d.data() as Record<string, any>, {
            activeMemberCount: memberCounts.get(d.id) || 0,
            ownerEmailFallback: ownerEmailByPharmacy.get(d.id) || null,
            branchCount: branchCounts.get(d.id) || 0,
          })
        )
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

      return { pharmacies, totalCount: pharmacies.length };
    } catch (fsErr: any) {
      if (String(fsErr?.code || '').includes('permission-denied')) {
        throw buildAdminFallbackDeniedError('pharmacies');
      }
      throw err;
    }
  }
}

export interface AdminPharmacyDetailsResponse {
  pharmacy: AdminPharmacyRecord;
  members: Array<{
    id: string;
    uid: string;
    email: string;
    role: 'owner' | 'pharmacist' | 'cashier';
    status: 'active' | 'removed';
    createdAt: string | null;
  }>;
  membershipHistory: MembershipHistoryEntry[];
  auditLogs: PlatformAuditLog[];
}

export async function adminGetPharmacyDetailsRemote(
  pharmacyId: string
): Promise<AdminPharmacyDetailsResponse> {
  try {
    return await callBackend<{ pharmacyId: string }, AdminPharmacyDetailsResponse>(
      'adminGetPharmacyDetails',
      { pharmacyId },
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;
    try {
      const [pharmacySnap, membersSnap, branchesSnap, historySnap] = await Promise.all([
        getDoc(doc(db, 'pharmacies', pharmacyId)),
        getDocs(query(collection(db, 'memberships'), where('pharmacyId', '==', pharmacyId), limit(200))),
        getDocs(query(collection(db, 'branches'), where('pharmacyId', '==', pharmacyId), limit(100))),
        getDocs(query(collection(db, 'pharmacies', pharmacyId, 'membershipHistory'), limit(100))),
      ]);
      if (!pharmacySnap.exists()) {
        throw new BackendCallError('not-found', 'Pharmacy record not found.');
      }

      const members = membersSnap.docs
        .map((d) => {
          const normalized = normalizeDocData(d.id, d.data(), 'id', { forceDocId: true }) as Record<string, any>;
          return {
            id: d.id,
            uid: String(normalized.uid || ''),
            email: String(normalized.email || ''),
            role: (normalized.role === 'owner' ||
            normalized.role === 'pharmacist' ||
            normalized.role === 'cashier'
              ? normalized.role
              : 'cashier') as 'owner' | 'pharmacist' | 'cashier',
            status: (normalized.status === 'removed' ? 'removed' : 'active') as
              | 'active'
              | 'removed',
            createdAt: typeof normalized.createdAt === 'string' ? normalized.createdAt : null,
          };
        })
        .sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : a.email.localeCompare(b.email)));

      const activeMembers = members.filter((m) => m.status === 'active');
      const ownerMem = activeMembers.find((m) => m.role === 'owner');
      const activeBranches = branchesSnap.docs.filter((d) => d.data().status === 'active').length;

      const membershipHistory = historySnap.docs
        .map((d) => normalizeDocData(d.id, d.data(), 'eventId') as unknown as MembershipHistoryEntry)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

      let auditLogs: PlatformAuditLog[] = [];
      try {
        const logsSnap = await getDocs(
          query(collection(db, 'platformAuditLogs'), where('pharmacyId', '==', pharmacyId), limit(100))
        );
        auditLogs = logsSnap.docs
          .map((d) => normalizeDocData(d.id, d.data(), 'logId') as unknown as PlatformAuditLog)
          .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      } catch {
        // Safe fallback for permission-denied on audit logs
      }

      return {
        pharmacy: mapPharmacyDocToAdminRecord(
          pharmacySnap.id,
          pharmacySnap.data() as Record<string, any>,
          {
            activeMemberCount: activeMembers.length,
            ownerEmailFallback: ownerMem?.email || null,
            branchCount: activeBranches,
          }
        ),
        members,
        membershipHistory,
        auditLogs,
      };
    } catch (fsErr: any) {
      if (fsErr instanceof BackendCallError) throw fsErr;
      if (String(fsErr?.code || '').includes('permission-denied')) {
        throw buildAdminFallbackDeniedError(`pharmacies/${pharmacyId}`);
      }
      throw err;
    }
  }
}

export interface AdminUpdateMembershipPayload {
  pharmacyId: string;
  action: SubscriptionAdminAction;
  planId?: SubscriptionPlanId;
  membershipStartAt?: string | null;
  membershipExpiresAt?: string | null;
  paymentStatus?: SubscriptionPaymentStatus;
  paymentAmountPaise?: number | null;
  paymentReference?: string | null;
  reason?: string | null;
  adminNotes?: string | null;
}

export interface AdminUpdateMembershipResponse {
  success: true;
  pharmacyId: string;
  subscriptionStatus: SubscriptionStatus;
  planId: SubscriptionPlanId;
  membershipStartAt: string | null;
  membershipExpiresAt: string | null;
  historyEventId: string;
  auditLogId: string;
}

export async function adminUpdatePharmacyMembershipRemote(
  payload: AdminUpdateMembershipPayload
): Promise<AdminUpdateMembershipResponse> {
  try {
    return await callBackend<AdminUpdateMembershipPayload, AdminUpdateMembershipResponse>(
      'adminUpdatePharmacyMembership',
      payload,
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;

    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.emailVerified) {
      throw new BackendCallError('unauthenticated', 'A verified Platform Admin account is required.');
    }
    const actorUid = currentUser.uid;
    const actorEmail = (currentUser.email || '').toLowerCase();

    try {
      return await runTransaction(db, async (tx) => {
        const adminSnap = await tx.get(doc(db, 'admins', actorUid));
        if (!adminSnap.exists()) {
          throw new BackendCallError(
            'permission-denied',
            'Platform Super Admin authorization is required for this operation.'
          );
        }

        const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
        const pharmacySnap = await tx.get(pharmacyRef);
        if (!pharmacySnap.exists()) {
          throw new BackendCallError('not-found', 'Pharmacy not found.');
        }

        const before = pharmacySnap.data() as Record<string, any>;
        const transition = computeAdminMembershipTransition(before, payload);
        const nowVal = serverTimestamp();

        const pharmacyPatch: Record<string, any> = {
          subscriptionStatus: transition.nextStatus,
          planId: transition.nextPlan,
          paymentStatus: transition.nextPaymentStatus,
          membershipStartAt:
            transition.nextStartMs !== null ? Timestamp.fromMillis(transition.nextStartMs) : null,
          membershipExpiresAt:
            transition.nextExpiryMs !== null ? Timestamp.fromMillis(transition.nextExpiryMs) : null,
          suspendedReason: transition.nextSuspendedReason,
          adminNotes: transition.nextAdminNotes,
          updatedAt: nowVal,
        };

        if (transition.shouldStampApproval) {
          pharmacyPatch.approvedByUid = actorUid;
          pharmacyPatch.approvedAt = nowVal;
        }
        if (transition.shouldUpdateTrialEndsAt && transition.nextExpiryMs !== null) {
          pharmacyPatch.trialEndsAt = Timestamp.fromMillis(transition.nextExpiryMs);
        }

        const historyRef = doc(
          collection(db, 'pharmacies', payload.pharmacyId, 'membershipHistory')
        );
        const historyRecord = {
          eventId: historyRef.id,
          pharmacyId: payload.pharmacyId,
          action: payload.action,
          previousStatus: transition.prevStatus,
          newStatus: transition.nextStatus,
          previousPlanId: transition.prevPlan,
          newPlanId: transition.nextPlan,
          paymentStatus: transition.nextPaymentStatus,
          paymentAmountPaise: payload.paymentAmountPaise ?? null,
          paymentReference: payload.paymentReference ?? null,
          membershipStartAt: transition.nextStartIso,
          membershipExpiresAt: transition.nextExpiryIso,
          reason: payload.reason ?? null,
          notes: payload.adminNotes ?? null,
          actorUid,
          actorEmail,
          createdAt: nowVal,
        };

        const auditRef = doc(collection(db, 'platformAuditLogs'));
        const auditRecord = {
          logId: auditRef.id,
          pharmacyId: payload.pharmacyId,
          pharmacyName: String(before.name || payload.pharmacyId).slice(0, 160),
          action: `subscription_${payload.action}`,
          actorUid,
          actorEmail,
          before: {
            subscriptionStatus: transition.prevStatus,
            planId: transition.prevPlan,
            paymentStatus: transition.prevPaymentStatus,
            membershipStartAt: transition.prevStartIso,
            membershipExpiresAt: transition.prevExpiryIso,
            suspendedReason: transition.prevSuspendedReason,
          },
          after: {
            subscriptionStatus: transition.nextStatus,
            planId: transition.nextPlan,
            paymentStatus: transition.nextPaymentStatus,
            membershipStartAt: transition.nextStartIso,
            membershipExpiresAt: transition.nextExpiryIso,
            suspendedReason: transition.nextSuspendedReason,
            paymentAmountPaise: payload.paymentAmountPaise ?? null,
            paymentReference: payload.paymentReference ?? null,
          },
          reason: payload.reason ?? null,
          notes: payload.adminNotes ?? null,
          createdAt: nowVal,
        };

        tx.update(pharmacyRef, pharmacyPatch);
        tx.set(historyRef, historyRecord);
        tx.set(auditRef, auditRecord);

        return {
          success: true as const,
          pharmacyId: payload.pharmacyId,
          subscriptionStatus: transition.nextStatus,
          planId: transition.nextPlan,
          membershipStartAt: transition.nextStartIso,
          membershipExpiresAt: transition.nextExpiryIso,
          historyEventId: historyRef.id,
          auditLogId: auditRef.id,
        };
      });
    } catch (fsErr: any) {
      if (fsErr instanceof BackendCallError) throw fsErr;
      if (String(fsErr?.code || '').includes('permission-denied')) {
        throw buildAdminFallbackDeniedError(`pharmacies/${payload.pharmacyId}`);
      }
      throw new BackendCallError(
        'failed-precondition',
        fsErr?.message || 'Unable to update pharmacy subscription.'
      );
    }
  }
}

export async function adminListPlatformAuditLogsRemote(): Promise<{
  logs: PlatformAuditLog[];
}> {
  try {
    return await callBackend<Record<string, never>, { logs: PlatformAuditLog[] }>(
      'adminListPlatformAuditLogs',
      {},
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;
    try {
      const snap = await getDocs(query(collection(db, 'platformAuditLogs'), limit(200)));
      const logs = snap.docs
        .map((d) => normalizeDocData(d.id, d.data(), 'logId') as unknown as PlatformAuditLog)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      return { logs };
    } catch (fsErr: any) {
      if (String(fsErr?.code || '').includes('permission-denied')) {
        return { logs: [] };
      }
      throw err;
    }
  }
}

export async function adminListUsersRemote(): Promise<{
  users: UserProfile[];
}> {
  try {
    return await callBackend<Record<string, never>, { users: UserProfile[] }>(
      'adminListUsers',
      {},
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;
    try {
      const snap = await getDocs(query(collection(db, 'users'), limit(200)));
      const users = snap.docs
        .map((d) => {
          const data = normalizeDocData(d.id, d.data(), 'uid') as Record<string, any>;
          return {
            uid: String(data.uid || d.id),
            email: String(data.email || ''),
            emailVerified: Boolean(data.emailVerified),
            displayName: typeof data.displayName === 'string' ? data.displayName : null,
            photoURL: typeof data.photoURL === 'string' ? data.photoURL : null,
            providerIds: Array.isArray(data.providerIds)
              ? data.providerIds.filter((p): p is string => typeof p === 'string')
              : [],
            activePharmacyId:
              typeof data.activePharmacyId === 'string' ? data.activePharmacyId : null,
            activeRole:
              data.activeRole === 'owner' ||
              data.activeRole === 'pharmacist' ||
              data.activeRole === 'cashier'
                ? data.activeRole
                : null,
            createdAt: typeof data.createdAt === 'string' ? data.createdAt : null,
            updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
            lastLoginAt: typeof data.lastLoginAt === 'string' ? data.lastLoginAt : null,
          } satisfies UserProfile;
        })
        .sort((a, b) =>
          (b.lastLoginAt || b.createdAt || '').localeCompare(a.lastLoginAt || a.createdAt || '')
        );
      return { users };
    } catch (fsErr: any) {
      if (String(fsErr?.code || '').includes('permission-denied')) {
        return { users: [] };
      }
      throw err;
    }
  }
}

export interface PharmacySubscriptionStatusResponse {
  pharmacyId: string;
  name: string;
  subscriptionStatus: SubscriptionStatus;
  effectiveStatus: EffectiveSubscriptionStatus;
  isOperational: boolean;
  planId: SubscriptionPlanId;
  paymentStatus: SubscriptionPaymentStatus;
  membershipStartAt: string | null;
  membershipExpiresAt: string | null;
  suspendedReason: string | null;
  history: MembershipHistoryEntry[];
}

export async function getPharmacySubscriptionStatusRemote(
  pharmacyId: string
): Promise<PharmacySubscriptionStatusResponse> {
  try {
    return await callBackend<{ pharmacyId: string }, PharmacySubscriptionStatusResponse>(
      'getPharmacySubscriptionStatus',
      { pharmacyId },
      { silent: true }
    );
  } catch (err) {
    if (!isFunctionUnavailableError(err)) throw err;
    try {
      const pharmacyRef = doc(db, 'pharmacies', pharmacyId);
      const pharmacySnap = await getDoc(pharmacyRef);
      if (!pharmacySnap.exists()) {
        throw new BackendCallError('not-found', 'Pharmacy not found.');
      }
      const raw = normalizeDocData(pharmacySnap.id, pharmacySnap.data(), 'pharmacyId') as Record<string, any>;
      const evaluation = resolvePharmacyEntitlement(raw);
      const rawPaymentStatus = String(raw.paymentStatus || '').toLowerCase();
      const paymentStatus: SubscriptionPaymentStatus =
        rawPaymentStatus === 'paid' ||
        rawPaymentStatus === 'pending' ||
        rawPaymentStatus === 'complimentary' ||
        rawPaymentStatus === 'overdue' ||
        rawPaymentStatus === 'refunded' ||
        rawPaymentStatus === 'trial'
          ? (rawPaymentStatus as SubscriptionPaymentStatus)
          : evaluation.rawStatus === 'active'
          ? 'paid'
          : 'trial';

      let history: MembershipHistoryEntry[] = [];
      try {
        const historySnap = await getDocs(
          query(
            collection(db, 'pharmacies', pharmacyId, 'membershipHistory'),
            orderBy('createdAt', 'desc'),
            limit(50)
          )
        );
        history = historySnap.docs.map((d) => {
          const h = normalizeDocData(d.id, d.data(), 'eventId') as Record<string, any>;
          return {
            eventId: String(h.eventId || d.id),
            pharmacyId: String(h.pharmacyId || pharmacyId),
            action: String(h.action || 'activate'),
            previousStatus: h.previousStatus ? String(h.previousStatus) : '',
            newStatus: String(h.newStatus || 'active'),
            previousPlanId: h.previousPlanId ? String(h.previousPlanId) : undefined,
            newPlanId: h.newPlanId ? String(h.newPlanId) : undefined,
            paymentStatus: h.paymentStatus ? String(h.paymentStatus) : undefined,
            paymentAmountPaise: typeof h.paymentAmountPaise === 'number' ? h.paymentAmountPaise : null,
            paymentReference: typeof h.paymentReference === 'string' ? h.paymentReference : null,
            membershipStartAt: typeof h.membershipStartAt === 'string' ? h.membershipStartAt : null,
            membershipExpiresAt: typeof h.membershipExpiresAt === 'string' ? h.membershipExpiresAt : null,
            reason: typeof h.reason === 'string' ? h.reason : null,
            notes: typeof h.notes === 'string' ? h.notes : null,
            actorUid: typeof h.actorUid === 'string' ? h.actorUid : undefined,
            createdAt: typeof h.createdAt === 'string' ? h.createdAt : new Date().toISOString(),
          } satisfies MembershipHistoryEntry;
        });
      } catch {
        try {
          const historySnap = await getDocs(
            query(collection(db, 'pharmacies', pharmacyId, 'membershipHistory'), limit(50))
          );
          history = historySnap.docs
            .map((d) => {
              const h = normalizeDocData(d.id, d.data(), 'eventId') as Record<string, any>;
              return {
                eventId: String(h.eventId || d.id),
                pharmacyId: String(h.pharmacyId || pharmacyId),
                action: String(h.action || 'activate'),
                previousStatus: h.previousStatus ? String(h.previousStatus) : '',
                newStatus: String(h.newStatus || 'active'),
                previousPlanId: h.previousPlanId ? String(h.previousPlanId) : undefined,
                newPlanId: h.newPlanId ? String(h.newPlanId) : undefined,
                paymentStatus: h.paymentStatus ? String(h.paymentStatus) : undefined,
                paymentAmountPaise: typeof h.paymentAmountPaise === 'number' ? h.paymentAmountPaise : null,
                paymentReference: typeof h.paymentReference === 'string' ? h.paymentReference : null,
                membershipStartAt: typeof h.membershipStartAt === 'string' ? h.membershipStartAt : null,
                membershipExpiresAt: typeof h.membershipExpiresAt === 'string' ? h.membershipExpiresAt : null,
                reason: typeof h.reason === 'string' ? h.reason : null,
                notes: typeof h.notes === 'string' ? h.notes : null,
                actorUid: typeof h.actorUid === 'string' ? h.actorUid : undefined,
                createdAt: typeof h.createdAt === 'string' ? h.createdAt : new Date().toISOString(),
              } satisfies MembershipHistoryEntry;
            })
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        } catch {
          history = [];
        }
      }

      return {
        pharmacyId: String(raw.pharmacyId || pharmacyId),
        name: String(raw.name || pharmacyId),
        subscriptionStatus: normalizeSubscriptionStatus(raw.subscriptionStatus),
        effectiveStatus: evaluation.effectiveStatus,
        isOperational: evaluation.isOperational,
        planId: normalizePlanId(raw.planId, raw.subscriptionStatus),
        paymentStatus,
        membershipStartAt:
          normalizeTimestampToIso(raw.membershipStartAt) ||
          normalizeTimestampToIso(raw.createdAt),
        membershipExpiresAt: evaluation.expiresAtIso,
        suspendedReason: typeof raw.suspendedReason === 'string' ? raw.suspendedReason : null,
        history,
      };
    } catch (fsErr: any) {
      if (fsErr instanceof BackendCallError) throw fsErr;
      if (String(fsErr?.code || '').includes('permission-denied')) {
        throw new BackendCallError('permission-denied', 'You do not have access to this pharmacy.');
      }
      throw err;
    }
  }
}

