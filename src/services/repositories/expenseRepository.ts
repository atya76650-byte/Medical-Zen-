import {
  collection,
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { auth, db } from '../../firebase.ts';
import { getCanonicalMembershipId } from '../../domain/canonicalOwner.ts';
import {
  computeOperatingExpensePlan,
  normalizeOperatingExpenseInput,
  validateVoidOperatingExpensePlan,
} from '../../domain/operatingExpensePlan.ts';
import { diagnosePharmacyFirestoreWriteBlock } from '../../domain/subscription.ts';
import type {
  LedgerPaymentMode,
  OperatingExpense,
  OperatingExpenseCategory,
} from '../../types/pharmacy.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import { subscribeAllByPharmacy, type FirestoreSyncError } from './firestoreUtils.ts';
import { compareByFieldWithIdTieBreak } from '../../domain/pagination.ts';

export interface RecordOperatingExpensePayload {
  pharmacyId: string;
  branchId?: string | null;
  expenseDate: string;
  category: OperatingExpenseCategory;
  description: string;
  vendorName?: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo?: string | null;
  idempotencyKey: string;
}

export interface VoidOperatingExpensePayload {
  pharmacyId: string;
  expenseId: string;
  voidReason: string;
}

export function subscribeOperatingExpenses(
  pharmacyId: string,
  onData: (expenses: OperatingExpense[]) => void,
  onError: (err: FirestoreSyncError) => void
): () => void {
  return subscribeAllByPharmacy<OperatingExpense & Record<string, unknown>>(
    'operatingExpenses',
    pharmacyId,
    'expenseId',
    onData,
    onError,
    {
      pageSize: 500,
      sort: (rows) =>
        [...rows].sort((a, b) =>
          compareByFieldWithIdTieBreak(
            a,
            b,
            (x) => x.expenseDate || x.createdAt || '',
            (x) => x.expenseId,
            'desc'
          )
        ),
    }
  );
}

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

async function mapExpenseFallbackError(
  err: unknown,
  actionLabel: string,
  pharmacyId: string,
  uid: string,
  email?: string | null
): Promise<BackendCallError> {
  if (err instanceof BackendCallError) return err;
  const code = String((err as any)?.code || '');
  if (code.includes('permission-denied')) {
    try {
      const [pSnap, mSnap] = await Promise.all([
        getDoc(doc(db, 'pharmacies', pharmacyId)),
        getDoc(doc(db, 'memberships', getCanonicalMembershipId(pharmacyId, uid))),
      ]);
      const diagnosticMessage = diagnosePharmacyFirestoreWriteBlock({
        actionLabel,
        actorUid: uid,
        actorEmail: email ?? null,
        rawPharmacy: pSnap.exists() ? (pSnap.data() as Record<string, unknown>) : null,
        rawMembership: mSnap.exists() ? (mSnap.data() as Record<string, unknown>) : null,
        requireOperationalPlan: true,
      });
      return new BackendCallError('permission-denied', diagnosticMessage);
    } catch {
      return new BackendCallError(
        'permission-denied',
        `Permission denied while saving ${actionLabel}. Confirm you are signed in as the verified Pharmacy Owner with an active plan.`
      );
    }
  }
  const message =
    err instanceof Error && err.message
      ? err.message
      : `Unable to save ${actionLabel} right now. Please check your connection and try again.`;
  return new BackendCallError('invalid-argument', message);
}

export async function recordOperatingExpenseRemote(
  payload: RecordOperatingExpensePayload
): Promise<{
  success: boolean;
  expenseId: string;
  voucherNumber: string;
  amountPaise: number;
}> {
  let normalized: ReturnType<typeof normalizeOperatingExpenseInput>;
  try {
    normalized = normalizeOperatingExpenseInput(payload);
  } catch (err) {
    throw new BackendCallError(
      'invalid-argument',
      err instanceof Error ? err.message : 'Invalid operating expense details.'
    );
  }

  try {
    return await callBackend<
      RecordOperatingExpensePayload,
      { success: boolean; expenseId: string; voucherNumber: string; amountPaise: number }
    >('recordOperatingExpense', payload, { silent: true });
  } catch (err) {
    if (!isFunctionUnavailableError(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError('unauthenticated', 'Please sign in with a verified Google account.');
    }

    try {
      return await runTransaction(db, async (tx) => {
        const memRef = doc(db, 'memberships', getCanonicalMembershipId(normalized.pharmacyId, user.uid));
        const pharmacyRef = doc(db, 'pharmacies', normalized.pharmacyId);
        const expenseRef = doc(db, 'operatingExpenses', normalized.expenseId);

        const [memSnap, pharmacySnap, expenseSnap] = await Promise.all([
          tx.get(memRef),
          tx.get(pharmacyRef),
          tx.get(expenseRef),
        ]);

        if (expenseSnap.exists()) {
          const prev = expenseSnap.data() as Record<string, unknown>;
          return {
            success: true,
            expenseId: normalized.expenseId,
            voucherNumber:
              typeof prev.voucherNumber === 'string'
                ? prev.voucherNumber
                : normalized.expenseId,
            amountPaise:
              typeof prev.amountPaise === 'number'
                ? prev.amountPaise
                : normalized.amountPaise,
          };
        }

        const plan = computeOperatingExpensePlan({
          member: memSnap.exists()
            ? (memSnap.data() as { status?: string; role?: string })
            : null,
          pharmacy: pharmacySnap.exists()
            ? (pharmacySnap.data() as {
                subscriptionStatus?: string | null;
                membershipExpiresAt?: unknown;
                trialEndsAt?: unknown;
                gracePeriodEndsAt?: unknown;
                invoicePrefix?: string;
                nextExpenseSeq?: number | null;
              })
            : null,
        });

        const now = serverTimestamp();

        tx.update(pharmacyRef, {
          nextExpenseSeq: plan.nextExpenseSeq,
          updatedAt: now,
        });

        tx.set(expenseRef, {
          expenseId: normalized.expenseId,
          pharmacyId: normalized.pharmacyId,
          branchId: normalized.branchId,
          expenseDate: normalized.expenseDate,
          category: normalized.category,
          description: normalized.description,
          vendorName: normalized.vendorName,
          amountPaise: normalized.amountPaise,
          paymentMode: normalized.paymentMode,
          referenceNo: normalized.referenceNo,
          voucherNumber: plan.voucherNumber,
          status: 'active',
          voidReason: null,
          idempotencyKey: normalized.idempotencyKey,
          createdAt: now,
          updatedAt: now,
          createdByUid: user.uid,
        });

        tx.set(doc(collection(db, 'auditLogs')), {
          pharmacyId: normalized.pharmacyId,
          actorUid: user.uid,
          action: 'record_operating_expense',
          entityType: 'operating_expense',
          entityId: normalized.expenseId,
          after: {
            voucherNumber: plan.voucherNumber,
            category: normalized.category,
            amountPaise: normalized.amountPaise,
            paymentMode: normalized.paymentMode,
            expenseDate: normalized.expenseDate,
          },
          createdAt: now,
        });

        return {
          success: true,
          expenseId: normalized.expenseId,
          voucherNumber: plan.voucherNumber,
          amountPaise: normalized.amountPaise,
        };
      });
    } catch (fallbackErr) {
      throw await mapExpenseFallbackError(
        fallbackErr,
        'operating expense',
        normalized.pharmacyId,
        user.uid,
        user.email
      );
    }
  }
}

export async function voidOperatingExpenseRemote(
  payload: VoidOperatingExpensePayload
): Promise<{ success: boolean; expenseId: string; status: 'voided' }> {
  const cleanReason = String(payload.voidReason || '').trim();
  if (cleanReason.length < 3 || cleanReason.length > 200) {
    throw new BackendCallError('invalid-argument', 'Void reason must be between 3 and 200 characters.');
  }

  try {
    return await callBackend<
      VoidOperatingExpensePayload,
      { success: boolean; expenseId: string; status: 'voided' }
    >('voidOperatingExpense', payload, { silent: true });
  } catch (err) {
    if (!isFunctionUnavailableError(err)) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError('unauthenticated', 'Please sign in with a verified Google account.');
    }

    try {
      return await runTransaction(db, async (tx) => {
        const memRef = doc(db, 'memberships', getCanonicalMembershipId(payload.pharmacyId, user.uid));
        const pharmacyRef = doc(db, 'pharmacies', payload.pharmacyId);
        const expenseRef = doc(db, 'operatingExpenses', payload.expenseId);

        const [memSnap, pharmacySnap, expenseSnap] = await Promise.all([
          tx.get(memRef),
          tx.get(pharmacyRef),
          tx.get(expenseRef),
        ]);

        const expData = expenseSnap.exists()
          ? (expenseSnap.data() as { pharmacyId?: string; status?: string; amountPaise?: number; voucherNumber?: string })
          : null;

        const plan = validateVoidOperatingExpensePlan({
          member: memSnap.exists()
            ? (memSnap.data() as { status?: string; role?: string })
            : null,
          pharmacy: pharmacySnap.exists()
            ? (pharmacySnap.data() as {
                subscriptionStatus?: string | null;
                membershipExpiresAt?: unknown;
                trialEndsAt?: unknown;
                gracePeriodEndsAt?: unknown;
              })
            : null,
          expense: expData,
          expectedPharmacyId: payload.pharmacyId,
          voidReason: cleanReason,
        });

        if (plan.alreadyVoided) {
          return {
            success: true,
            expenseId: payload.expenseId,
            status: 'voided' as const,
          };
        }

        const now = serverTimestamp();
        tx.update(expenseRef, {
          status: 'voided',
          voidReason: plan.cleanReason,
          updatedAt: now,
        });

        tx.set(doc(collection(db, 'auditLogs')), {
          pharmacyId: payload.pharmacyId,
          actorUid: user.uid,
          action: 'void_operating_expense',
          entityType: 'operating_expense',
          entityId: payload.expenseId,
          before: {
            status: expData?.status || 'active',
            amountPaise: expData?.amountPaise ?? 0,
            voucherNumber: expData?.voucherNumber || payload.expenseId,
          },
          after: {
            status: 'voided',
            voidReason: plan.cleanReason,
          },
          createdAt: now,
        });

        return {
          success: true,
          expenseId: payload.expenseId,
          status: 'voided' as const,
        };
      });
    } catch (fallbackErr) {
      throw await mapExpenseFallbackError(
        fallbackErr,
        'operating expense void',
        payload.pharmacyId,
        user.uid,
        user.email
      );
    }
  }
}
