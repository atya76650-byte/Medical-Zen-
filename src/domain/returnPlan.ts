import type {
  ReturnDisposition,
  ReturnInspectionStatus,
  ReturnRefundMode,
  ReturnType,
} from '../types/pharmacy.ts';
import { assertOperationalMembershipAndSubscription } from './accessControl.ts';
import { BackendCallError } from './callableErrors.ts';
import { computeGst, getFinancialYear } from './rules.ts';

export interface CreateReturnInputLine {
  productId: string;
  batchId: string;
  quantity: number;
  unitPricePaise?: number;
  disposition?: ReturnDisposition;
}

export interface CreateReturnInput {
  pharmacyId: string;
  branchId?: string | null;
  type: ReturnType;
  referenceId: string;
  reason: string;
  refundMode: ReturnRefundMode;
  idempotencyKey: string;
  lines: CreateReturnInputLine[];
}

export interface ReturnPlanLine {
  productId: string;
  productNameSnapshot: string;
  batchId: string;
  batchNumberSnapshot: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  gstPercent: number;
  taxAdjustedPaise: number;
  discountAdjustedPaise?: number;
  itcReversalPaise?: number;
  disposition?: ReturnDisposition;
  inspectionOutcome?: 'pending';
}

export interface ReturnTransactionPlan {
  returnId: string;
  creditNoteNumber: string | null;
  debitNoteNumber: string | null;
  seqUpdateField: 'nextCreditNoteSeq' | 'nextDebitNoteSeq';
  seqNextValue: number;
  totalPaise: number;
  taxAdjustedPaise: number;
  itcReversalPaise: number;
  discountAdjustedPaise: number;
  inspectionStatus: ReturnInspectionStatus;
  resolvedBranchId: string | null;
  customerId: string | null;
  supplierId: string | null;
  partyName: string | null;
  referenceNumber: string;
  lines: ReturnPlanLine[];
  batchDeductions: Array<{
    batchId: string;
    nextQuantityOnHand: number;
  }>;
  stockMovements: Array<{
    id: string;
    branchId: string | null;
    batchId: string;
    productId: string;
    quantityDelta: number;
    balanceAfter: number;
    reason: string;
  }>;
  customerUpdate: {
    customerId: string;
    nextCreditBalancePaise: number;
  } | null;
  saleCreditUpdate: {
    saleId: string;
    nextCreditRemainingPaise: number;
    nextPaymentStatus: 'paid' | 'partial';
    settled: boolean;
  } | null;
  customerLedgerEntry: {
    entryId: string;
    customerId: string;
    amountDeltaPaise: number;
    balanceAfterPaise: number;
    referenceNumber: string;
    notes: string;
  } | null;
  supplierUpdate: {
    supplierId: string;
    nextTotalReturnedPaise: number;
    nextPayableBalancePaise?: number;
  } | null;
  supplierLedgerEntry: {
    entryId: string;
    supplierId: string;
    amountDeltaPaise: number;
    balanceAfterPaise: number;
    referenceNumber: string;
    invoiceNumber: string | null;
    notes: string;
  } | null;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_REFUND_MODES: ReadonlySet<string> = new Set(['cash', 'upi', 'card', 'credit_adjustment']);
const VALID_DISPOSITIONS: ReadonlySet<string> = new Set(['restockable', 'quarantined', 'written_off']);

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

function roundHalfUpDiv(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.floor((numerator + denominator / 2) / denominator);
}

function assertSafeNonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new BackendCallError('failed-precondition', `Invalid monetary value for ${label}.`);
  }
  return value;
}

export function buildReturnDocId(pharmacyId: string, idempotencyKey: string): string {
  const cleanPharmacyId = String(pharmacyId || '').trim();
  const safeKey = idempotencyKey.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const maxKeyLen = Math.max(8, Math.min(64, 120 - cleanPharmacyId.length - 1));
  const trimmedKey =
    safeKey.length >= 8 ? safeKey.slice(0, maxKeyLen) : `${safeKey}_return`.slice(0, maxKeyLen);
  return `${cleanPharmacyId}_${trimmedKey}`;
}

