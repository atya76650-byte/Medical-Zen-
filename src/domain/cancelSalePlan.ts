import { assertOperationalMembershipAndSubscription } from './accessControl.ts';
import { BackendCallError } from './callableErrors.ts';
import {
  getGeneralItemIdFromVirtualBatchId,
  isGeneralItemVirtualBatchId,
} from './generalItems.ts';

export interface CancelSaleInput {
  saleId: string;
  reason: string;
  idempotencyKey?: string;
}

export interface CancelSaleMembershipSnapshot {
  status?: string;
  role?: string;
  branchId?: string | null;
  branchIds?: string[] | null;
}

export interface CancelSalePharmacySnapshot {
  subscriptionStatus?: string;
  membershipExpiresAt?: unknown;
  trialEndsAt?: unknown;
  ownerUid?: string | null;
  ownerEmail?: string | null;
}

export interface CancelSaleLineSnapshot {
  productId?: unknown;
  batchId?: unknown;
  quantity?: unknown;
}

export interface CancelSaleSnapshot {
  saleId?: string;
  pharmacyId?: string;
  branchId?: string | null;
  customerId?: string | null;
  invoiceNumber?: string | null;
  status?: string;
  paymentMode?: string;
  totalPaise?: number;
  amountPaidPaise?: number;
  creditDuePaise?: number;
  creditRemainingPaise?: number;
  shareRevoked?: boolean;
  cancelIdempotencyKey?: string | null;
  cancelRestoredBatches?: string[];
  cancelSkippedBatches?: Array<{ batchId: string; reason: string }>;
  lines?: CancelSaleLineSnapshot[];
}

export interface CancelSaleBatchRestorePlan {
  batchId: string;
  previousQuantity: number;
  restoredQuantity: number;
  finalBalance: number;
  movements: Array<{
    productId: string;
    quantityDelta: number;
    balanceAfter: number;
  }>;
}

export interface CancelSaleGeneralItemRestorePlan {
  itemId: string;
  virtualBatchId: string;
  itemNameSnapshot: string;
  branchId: string | null;
  previousQuantity: number;
  restoredQuantity: number;
  finalBalance: number;
  movements: Array<{
    quantityDelta: number;
    balanceAfter: number;
  }>;
}

