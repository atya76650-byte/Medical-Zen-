import type {
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  CustomerPaymentAllocation,
  LedgerPaymentMode,
  PaymentStatus,
  PharmacySettings,
  ReturnDisposition,
  ReturnRecord,
  ReturnRefundMode,
  Sale,
  UserRole,
} from '../types/pharmacy.ts';
import {
  computeKolkataDueDate,
  formatInvoiceNumber,
  getFinancialYear,
  getKolkataDateString,
  prorateSalesReturnLines,
} from './rules.ts';
import { resolvePharmacyEntitlement } from './subscription.ts';
import { BackendCallError } from './callableErrors.ts';

export interface ResolvedUdhaarSettings {
  udhaarEnabled: boolean;
  allowNewCreditSales: boolean;
  defaultCreditLimitPaise: number | null;
  defaultCreditPeriodDays: number | null;
  creditSaleAllowedRoles: UserRole[];
  creditRepaymentAllowedRoles: UserRole[];
}

export const DEFAULT_CREDIT_SALE_ROLES: UserRole[] = ['owner'];
export const DEFAULT_CREDIT_REPAYMENT_ROLES: UserRole[] = ['owner'];

const VALID_ROLES = new Set<string>(['owner']);

function sanitizeRoles(_raw: unknown, fallback: UserRole[]): UserRole[] {
  return [...fallback];
}

export function resolvePharmacyUdhaarSettings(
  settings?: Partial<PharmacySettings> | Record<string, unknown> | null
): ResolvedUdhaarSettings {
  const s = (settings || {}) as Record<string, unknown>;
  const udhaarEnabled = typeof s.udhaarEnabled === 'boolean' ? s.udhaarEnabled : true;
  const allowNewCreditSales =
    udhaarEnabled && (typeof s.allowNewCreditSales === 'boolean' ? s.allowNewCreditSales : true);
  const defaultCreditLimitPaise =
    typeof s.defaultCreditLimitPaise === 'number' &&
    Number.isSafeInteger(s.defaultCreditLimitPaise) &&
    s.defaultCreditLimitPaise >= 0
      ? s.defaultCreditLimitPaise
      : null;
  const defaultCreditPeriodDays =
    typeof s.defaultCreditPeriodDays === 'number' &&
    Number.isSafeInteger(s.defaultCreditPeriodDays) &&
    s.defaultCreditPeriodDays >= 0
      ? s.defaultCreditPeriodDays
      : s.defaultCreditPeriodDays === null
        ? null
        : 30;

  return {
    udhaarEnabled,
    allowNewCreditSales,
    defaultCreditLimitPaise,
    defaultCreditPeriodDays,
    creditSaleAllowedRoles: sanitizeRoles(s.creditSaleAllowedRoles, DEFAULT_CREDIT_SALE_ROLES),
    creditRepaymentAllowedRoles: sanitizeRoles(
      s.creditRepaymentAllowedRoles,
      DEFAULT_CREDIT_REPAYMENT_ROLES
    ),
  };
}

export function resolveCustomerUdhaarEnabled(
  customer?: Pick<Customer, 'udhaarEnabled' | 'status'> | Record<string, unknown> | null
): boolean {
  if (!customer) return false;
  if (customer.status === 'archived') return false;
  if (typeof customer.udhaarEnabled === 'boolean') return customer.udhaarEnabled;
  // Backward-compatible default for legacy customer docs created prior to udhaarEnabled
  return true;
}

export function canRoleCreateCreditSale(
  role: UserRole | string | null | undefined,
  settings?: Partial<PharmacySettings> | Record<string, unknown> | null
): boolean {
  if (role !== 'owner') return false;
  const cfg = resolvePharmacyUdhaarSettings(settings);
  return cfg.creditSaleAllowedRoles.includes('owner');
}

export function canRoleRecordRepayment(
  role: UserRole | string | null | undefined,
  settings?: Partial<PharmacySettings> | Record<string, unknown> | null
): boolean {
  if (role !== 'owner') return false;
  const cfg = resolvePharmacyUdhaarSettings(settings);
  return cfg.creditRepaymentAllowedRoles.includes('owner');
}

export function resolveEffectiveCreditLimitPaise(
  customer?: Pick<Customer, 'creditLimitPaise'> | Record<string, unknown> | null,
  settings?: Partial<PharmacySettings> | Record<string, unknown> | null
): number | null {
  if (
    customer &&
    typeof customer.creditLimitPaise === 'number' &&
    Number.isSafeInteger(customer.creditLimitPaise) &&
    customer.creditLimitPaise >= 0
  ) {
    return customer.creditLimitPaise;
  }
  return resolvePharmacyUdhaarSettings(settings).defaultCreditLimitPaise;
}

export function resolveCustomerCreditPeriodDays(
  customer?: Pick<Customer, 'creditPeriodDays'> | Record<string, unknown> | null,
  settings?: Partial<PharmacySettings> | Record<string, unknown> | null
): number | null {
  if (
    customer &&
    typeof customer.creditPeriodDays === 'number' &&
    Number.isSafeInteger(customer.creditPeriodDays) &&
    customer.creditPeriodDays >= 0
  ) {
    return customer.creditPeriodDays;
  }
  return resolvePharmacyUdhaarSettings(settings).defaultCreditPeriodDays;
}

export function computeCreditDueDateIst(
  createdAtMs: number,
  creditPeriodDays: number | null | undefined
): string | null {
  if (typeof creditPeriodDays !== 'number' || !Number.isInteger(creditPeriodDays) || creditPeriodDays < 0) {
    return null;
  }
  const invoiceDate = getKolkataDateString(new Date(createdAtMs));
  return computeKolkataDueDate(invoiceDate, creditPeriodDays);
}

