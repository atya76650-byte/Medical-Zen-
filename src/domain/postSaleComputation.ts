import type {
  PaymentComponent,
  PaymentMode,
  PurchaseSupplyType,
  ScheduleHPrescription,
  TaxCategory,
} from '../types/pharmacy.ts';
import {
  allocateDiscount,
  computeKolkataDueDate,
  computeRoundOff,
  formatInvoiceNumber,
  getFinancialYear,
  getKolkataDateString,
  isBatchExpired,
  reconcileSplitTenders,
} from './rules.ts';
import { computeGstTaxSplit } from './taxRules.ts';
import { assertOperationalMembershipAndSubscription } from './accessControl.ts';
import { BackendCallError } from './callableErrors.ts';

export interface PostSaleInputLine {
  productId: string;
  batchId: string;
  quantity: number;
  packUnit?: string;
  packQty?: number;
  hsnCodeSnapshot?: string | null;
  taxCategorySnapshot?: TaxCategory;
}

export interface PostSaleInput {
  pharmacyId: string;
  branchId?: string | null;
  customerId?: string | null;
  idempotencyKey: string;
  lines: PostSaleInputLine[];
  customerName?: string | null;
  customerPhone?: string | null;
  customerGstin?: string | null;
  supplyType?: PurchaseSupplyType;
  placeOfSupplyState?: string | null;
  paymentMode: PaymentMode;
  paymentComponents?: PaymentComponent[];
  amountPaidPaise: number;
  discountPaise?: number;
  scheduleH?: ScheduleHPrescription | null;
}

export interface PostSaleMembershipSnapshot {
  status?: string;
  role?: string;
  branchId?: string | null;
  branchIds?: string[] | null;
}

export interface PostSalePharmacySnapshot {
  subscriptionStatus?: string;
  membershipExpiresAt?: unknown;
  trialEndsAt?: unknown;
  requireScheduleHDetails?: boolean;
  roundOffBill?: boolean;
  invoicePrefix?: string;
  nextInvoiceSeq?: number | null;
  state?: string | null;
}

export interface PostSaleExistingSaleSnapshot {
  invoiceNumber: string;
  totalPaise: number;
  shareToken: string;
}

export interface PostSalePreparedLine {
  productId: string;
  productNameSnapshot: string;
  strengthSnapshot: string;
  batchId: string;
  batchNumberSnapshot: string;
  expiryDateSnapshot: string;
  quantity: number;
  packUnit?: string;
  packQty?: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  gstPercent: number;
  gstPaise: number;
  hsnCodeSnapshot: string | null;
  taxCategorySnapshot: TaxCategory;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  costPricePaiseSnapshot: number;
  productTypeSnapshot: 'medicine' | 'general';
  categoryIdSnapshot: string | null;
  categoryNameSnapshot: string | null;
  brandSnapshot: string | null;
}

export interface PostSaleBatchDeduction {
  batchId: string;
  previousQuantity: number;
  totalRequested: number;
  finalBalance: number;
}

export interface PostSaleMovementPlan {
  batchId: string;
  productId: string;
  quantityDelta: number;
  balanceAfter: number;
}

export interface PostSalePlanResult {
  idempotentReplay: boolean;
  saleId: string;
  invoiceNumber: string;
  totalPaise: number;
  shareToken: string;
  financialYear?: string;
  nextInvoiceSeq?: number;
  subtotalPaise?: number;
  discountPaise?: number;
  gstPaise?: number;
  roundOffPaise?: number;
  supplyType?: PurchaseSupplyType;
  placeOfSupplyState?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerGstin?: string | null;
  paymentMode?: PaymentMode;
  paymentComponents?: Array<{
    mode: 'cash' | 'upi' | 'card' | 'credit';
    amountPaise: number;
    reference: string | null;
  }>;
  paymentStatus?: 'paid' | 'partial' | 'credit';
  collectedPaise?: number;
  creditDuePaise?: number;
  creditPaidPaise?: number;
  creditRemainingPaise?: number;
  creditDueDate?: string | null;
  creditSettledAt?: 'now' | null;
  amountPaidPaise?: number;
  changePaise?: number;
  shareExpiresAt?: string;
  scheduleH?: Record<string, unknown> | null;
  lines?: PostSalePreparedLine[];
  batchDeductions?: PostSaleBatchDeduction[];
  movements?: PostSaleMovementPlan[];
  customerUpdate?: {
    totalSpentPaise: number;
    totalInvoicesCount: number;
    creditBalancePaise: number;
    ledgerDeltaPaise: number;
  } | null;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function toEpochMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === 'object' && value !== null && 'toMillis' in value) {
    const fn = (value as { toMillis?: unknown }).toMillis;
    if (typeof fn === 'function') {
      const ms = fn.call(value);
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
    }
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function assertSafeNonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new BackendCallError('failed-precondition', `Invalid ${label}.`);
  }
  return value;
}

