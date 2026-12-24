import { collection, limit, query, where } from 'firebase/firestore';
import { db } from '../../firebase.ts';
import type {
  LedgerPaymentMode,
  OperatingExpense,
  OperatingExpenseCategory,
} from '../../types/pharmacy.ts';
import { BackendCallError, callBackend } from '../functionsClient.ts';
import { subscribeQuery, type FirestoreSyncError } from './firestoreUtils.ts';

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
  const q = query(
    collection(db, 'operatingExpenses'),
    where('pharmacyId', '==', pharmacyId),
    limit(500)
  );
  return subscribeQuery<OperatingExpense & Record<string, unknown>>(
    q,
    `operatingExpenses?pharmacyId=${pharmacyId}`,
    'expenseId',
    (rows) => {
      const sorted = [...rows].sort((a, b) =>
        (b.expenseDate || b.createdAt || '').localeCompare(a.expenseDate || a.createdAt || '')
      );
      onData(sorted);
    },
    onError
  );
}

function isFunctionUnavailableError(err: unknown): boolean {
  if (!(err instanceof BackendCallError)) return false;
  return err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable';
}

export async function recordOperatingExpenseRemote(
  payload: RecordOperatingExpensePayload
): Promise<{
  success: boolean;
  expenseId: string;
  voucherNumber: string;
  amountPaise: number;
}> {
  try {
    return await callBackend<
      RecordOperatingExpensePayload,
      { success: boolean; expenseId: string; voucherNumber: string; amountPaise: number }
    >('recordOperatingExpense', payload);
  } catch (err) {
    if (isFunctionUnavailableError(err)) {
      throw new BackendCallError(
        'unavailable',
        'Recording operating expenses requires the deployed Cloud Functions backend, which is not active on this Starter Tier environment. No expense was saved.'
      );
    }
    throw err;
  }
}

export async function voidOperatingExpenseRemote(
  payload: VoidOperatingExpensePayload
): Promise<{ success: boolean; expenseId: string; status: 'voided' }> {
  return callBackend<
    VoidOperatingExpensePayload,
    { success: boolean; expenseId: string; status: 'voided' }
  >('voidOperatingExpense', payload);
}