export interface SaleCreditState {
  initialCreditPaise: number;
  creditPaidPaise: number;
  creditRemainingPaise: number;
  paymentStatus: PaymentStatus;
  dueDate: string | null;
  daysOverdue: number;
  isOverdue: boolean;
}

function parseIsoDayMs(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function computeSaleCreditState(
  sale: Partial<Sale> & {
    totalPaise: number;
    amountPaidPaise?: number;
    status?: string;
    paymentMode?: string;
    createdAt?: string;
  },
  referenceDate: Date = new Date(),
  fallbackCreditPeriodDays: number | null = 30
): SaleCreditState {
  if (sale.status === 'cancelled') {
    return {
      initialCreditPaise: 0,
      creditPaidPaise: 0,
      creditRemainingPaise: 0,
      paymentStatus: 'cancelled',
      dueDate: sale.creditDueDate ?? null,
      daysOverdue: 0,
      isOverdue: false,
    };
  }

  const initialCreditPaise =
    typeof sale.creditDuePaise === 'number' && Number.isFinite(sale.creditDuePaise)
      ? Math.max(0, Math.round(sale.creditDuePaise))
      : sale.paymentMode === 'credit'
        ? Math.max(0, sale.totalPaise - Math.min(sale.totalPaise, sale.amountPaidPaise ?? 0))
        : 0;

  let creditRemainingPaise: number;
  if (typeof sale.creditRemainingPaise === 'number' && Number.isFinite(sale.creditRemainingPaise)) {
    creditRemainingPaise = Math.max(0, Math.min(initialCreditPaise, Math.round(sale.creditRemainingPaise)));
  } else if (sale.paymentStatus === 'paid') {
    creditRemainingPaise = 0;
  } else {
    const alreadyPaid = typeof sale.creditPaidPaise === 'number' && Number.isFinite(sale.creditPaidPaise)
      ? Math.max(0, Math.round(sale.creditPaidPaise)) : 0;
    creditRemainingPaise = Math.max(0, initialCreditPaise - alreadyPaid);
  }

  const creditPaidPaise =
    typeof sale.creditPaidPaise === 'number' && Number.isFinite(sale.creditPaidPaise)
      ? Math.max(0, Math.min(initialCreditPaise, Math.round(sale.creditPaidPaise)))
      : Math.max(0, initialCreditPaise - creditRemainingPaise);

  const upfrontCollected =
    typeof sale.collectedPaise === 'number'
      ? Math.max(0, sale.collectedPaise)
      : Math.max(0, sale.totalPaise - initialCreditPaise);

  let paymentStatus: PaymentStatus;
  if (creditRemainingPaise <= 0) {
    paymentStatus = 'paid';
  } else if (upfrontCollected > 0 || creditPaidPaise > 0) {
    paymentStatus = 'partial';
  } else {
    paymentStatus = 'credit';
  }

  let dueDate: string | null = sale.creditDueDate ?? null;
  if (!dueDate && initialCreditPaise > 0 && sale.createdAt && fallbackCreditPeriodDays !== null) {
    const createdMs = Date.parse(sale.createdAt);
    if (Number.isFinite(createdMs)) {
      dueDate = computeCreditDueDateIst(createdMs, fallbackCreditPeriodDays);
    }
  }

  let daysOverdue = 0;
  if (creditRemainingPaise > 0 && dueDate) {
    const todayMs = parseIsoDayMs(getKolkataDateString(referenceDate));
    const dueMs = parseIsoDayMs(dueDate);
    if (todayMs !== null && dueMs !== null && todayMs > dueMs) {
      daysOverdue = Math.floor((todayMs - dueMs) / 86_400_000);
    }
  }

  return {
    initialCreditPaise,
    creditPaidPaise,
    creditRemainingPaise,
    paymentStatus,
    dueDate,
    daysOverdue,
    isOverdue: daysOverdue > 0 && creditRemainingPaise > 0,
  };
}

export type CustomerUdhaarBadge = 'Cleared' | 'Due' | 'Overdue' | 'Disabled';

export interface CustomerUdhaarSummary {
  customerId: string;
  udhaarEnabled: boolean;
  outstandingDuePaise: number;
  effectiveCreditLimitPaise: number | null;
  availableCreditPaise: number | null;
  totalCreditSalesPaise: number;
  totalRepaymentsPaise: number;
  lastPaymentAt: string | null;
  unpaidInvoices: Array<{
    sale: Sale;
    state: SaleCreditState;
  }>;
  unpaidInvoicesCount: number;
  oldestUnpaidInvoiceDate: string | null;
  overdueAmountPaise: number;
  overdueCount: number;
  badge: CustomerUdhaarBadge;
}

export function buildCustomerUdhaarSummary(params: {
  customer: Customer;
  sales: Sale[];
  payments?: CustomerPayment[];
  ledger?: CustomerLedgerEntry[];
  settings?: Partial<PharmacySettings> | null;
  referenceDate?: Date;
}): CustomerUdhaarSummary {
  const { customer, sales, payments = [], ledger = [], settings, referenceDate = new Date() } = params;
  const udhaarEnabled = resolveCustomerUdhaarEnabled(customer);
  const creditPeriodDays = resolveCustomerCreditPeriodDays(customer, settings);
  const effectiveCreditLimitPaise = resolveEffectiveCreditLimitPaise(customer, settings);

  const customerSales = sales.filter(
    (s) =>
      s.status !== 'cancelled' &&
      (s.customerId === customer.customerId || (!s.customerId && s.customerPhone === customer.phone))
  );

  const unpaidInvoices: Array<{ sale: Sale; state: SaleCreditState }> = [];
  let computedCreditSalesPaise = 0;
  let overdueAmountPaise = 0;
  let overdueCount = 0;

  for (const s of customerSales) {
    const state = computeSaleCreditState(s, referenceDate, creditPeriodDays);
    if (state.initialCreditPaise > 0) {
      computedCreditSalesPaise += state.initialCreditPaise;
    }
    if (state.creditRemainingPaise > 0) {
      unpaidInvoices.push({ sale: s, state });
      if (state.isOverdue) {
        overdueAmountPaise += state.creditRemainingPaise;
        overdueCount += 1;
      }
    }
  }

  unpaidInvoices.sort((a, b) => Date.parse(a.sale.createdAt) - Date.parse(b.sale.createdAt));

  const customerPayments = payments.filter((p) => p.customerId === customer.customerId);
  const computedRepaymentsPaise = customerPayments.reduce((s, p) => s + Math.max(0, p.amountPaise), 0);

  const totalCreditSalesPaise =
    typeof customer.totalCreditSalesPaise === 'number'
      ? Math.max(customer.totalCreditSalesPaise, computedCreditSalesPaise)
      : computedCreditSalesPaise ||
        ledger
          .filter((e) => e.customerId === customer.customerId && e.entryType === 'sale_credit')
          .reduce((s, e) => s + Math.max(0, e.amountDeltaPaise), 0);

  const totalRepaymentsPaise =
    typeof customer.totalRepaymentsPaise === 'number'
      ? Math.max(customer.totalRepaymentsPaise, computedRepaymentsPaise)
      : computedRepaymentsPaise ||
        ledger
          .filter((e) => e.customerId === customer.customerId && e.entryType === 'payment')
          .reduce((s, e) => s + Math.abs(e.amountDeltaPaise), 0);

  let lastPaymentAt = customer.lastPaymentAt ?? null;
  if (!lastPaymentAt && customerPayments.length > 0) {
    const latest = [...customerPayments].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    )[0];
    lastPaymentAt = latest?.createdAt ?? null;
  }

  const outstandingDuePaise = Math.max(0, customer.creditBalancePaise);
  const availableCreditPaise =
    effectiveCreditLimitPaise !== null
      ? Math.max(0, effectiveCreditLimitPaise - outstandingDuePaise)
      : null;

  let badge: CustomerUdhaarBadge = 'Cleared';
  if (!udhaarEnabled) {
    badge = 'Disabled';
  } else if (outstandingDuePaise > 0) {
    badge = overdueCount > 0 ? 'Overdue' : 'Due';
  }

  return {
    customerId: customer.customerId,
    udhaarEnabled,
    outstandingDuePaise,
    effectiveCreditLimitPaise,
    availableCreditPaise,
    totalCreditSalesPaise,
    totalRepaymentsPaise,
    lastPaymentAt,
    unpaidInvoices,
    unpaidInvoicesCount: unpaidInvoices.length,
    oldestUnpaidInvoiceDate: unpaidInvoices[0]?.sale.createdAt ?? null,
    overdueAmountPaise,
    overdueCount,
    badge,
  };
}