function normalizeOptionalString(val: string | null | undefined, maxLen: number): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function sanitizeScheduleH(raw: ScheduleHPrescription | null | undefined): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) {
      cleaned[key] = typeof value === 'string' ? value.trim() : value;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

export function generateStrictShareToken(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new BackendCallError('internal', 'Secure random generator is unavailable in this environment.');
  }
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function shouldUseFirestoreSaleFallback(err: unknown): boolean {
  return (
    err instanceof BackendCallError &&
    (err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable')
  );
}

export interface PostSaleSettingsCreditConfig {
  udhaarEnabled?: boolean;
  allowNewCreditSales?: boolean;
  defaultCreditLimitPaise?: number | null;
  defaultCreditPeriodDays?: number | null;
}

export function computePostSaleTransactionPlan(params: {
  payload: PostSaleInput;
  member: PostSaleMembershipSnapshot | null;
  pharmacy: PostSalePharmacySnapshot | null;
  settingsDefaultBranchId: string | null;
  settingsDefaultSupplyState: string | null;
  settingsCreditConfig?: PostSaleSettingsCreditConfig | null;
  existingSale: PostSaleExistingSaleSnapshot | null;
  customer: Record<string, unknown> | null;
  products: Map<string, Record<string, unknown>>;
  batches: Map<string, Record<string, unknown>>;
  nowMs: number;
  shareToken: string;
}): PostSalePlanResult {
  const {
    payload,
    member,
    pharmacy,
    settingsDefaultBranchId,
    settingsDefaultSupplyState,
    settingsCreditConfig,
    existingSale,
    customer,
    products,
    batches,
    nowMs,
    shareToken,
  } = params;

  if (!VALID_ID_RE.test(payload.pharmacyId)) {
    throw new BackendCallError('invalid-argument', 'Invalid pharmacy identifier.');
  }
  if (!payload.idempotencyKey || payload.idempotencyKey.length < 8 || !VALID_ID_RE.test(payload.idempotencyKey)) {
    throw new BackendCallError('invalid-argument', 'Invalid invoice idempotency key.');
  }
  if (!Array.isArray(payload.lines) || payload.lines.length < 1 || payload.lines.length > 100) {
    throw new BackendCallError('invalid-argument', 'Add at least 1 medicine line (max 100 per invoice).');
  }
  const saleId = `${payload.pharmacyId}_${payload.idempotencyKey}`;
  if (saleId.length > 128) {
    throw new BackendCallError('invalid-argument', 'Composite invoice identifier is too long.');
  }

  assertOperationalMembershipAndSubscription({
    member,
    pharmacy,
    nowMs,
    ownerRequiredMessage: 'Only the pharmacy owner can complete sales.',
    actionLabel: 'complete sales',
  });

  const requestedBranchId = payload.branchId || null;
  if (requestedBranchId && member?.role !== 'owner') {
    const allowedBranches = new Set<string>();
    if (member && Array.isArray(member.branchIds)) {
      for (const id of member.branchIds) {
        if (typeof id === 'string' && id) allowedBranches.add(id);
      }
    }
    if (member && typeof member.branchId === 'string' && member.branchId) {
      allowedBranches.add(member.branchId);
    }
    if (allowedBranches.size > 0 && !allowedBranches.has(requestedBranchId)) {
      throw new BackendCallError('permission-denied', 'You do not have access to bill from this branch.');
    }
  }

  if (existingSale) {
    return {
      idempotentReplay: true,
      saleId,
      invoiceNumber: existingSale.invoiceNumber,
      totalPaise: existingSale.totalPaise,
      shareToken: existingSale.shareToken,
    };
  }

  const discountPaise = payload.discountPaise ?? 0;
  if (!Number.isSafeInteger(discountPaise) || discountPaise < 0) {
    throw new BackendCallError('invalid-argument', 'Discount must be a non-negative integer in paise.');
  }
  if (discountPaise > 0 && member?.role !== 'owner') {
    throw new BackendCallError('permission-denied', 'Discounts can only be applied by the pharmacy owner.');
  }

  if (payload.customerId) {
    if (!customer) {
      throw new BackendCallError('not-found', 'Selected customer not found.');
    }
    if (customer.pharmacyId !== payload.pharmacyId) {
      throw new BackendCallError('permission-denied', 'Customer does not belong to this pharmacy.');
    }
    if (customer.status === 'archived') {
      throw new BackendCallError('failed-precondition', 'Cannot bill an archived customer profile.');
    }
  }

  const requestedByBatch = new Map<string, number>();
  let hasScheduleH = false;
  const referenceDate = new Date(nowMs);

  for (const line of payload.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new BackendCallError('invalid-argument', 'Line quantity must be a positive whole number.');
    }

    const prod = products.get(line.productId);
    if (!prod) {
      throw new BackendCallError('not-found', `Product ${line.productId} not found.`);
    }
    if (prod.pharmacyId !== payload.pharmacyId) {
      throw new BackendCallError(
        'permission-denied',
        `Product ${String(prod.name || line.productId)} does not belong to this pharmacy.`
      );
    }
    if (prod.status === 'archived') {
      throw new BackendCallError('failed-precondition', `Product ${String(prod.name || '')} is archived.`);
    }
    if (prod.isScheduleH) {
      hasScheduleH = true;
    }

    const batch = batches.get(line.batchId);
    if (!batch) {
      throw new BackendCallError('not-found', `Batch ${line.batchId} not found.`);
    }
    if (batch.pharmacyId !== payload.pharmacyId) {
      throw new BackendCallError(
        'permission-denied',
        `Batch ${String(batch.batchNumber || line.batchId)} does not belong to this pharmacy.`
      );
    }
    if (batch.productId !== line.productId) {
      throw new BackendCallError(
        'failed-precondition',
        `Batch ${String(batch.batchNumber || '')} does not belong to product ${String(prod.name || '')}.`
      );
    }
    if (requestedBranchId) {
      const effectiveBatchBranch =
        (typeof batch.branchId === 'string' && batch.branchId) || settingsDefaultBranchId;
      if (effectiveBatchBranch && effectiveBatchBranch !== requestedBranchId) {
        throw new BackendCallError(
          'failed-precondition',
          `Batch ${String(batch.batchNumber || '')} belongs to another branch and cannot be billed from the selected branch.`
        );
      }
    }
    if (line.packUnit) {
      const cleanUnit = line.packUnit.trim().toLowerCase();
      const baseLabel = String(prod.baseUnit || 'unit').trim().toLowerCase();
      if (cleanUnit !== 'unit' && cleanUnit !== baseLabel) {
        if (prod.packConfigConfirmed !== true) {
          throw new BackendCallError(
            'failed-precondition',
            `Pack configuration is unconfirmed for ${String(prod.name || 'item')}. Confirm packaging conversions before selling by ${cleanUnit}.`
          );
        }
        const packUnits = Array.isArray(prod.packagingUnits) ? prod.packagingUnits : [];
        const packCfg = packUnits.find(
          (u) => String((u as { unitName?: unknown }).unitName || '').toLowerCase() === cleanUnit
        ) as { unitsPerPackaging?: unknown } | undefined;
        if (!packCfg || typeof packCfg.unitsPerPackaging !== 'number' || packCfg.unitsPerPackaging < 1) {
          throw new BackendCallError(
            'failed-precondition',
            `Packaging unit ${cleanUnit} is not configured for ${String(prod.name || 'item')}.`
          );
        }
        if (line.packQty && line.quantity !== line.packQty * packCfg.unitsPerPackaging) {
          throw new BackendCallError(
            'invalid-argument',
            `Base unit quantity mismatch for ${String(prod.name || 'item')} (${line.packQty} ${cleanUnit} != ${line.quantity}).`
          );
        }
      }
    }
    if (batch.status !== 'active') {
      throw new BackendCallError(
        'failed-precondition',
        `Batch ${String(batch.batchNumber || '')} for ${String(prod.name || '')} is not active.`
      );
    }
    const expiryRaw = batch.expiryDate;
    const expiryForCheck =
      typeof expiryRaw === 'string' || typeof expiryRaw === 'number' || expiryRaw instanceof Date
        ? expiryRaw
        : toEpochMs(expiryRaw) ?? NaN;
    if (isBatchExpired(expiryForCheck, referenceDate)) {
      throw new BackendCallError(
        'failed-precondition',
        `Batch ${String(batch.batchNumber || '')} for ${String(prod.name || '')} is expired.`
      );
    }

    assertSafeNonNegInt(batch.sellingPricePaise, `sellingPricePaise for batch ${String(batch.batchNumber || '')}`);
    assertSafeNonNegInt(batch.purchasePricePaise, `purchasePricePaise for batch ${String(batch.batchNumber || '')}`);

    requestedByBatch.set(line.batchId, (requestedByBatch.get(line.batchId) || 0) + line.quantity);
  }

  for (const [batchId, totalRequested] of requestedByBatch.entries()) {
    const batch = batches.get(batchId)!;
    const prod = products.get(String(batch.productId))!;
    const onHand = batch.quantityOnHand;
    if (typeof onHand !== 'number' || !Number.isSafeInteger(onHand) || onHand < totalRequested) {
      throw new BackendCallError(
        'failed-precondition',
        `Insufficient stock: Only ${String(onHand ?? 0)} units of ${String(prod.name || '')} are available in batch ${String(batch.batchNumber || '')}.`
      );
    }
  }

  const sanitizedScheduleH = sanitizeScheduleH(payload.scheduleH);
  if (hasScheduleH && pharmacy?.requireScheduleHDetails && !sanitizedScheduleH) {
    throw new BackendCallError('failed-precondition', 'Schedule H prescription details required.');
  }

  const resolvedSupplyType: PurchaseSupplyType =
    payload.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
  const resolvedCustomerGstin =
    normalizeOptionalString(payload.customerGstin?.toUpperCase(), 20) ||
    normalizeOptionalString(typeof customer?.gstin === 'string' ? customer.gstin.toUpperCase() : null, 20);
  const resolvedPlaceOfSupplyState =
    normalizeOptionalString(payload.placeOfSupplyState, 64) ||
    normalizeOptionalString(settingsDefaultSupplyState, 64) ||
    normalizeOptionalString(pharmacy?.state, 64);

  let subtotalPaise = 0;
  const rawLines = payload.lines.map((line, index) => {
    const prod = products.get(line.productId)!;
    const batch = batches.get(line.batchId)!;
    const unitPricePaise = batch.sellingPricePaise as number;
    const lineSubtotal = unitPricePaise * line.quantity;
    assertSafeNonNegInt(lineSubtotal, 'lineSubtotal');
    subtotalPaise += lineSubtotal;
    assertSafeNonNegInt(subtotalPaise, 'subtotalPaise');

    const prodGst = typeof prod.gstPercent === 'number' ? prod.gstPercent : 0;
    const taxCategorySnapshot: TaxCategory =
      line.taxCategorySnapshot ||
      (prod.taxCategory as TaxCategory | undefined) ||
      (prodGst === 0 ? 'exempt' : 'taxable');
    const effectiveGstPercent = taxCategorySnapshot !== 'taxable' ? 0 : prodGst;
    const hsnCodeSnapshot = normalizeOptionalString(
      line.hsnCodeSnapshot ?? (typeof prod.hsnCode === 'string' ? prod.hsnCode : null),
      20
    );

    const expiryIso =
      typeof batch.expiryDate === 'string'
        ? batch.expiryDate
        : new Date(toEpochMs(batch.expiryDate) ?? nowMs).toISOString();

    return {
      id: `${index}`,
      productId: line.productId,
      productNameSnapshot: String(prod.name || ''),
      strengthSnapshot: String(prod.strength || ''),
      batchId: line.batchId,
      batchNumberSnapshot: String(batch.batchNumber || ''),
      expiryDateSnapshot: expiryIso,
      quantity: line.quantity,
      ...(line.packUnit ? { packUnit: line.packUnit } : {}),
      ...(typeof line.packQty === 'number' ? { packQty: line.packQty } : {}),
      unitPricePaise,
      subtotalPaise: lineSubtotal,
      gstPercent: effectiveGstPercent,
      hsnCodeSnapshot,
      taxCategorySnapshot,
      costPricePaiseSnapshot: batch.purchasePricePaise as number,
      productTypeSnapshot: (prod.productType === 'general' ? 'general' : 'medicine') as 'medicine' | 'general',
      categoryIdSnapshot: typeof prod.categoryId === 'string' ? prod.categoryId : null,
      categoryNameSnapshot: typeof prod.categoryName === 'string' ? prod.categoryName : null,
      brandSnapshot: typeof prod.brand === 'string' ? prod.brand : null,
    };
  });

  if (discountPaise > subtotalPaise) {
    throw new BackendCallError('invalid-argument', 'Discount cannot exceed invoice subtotal.');
  }

  const allocatedLines = allocateDiscount(
    rawLines.map((l) => ({
      id: l.id,
      subtotalPaise: l.subtotalPaise,
      gstPercent: l.gstPercent,
    })),
    discountPaise
  );

  let totalGstPaise = 0;
  const finalLines: PostSalePreparedLine[] = rawLines.map((line, idx) => {
    const alloc = allocatedLines[idx];
    const taxSplit = computeGstTaxSplit({
      grossInclusivePaise: alloc.discountedTotalPaise,
      gstPercent: line.gstPercent,
      taxCategory: line.taxCategorySnapshot,
      supplyType: resolvedSupplyType,
    });
    totalGstPaise += taxSplit.gstPaise;
    return {
      productId: line.productId,
      productNameSnapshot: line.productNameSnapshot,
      strengthSnapshot: line.strengthSnapshot,
      batchId: line.batchId,
      batchNumberSnapshot: line.batchNumberSnapshot,
      expiryDateSnapshot: line.expiryDateSnapshot,
      quantity: line.quantity,
      ...(line.packUnit ? { packUnit: line.packUnit } : {}),
      ...(typeof line.packQty === 'number' ? { packQty: line.packQty } : {}),
      unitPricePaise: line.unitPricePaise,
      lineTotalPaise: alloc.discountedTotalPaise,
      gstPercent: line.gstPercent,
      gstPaise: taxSplit.gstPaise,
      hsnCodeSnapshot: line.hsnCodeSnapshot,
      taxCategorySnapshot: line.taxCategorySnapshot,
      cgstPaise: taxSplit.cgstPaise,
      sgstPaise: taxSplit.sgstPaise,
      igstPaise: taxSplit.igstPaise,
      costPricePaiseSnapshot: line.costPricePaiseSnapshot,
      productTypeSnapshot: line.productTypeSnapshot,
      categoryIdSnapshot: line.categoryIdSnapshot,
      categoryNameSnapshot: line.categoryNameSnapshot,
      brandSnapshot: line.brandSnapshot,
    };
  });

  const rawGrandTotal = subtotalPaise - discountPaise;
  const { finalTotalPaise: grandTotalPaise, roundOffPaise } = computeRoundOff(
    rawGrandTotal,
    Boolean(pharmacy?.roundOffBill)
  );

  let rawComponents: Array<{
    mode: 'cash' | 'upi' | 'card' | 'credit';
    amountPaise: number;
    reference?: string | null;
  }>;

  if (payload.paymentComponents && payload.paymentComponents.length > 0) {
    rawComponents = payload.paymentComponents;
  } else if (payload.paymentMode === 'split') {
    throw new BackendCallError('invalid-argument', 'Split payments require paymentComponents.');
  } else if (payload.paymentMode === 'credit') {
    const upfront = Math.min(grandTotalPaise, payload.amountPaidPaise ?? 0);
    const creditPart = grandTotalPaise - upfront;
    rawComponents = [
      ...(upfront > 0 ? [{ mode: 'cash' as const, amountPaise: upfront }] : []),
      ...(creditPart > 0 ? [{ mode: 'credit' as const, amountPaise: creditPart }] : []),
    ];
  } else {
    rawComponents = [
      {
        mode: payload.paymentMode,
        amountPaise: payload.amountPaidPaise ?? grandTotalPaise,
      },
    ];
  }

  let paymentSummary;
  try {
    paymentSummary = reconcileSplitTenders(grandTotalPaise, rawComponents);
  } catch (err) {
    throw new BackendCallError(
      'invalid-argument',
      err instanceof Error ? err.message : 'Invalid payment tender breakdown.'
    );
  }

  let customerUpdate: PostSalePlanResult['customerUpdate'] = null;
  let resolvedCreditDueDate: string | null = null;
  if (paymentSummary.creditDuePaise > 0) {
    if (settingsCreditConfig?.udhaarEnabled === false) {
      throw new BackendCallError(
        'failed-precondition',
        'Udhaar (credit sales) is disabled in Pharmacy Settings.'
      );
    }
    if (settingsCreditConfig?.allowNewCreditSales === false) {
      throw new BackendCallError(
        'failed-precondition',
        'New credit sales are currently paused in Pharmacy Settings.'
      );
    }
  }
  if (payload.customerId && customer) {
    const prevSpent = typeof customer.totalSpentPaise === 'number' ? customer.totalSpentPaise : 0;
    const prevCredit = typeof customer.creditBalancePaise === 'number' ? customer.creditBalancePaise : 0;
    const prevInvoices =
      typeof customer.totalInvoicesCount === 'number' ? customer.totalInvoicesCount : 0;

    if (paymentSummary.creditDuePaise > 0) {
      if (customer.udhaarEnabled === false) {
        throw new BackendCallError(
          'failed-precondition',
          'Udhaar (credit) is disabled for this customer. Enable it in Customers before selling on credit.'
        );
      }

      const effectiveLimitPaise =
        typeof customer.creditLimitPaise === 'number'
          ? customer.creditLimitPaise
          : typeof settingsCreditConfig?.defaultCreditLimitPaise === 'number'
            ? settingsCreditConfig.defaultCreditLimitPaise
            : null;
      if (effectiveLimitPaise !== null && effectiveLimitPaise >= 0) {
        if (prevCredit + paymentSummary.creditDuePaise > effectiveLimitPaise) {
          throw new BackendCallError(
            'failed-precondition',
            `Credit sale exceeds customer credit limit of ${effectiveLimitPaise} paise.`
          );
        }
      }

      const rawCreditDays =
        typeof customer.creditPeriodDays === 'number' && Number.isFinite(customer.creditPeriodDays)
          ? customer.creditPeriodDays
          : typeof settingsCreditConfig?.defaultCreditPeriodDays === 'number' &&
              Number.isFinite(settingsCreditConfig.defaultCreditPeriodDays)
            ? settingsCreditConfig.defaultCreditPeriodDays
            : 30;
      const effectiveCreditDays = Math.max(0, Math.min(365, Math.round(rawCreditDays)));
      resolvedCreditDueDate = computeKolkataDueDate(
        getKolkataDateString(new Date(nowMs)),
        effectiveCreditDays
      );
    }

    customerUpdate = {
      totalSpentPaise: prevSpent + grandTotalPaise,
      totalInvoicesCount: prevInvoices + 1,
      creditBalancePaise: prevCredit + paymentSummary.creditDuePaise,
      ledgerDeltaPaise: paymentSummary.creditDuePaise,
    };
  } else if (paymentSummary.creditDuePaise > 0) {
    throw new BackendCallError(
      'failed-precondition',
      'An active customer profile must be selected for credit / Udhar sales.'
    );
  }

  const seq =
    pharmacy?.nextInvoiceSeq !== null &&
    pharmacy?.nextInvoiceSeq !== undefined &&
    typeof pharmacy?.nextInvoiceSeq === 'number' &&
    Number.isInteger(pharmacy.nextInvoiceSeq) &&
    pharmacy.nextInvoiceSeq >= 1
      ? pharmacy.nextInvoiceSeq
      : 1;
  const finYear = getFinancialYear(referenceDate);
  const invoiceNumber = formatInvoiceNumber(pharmacy?.invoicePrefix || 'MZ', finYear, seq);
  const shareExpiresAt = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();

  const batchDeductions: PostSaleBatchDeduction[] = [];
  const runningBalance = new Map<string, number>();
  for (const [batchId, totalRequested] of requestedByBatch.entries()) {
    const previousQuantity = batches.get(batchId)!.quantityOnHand as number;
    runningBalance.set(batchId, previousQuantity);
    batchDeductions.push({
      batchId,
      previousQuantity,
      totalRequested,
      finalBalance: previousQuantity - totalRequested,
    });
  }

  const movements: PostSaleMovementPlan[] = finalLines.map((line) => {
    const prev = runningBalance.get(line.batchId)!;
    const balanceAfter = prev - line.quantity;
    runningBalance.set(line.batchId, balanceAfter);
    return {
      batchId: line.batchId,
      productId: line.productId,
      quantityDelta: -line.quantity,
      balanceAfter,
    };
  });

  const resolvedCustomerName =
    normalizeOptionalString(payload.customerName, 160) ||
    normalizeOptionalString(typeof customer?.name === 'string' ? customer.name : null, 160);
  const resolvedCustomerPhone =
    normalizeOptionalString(payload.customerPhone, 32) ||
    normalizeOptionalString(typeof customer?.phone === 'string' ? customer.phone : null, 32);

  return {
    idempotentReplay: false,
    saleId,
    invoiceNumber,
    totalPaise: grandTotalPaise,
    shareToken,
    financialYear: finYear,
    nextInvoiceSeq: seq + 1,
    subtotalPaise,
    discountPaise,
    gstPaise: totalGstPaise,
    roundOffPaise,
    supplyType: resolvedSupplyType,
    placeOfSupplyState: resolvedPlaceOfSupplyState,
    customerName: resolvedCustomerName,
    customerPhone: resolvedCustomerPhone,
    customerGstin: resolvedCustomerGstin,
    paymentMode: paymentSummary.paymentMode,
    paymentComponents: paymentSummary.paymentComponents.map((c) => ({
      mode: c.mode,
      amountPaise: c.amountPaise,
      reference: c.reference ?? null,
    })),
    paymentStatus: paymentSummary.paymentStatus === 'cancelled' ? 'credit' : paymentSummary.paymentStatus,
    collectedPaise: paymentSummary.collectedPaise,
    creditDuePaise: paymentSummary.creditDuePaise,
    creditPaidPaise: 0,
    creditRemainingPaise: paymentSummary.creditDuePaise,
    creditDueDate: resolvedCreditDueDate,
    creditSettledAt: paymentSummary.creditDuePaise === 0 ? 'now' : null,
    amountPaidPaise: paymentSummary.amountPaidPaise,
    changePaise: paymentSummary.changePaise,
    shareExpiresAt,
    scheduleH: sanitizedScheduleH,
    lines: finalLines,
    batchDeductions,
    movements,
    customerUpdate,
  };
}