export function normalizeCreateReturnInput(payload: CreateReturnInput): CreateReturnInput {
  if (!payload || !VALID_ID_RE.test(payload.pharmacyId || '')) {
    throw new BackendCallError('invalid-argument', 'Invalid pharmacy identifier.');
  }
  if (payload.branchId && !VALID_ID_RE.test(payload.branchId)) {
    throw new BackendCallError('invalid-argument', 'Invalid branch identifier.');
  }
  if (payload.type !== 'sales_return' && payload.type !== 'purchase_return') {
    throw new BackendCallError('invalid-argument', 'Invalid return type.');
  }
  if (!VALID_ID_RE.test(payload.referenceId || '')) {
    throw new BackendCallError('invalid-argument', 'Invalid reference invoice identifier.');
  }
  if (!VALID_REFUND_MODES.has(payload.refundMode)) {
    throw new BackendCallError('invalid-argument', 'Invalid refund mode.');
  }
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  if (reason.length < 2 || reason.length > 240) {
    throw new BackendCallError('invalid-argument', 'Enter a return reason (2 to 240 characters).');
  }
  const idempotencyKey =
    typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey.trim() : '';
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new BackendCallError('invalid-argument', 'Invalid return idempotency key.');
  }
  if (!Array.isArray(payload.lines) || payload.lines.length === 0 || payload.lines.length > 100) {
    throw new BackendCallError('invalid-argument', 'Return must include between 1 and 100 line items.');
  }
  const lines: CreateReturnInputLine[] = payload.lines.map((line) => {
    if (!VALID_ID_RE.test(line.productId || '') || !VALID_ID_RE.test(line.batchId || '')) {
      throw new BackendCallError('invalid-argument', 'Invalid product or batch identifier in return.');
    }
    if (
      typeof line.quantity !== 'number' ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity <= 0 ||
      line.quantity > 100000
    ) {
      throw new BackendCallError('invalid-argument', 'Return quantity must be a positive integer.');
    }
    if (
      line.unitPricePaise !== undefined &&
      (typeof line.unitPricePaise !== 'number' ||
        !Number.isSafeInteger(line.unitPricePaise) ||
        line.unitPricePaise < 0)
    ) {
      throw new BackendCallError('invalid-argument', 'Invalid return unit price.');
    }
    const disposition =
      line.disposition && VALID_DISPOSITIONS.has(line.disposition)
        ? line.disposition
        : undefined;
    return {
      productId: line.productId,
      batchId: line.batchId,
      quantity: line.quantity,
      ...(line.unitPricePaise !== undefined ? { unitPricePaise: line.unitPricePaise } : {}),
      ...(disposition ? { disposition } : {}),
    };
  });

  return {
    pharmacyId: payload.pharmacyId,
    branchId: payload.branchId || null,
    type: payload.type,
    referenceId: payload.referenceId,
    reason,
    refundMode: payload.refundMode,
    idempotencyKey,
    lines,
  };
}