export interface InvoiceAllocationRequest {
  saleId: string;
  amountPaise: number;
}

export interface PlannedSaleCreditUpdate {
  saleId: string;
  invoiceNumber: string;
  allocatedPaise: number;
  previousPaidPaise: number;
  previousRemainingPaise: number;
  nextCreditPaidPaise: number;
  nextCreditRemainingPaise: number;
  nextPaymentStatus: PaymentStatus;
  creditSettledAt: string | null;
}

export interface PlanAllocationResult {
  allocationStrategy: 'oldest_first' | 'selected_invoices' | 'unallocated';
  allocations: CustomerPaymentAllocation[];
  saleUpdates: PlannedSaleCreditUpdate[];
  allocatedTotalPaise: number;
  unallocatedPaise: number;
}

export function planCustomerRepaymentAllocation(params: {
  amountPaise: number;
  openCreditSales: Sale[];
  strategy?: 'oldest_first' | 'selected_invoices' | 'unallocated';
  selectedAllocations?: InvoiceAllocationRequest[];
  targetSaleId?: string | null;
  nowIso: string;
}): PlanAllocationResult {
  const {
    amountPaise,
    openCreditSales,
    strategy: requestedStrategy,
    selectedAllocations,
    targetSaleId,
    nowIso,
  } = params;

  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new BackendCallError('invalid-argument', 'Payment amount must be a positive integer in paise.');
  }

  const eligibleSales = openCreditSales
    .filter((s) => s.status !== 'cancelled')
    .map((s) => ({ sale: s, state: computeSaleCreditState(s) }))
    .filter((x) => x.state.creditRemainingPaise > 0)
    .sort((a, b) => {
      const timeDiff = Date.parse(a.sale.createdAt) - Date.parse(b.sale.createdAt);
      if (timeDiff !== 0) return timeDiff;
      return a.sale.saleId.localeCompare(b.sale.saleId);
    });

  const byId = new Map(eligibleSales.map((x) => [x.sale.saleId, x]));
  const allocations: CustomerPaymentAllocation[] = [];
  const saleUpdates: PlannedSaleCreditUpdate[] = [];

  if (selectedAllocations && selectedAllocations.length > 0) {
    let totalSpecified = 0;
    const seenIds = new Set<string>();
    for (const req of selectedAllocations) {
      if (!req.saleId || seenIds.has(req.saleId)) {
        throw new BackendCallError('invalid-argument', 'Duplicate invoice selection in payment allocation.');
      }
      seenIds.add(req.saleId);
      if (!Number.isSafeInteger(req.amountPaise) || req.amountPaise <= 0) {
        throw new BackendCallError('invalid-argument', 'Invoice allocation amount must be positive.');
      }
      const match = byId.get(req.saleId);
      if (!match) {
        throw new BackendCallError(
          'failed-precondition',
          'Selected invoice has no remaining Udhaar balance due.'
        );
      }
      if (req.amountPaise > match.state.creditRemainingPaise) {
        throw new BackendCallError(
          'invalid-argument',
          `Allocation for invoice ${match.sale.invoiceNumber} exceeds remaining invoice balance.`
        );
      }
      totalSpecified += req.amountPaise;
      const nextRemaining = match.state.creditRemainingPaise - req.amountPaise;
      const nextPaid = match.state.creditPaidPaise + req.amountPaise;
      const nextStatus: PaymentStatus = nextRemaining === 0 ? 'paid' : 'partial';

      allocations.push({
        saleId: match.sale.saleId,
        invoiceNumber: match.sale.invoiceNumber,
        allocatedPaise: req.amountPaise,
        previousDuePaise: match.state.creditRemainingPaise,
        remainingDuePaise: nextRemaining,
      });
      saleUpdates.push({
        saleId: match.sale.saleId,
        invoiceNumber: match.sale.invoiceNumber,
        allocatedPaise: req.amountPaise,
        previousPaidPaise: match.state.creditPaidPaise,
        previousRemainingPaise: match.state.creditRemainingPaise,
        nextCreditPaidPaise: nextPaid,
        nextCreditRemainingPaise: nextRemaining,
        nextPaymentStatus: nextStatus,
        creditSettledAt: nextRemaining === 0 ? nowIso : null,
      });
    }

    if (totalSpecified !== amountPaise) {
      throw new BackendCallError(
        'invalid-argument',
        'Total selected invoice allocations must equal the repayment amount.'
      );
    }

    return {
      allocationStrategy: 'selected_invoices',
      allocations,
      saleUpdates,
      allocatedTotalPaise: totalSpecified,
      unallocatedPaise: 0,
    };
  }

  if (targetSaleId) {
    const match = byId.get(targetSaleId);
    if (!match) {
      throw new BackendCallError(
        'failed-precondition',
        'Target invoice is missing or already fully settled.'
      );
    }
    if (amountPaise > match.state.creditRemainingPaise) {
      throw new BackendCallError(
        'invalid-argument',
        `Payment exceeds remaining balance on invoice ${match.sale.invoiceNumber}.`
      );
    }
    const nextRemaining = match.state.creditRemainingPaise - amountPaise;
    const nextPaid = match.state.creditPaidPaise + amountPaise;
    allocations.push({
      saleId: match.sale.saleId,
      invoiceNumber: match.sale.invoiceNumber,
      allocatedPaise: amountPaise,
      previousDuePaise: match.state.creditRemainingPaise,
      remainingDuePaise: nextRemaining,
    });
    saleUpdates.push({
      saleId: match.sale.saleId,
      invoiceNumber: match.sale.invoiceNumber,
      allocatedPaise: amountPaise,
      previousPaidPaise: match.state.creditPaidPaise,
      previousRemainingPaise: match.state.creditRemainingPaise,
      nextCreditPaidPaise: nextPaid,
      nextCreditRemainingPaise: nextRemaining,
      nextPaymentStatus: nextRemaining === 0 ? 'paid' : 'partial',
      creditSettledAt: nextRemaining === 0 ? nowIso : null,
    });
    return {
      allocationStrategy: 'selected_invoices',
      allocations,
      saleUpdates,
      allocatedTotalPaise: amountPaise,
      unallocatedPaise: 0,
    };
  }

  if (requestedStrategy === 'unallocated' || eligibleSales.length === 0) {
    return {
      allocationStrategy: 'unallocated',
      allocations: [],
      saleUpdates: [],
      allocatedTotalPaise: 0,
      unallocatedPaise: amountPaise,
    };
  }

  let remainingToAllocate = amountPaise;
  for (const { sale, state } of eligibleSales) {
    if (remainingToAllocate <= 0) break;
    const alloc = Math.min(state.creditRemainingPaise, remainingToAllocate);
    remainingToAllocate -= alloc;
    const nextRemaining = state.creditRemainingPaise - alloc;
    const nextPaid = state.creditPaidPaise + alloc;
    allocations.push({
      saleId: sale.saleId,
      invoiceNumber: sale.invoiceNumber,
      allocatedPaise: alloc,
      previousDuePaise: state.creditRemainingPaise,
      remainingDuePaise: nextRemaining,
    });
    saleUpdates.push({
      saleId: sale.saleId,
      invoiceNumber: sale.invoiceNumber,
      allocatedPaise: alloc,
      previousPaidPaise: state.creditPaidPaise,
      previousRemainingPaise: state.creditRemainingPaise,
      nextCreditPaidPaise: nextPaid,
      nextCreditRemainingPaise: nextRemaining,
      nextPaymentStatus: nextRemaining === 0 ? 'paid' : 'partial',
      creditSettledAt: nextRemaining === 0 ? nowIso : null,
    });
  }

  return {
    allocationStrategy: 'oldest_first',
    allocations,
    saleUpdates,
    allocatedTotalPaise: amountPaise - remainingToAllocate,
    unallocatedPaise: remainingToAllocate,
  };
}

