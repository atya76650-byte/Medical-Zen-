import { normalizeInvoicePrefix } from './canonicalOwner.ts';
import { getFinancialYear } from './rules.ts';
import { resolvePharmacyEntitlement } from './subscription.ts';
import type { LedgerPaymentMode, OperatingExpenseCategory } from '../types/pharmacy.ts';

export const ALLOWED_EXPENSE_CATEGORIES: ReadonlySet<OperatingExpenseCategory> = new Set([
  'rent',
  'salaries',
  'utilities',
  'logistics',
  'maintenance',
  'software',
  'marketing',
  'misc',
]);

export const ALLOWED_EXPENSE_PAYMENT_MODES: ReadonlySet<LedgerPaymentMode> = new Set([
  'cash',
  'upi',
  'card',
  'bank_transfer',
]);

export interface NormalizeOperatingExpenseInput {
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

export interface NormalizedOperatingExpenseInput {
  pharmacyId: string;
  branchId: string | null;
  expenseDate: string;
  category: OperatingExpenseCategory;
  description: string;
  vendorName: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo: string | null;
  idempotencyKey: string;
  expenseId: string;
}

export function buildOperatingExpenseDocId(pharmacyId: string, idempotencyKey: string): string {
  const cleanPharmacyId = String(pharmacyId || '').trim();
  const cleanKey = String(idempotencyKey || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  const maxKeyLen = Math.max(8, 128 - cleanPharmacyId.length - 1);
  return `${cleanPharmacyId}_${cleanKey.slice(0, maxKeyLen)}`;
}

export function normalizeOperatingExpenseInput(
  input: NormalizeOperatingExpenseInput
): NormalizedOperatingExpenseInput {
  const pharmacyId = String(input.pharmacyId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    throw new Error('Invalid pharmacy identifier.');
  }

  const branchId = input.branchId ? String(input.branchId).trim() : null;
  if (branchId && !/^[a-zA-Z0-9_-]{1,128}$/.test(branchId)) {
    throw new Error('Invalid branch identifier.');
  }

  const expenseDate = String(input.expenseDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
    throw new Error('Expense date must be in YYYY-MM-DD format.');
  }

  if (!ALLOWED_EXPENSE_CATEGORIES.has(input.category)) {
    throw new Error('Invalid operating expense category.');
  }

  const description = String(input.description || '').trim();
  if (description.length < 2 || description.length > 200) {
    throw new Error('Expense description must be between 2 and 200 characters.');
  }

  const rawVendor = input.vendorName ? String(input.vendorName).trim().slice(0, 120) : '';
  const vendorName = rawVendor || null;

  const amountPaise = Math.round(Number(input.amountPaise));
  if (!Number.isFinite(amountPaise) || amountPaise <= 0 || amountPaise > 1_000_000_000) {
    throw new Error('Expense amount must be a positive amount up to ₹1,00,00,000.');
  }

  if (!ALLOWED_EXPENSE_PAYMENT_MODES.has(input.paymentMode)) {
    throw new Error('Invalid payment mode. Choose Cash, UPI, Card, or Bank Transfer.');
  }

  const rawRef = input.referenceNo ? String(input.referenceNo).trim().slice(0, 80) : '';
  const referenceNo = rawRef || null;

  const rawKey = String(input.idempotencyKey || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (rawKey.length < 8) {
    throw new Error('Invalid request key.');
  }
  const maxKeyLen = Math.max(8, 128 - pharmacyId.length - 1);
  const idempotencyKey = rawKey.slice(0, maxKeyLen);
  const expenseId = `${pharmacyId}_${idempotencyKey}`;

  return {
    pharmacyId,
    branchId: branchId || null,
    expenseDate,
    category: input.category,
    description,
    vendorName,
    amountPaise,
    paymentMode: input.paymentMode,
    referenceNo,
    idempotencyKey,
    expenseId,
  };
}

export interface OperatingExpenseTxPlan {
  voucherNumber: string;
  nextExpenseSeq: number;
}

export function computeOperatingExpensePlan(params: {
  member: { status?: string; role?: string } | null;
  pharmacy: {
    subscriptionStatus?: string | null;
    membershipExpiresAt?: unknown;
    trialEndsAt?: unknown;
    gracePeriodEndsAt?: unknown;
    invoicePrefix?: string;
    nextExpenseSeq?: number | null;
  } | null;
  nowMs?: number;
}): OperatingExpenseTxPlan {
  const { member, pharmacy } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!member || member.status !== 'active' || member.role !== 'owner') {
    throw new Error('Only the active Pharmacy Owner can record operating expenses.');
  }
  if (!pharmacy) {
    throw new Error('Pharmacy workspace record was not found.');
  }

  const access = resolvePharmacyEntitlement(pharmacy, nowMs);
  if (!access.isOperational) {
    throw new Error(access.denialReason || 'Active pharmacy subscription is required to record expenses.');
  }

  const expSeq =
    typeof pharmacy.nextExpenseSeq === 'number' &&
    Number.isInteger(pharmacy.nextExpenseSeq) &&
    pharmacy.nextExpenseSeq >= 1
      ? pharmacy.nextExpenseSeq
      : 1;
  const nextExpenseSeq = expSeq + 1;
  const prefix = normalizeInvoicePrefix(pharmacy.invoicePrefix || 'MZ');
  const finYear = getFinancialYear(new Date(nowMs));
  const voucherNumber = `${prefix}/EXP/${finYear}/${String(expSeq).padStart(5, '0')}`;

  return {
    voucherNumber,
    nextExpenseSeq,
  };
}

export function validateVoidOperatingExpensePlan(params: {
  member: { status?: string; role?: string } | null;
  pharmacy: {
    subscriptionStatus?: string | null;
    membershipExpiresAt?: unknown;
    trialEndsAt?: unknown;
    gracePeriodEndsAt?: unknown;
  } | null;
  expense: {
    pharmacyId?: string;
    status?: string;
  } | null;
  expectedPharmacyId: string;
  voidReason: string;
  nowMs?: number;
}): { cleanReason: string; alreadyVoided: boolean } {
  const { member, pharmacy, expense, expectedPharmacyId, voidReason } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!member || member.status !== 'active' || member.role !== 'owner') {
    throw new Error('Only the active Pharmacy Owner can void operating expenses.');
  }
  if (!pharmacy) {
    throw new Error('Pharmacy workspace record was not found.');
  }
  const access = resolvePharmacyEntitlement(pharmacy, nowMs);
  if (!access.isOperational) {
    throw new Error(access.denialReason || 'Active pharmacy subscription is required to void expenses.');
  }

  const cleanReason = String(voidReason || '').trim();
  if (cleanReason.length < 3 || cleanReason.length > 200) {
    throw new Error('Void reason must be between 3 and 200 characters.');
  }

  if (!expense) {
    throw new Error('Operating expense voucher not found.');
  }
  if (expense.pharmacyId !== expectedPharmacyId) {
    throw new Error('Operating expense belongs to another pharmacy.');
  }

  return {
    cleanReason,
    alreadyVoided: expense.status === 'voided',
  };
}