export function computeCreateReturnPlan(params: {
  payload: CreateReturnInput;
  member: { status?: string; role?: string } | null;
  pharmacy: {
    subscriptionStatus?: string;
    membershipExpiresAt?: unknown;
    trialEndsAt?: unknown;
    invoicePrefix?: string;
    nextCreditNoteSeq?: number | null;
    nextDebitNoteSeq?: number | null;
  } | null;
  refDoc: Record<string, unknown> | null;
  priorReturns: Array<Record<string, unknown>>;
  partyDoc: { id: string; data: Record<string, unknown> } | null;
  products: Map<string, Record<string, unknown>>;
  batches: Map<string, Record<string, unknown>>;
  nowMs: number;
}): ReturnTransactionPlan {
  const { member, pharmacy, refDoc, priorReturns, partyDoc, products, batches, nowMs } = params;
  const normalized = normalizeCreateReturnInput(params.payload);

  assertOperationalMembershipAndSubscription({
    member,
    pharmacy,
    nowMs,
    ownerRequiredMessage: 'Only the Pharmacy Owner can process returns.',
    actionLabel: 'process returns',
  });

  if (!refDoc) {
    throw new BackendCallError(
      'not-found',
      normalized.type === 'sales_return' ? 'Referenced sale not found.' : 'Referenced purchase not found.'
    );
  }
  if (refDoc.pharmacyId !== normalized.pharmacyId) {
    throw new BackendCallError('permission-denied', 'Referenced document does not belong to this pharmacy.');
  }
  if (normalized.type === 'sales_return' && refDoc.status !== 'completed') {
    throw new BackendCallError('failed-precondition', 'Returns can only be recorded against completed sales.');
  }
  if (normalized.type === 'purchase_return' && refDoc.status !== 'posted') {
    throw new BackendCallError('failed-precondition', 'Returns can only be recorded against posted purchases.');
  }

  const priorReturnedByKey = new Map<string, { qty: number; amountPaise: number; taxPaise: number }>();
  const priorPurchaseReturnByBatch = new Map<string, { qty: number; amountPaise: number; taxPaise: number }>();

  for (const rData of priorReturns) {
    if (!rData || rData.type !== normalized.type) continue;
    const rLines = Array.isArray(rData.lines) ? (rData.lines as Array<Record<string, unknown>>) : [];
    for (const rl of rLines) {
      const key = `${String(rl.productId || '')}::${String(rl.batchId || '')}`;
      const prev = priorReturnedByKey.get(key) || { qty: 0, amountPaise: 0, taxPaise: 0 };
      priorReturnedByKey.set(key, {
        qty: prev.qty + (Number(rl.quantity) || 0),
        amountPaise: prev.amountPaise + (Number(rl.lineTotalPaise) || 0),
        taxPaise: prev.taxPaise + (Number(rl.taxAdjustedPaise) || 0),
      });

      const normBatch = String(rl.batchNumberSnapshot || rl.batchId || '').trim().toUpperCase();
      const bKey = `${String(rl.productId || '')}::${normBatch}`;
      const prevB = priorPurchaseReturnByBatch.get(bKey) || { qty: 0, amountPaise: 0, taxPaise: 0 };
      priorPurchaseReturnByBatch.set(bKey, {
        qty: prevB.qty + (Number(rl.quantity) || 0),
        amountPaise: prevB.amountPaise + (Number(rl.lineTotalPaise) || 0),
        taxPaise: prevB.taxPaise + (Number(rl.taxAdjustedPaise) || 0),
      });
    }
  }

  const qtyByBatch = new Map<string, number>();
  let totalPaise = 0;
  let totalTaxAdjustedPaise = 0;
  let totalItcReversalPaise = 0;
  let totalDiscountAdjustedPaise = 0;
  let finalLines: ReturnPlanLine[];

  if (normalized.type === 'sales_return') {
    const saleLines = Array.isArray(refDoc.lines)
      ? (refDoc.lines as Array<Record<string, unknown>>)
      : [];
    if (saleLines.length === 0) {
      throw new BackendCallError('failed-precondition', 'Original invoice has no line items.');
    }
    const saleLineByKey = new Map<string, Record<string, unknown>>();
    for (const sl of saleLines) {
      saleLineByKey.set(`${String(sl.productId || '')}::${String(sl.batchId || '')}`, sl);
    }

    const seenKeys = new Set<string>();
    finalLines = normalized.lines.map((line) => {
      const key = `${line.productId}::${line.batchId}`;
      if (seenKeys.has(key)) {
        throw new BackendCallError('invalid-argument', 'Duplicate product/batch line in return.');
      }
      seenKeys.add(key);

      const prod = products.get(line.productId);
      if (!prod) throw new BackendCallError('not-found', `Product ${line.productId} not found.`);
      if (prod.pharmacyId !== normalized.pharmacyId) {
        throw new BackendCallError('permission-denied', 'Product does not belong to this pharmacy.');
      }
      const batch = batches.get(line.batchId);
      if (!batch) throw new BackendCallError('not-found', `Batch ${line.batchId} not found.`);
      if (batch.pharmacyId !== normalized.pharmacyId || batch.productId !== line.productId) {
        throw new BackendCallError('permission-denied', 'Batch does not match product or pharmacy.');
      }
      const soldLine = saleLineByKey.get(key);
      if (!soldLine) {
        throw new BackendCallError(
          'failed-precondition',
          `${String(prod.name || line.productId)} (batch ${String(batch.batchNumber || line.batchId)}) was not part of this invoice.`
        );
      }

      const soldQty = Number(soldLine.quantity || 0);
      const prior = priorReturnedByKey.get(key) || { qty: 0, amountPaise: 0, taxPaise: 0 };
      const remainingQty = Math.max(0, soldQty - prior.qty);
      if (line.quantity > remainingQty) {
        throw new BackendCallError(
          'failed-precondition',
          `Cannot return ${line.quantity} unit(s) of ${String(prod.name || line.productId)}; only ${remainingQty} remain returnable.`
        );
      }

      const soldLineTotal = assertSafeNonNegInt(soldLine.lineTotalPaise, 'soldLine.lineTotalPaise');
      const soldUnitPrice = assertSafeNonNegInt(soldLine.unitPricePaise, 'soldLine.unitPricePaise');
      const remainingAmountCap = Math.max(0, soldLineTotal - prior.amountPaise);
      const rawProrated = roundHalfUpDiv(soldLineTotal * line.quantity, soldQty);
      const lineTotalPaise =
        line.quantity === remainingQty
          ? remainingAmountCap
          : Math.min(remainingAmountCap, rawProrated);

      const gstPercent =
        typeof soldLine.gstPercent === 'number' ? soldLine.gstPercent : Number(prod.gstPercent || 0);
      const taxAdjustedPaise = computeGst(lineTotalPaise, gstPercent).gstPaise;
      const discountAdjustedPaise = Math.max(0, soldUnitPrice * line.quantity - lineTotalPaise);

      totalPaise += lineTotalPaise;
      totalTaxAdjustedPaise += taxAdjustedPaise;
      totalDiscountAdjustedPaise += discountAdjustedPaise;

      return {
        productId: line.productId,
        productNameSnapshot: String(prod.name || line.productId),
        batchId: line.batchId,
        batchNumberSnapshot: String(batch.batchNumber || line.batchId),
        quantity: line.quantity,
        unitPricePaise: soldUnitPrice,
        lineTotalPaise,
        gstPercent,
        taxAdjustedPaise,
        discountAdjustedPaise,
        disposition: line.disposition ?? 'restockable',
        inspectionOutcome: 'pending',
      };
    });

    if (normalized.refundMode === 'credit_adjustment') {
      if (!partyDoc || partyDoc.data.pharmacyId !== normalized.pharmacyId) {
        throw new BackendCallError(
          'failed-precondition',
          'Credit adjustment refund requires a linked active customer.'
        );
      }
      const curCredit =
        typeof partyDoc.data.creditBalancePaise === 'number'
          ? partyDoc.data.creditBalancePaise
          : 0;
      const invoiceRemaining = typeof refDoc.creditRemainingPaise === 'number'
        ? refDoc.creditRemainingPaise
        : refDoc.paymentStatus === 'paid' ? 0
          : Math.max(0, Number(refDoc.creditDuePaise ?? 0) - Number(refDoc.creditPaidPaise ?? 0));
      if (!Number.isSafeInteger(invoiceRemaining) || totalPaise > invoiceRemaining) {
        throw new BackendCallError('failed-precondition', 'Credit adjustment exceeds this invoice’s outstanding balance. Review the refund method.');
      }
      if (totalPaise > curCredit) {
        throw new BackendCallError(
          'failed-precondition',
          `Credit adjustment (₹${(totalPaise / 100).toFixed(2)}) exceeds customer outstanding credit (₹${(curCredit / 100).toFixed(2)}).`
        );
      }
    }
  } else {
    const purchaseLines = Array.isArray(refDoc.lines)
      ? (refDoc.lines as Array<Record<string, unknown>>)
      : [];
    const origByProdBatch = new Map<
      string,
      { physicalQty: number; lineTotalPaise: number; gstPaise: number; gstPercent: number }
    >();
    for (const pl of purchaseLines) {
      const normBatch = String(pl.batchNumber || '').trim().toUpperCase();
      const k = `${String(pl.productId || '')}::${normBatch}`;
      const phys = Number(pl.quantity || 0) + Number(pl.freeQuantity || 0);
      const lineTot = Number(pl.lineTotalPaise || 0);
      const lineGst = Number(pl.gstPaise || 0);
      const prev = origByProdBatch.get(k);
      if (prev) {
        prev.physicalQty += phys;
        prev.lineTotalPaise += lineTot;
        prev.gstPaise += lineGst;
      } else {
        origByProdBatch.set(k, {
          physicalQty: phys,
          lineTotalPaise: lineTot,
          gstPaise: lineGst,
          gstPercent: Number(pl.gstPercent || 0),
        });
      }
    }

    const itcEligibleOnPurchase = refDoc.itcEligibility === 'eligible';
    const seenBatchIds = new Set<string>();

    finalLines = normalized.lines.map((line) => {
      if (seenBatchIds.has(line.batchId)) {
        throw new BackendCallError('invalid-argument', 'Duplicate batch line in purchase return.');
      }
      seenBatchIds.add(line.batchId);

      const prod = products.get(line.productId);
      if (!prod) throw new BackendCallError('not-found', `Product ${line.productId} not found.`);
      if (prod.pharmacyId !== normalized.pharmacyId) {
        throw new BackendCallError('permission-denied', 'Product does not belong to this pharmacy.');
      }
      const batch = batches.get(line.batchId);
      if (!batch) throw new BackendCallError('not-found', `Batch ${line.batchId} not found.`);
      if (batch.pharmacyId !== normalized.pharmacyId || batch.productId !== line.productId) {
        throw new BackendCallError('permission-denied', 'Batch does not match product or pharmacy.');
      }
      if (batch.status !== 'active') {
        throw new BackendCallError(
          'failed-precondition',
          `Batch ${String(batch.batchNumber || line.batchId)} is ${String(batch.status)} and cannot accept return movement.`
        );
      }

      qtyByBatch.set(line.batchId, (qtyByBatch.get(line.batchId) || 0) + line.quantity);
      const normBatch = String(batch.batchNumber || '').trim().toUpperCase();
      const k = `${line.productId}::${normBatch}`;

      let unitPrice: number;
      let lineTotalPaise: number;
      let gstPercent = Number(prod.gstPercent || 0);
      let taxAdjustedPaise = 0;
      let itcReversalPaise = 0;

      if (purchaseLines.length > 0) {
        const orig = origByProdBatch.get(k);
        if (!orig) {
          throw new BackendCallError(
            'failed-precondition',
            `${String(prod.name || line.productId)} (batch ${String(batch.batchNumber || line.batchId)}) was not part of this purchase invoice.`
          );
        }
        const prior = priorPurchaseReturnByBatch.get(k) || { qty: 0, amountPaise: 0, taxPaise: 0 };
        const remainingReturnable = Math.max(0, orig.physicalQty - prior.qty);
        if (line.quantity > remainingReturnable) {
          throw new BackendCallError(
            'failed-precondition',
            `Cannot return ${line.quantity} unit(s) of ${String(prod.name || line.productId)}; only ${remainingReturnable} remain returnable.`
          );
        }
        gstPercent = orig.gstPercent;
        const remainingAmountCap = Math.max(0, orig.lineTotalPaise - prior.amountPaise);
        const remainingTaxCap = Math.max(0, orig.gstPaise - prior.taxPaise);
        const isFinalReturn = line.quantity === remainingReturnable;

        if (line.unitPricePaise !== undefined) {
          unitPrice = assertSafeNonNegInt(line.unitPricePaise, 'unitPricePaise');
          lineTotalPaise = Math.min(remainingAmountCap, line.quantity * unitPrice);
        } else {
          const rawAmt = roundHalfUpDiv(orig.lineTotalPaise * line.quantity, orig.physicalQty);
          lineTotalPaise = isFinalReturn ? remainingAmountCap : Math.min(remainingAmountCap, rawAmt);
          unitPrice = roundHalfUpDiv(lineTotalPaise, line.quantity);
        }
        const rawTax = roundHalfUpDiv(orig.gstPaise * line.quantity, orig.physicalQty);
        taxAdjustedPaise = isFinalReturn ? remainingTaxCap : Math.min(remainingTaxCap, rawTax);
        itcReversalPaise = itcEligibleOnPurchase ? taxAdjustedPaise : 0;
      } else {
        unitPrice = assertSafeNonNegInt(
          line.unitPricePaise ?? batch.purchasePricePaise,
          'unitPricePaise'
        );
        lineTotalPaise = line.quantity * unitPrice;
      }

      totalPaise += lineTotalPaise;
      totalTaxAdjustedPaise += taxAdjustedPaise;
      totalItcReversalPaise += itcReversalPaise;

      return {
        productId: line.productId,
        productNameSnapshot: String(prod.name || line.productId),
        batchId: line.batchId,
        batchNumberSnapshot: String(batch.batchNumber || line.batchId),
        quantity: line.quantity,
        unitPricePaise: unitPrice,
        lineTotalPaise,
        gstPercent,
        taxAdjustedPaise,
        itcReversalPaise,
      };
    });

    for (const [batchId, qtyOut] of qtyByBatch.entries()) {
      const batch = batches.get(batchId)!;
      const onHand = typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0;
      if (onHand < qtyOut) {
        throw new BackendCallError(
          'failed-precondition',
          `Insufficient stock in batch ${String(batch.batchNumber || batchId)} for purchase return (${onHand} available).`
        );
      }
    }

    if (normalized.refundMode === 'credit_adjustment' && partyDoc) {
      const curPayable =
        typeof partyDoc.data.payableBalancePaise === 'number'
          ? partyDoc.data.payableBalancePaise
          : 0;
      if (totalPaise > curPayable) {
        throw new BackendCallError(
          'failed-precondition',
          `Debit note (₹${(totalPaise / 100).toFixed(2)}) exceeds outstanding supplier payable (₹${(curPayable / 100).toFixed(2)}). Choose Cash/UPI/Card refund for an already settled invoice.`
        );
      }
    }
  }

  const returnId = buildReturnDocId(normalized.pharmacyId, normalized.idempotencyKey);
  const resolvedBranchId =
    normalized.branchId || (typeof refDoc.branchId === 'string' ? refDoc.branchId : null);
  const prefix = ((pharmacy?.invoicePrefix) || 'MZ').trim() || 'MZ';
  const finYear = getFinancialYear(new Date(nowMs));

  let creditNoteNumber: string | null = null;
  let debitNoteNumber: string | null = null;
  let seqUpdateField: 'nextCreditNoteSeq' | 'nextDebitNoteSeq';
  let seqNextValue: number;

  const batchDeductions: ReturnTransactionPlan['batchDeductions'] = [];
  const stockMovements: ReturnTransactionPlan['stockMovements'] = [];

  if (normalized.type === 'sales_return') {
    const cnSeq =
      pharmacy?.nextCreditNoteSeq !== null &&
      pharmacy?.nextCreditNoteSeq !== undefined &&
      pharmacy.nextCreditNoteSeq >= 1
        ? Math.floor(pharmacy.nextCreditNoteSeq)
        : 1;
    creditNoteNumber = `${prefix}/CN/${finYear}/${cnSeq.toString().padStart(5, '0')}`;
    seqUpdateField = 'nextCreditNoteSeq';
    seqNextValue = cnSeq + 1;
  } else {
    const dnSeq =
      pharmacy?.nextDebitNoteSeq !== null &&
      pharmacy?.nextDebitNoteSeq !== undefined &&
      pharmacy.nextDebitNoteSeq >= 1
        ? Math.floor(pharmacy.nextDebitNoteSeq)
        : 1;
    debitNoteNumber = `${prefix}/DN/${finYear}/${dnSeq.toString().padStart(5, '0')}`;
    seqUpdateField = 'nextDebitNoteSeq';
    seqNextValue = dnSeq + 1;

    const runningBalances = new Map<string, number>();
    for (const [batchId, qtyOut] of qtyByBatch.entries()) {
      const startQ = typeof batches.get(batchId)!.quantityOnHand === 'number'
        ? (batches.get(batchId)!.quantityOnHand as number)
        : 0;
      runningBalances.set(batchId, startQ);
      batchDeductions.push({
        batchId,
        nextQuantityOnHand: startQ - qtyOut,
      });
    }
    finalLines.forEach((line, idx) => {
      const prevBal = runningBalances.get(line.batchId)!;
      const balAfter = prevBal - line.quantity;
      runningBalances.set(line.batchId, balAfter);
      stockMovements.push({
        id: `${returnId}_m${idx}`.slice(0, 128),
        branchId: resolvedBranchId,
        batchId: line.batchId,
        productId: line.productId,
        quantityDelta: -line.quantity,
        balanceAfter: balAfter,
        reason: normalized.reason,
      });
    });
  }

  let customerUpdate: ReturnTransactionPlan['customerUpdate'] = null;
  let saleCreditUpdate: ReturnTransactionPlan['saleCreditUpdate'] = null;
  let customerLedgerEntry: ReturnTransactionPlan['customerLedgerEntry'] = null;
  let supplierUpdate: ReturnTransactionPlan['supplierUpdate'] = null;
  let supplierLedgerEntry: ReturnTransactionPlan['supplierLedgerEntry'] = null;

  if (partyDoc && partyDoc.data.pharmacyId === normalized.pharmacyId) {
    if (normalized.type === 'sales_return' && normalized.refundMode === 'credit_adjustment') {
      const curCredit =
        typeof partyDoc.data.creditBalancePaise === 'number' ? partyDoc.data.creditBalancePaise : 0;
      const nextCredit = Math.max(0, curCredit - totalPaise);
      customerUpdate = { customerId: partyDoc.id, nextCreditBalancePaise: nextCredit };

      const curSaleRem =
        typeof refDoc.creditRemainingPaise === 'number'
          ? refDoc.creditRemainingPaise
          : Math.max(0, (Number(refDoc.creditDuePaise) || 0) - (Number(refDoc.creditPaidPaise) || 0));
      if (curSaleRem > 0) {
        const appliedToSale = Math.min(curSaleRem, totalPaise);
        const nextSaleRem = curSaleRem - appliedToSale;
        saleCreditUpdate = {
          saleId: normalized.referenceId,
          nextCreditRemainingPaise: nextSaleRem,
          nextPaymentStatus: nextSaleRem === 0 ? 'paid' : 'partial',
          settled: nextSaleRem === 0,
        };
      }

      customerLedgerEntry = {
        entryId: `${returnId}_cled`.slice(0, 128),
        customerId: partyDoc.id,
        amountDeltaPaise: -totalPaise,
        balanceAfterPaise: nextCredit,
        referenceNumber: creditNoteNumber!,
        notes: `Sales return credit adjustment (${String(refDoc.invoiceNumber || normalized.referenceId)})`.slice(0, 240),
      };
    } else if (normalized.type === 'purchase_return') {
      const curReturned =
        typeof partyDoc.data.totalReturnedPaise === 'number' ? partyDoc.data.totalReturnedPaise : 0;
      if (normalized.refundMode === 'credit_adjustment') {
        const curPayable =
          typeof partyDoc.data.payableBalancePaise === 'number'
            ? partyDoc.data.payableBalancePaise
            : 0;
        const nextPayable = Math.max(0, curPayable - totalPaise);
        supplierUpdate = {
          supplierId: partyDoc.id,
          nextTotalReturnedPaise: curReturned + totalPaise,
          nextPayableBalancePaise: nextPayable,
        };
        supplierLedgerEntry = {
          entryId: `${returnId}_sled`.slice(0, 128),
          supplierId: partyDoc.id,
          amountDeltaPaise: -totalPaise,
          balanceAfterPaise: nextPayable,
          referenceNumber: debitNoteNumber!,
          invoiceNumber:
            typeof refDoc.supplierInvoiceNo === 'string' ? refDoc.supplierInvoiceNo : null,
          notes: `Debit Note ${debitNoteNumber} (${String(refDoc.grnNumber || refDoc.supplierInvoiceNo || normalized.referenceId)})`.slice(0, 240),
        };
      } else {
        supplierUpdate = {
          supplierId: partyDoc.id,
          nextTotalReturnedPaise: curReturned + totalPaise,
        };
      }
    }
  }

  return {
    returnId,
    creditNoteNumber,
    debitNoteNumber,
    seqUpdateField,
    seqNextValue,
    totalPaise,
    taxAdjustedPaise: totalTaxAdjustedPaise,
    itcReversalPaise: totalItcReversalPaise,
    discountAdjustedPaise: totalDiscountAdjustedPaise,
    inspectionStatus: normalized.type === 'sales_return' ? 'pending' : 'inspected',
    resolvedBranchId,
    customerId: normalized.type === 'sales_return' ? (partyDoc?.id ?? null) : null,
    supplierId: normalized.type === 'purchase_return' ? (partyDoc?.id ?? null) : null,
    partyName: (() => {
      const rawName =
        normalized.type === 'sales_return'
          ? (typeof refDoc.customerName === 'string' && refDoc.customerName) ||
            (typeof partyDoc?.data.name === 'string' ? partyDoc.data.name : null)
          : (typeof refDoc.supplierName === 'string' && refDoc.supplierName) ||
            (typeof partyDoc?.data.name === 'string' ? partyDoc.data.name : null);
      return rawName ? String(rawName).trim().slice(0, 160) : null;
    })(),
    referenceNumber: (
      normalized.type === 'sales_return'
        ? String(refDoc.invoiceNumber || normalized.referenceId)
        : String(refDoc.supplierInvoiceNo || normalized.referenceId)
    ).slice(0, 128),
    lines: finalLines,
    batchDeductions,
    stockMovements,
    customerUpdate,
    saleCreditUpdate,
    customerLedgerEntry,
    supplierUpdate,
    supplierLedgerEntry,
  };
}