export interface CancelSalePlanResult {
  alreadyCancelled: boolean;
  idempotentReplay: boolean;
  saleId: string;
  pharmacyId: string;
  reason: string;
  idempotencyKey: string | null;
  shareRevoked: boolean;
  restoredBatches: string[];
  skippedBatches: Array<{ batchId: string; reason: string }>;
  batchRestores: CancelSaleBatchRestorePlan[];
  generalItemRestores: CancelSaleGeneralItemRestorePlan[];
  customerUpdate: {
    customerId: string;
    totalSpentPaise: number;
    creditBalancePaise: number;
    creditReversalPaise: number;
  } | null;
  ledgerEntry: {
    customerId: string;
    branchId: string | null;
    amountDeltaPaise: number;
    balanceAfterPaise: number;
    referenceNumber: string;
    notes: string;
  } | null;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export function normalizeCancelSaleInput(payload: CancelSaleInput): {
  saleId: string;
  reason: string;
  idempotencyKey: string | null;
} {
  const saleId = typeof payload?.saleId === 'string' ? payload.saleId.trim() : '';
  if (!saleId || !VALID_ID_RE.test(saleId)) {
    throw new BackendCallError('invalid-argument', 'Invalid invoice identifier.');
  }
  const reason = typeof payload?.reason === 'string' ? payload.reason.trim() : '';
  if (reason.length < 3 || reason.length > 200) {
    throw new BackendCallError(
      'invalid-argument',
      'Cancellation reason must be between 3 and 200 characters.'
    );
  }
  let idempotencyKey: string | null = null;
  if (payload?.idempotencyKey !== undefined && payload.idempotencyKey !== null) {
    const trimmedKey = String(payload.idempotencyKey).trim();
    if (trimmedKey.length < 8 || !VALID_ID_RE.test(trimmedKey)) {
      throw new BackendCallError('invalid-argument', 'Invalid cancellation idempotency key.');
    }
    idempotencyKey = trimmedKey;
  }
  return { saleId, reason, idempotencyKey };
}

export function computeCancelSaleTransactionPlan(params: {
  payload: CancelSaleInput;
  actorUid: string;
  sale: CancelSaleSnapshot | null;
  member: CancelSaleMembershipSnapshot | null;
  pharmacy: CancelSalePharmacySnapshot | null;
  customer: Record<string, unknown> | null;
  batches: Map<string, Record<string, unknown>>;
  generalItems: Map<string, Record<string, unknown>>;
  nowMs: number;
}): CancelSalePlanResult {
  const { actorUid, sale, member, pharmacy, customer, batches, generalItems, nowMs } = params;
  const normalized = normalizeCancelSaleInput(params.payload);

  if (!sale) {
    throw new BackendCallError('not-found', 'Sale not found.');
  }
  const pharmacyId = typeof sale.pharmacyId === 'string' ? sale.pharmacyId.trim() : '';
  if (!pharmacyId || !VALID_ID_RE.test(pharmacyId)) {
    throw new BackendCallError('failed-precondition', 'Sale is missing pharmacyId.');
  }

  assertOperationalMembershipAndSubscription({
    member,
    pharmacy,
    actorUid,
    nowMs,
    ownerRequiredMessage: 'Only the pharmacy owner can cancel sales.',
    actionLabel: 'cancel sales',
  });

  const resolvedSaleId =
    typeof sale.saleId === 'string' && sale.saleId.trim() ? sale.saleId.trim() : normalized.saleId;

  if (sale.status === 'cancelled') {
    if (
      normalized.idempotencyKey &&
      sale.cancelIdempotencyKey === normalized.idempotencyKey
    ) {
      return {
        alreadyCancelled: true,
        idempotentReplay: true,
        saleId: resolvedSaleId,
        pharmacyId,
        reason: normalized.reason,
        idempotencyKey: normalized.idempotencyKey,
        shareRevoked: Boolean(sale.shareRevoked ?? true),
        restoredBatches: Array.isArray(sale.cancelRestoredBatches)
          ? sale.cancelRestoredBatches
          : [],
        skippedBatches: Array.isArray(sale.cancelSkippedBatches)
          ? sale.cancelSkippedBatches
          : [],
        batchRestores: [],
        generalItemRestores: [],
        customerUpdate: null,
        ledgerEntry: null,
      };
    }
    throw new BackendCallError('failed-precondition', 'Sale is already cancelled.');
  }

  const saleLines = Array.isArray(sale.lines) ? sale.lines : [];
  const restoreQtyByBatch = new Map<string, number>();
  const eligibleLinesByBatch = new Map<string, Array<{ productId: string; quantity: number }>>();
  const restoreQtyByGi = new Map<string, number>();
  const eligibleLinesByGi = new Map<string, Array<{ virtualBatchId: string; quantity: number }>>();
  const skippedBatches: Array<{ batchId: string; reason: string }> = [];
  const skippedSet = new Set<string>();

  const pushSkipped = (batchId: string, reason: string) => {
    if (!skippedSet.has(batchId)) {
      skippedSet.add(batchId);
      skippedBatches.push({ batchId, reason });
    }
  };

  for (const line of saleLines) {
    const batchId = String(line.batchId || '');
    const productId = String(line.productId || '');
    const qty = Number(line.quantity || 0);
    if (!batchId || !Number.isSafeInteger(qty) || qty <= 0) {
      pushSkipped(batchId || 'unknown', 'invalid_line');
      continue;
    }

    if (isGeneralItemVirtualBatchId(batchId)) {
      const giId = getGeneralItemIdFromVirtualBatchId(batchId);
      const gi = giId ? generalItems.get(giId) : undefined;
      if (!gi || !giId) {
        pushSkipped(batchId, 'general_item_not_found');
        continue;
      }
      if (gi.pharmacyId !== pharmacyId) {
        pushSkipped(batchId, 'pharmacy_mismatch');
        continue;
      }
      if (gi.status !== 'active') {
        pushSkipped(batchId, `general_item_${String(gi.status || 'inactive')}`);
        continue;
      }
      restoreQtyByGi.set(giId, (restoreQtyByGi.get(giId) || 0) + qty);
      const giList = eligibleLinesByGi.get(giId) || [];
      giList.push({ virtualBatchId: batchId, quantity: qty });
      eligibleLinesByGi.set(giId, giList);
      continue;
    }

    const batch = batches.get(batchId);
    if (!batch) {
      pushSkipped(batchId, 'batch_not_found');
      continue;
    }
    if (batch.pharmacyId !== pharmacyId) {
      pushSkipped(batchId, 'pharmacy_mismatch');
      continue;
    }
    if (batch.status !== 'active') {
      pushSkipped(batchId, `batch_${String(batch.status || 'inactive')}`);
      continue;
    }
    restoreQtyByBatch.set(batchId, (restoreQtyByBatch.get(batchId) || 0) + qty);
    const list = eligibleLinesByBatch.get(batchId) || [];
    list.push({ productId, quantity: qty });
    eligibleLinesByBatch.set(batchId, list);
  }

  const restoredBatches: string[] = [];
  const batchRestores: CancelSaleBatchRestorePlan[] = [];
  for (const [batchId, totalRestoreQty] of restoreQtyByBatch.entries()) {
    const batch = batches.get(batchId)!;
    const startQ = typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0;
    const finalBalance = Math.min(10_000_000, startQ + totalRestoreQty);
    let runningBalance = startQ;
    const movements = (eligibleLinesByBatch.get(batchId) || []).map((l) => {
      runningBalance = Math.min(10_000_000, runningBalance + l.quantity);
      return {
        productId: l.productId,
        quantityDelta: l.quantity,
        balanceAfter: runningBalance,
      };
    });
    batchRestores.push({
      batchId,
      previousQuantity: startQ,
      restoredQuantity: totalRestoreQty,
      finalBalance,
      movements,
    });
    restoredBatches.push(batchId);
  }

  const generalItemRestores: CancelSaleGeneralItemRestorePlan[] = [];
  for (const [giId, totalRestoreQty] of restoreQtyByGi.entries()) {
    const gi = generalItems.get(giId)!;
    const virtualBatchId = `GI_${giId}`;
    const startQ = typeof gi.currentStockQty === 'number' ? Math.max(0, gi.currentStockQty) : 0;
    const finalBalance = Math.min(1_000_000, startQ + totalRestoreQty);
    let runningBalance = startQ;
    const movements = (eligibleLinesByGi.get(giId) || []).map((l) => {
      runningBalance = Math.min(1_000_000, runningBalance + l.quantity);
      return {
        quantityDelta: l.quantity,
        balanceAfter: runningBalance,
      };
    });
    generalItemRestores.push({
      itemId: giId,
      virtualBatchId,
      itemNameSnapshot: String(gi.name || '').slice(0, 160),
      branchId: typeof gi.branchId === 'string' && gi.branchId ? gi.branchId : sale.branchId || null,
      previousQuantity: startQ,
      restoredQuantity: totalRestoreQty,
      finalBalance,
      movements,
    });
    restoredBatches.push(virtualBatchId);
  }

  let customerUpdate: CancelSalePlanResult['customerUpdate'] = null;
  let ledgerEntry: CancelSalePlanResult['ledgerEntry'] = null;
  const saleCustomerId =
    typeof sale.customerId === 'string' && sale.customerId.trim() ? sale.customerId.trim() : null;

  if (saleCustomerId && customer && customer.pharmacyId === pharmacyId) {
    const prevSpent = typeof customer.totalSpentPaise === 'number' ? customer.totalSpentPaise : 0;
    const prevCredit =
      typeof customer.creditBalancePaise === 'number' ? customer.creditBalancePaise : 0;
    const saleTotal = typeof sale.totalPaise === 'number' ? sale.totalPaise : 0;
    const salePaid = typeof sale.amountPaidPaise === 'number' ? sale.amountPaidPaise : 0;
    const saleCreditAdded =
      typeof sale.creditRemainingPaise === 'number'
        ? sale.creditRemainingPaise
        : typeof sale.creditDuePaise === 'number'
          ? sale.creditDuePaise
          : sale.paymentMode === 'credit'
            ? Math.max(0, saleTotal - Math.min(saleTotal, salePaid))
            : 0;

    const creditReversal = Math.min(prevCredit, Math.max(0, saleCreditAdded));
    const nextCreditBalance = Math.max(0, prevCredit - Math.max(0, saleCreditAdded));

    customerUpdate = {
      customerId: saleCustomerId,
      totalSpentPaise: Math.max(0, prevSpent - saleTotal),
      creditBalancePaise: nextCreditBalance,
      creditReversalPaise: creditReversal,
    };

    if (creditReversal > 0) {
      const refNum =
        typeof sale.invoiceNumber === 'string' && sale.invoiceNumber.trim().length >= 3
          ? sale.invoiceNumber.trim().slice(0, 64)
          : resolvedSaleId.slice(0, 64);
      ledgerEntry = {
        customerId: saleCustomerId,
        branchId: sale.branchId || null,
        amountDeltaPaise: -creditReversal,
        balanceAfterPaise: nextCreditBalance,
        referenceNumber: refNum,
        notes: `Invoice cancelled: ${normalized.reason}`.slice(0, 240),
      };
    }
  }

  return {
    alreadyCancelled: false,
    idempotentReplay: false,
    saleId: resolvedSaleId,
    pharmacyId,
    reason: normalized.reason,
    idempotencyKey: normalized.idempotencyKey,
    shareRevoked: true,
    restoredBatches,
    skippedBatches,
    batchRestores,
    generalItemRestores,
    customerUpdate,
    ledgerEntry,
  };
}