export interface RecordCustomerPaymentInput {
  pharmacyId: string;
  branchId?: string | null;
  customerId: string;
  saleId?: string | null;
  amountPaise: number;
  paymentMode: LedgerPaymentMode;
  referenceNo?: string | null;
  notes?: string | null;
  allocationStrategy?: 'oldest_first' | 'selected_invoices' | 'unallocated';
  allocations?: InvoiceAllocationRequest[];
  idempotencyKey: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_PAYMENT_MODES = new Set<LedgerPaymentMode>(['cash', 'upi', 'card', 'bank_transfer']);

function assertOperationalSubscription(
  pharmacy: Record<string, unknown> | null,
  nowMs: number
): void {
  if (!pharmacy) {
    throw new BackendCallError('not-found', 'Pharmacy record not found.');
  }
  const ent = resolvePharmacyEntitlement(pharmacy as any, nowMs);
  if (!ent.isOperational) {
    const code =
      ent.blockReason === 'subscription_pending_approval' ||
      ent.blockReason === 'subscription_suspended'
        ? ent.blockReason
        : 'subscription_inactive';
    throw new BackendCallError(
      code,
      ent.reasonForDenial || 'Pharmacy subscription is inactive or expired.'
    );
  }
}

export interface CustomerRepaymentPlan {
  idempotentReplay: boolean;
  paymentId: string;
  receiptNumber: string;
  newCreditBalancePaise: number;
  previousBalancePaise: number;
  totalRepaymentsPaise: number;
  nextReceiptSeq?: number;
  allocationPlan?: PlanAllocationResult;
  paymentDoc?: CustomerPayment;
  ledgerEntryDoc?: CustomerLedgerEntry;
}

export function computeCustomerRepaymentPlan(params: {
  payload: RecordCustomerPaymentInput;
  actorUid: string;
  member: { status?: string; role?: string } | null;
  pharmacy: Record<string, unknown> | null;
  settings: Partial<PharmacySettings> | Record<string, unknown> | null;
  customer: Customer | null;
  openCreditSales: Sale[];
  existingPayment?: CustomerPayment | null;
  nowMs: number;
}): CustomerRepaymentPlan {
  const {
    payload,
    actorUid,
    member,
    pharmacy,
    settings,
    customer,
    openCreditSales,
    existingPayment,
    nowMs,
  } = params;

  if (!VALID_ID_RE.test(payload.pharmacyId) || !VALID_ID_RE.test(payload.customerId)) {
    throw new BackendCallError('invalid-argument', 'Invalid pharmacy or customer identifier.');
  }
  if (!payload.idempotencyKey || payload.idempotencyKey.length < 8 || !VALID_ID_RE.test(payload.idempotencyKey)) {
    throw new BackendCallError('invalid-argument', 'Invalid payment idempotency key.');
  }
  if (!VALID_PAYMENT_MODES.has(payload.paymentMode)) {
    throw new BackendCallError('invalid-argument', 'Invalid repayment payment mode.');
  }
  if (!Number.isSafeInteger(payload.amountPaise) || payload.amountPaise <= 0) {
    throw new BackendCallError('invalid-argument', 'Repayment amount must be greater than zero.');
  }

  if (!member || member.status !== 'active' || member.role !== 'owner') {
    throw new BackendCallError('permission-denied', 'Only the pharmacy owner can record customer Udhaar repayments.');
  }
  assertOperationalSubscription(pharmacy, nowMs);

  if (!canRoleRecordRepayment(member.role, settings)) {
    throw new BackendCallError(
      'permission-denied',
      'Only the pharmacy owner can record customer Udhaar repayments.'
    );
  }

  const paymentId = `${payload.pharmacyId}_${payload.idempotencyKey}`;
  if (existingPayment) {
    return {
      idempotentReplay: true,
      paymentId: existingPayment.paymentId,
      receiptNumber: existingPayment.receiptNumber || '',
      newCreditBalancePaise: existingPayment.balanceAfterPaise ?? customer?.creditBalancePaise ?? 0,
      previousBalancePaise: existingPayment.previousBalancePaise ?? customer?.creditBalancePaise ?? 0,
      totalRepaymentsPaise: customer?.totalRepaymentsPaise ?? 0,
    };
  }

  if (!customer) {
    throw new BackendCallError('not-found', 'Customer record not found.');
  }
  if (customer.pharmacyId !== payload.pharmacyId) {
    throw new BackendCallError('permission-denied', 'Customer belongs to another pharmacy.');
  }

  const prevBalance = Math.max(0, Math.round(customer.creditBalancePaise || 0));
  if (payload.amountPaise > prevBalance) {
    throw new BackendCallError(
      'failed-precondition',
      `Repayment exceeds customer outstanding balance (₹${(prevBalance / 100).toFixed(2)}).`
    );
  }

  const nowIso = new Date(nowMs).toISOString();
  const allocationPlan = planCustomerRepaymentAllocation({
    amountPaise: payload.amountPaise,
    openCreditSales,
    strategy: payload.allocationStrategy,
    selectedAllocations: payload.allocations,
    targetSaleId: payload.saleId ?? null,
    nowIso,
  });

  const seqRaw = pharmacy?.nextReceiptSeq;
  const rcptSeq = typeof seqRaw === 'number' && Number.isInteger(seqRaw) && seqRaw >= 1 ? seqRaw : 1;
  const prefix = typeof pharmacy?.invoicePrefix === 'string' && pharmacy.invoicePrefix ? pharmacy.invoicePrefix : 'MZ';
  const finYear = getFinancialYear(new Date(nowMs));
  const receiptNumber = formatInvoiceNumber(`${prefix}/RCPT`, finYear, rcptSeq);

  const newBalance = prevBalance - payload.amountPaise;
  const prevRepayments = Math.max(0, Math.round(customer.totalRepaymentsPaise || 0));
  const totalRepaymentsPaise = prevRepayments + payload.amountPaise;
  const refNo = typeof payload.referenceNo === 'string' && payload.referenceNo.trim() ? payload.referenceNo.trim().slice(0, 80) : null;
  const notes = typeof payload.notes === 'string' && payload.notes.trim() ? payload.notes.trim().slice(0, 300) : null;

  const paymentDoc: CustomerPayment = {
    paymentId,
    pharmacyId: payload.pharmacyId,
    branchId: payload.branchId ?? null,
    customerId: customer.customerId,
    customerNameSnapshot: customer.name,
    saleId:
      payload.saleId ??
      (allocationPlan.allocations.length === 1 ? allocationPlan.allocations[0].saleId : null),
    receiptNumber,
    amountPaise: payload.amountPaise,
    previousBalancePaise: prevBalance,
    balanceAfterPaise: newBalance,
    paymentMode: payload.paymentMode,
    referenceNo: refNo,
    notes,
    allocationStrategy: allocationPlan.allocationStrategy,
    allocations: allocationPlan.allocations,
    idempotencyKey: payload.idempotencyKey,
    createdAt: nowIso,
    createdByUid: actorUid,
  };

  const ledgerEntryDoc: CustomerLedgerEntry = {
    entryId: `cl_${paymentId}`,
    pharmacyId: payload.pharmacyId,
    branchId: payload.branchId ?? null,
    customerId: customer.customerId,
    entryType: 'payment',
    amountDeltaPaise: -payload.amountPaise,
    previousBalancePaise: prevBalance,
    balanceAfterPaise: newBalance,
    referenceType: 'customer_payment',
    referenceId: paymentId,
    referenceNumber: receiptNumber,
    paymentMode: payload.paymentMode,
    notes:
      notes ||
      (allocationPlan.allocations.length > 0
        ? `Repayment settled ${allocationPlan.allocations.map((a) => a.invoiceNumber).join(', ')}`
        : 'Customer Udhar repayment'),
    allocations: allocationPlan.allocations,
    createdAt: nowIso,
    createdByUid: actorUid,
  };

  return {
    idempotentReplay: false,
    paymentId,
    receiptNumber,
    newCreditBalancePaise: newBalance,
    previousBalancePaise: prevBalance,
    totalRepaymentsPaise,
    nextReceiptSeq: rcptSeq + 1,
    allocationPlan,
    paymentDoc,
    ledgerEntryDoc,
  };
}

export interface CustomerUdhaarAdjustmentInput {
  pharmacyId: string;
  branchId?: string | null;
  customerId: string;
  kind: 'credit_adjustment' | 'repayment_reversal';
  amountDeltaPaise: number;
  reason: string;
  targetPaymentId?: string | null;
  idempotencyKey: string;
}

export interface CustomerUdhaarAdjustmentPlan {
  entryId: string;
  previousBalancePaise: number;
  balanceAfterPaise: number;
  amountDeltaPaise: number;
  nextTotalRepaymentsPaise: number;
  ledgerEntryDoc: CustomerLedgerEntry;
  reversedPaymentSaleUpdates: Array<{
    saleId: string;
    nextCreditPaidPaise: number;
    nextCreditRemainingPaise: number;
    nextPaymentStatus: PaymentStatus;
  }>;
}

export function computeCustomerUdhaarAdjustmentPlan(params: {
  payload: CustomerUdhaarAdjustmentInput;
  actorUid: string;
  member: { status?: string; role?: string } | null;
  pharmacy: Record<string, unknown> | null;
  customer: Customer | null;
  targetPayment?: CustomerPayment | null;
  salesById?: Map<string, Sale>;
  existingReversals?: CustomerLedgerEntry[];
  nowMs: number;
}): CustomerUdhaarAdjustmentPlan {
  const {
    payload,
    actorUid,
    member,
    pharmacy,
    customer,
    targetPayment,
    salesById = new Map(),
    existingReversals = [],
    nowMs,
  } = params;

  if (!member || member.status !== 'active' || member.role !== 'owner') {
    throw new BackendCallError(
      'permission-denied',
      'Only the pharmacy owner can record manual Udhaar ledger adjustments or repayment reversals.'
    );
  }
  assertOperationalSubscription(pharmacy, nowMs);

  const reason = (payload.reason || '').trim();
  if (reason.length < 3 || reason.length > 300) {
    throw new BackendCallError(
      'invalid-argument',
      'A clear adjustment reason (3–300 characters) is required.'
    );
  }
  if (!customer || customer.pharmacyId !== payload.pharmacyId) {
    throw new BackendCallError('not-found', 'Customer not found in this pharmacy.');
  }

  const prevBalance = Math.max(0, Math.round(customer.creditBalancePaise || 0));
  const nowIso = new Date(nowMs).toISOString();
  const entryId = `cl_${payload.pharmacyId}_${payload.idempotencyKey}`;

  if (payload.kind === 'repayment_reversal') {
    if (!targetPayment || targetPayment.customerId !== customer.customerId || targetPayment.pharmacyId !== payload.pharmacyId) {
      throw new BackendCallError('not-found', 'Original customer payment not found for reversal.');
    }
    const alreadyReversed = existingReversals.some(
      (e) => e.entryType === 'repayment_reversal' && e.referenceId === targetPayment.paymentId
    );
    if (alreadyReversed) {
      throw new BackendCallError('failed-precondition', 'This repayment has already been reversed.');
    }
    const delta = Math.abs(targetPayment.amountPaise);
    const nextBalance = prevBalance + delta;
    const prevRepay = Math.max(0, Math.round(customer.totalRepaymentsPaise || 0));
    const reversedPaymentSaleUpdates: CustomerUdhaarAdjustmentPlan['reversedPaymentSaleUpdates'] = [];

    for (const alloc of targetPayment.allocations ?? []) {
      const s = salesById.get(alloc.saleId);
      if (!s || s.status === 'cancelled') continue;
      const st = computeSaleCreditState(s);
      const nextPaid = Math.max(0, st.creditPaidPaise - alloc.allocatedPaise);
      const nextRemaining = Math.min(st.initialCreditPaise, st.creditRemainingPaise + alloc.allocatedPaise);
      const upfront =
        typeof s.collectedPaise === 'number'
          ? s.collectedPaise
          : Math.max(0, s.totalPaise - st.initialCreditPaise);
      const nextStatus: PaymentStatus =
        nextRemaining === 0 ? 'paid' : upfront > 0 || nextPaid > 0 ? 'partial' : 'credit';
      reversedPaymentSaleUpdates.push({
        saleId: s.saleId,
        nextCreditPaidPaise: nextPaid,
        nextCreditRemainingPaise: nextRemaining,
        nextPaymentStatus: nextStatus,
      });
    }

    return {
      entryId,
      previousBalancePaise: prevBalance,
      balanceAfterPaise: nextBalance,
      amountDeltaPaise: delta,
      nextTotalRepaymentsPaise: Math.max(0, prevRepay - delta),
      ledgerEntryDoc: {
        entryId,
        pharmacyId: payload.pharmacyId,
        branchId: payload.branchId ?? targetPayment.branchId ?? null,
        customerId: customer.customerId,
        entryType: 'repayment_reversal',
        amountDeltaPaise: delta,
        previousBalancePaise: prevBalance,
        balanceAfterPaise: nextBalance,
        referenceType: 'customer_payment',
        referenceId: targetPayment.paymentId,
        referenceNumber: targetPayment.receiptNumber ?? targetPayment.paymentId,
        paymentMode: targetPayment.paymentMode,
        reason,
        notes: `Repayment reversed (${targetPayment.receiptNumber || targetPayment.paymentId}): ${reason}`,
        allocations: targetPayment.allocations,
        createdAt: nowIso,
        createdByUid: actorUid,
      },
      reversedPaymentSaleUpdates,
    };
  }

  if (!Number.isSafeInteger(payload.amountDeltaPaise) || payload.amountDeltaPaise === 0) {
    throw new BackendCallError('invalid-argument', 'Adjustment delta must be a non-zero integer in paise.');
  }
  const nextBalance = prevBalance + payload.amountDeltaPaise;
  if (nextBalance < 0) {
    throw new BackendCallError(
      'failed-precondition',
      'Adjustment would make customer Udhaar balance negative.'
    );
  }

  return {
    entryId,
    previousBalancePaise: prevBalance,
    balanceAfterPaise: nextBalance,
    amountDeltaPaise: payload.amountDeltaPaise,
    nextTotalRepaymentsPaise: Math.max(0, Math.round(customer.totalRepaymentsPaise || 0)),
    ledgerEntryDoc: {
      entryId,
      pharmacyId: payload.pharmacyId,
      branchId: payload.branchId ?? null,
      customerId: customer.customerId,
      entryType: 'credit_adjustment',
      amountDeltaPaise: payload.amountDeltaPaise,
      previousBalancePaise: prevBalance,
      balanceAfterPaise: nextBalance,
      referenceType: 'manual_adjustment',
      referenceId: entryId,
      referenceNumber: null,
      paymentMode: null,
      reason,
      notes: reason,
      createdAt: nowIso,
      createdByUid: actorUid,
    },
    reversedPaymentSaleUpdates: [],
  };
}

export interface SalesReturnPlan {
  idempotentReplay: boolean;
  returnId: string;
  creditNoteNumber: string;
  nextCreditNoteSeq: number;
  returnRecord: ReturnRecord;
  saleCreditUpdate: {
    saleId: string;
    nextCreditRemainingPaise: number;
    nextPaymentStatus: PaymentStatus;
    creditSettledAt: string | null;
  } | null;
  customerCreditUpdate: {
    customerId: string;
    previousBalancePaise: number;
    nextBalancePaise: number;
    ledgerDeltaPaise: number;
    ledgerEntry: CustomerLedgerEntry;
  } | null;
}

export function computeSalesReturnPlan(params: {
  pharmacyId: string;
  branchId?: string | null;
  idempotencyKey: string;
  actorUid: string;
  member: { status?: string; role?: string } | null;
  pharmacy: Record<string, unknown> | null;
  sale: Sale;
  priorReturnsForSale: ReturnRecord[];
  customer: Customer | null;
  requestedLines: Array<{
    productId: string;
    batchId: string;
    quantity: number;
    disposition: ReturnDisposition;
  }>;
  refundMode: ReturnRefundMode;
  reason: string;
  existingReturn?: ReturnRecord | null;
  nowMs: number;
}): SalesReturnPlan {
  const {
    pharmacyId,
    branchId,
    idempotencyKey,
    actorUid,
    member,
    pharmacy,
    sale,
    priorReturnsForSale,
    customer,
    requestedLines,
    refundMode,
    reason,
    existingReturn,
    nowMs,
  } = params;

  if (!member || member.status !== 'active' || member.role !== 'owner') {
    throw new BackendCallError('permission-denied', 'Only the pharmacy owner can process sales returns.');
  }
  assertOperationalSubscription(pharmacy, nowMs);

  const returnId = `${pharmacyId}_${idempotencyKey}`;
  if (existingReturn) {
    return {
      idempotentReplay: true,
      returnId: existingReturn.returnId,
      creditNoteNumber: existingReturn.creditNoteNumber || '',
      nextCreditNoteSeq:
        typeof pharmacy?.nextCreditNoteSeq === 'number' ? pharmacy.nextCreditNoteSeq : 1,
      returnRecord: existingReturn,
      saleCreditUpdate: null,
      customerCreditUpdate: null,
    };
  }

  if (sale.pharmacyId !== pharmacyId) {
    throw new BackendCallError('permission-denied', 'Sale belongs to another pharmacy.');
  }
  if (sale.status === 'cancelled') {
    throw new BackendCallError('failed-precondition', 'Cannot process a return on a cancelled invoice.');
  }
  if (!reason.trim() || reason.trim().length < 3) {
    throw new BackendCallError('invalid-argument', 'Return reason is required.');
  }

  let prorated;
  try {
    prorated = prorateSalesReturnLines(
      sale.lines,
      requestedLines,
      priorReturnsForSale.flatMap((r) => r.lines)
    );
  } catch (err) {
    throw new BackendCallError(
      'failed-precondition',
      err instanceof Error ? err.message : 'Invalid return quantities.'
    );
  }

  const cnSeqRaw = pharmacy?.nextCreditNoteSeq;
  const cnSeq =
    typeof cnSeqRaw === 'number' && Number.isInteger(cnSeqRaw) && cnSeqRaw >= 1 ? cnSeqRaw : 1;
  const prefix =
    typeof pharmacy?.invoicePrefix === 'string' && pharmacy.invoicePrefix
      ? pharmacy.invoicePrefix
      : 'MZ';
  const finYear = getFinancialYear(new Date(nowMs));
  const creditNoteNumber = formatInvoiceNumber(`${prefix}/CN`, finYear, cnSeq);
  const nowIso = new Date(nowMs).toISOString();

  let saleCreditUpdate: SalesReturnPlan['saleCreditUpdate'] = null;
  let customerCreditUpdate: SalesReturnPlan['customerCreditUpdate'] = null;

  if (refundMode === 'credit_adjustment') {
    if (!customer || customer.customerId !== sale.customerId) {
      throw new BackendCallError(
        'failed-precondition',
        'A linked customer profile is required for Udhar credit adjustment returns.'
      );
    }
    const prevBalance = Math.max(0, Math.round(customer.creditBalancePaise || 0));
    const saleState = computeSaleCreditState(sale);
    const ledgerReduction = Math.min(prevBalance, prorated.totalPaise);

    if (ledgerReduction <= 0) {
      throw new BackendCallError(
        'failed-precondition',
        'Customer has zero outstanding Udhaar balance; issue a Cash, UPI, or Card refund instead.'
      );
    }

    if (saleState.creditRemainingPaise > 0) {
      const invoiceReduction = Math.min(saleState.creditRemainingPaise, ledgerReduction);
      const nextRemaining = saleState.creditRemainingPaise - invoiceReduction;
      const upfront =
        typeof sale.collectedPaise === 'number'
          ? sale.collectedPaise
          : Math.max(0, sale.totalPaise - saleState.initialCreditPaise);
      const nextStatus: PaymentStatus =
        nextRemaining === 0 ? 'paid' : upfront > 0 || saleState.creditPaidPaise > 0 ? 'partial' : 'credit';

      saleCreditUpdate = {
        saleId: sale.saleId,
        nextCreditRemainingPaise: nextRemaining,
        nextPaymentStatus: nextStatus,
        creditSettledAt: nextRemaining === 0 ? nowIso : null,
      };
    }

    const nextBalance = prevBalance - ledgerReduction;
    customerCreditUpdate = {
      customerId: customer.customerId,
      previousBalancePaise: prevBalance,
      nextBalancePaise: nextBalance,
      ledgerDeltaPaise: -ledgerReduction,
      ledgerEntry: {
        entryId: `cl_${returnId}`,
        pharmacyId,
        branchId: branchId ?? sale.branchId ?? null,
        customerId: customer.customerId,
        entryType: 'return_credit_adjustment',
        amountDeltaPaise: -ledgerReduction,
        previousBalancePaise: prevBalance,
        balanceAfterPaise: nextBalance,
        referenceType: 'sales_return',
        referenceId: returnId,
        referenceNumber: creditNoteNumber,
        paymentMode: null,
        notes: `Sales return credit note against ${sale.invoiceNumber}: ${reason.trim()}`,
        createdAt: nowIso,
        createdByUid: actorUid,
      },
    };
  }

  const returnRecord: ReturnRecord = {
    returnId,
    pharmacyId,
    branchId: branchId ?? sale.branchId ?? null,
    type: 'sales_return',
    referenceId: sale.saleId,
    referenceNumber: sale.invoiceNumber,
    creditNoteNumber,
    customerId: sale.customerId ?? null,
    partyName: sale.customerName || 'Walk-in',
    reason: reason.trim(),
    totalPaise: prorated.totalPaise,
    taxAdjustedPaise: prorated.taxAdjustedPaise,
    discountAdjustedPaise: prorated.discountAdjustedPaise,
    refundMode,
    inspectionStatus: 'pending',
    lines: prorated.lines.map((l) => ({
      ...l,
      inspectionOutcome: 'pending',
    })),
    idempotencyKey,
    createdAt: nowIso,
    createdByUid: actorUid,
  };

  return {
    idempotentReplay: false,
    returnId,
    creditNoteNumber,
    nextCreditNoteSeq: cnSeq + 1,
    returnRecord,
    saleCreditUpdate,
    customerCreditUpdate,
  };
}