export type InspectOutcome = 'restocked' | 'quarantined' | 'written_off';

export interface InspectSalesReturnInput {
  pharmacyId: string;
  returnId: string;
  inspectionNotes?: string;
  idempotencyKey: string;
  lineOutcomes: Array<{
    productId: string;
    batchId: string;
    outcome: InspectOutcome;
  }>;
}

export interface InspectSalesReturnTransactionPlan {
  returnId: string;
  restockedCount: number;
  quarantinedCount: number;
  writtenOffCount: number;
  inspectionNotes: string | null;
  updatedLines: Array<Record<string, unknown>>;
  batchUpdates: Array<{
    batchId: string;
    quantityOnHand?: number;
    quarantinedQuantity?: number;
  }>;
  stockMovements: Array<{
    id: string;
    branchId: string | null;
    batchId: string;
    productId: string;
    quantityDelta: number;
    balanceAfter: number;
    reason: string;
  }>;
  generalItemUpdates: Array<{
    itemId: string;
    currentStockQty: number;
  }>;
  generalItemMovements: Array<{
    movementId: string;
    branchId: string | null;
    itemId: string;
    itemNameSnapshot: string;
    quantityDelta: number;
    balanceAfter: number;
    referenceId: string;
    reason: string;
  }>;
}

const VALID_INSPECT_OUTCOMES: ReadonlySet<string> = new Set([
  'restocked',
  'quarantined',
  'written_off',
]);

