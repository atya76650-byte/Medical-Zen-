import type { LedgerPaymentMode } from '../types/pharmacy.ts';
import { assertOperationalMembershipAndSubscription } from './accessControl.ts';
import { BackendCallError } from './callableErrors.ts';
import { getFinancialYear } from './rules.ts';

export interface CustomerPaymentInput {
  pharmacyId: string;
  branchId?: string | null;
  customerId: string;
  saleId?: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo?: string | null;
  notes?: string | null;
  selectedSaleIds?: string[];
  allocationStrategy?: 'fifo' | 'selected';
  idempotencyKey: string;
}

export interface CustomerPaymentAllocationResult {
  saleId: string;
  invoiceNumber: string;
  appliedPaise: number;
  remainingAfterPaise: number;
}

export interface OpenCreditSaleSnapshot {
  saleId: string;
  docId: string;
  pharmacyId?: string;
  customerId?: string | null;
  status?: string;
  invoiceNumber?: string;
  creditDuePaise?: number;
  creditPaidPaise?: number;
  creditRemainingPaise?: number;
  createdAt?: unknown;
}

export interface CustomerPaymentPlan {
  paymentId: string;
  ledgerEntryId: string;
  receiptNumber: string;
  nextReceiptSeq: number;
  paymentDate: string;
  newCreditBalancePaise: number;
  nextTotalRepaymentsPaise: number;
  settledFullDues: boolean;
  allocations: CustomerPaymentAllocationResult[];
  saleUpdates: Array<{
    docId: string;
    saleId: string;
    creditPaidPaise: number;
    creditRemainingPaise: number;
    paymentStatus: 'paid' | 'partial';
    settled: boolean;
  }>;
  resolvedSaleId: string | null;
  ledgerNotes: string | null;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_MODES: ReadonlySet<string> = new Set(['cash', 'upi', 'card', 'bank_transfer']);

function toEpochMs(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'object' && value !== null && 'toMillis' in value) {
    const fn = (value as { toMillis?: unknown }).toMillis;
    if (typeof fn === 'function') {
      const ms = fn.call(value);
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : 0;
    }
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function getKolkataDateStr(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

export function buildCustomerPaymentDocId(pharmacyId: string, idempotencyKey: string): string {
  const safeKey = idempotencyKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const trimmedKey = safeKey.length >= 8 ? safeKey.slice(0, 64) : `${safeKey}_payment`.slice(0, 64);
  return `${pharmacyId}_${trimmedKey}`;
}

export function normalizeCustomerPaymentInput(payload: CustomerPaymentInput): {
  pharmacyId: string;
  branchId: string | null;
  customerId: string;
  saleId: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo: string | null;
  notes: string | null;
  selectedSaleIds: string[];
  allocationStrategy: 'fifo' | 'selected';
  idempotencyKey: string;
} {
  if (!payload || !VALID_ID_RE.test(payload.pharmacyId || '')) {
    throw new BackendCallError('invalid-argument', 'Invalid pharmacy identifier.');
  }
  if (!VALID_ID_RE.test(payload.customerId || '')) {
    throw new BackendCallError('invalid-argument', 'Invalid customer identifier.');
  }
  if (payload.branchId && !VALID_ID_RE.test(payload.branchId)) {
    throw new BackendCallError('invalid-argument', 'Invalid branch identifier.');
  }
  if (payload.saleId && !VALID_ID_RE.test(payload.saleId)) {
    throw new BackendCallError('invalid-argument', 'Invalid invoice identifier.');
  }
  if (
    typeof payload.amountPaise !== 'number' ||
    !Number.isSafeInteger(payload.amountPaise) ||
    payload.amountPaise <= 0 ||
    payload.amountPaise > 1_000_000_000
  ) {
    throw new BackendCallError(
      'invalid-argument',
      'Payment amount must be a positive whole number of paise.'
    );
  }
  if (!VALID_MODES.has(payload.paymentMode)) {
    throw new BackendCallError('invalid-argument', 'Select a valid payment mode.');
  }
  const key = typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey.trim() : '';
  if (key.length < 8 || key.length > 128) {
    throw new BackendCallError('invalid-argument', 'Invalid payment idempotency key.');
  }
  const referenceNo =
    typeof payload.referenceNo === 'string' && payload.referenceNo.trim()
      ? payload.referenceNo.trim().slice(0, 80)
      : null;
  const notes =
    typeof payload.notes === 'string' && payload.notes.trim()
      ? payload.notes.trim().slice(0, 240)
      : null;
  const allocationStrategy =
    payload.allocationStrategy === 'selected' ? 'selected' : 'fifo';
  const selectedSaleIds = Array.isArray(payload.selectedSaleIds)
    ? payload.selectedSaleIds.filter((id) => typeof id === 'string' && VALID_ID_RE.test(id))
    : [];

  return {
    pharmacyId: payload.pharmacyId,
    branchId: payload.branchId || null,
    customerId: payload.customerId,
    saleId: payload.saleId || null,
    amountPaise: payload.amountPaise,
    paymentMode: payload.paymentMode,
    referenceNo,
    notes,
    selectedSaleIds,
    allocationStrategy,
    idempotencyKey: key,
  };
}

export function computeCustomerPaymentPlan(params: {
  payload: CustomerPaymentInput;
  member: { status?: string; role?: string } | null;
  pharmacy: {
    subscriptionStatus?: string;
    membershipExpiresAt?: unknown;
    trialEndsAt?: unknown;
    invoicePrefix?: string;
    nextReceiptSeq?: number | null;
  } | null;
  customer: {
    pharmacyId?: string;
    name?: string;
    creditBalancePaise?: number;
    totalRepaymentsPaise?: number;
  } | null;
  candidateSales: OpenCreditSaleSnapshot[];
  nowMs: number;
}): CustomerPaymentPlan {
  const { member, pharmacy, customer, candidateSales, nowMs } = params;
  const normalized = normalizeCustomerPaymentInput(params.payload);

  assertOperationalMembershipAndSubscription({
    member,
    pharmacy,
    nowMs,
    ownerRequiredMessage: 'Only the Pharmacy Owner can record customer payments.',
    actionLabel: 'record payments',
  });

  if (!customer) {
    throw new BackendCallError('not-found', 'Customer record not found.');
  }
  if (customer.pharmacyId !== normalized.pharmacyId) {
    throw new BackendCallError('permission-denied', 'Customer does not belong to this pharmacy.');
  }

  const currentCredit =
    typeof customer.creditBalancePaise === 'number' && Number.isFinite(customer.creditBalancePaise)
      ? Math.max(0, Math.round(customer.creditBalancePaise))
      : 0;

  if (normalized.amountPaise > currentCredit) {
    throw new BackendCallError(
      'failed-precondition',
      `Payment exceeds outstanding Udhaar balance (₹${(currentCredit / 100).toFixed(2)}).`
    );
  }

  const openCreditSales = candidateSales
    .filter(
      (s) =>
        s.pharmacyId === normalized.pharmacyId &&
        s.customerId === normalized.customerId &&
        s.status !== 'cancelled'
    )
    .map((s) => {
      const creditDue = typeof s.creditDuePaise === 'number' ? s.creditDuePaise : 0;
      const creditPaid = typeof s.creditPaidPaise === 'number' ? s.creditPaidPaise : 0;
      const remaining =
        typeof s.creditRemainingPaise === 'number'
          ? Math.max(0, s.creditRemainingPaise)
          : Math.max(0, creditDue - creditPaid);
      return {
        raw: s,
        saleId: String(s.saleId || s.docId),
        docId: String(s.docId || s.saleId),
        paid: Math.max(0, creditPaid),
        remaining,
      };
    })
    .filter((entry) => entry.remaining > 0)
    .sort((a, b) => toEpochMs(a.raw.createdAt) - toEpochMs(b.raw.createdAt));

  const prioritySet = new Set<string>(
    [
      ...(normalized.allocationStrategy === 'selected' ? normalized.selectedSaleIds : []),
      ...(normalized.saleId ? [normalized.saleId] : []),
    ].filter(Boolean)
  );

  const orderedCandidates =
    prioritySet.size > 0
      ? [
          ...openCreditSales.filter((e) => prioritySet.has(e.saleId) || prioritySet.has(e.docId)),
          ...openCreditSales.filter((e) => !prioritySet.has(e.saleId) && !prioritySet.has(e.docId)),
        ]
      : openCreditSales;

  let remainingToAllocate = normalized.amountPaise;
  const allocations: CustomerPaymentAllocationResult[] = [];
  const saleUpdates: CustomerPaymentPlan['saleUpdates'] = [];

  for (const candidate of orderedCandidates) {
    if (remainingToAllocate <= 0) break;
    const applied = Math.min(candidate.remaining, remainingToAllocate);
    if (applied <= 0) continue;
    const nextRemaining = candidate.remaining - applied;
    const nextPaid = candidate.paid + applied;
    allocations.push({
      saleId: candidate.saleId,
      invoiceNumber: String(candidate.raw.invoiceNumber || candidate.saleId),
      appliedPaise: applied,
      remainingAfterPaise: nextRemaining,
    });
    saleUpdates.push({
      docId: candidate.docId,
      saleId: candidate.saleId,
      creditPaidPaise: nextPaid,
      creditRemainingPaise: nextRemaining,
      paymentStatus: nextRemaining === 0 ? 'paid' : 'partial',
      settled: nextRemaining === 0,
    });
    remainingToAllocate -= applied;
  }

  const newCreditBalancePaise = currentCredit - normalized.amountPaise;
  const prevRepayments =
    typeof customer.totalRepaymentsPaise === 'number' &&
    Number.isFinite(customer.totalRepaymentsPaise)
      ? Math.max(0, Math.round(customer.totalRepaymentsPaise))
      : 0;
  const seq =
    typeof pharmacy?.nextReceiptSeq === 'number' && pharmacy.nextReceiptSeq >= 1
      ? Math.floor(pharmacy.nextReceiptSeq)
      : 1;
  const prefix = ((pharmacy?.invoicePrefix) || 'MZ').trim() || 'MZ';
  const finYear = getFinancialYear(new Date(nowMs));
  const receiptNumber = `${prefix}/RCPT/${finYear}/${seq.toString().padStart(5, '0')}`;
  const paymentId = buildCustomerPaymentDocId(normalized.pharmacyId, normalized.idempotencyKey);
  const ledgerEntryId = `${paymentId}_led`.slice(0, 128);
  const ledgerNotes =
    normalized.notes ||
    (allocations.length > 0
      ? `Allocated to ${allocations.map((a) => a.invoiceNumber).join(', ')}`.slice(0, 240)
      : normalized.referenceNo
        ? `Ref: ${normalized.referenceNo}`.slice(0, 240)
        : null);

  return {
    paymentId,
    ledgerEntryId,
    receiptNumber,
    nextReceiptSeq: seq + 1,
    paymentDate: getKolkataDateStr(nowMs),
    newCreditBalancePaise,
    nextTotalRepaymentsPaise: prevRepayments + normalized.amountPaise,
    settledFullDues: newCreditBalancePaise === 0,
    allocations,
    saleUpdates,
    resolvedSaleId: normalized.saleId || (allocations[0]?.saleId ?? null),
    ledgerNotes,
  };
}