function isBatchExpiredAtMs(expiryDate: unknown, nowMs: number): boolean {
  const ms = toEpochMs(expiryDate);
  return ms > 0 && ms < nowMs;
}

export function normalizeInspectSalesReturnInput(
  payload: InspectSalesReturnInput
): InspectSalesReturnInput {
  if (!payload || !VALID_ID_RE.test(payload.pharmacyId || '')) {
    throw new BackendCallError('invalid-argument', 'Invalid pharmacy identifier.');
  }
  if (!VALID_ID_RE.test(payload.returnId || '')) {
    throw new BackendCallError('invalid-argument', 'Invalid return identifier.');
  }
  const idempotencyKey =
    typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey.trim() : '';
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    throw new BackendCallError('invalid-argument', 'Invalid inspection idempotency key.');
  }
  if (!Array.isArray(payload.lineOutcomes) || payload.lineOutcomes.length === 0 || payload.lineOutcomes.length > 100) {
    throw new BackendCallError('invalid-argument', 'Provide inspection outcomes for all returned items.');
  }
  const notes =
    typeof payload.inspectionNotes === 'string' ? payload.inspectionNotes.trim().slice(0, 240) : '';
  const lineOutcomes = payload.lineOutcomes.map((o) => {
    if (!VALID_ID_RE.test(o.productId || '') || !VALID_ID_RE.test(o.batchId || '')) {
      throw new BackendCallError('invalid-argument', 'Invalid product or batch identifier in inspection.');
    }
    if (!VALID_INSPECT_OUTCOMES.has(o.outcome)) {
      throw new BackendCallError('invalid-argument', 'Invalid inspection outcome.');
    }
    return {
      productId: o.productId,
      batchId: o.batchId,
      outcome: o.outcome,
    };
  });

  return {
    pharmacyId: payload.pharmacyId,
    returnId: payload.returnId,
    ...(notes ? { inspectionNotes: notes } : {}),
    idempotencyKey,
    lineOutcomes,
  };
}

export function computeInspectSalesReturnPlan(params: {
  payload: InspectSalesReturnInput;
  member: { status?: string; role?: string } | null;
  pharmacy: {
    subscriptionStatus?: string;
    membershipExpiresAt?: unknown;
    trialEndsAt?: unknown;
  } | null;
  returnDoc: Record<string, unknown> | null;
  batches: Map<string, Record<string, unknown>>;
  generalItemIds: Set<string>;
  generalItems: Map<string, Record<string, unknown>>;
  nowMs: number;
}): InspectSalesReturnTransactionPlan {
  const { member, pharmacy, returnDoc, batches, generalItemIds, generalItems, nowMs } = params;
  const normalized = normalizeInspectSalesReturnInput(params.payload);

  assertOperationalMembershipAndSubscription({
    member,
    pharmacy,
    nowMs,
    ownerRequiredMessage: 'Only the Pharmacy Owner can inspect and restock returned items.',
    actionLabel: 'inspect returns',
  });

  if (!returnDoc) {
    throw new BackendCallError('not-found', 'Return record not found.');
  }
  if (returnDoc.pharmacyId !== normalized.pharmacyId) {
    throw new BackendCallError('permission-denied', 'Return does not belong to this pharmacy.');
  }
  if (returnDoc.type !== 'sales_return') {
    throw new BackendCallError('failed-precondition', 'Only sales returns require inspection.');
  }
  if (returnDoc.inspectionStatus === 'inspected') {
    throw new BackendCallError('failed-precondition', 'Sales return has already been inspected.');
  }

  const lines = Array.isArray(returnDoc.lines)
    ? (returnDoc.lines as Array<Record<string, unknown>>)
    : [];
  const outcomeByKey = new Map<string, InspectOutcome>();
  for (const o of normalized.lineOutcomes) {
    outcomeByKey.set(`${o.productId}::${o.batchId}`, o.outcome);
  }

  const branchId = typeof returnDoc.branchId === 'string' ? returnDoc.branchId : null;
  const creditNoteLabel =
    typeof returnDoc.creditNoteNumber === 'string' && returnDoc.creditNoteNumber
      ? returnDoc.creditNoteNumber
      : normalized.returnId;
  const movementReason = `Approved return inspection (${creditNoteLabel})`.slice(0, 240);

  const runningOnHand = new Map<string, number>();
  const deltaQuarantinedByBatch = new Map<string, number>();
  const restockMedLines: Array<{ productId: string; batchId: string; quantity: number }> = [];
  const runningGiStock = new Map<string, number>();
  const restockGiLines: Array<{ itemId: string; itemName: string; quantity: number }> = [];

  let restockedCount = 0;
  let quarantinedCount = 0;
  let writtenOffCount = 0;

  const updatedLines = lines.map((line) => {
    const productId = String(line.productId || '');
    const batchId = String(line.batchId || '');
    const key = `${productId}::${batchId}`;
    const outcome = outcomeByKey.get(key);
    if (!outcome) {
      throw new BackendCallError(
        'invalid-argument',
        `Inspection outcome is required for ${String(line.productNameSnapshot || productId)}.`
      );
    }

    const qty = Number(line.quantity || 0);
    const isGeneral = generalItemIds.has(batchId);

    if (isGeneral) {
      const gi = generalItems.get(productId);
      if (!gi) {
        throw new BackendCallError('not-found', `General item ${productId} not found.`);
      }
      if (outcome === 'restocked') {
        if (gi.status !== 'active') {
          throw new BackendCallError(
            'failed-precondition',
            `${String(gi.name || productId)} is ${String(gi.status)} and cannot be restocked.`
          );
        }
        if (gi.trackBatchExpiry === true && isBatchExpiredAtMs(gi.expiryDate, nowMs)) {
          throw new BackendCallError(
            'failed-precondition',
            `${String(gi.name || productId)} is expired and must be quarantined or written off instead of restocked.`
          );
        }
        const curQty = runningGiStock.has(productId)
          ? runningGiStock.get(productId)!
          : typeof gi.currentStockQty === 'number'
            ? gi.currentStockQty
            : 0;
        runningGiStock.set(productId, curQty + qty);
        restockGiLines.push({
          itemId: productId,
          itemName: String(gi.name || line.productNameSnapshot || productId).slice(0, 160),
          quantity: qty,
        });
        restockedCount += qty;
      } else if (outcome === 'quarantined') {
        quarantinedCount += qty;
      } else {
        writtenOffCount += qty;
      }
    } else {
      const batch = batches.get(batchId);
      if (!batch) {
        throw new BackendCallError('not-found', `Batch ${batchId} not found.`);
      }
      if (outcome === 'restocked') {
        if (batch.status !== 'active') {
          throw new BackendCallError(
            'failed-precondition',
            `Batch ${String(batch.batchNumber || batchId)} has status "${String(batch.status)}" and cannot be restocked.`
          );
        }
        if (isBatchExpiredAtMs(batch.expiryDate, nowMs)) {
          throw new BackendCallError(
            'failed-precondition',
            `Batch ${String(batch.batchNumber || batchId)} is expired and must be quarantined or written off instead of restocked.`
          );
        }
        const startQ = runningOnHand.has(batchId)
          ? runningOnHand.get(batchId)!
          : typeof batch.quantityOnHand === 'number'
            ? batch.quantityOnHand
            : 0;
        runningOnHand.set(batchId, startQ + qty);
        restockMedLines.push({ productId, batchId, quantity: qty });
        restockedCount += qty;
      } else if (outcome === 'quarantined') {
        deltaQuarantinedByBatch.set(batchId, (deltaQuarantinedByBatch.get(batchId) || 0) + qty);
        quarantinedCount += qty;
      } else {
        writtenOffCount += qty;
      }
    }

    return {
      ...line,
      disposition:
        outcome === 'restocked'
          ? 'restockable'
          : outcome === 'quarantined'
            ? 'quarantined'
            : 'written_off',
      inspectionOutcome: outcome,
    };
  });

  const touchedBatchIds = new Set<string>([
    ...Array.from(runningOnHand.keys()),
    ...Array.from(deltaQuarantinedByBatch.keys()),
  ]);
  const batchUpdates: InspectSalesReturnTransactionPlan['batchUpdates'] = [];
  for (const batchId of touchedBatchIds) {
    const batch = batches.get(batchId)!;
    const upd: InspectSalesReturnTransactionPlan['batchUpdates'][number] = { batchId };
    if (runningOnHand.has(batchId)) {
      upd.quantityOnHand = runningOnHand.get(batchId)!;
    }
    if (deltaQuarantinedByBatch.has(batchId)) {
      const prevQ =
        typeof batch.quarantinedQuantity === 'number' ? batch.quarantinedQuantity : 0;
      upd.quarantinedQuantity = prevQ + deltaQuarantinedByBatch.get(batchId)!;
    }
    batchUpdates.push(upd);
  }

  const stockMovements: InspectSalesReturnTransactionPlan['stockMovements'] = [];
  const runningBalForMov = new Map<string, number>();
  restockMedLines.forEach((rl, idx) => {
    const batch = batches.get(rl.batchId)!;
    const startBal = runningBalForMov.has(rl.batchId)
      ? runningBalForMov.get(rl.batchId)!
      : typeof batch.quantityOnHand === 'number'
        ? batch.quantityOnHand
        : 0;
    const nextBal = startBal + rl.quantity;
    runningBalForMov.set(rl.batchId, nextBal);
    stockMovements.push({
      id: `${normalized.returnId}_in${idx}`.slice(0, 128),
      branchId,
      batchId: rl.batchId,
      productId: rl.productId,
      quantityDelta: rl.quantity,
      balanceAfter: nextBal,
      reason: movementReason,
    });
  });

  const generalItemUpdates: InspectSalesReturnTransactionPlan['generalItemUpdates'] = [];
  for (const [itemId, nextQty] of runningGiStock.entries()) {
    generalItemUpdates.push({ itemId, currentStockQty: nextQty });
  }

  const generalItemMovements: InspectSalesReturnTransactionPlan['generalItemMovements'] = [];
  const runningGiBalForMov = new Map<string, number>();
  restockGiLines.forEach((gl, idx) => {
    const gi = generalItems.get(gl.itemId)!;
    const startBal = runningGiBalForMov.has(gl.itemId)
      ? runningGiBalForMov.get(gl.itemId)!
      : typeof gi.currentStockQty === 'number'
        ? gi.currentStockQty
        : 0;
    const nextBal = startBal + gl.quantity;
    runningGiBalForMov.set(gl.itemId, nextBal);
    generalItemMovements.push({
      movementId: `${normalized.returnId}_gi${idx}`.slice(0, 128),
      branchId,
      itemId: gl.itemId,
      itemNameSnapshot: gl.itemName,
      quantityDelta: gl.quantity,
      balanceAfter: nextBal,
      referenceId: normalized.returnId,
      reason: movementReason,
    });
  });

  return {
    returnId: normalized.returnId,
    restockedCount,
    quarantinedCount,
    writtenOffCount,
    inspectionNotes: normalized.inspectionNotes || null,
    updatedLines,
    batchUpdates,
    stockMovements,
    generalItemUpdates,
    generalItemMovements,
  };
}
