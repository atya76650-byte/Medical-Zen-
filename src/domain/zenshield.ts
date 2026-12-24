import type {
  Batch,
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  GeneralItemReturn,
  InventoryAdjustment,
  OperatingExpense,
  OperatingExpenseCategory,
  Pharmacy,
  PharmacySettings,
  Product,
  Purchase,
  ReturnRecord,
  Sale,
  StockMovement,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
} from '../types/pharmacy.ts';
import {
  KOLKATA_OFFSET_MS,
  getKolkataDateRangeBounds,
  getKolkataDateString,
  isBatchExpired,
  kolkataDayEndUtcMs,
  reconcileBatchStock,
} from './rules.ts';
import {
  doesRecordMatchBranchFilter,
  extractSalePaymentBreakdown,
  parseIstBusinessDateMs,
} from './reportsEngine.ts';
import { computeSaleCreditState, resolveCustomerCreditPeriodDays } from './udhaar.ts';
import { hasFailedCollection, type CollectionLoadStatus } from './syncLifecycle.ts';

export type ZenShieldDatePreset = '7days' | '30days' | 'month' | 'fytd' | 'custom';

export interface ZenShieldDateBounds {
  preset: ZenShieldDatePreset;
  startDate: string; // YYYY-MM-DD (IST)
  endDate: string; // YYYY-MM-DD (IST)
  startMs: number;
  endMs: number;
  prevStartMs: number;
  prevEndMs: number;
  prevStartDate: string;
  prevEndDate: string;
  durationDays: number;
  isValid: boolean;
  error?: string;
}

const DAY_MS = 86_400_000;

export function resolveZenShieldDateRange(
  preset: ZenShieldDatePreset,
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
): ZenShieldDateBounds {
  let startMs: number;
  let endMs: number;
  let isValid = true;
  let error: string | undefined;

  if (preset === '30days') {
    const kNow = new Date(referenceDate.getTime() + KOLKATA_OFFSET_MS);
    const y = kNow.getUTCFullYear();
    const m = kNow.getUTCMonth() + 1;
    const d = kNow.getUTCDate();
    startMs = Date.UTC(y, m - 1, d - 29, 0, 0, 0, 0) - KOLKATA_OFFSET_MS;
    endMs = kolkataDayEndUtcMs(y, m, d);
  } else if (preset === '7days' || preset === 'month' || preset === 'fytd') {
    const bounds = getKolkataDateRangeBounds(preset, undefined, undefined, referenceDate);
    startMs = bounds.startMs;
    endMs = bounds.endMs;
    isValid = bounds.isValid;
    error = bounds.error;
  } else {
    const bounds = getKolkataDateRangeBounds('custom', customStart, customEnd, referenceDate);
    startMs = bounds.startMs;
    endMs = bounds.endMs;
    isValid = bounds.isValid;
    error = bounds.error;
  }

  if (!isValid || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) {
    const fallback = getKolkataDateString(referenceDate);
    return {
      preset,
      startDate: customStart || fallback,
      endDate: customEnd || fallback,
      startMs: NaN,
      endMs: NaN,
      prevStartMs: NaN,
      prevEndMs: NaN,
      prevStartDate: fallback,
      prevEndDate: fallback,
      durationDays: 0,
      isValid: false,
      error: error || 'Enter valid start and end dates (YYYY-MM-DD).',
    };
  }

  const startDate = getKolkataDateString(new Date(startMs));
  const endDate = getKolkataDateString(new Date(endMs));
  const durationDays = Math.max(1, Math.round((endMs - startMs + 1) / DAY_MS));

  const prevEndMs = startMs - 1;
  const prevStartMs = prevEndMs - durationDays * DAY_MS + 1;
  const prevStartDate = getKolkataDateString(new Date(prevStartMs));
  const prevEndDate = getKolkataDateString(new Date(prevEndMs));

  return {
    preset,
    startDate,
    endDate,
    startMs,
    endMs,
    prevStartMs,
    prevEndMs,
    prevStartDate,
    prevEndDate,
    durationDays,
    isValid: true,
  };
}

export interface PeriodComparison {
  currentValue: number | null;
  previousValue: number | null;
  deltaValue: number | null;
  percentChange: number | null; // null when mathematically invalid (e.g. previous <= 0 or missing)
  direction: 'up' | 'down' | 'flat' | 'unavailable';
}

export function computePeriodComparison(
  currentValue: number | null,
  previousValue: number | null
): PeriodComparison {
  if (currentValue === null || previousValue === null) {
    return {
      currentValue,
      previousValue,
      deltaValue: null,
      percentChange: null,
      direction: 'unavailable',
    };
  }
  const deltaValue = currentValue - previousValue;
  const direction = deltaValue > 0 ? 'up' : deltaValue < 0 ? 'down' : 'flat';
  // Percent change is only mathematically meaningful against a positive baseline
  const percentChange =
    previousValue > 0 ? Math.round((deltaValue / previousValue) * 1000) / 10 : null;
  return {
    currentValue,
    previousValue,
    deltaValue,
    percentChange,
    direction,
  };
}

export interface ZenShieldTrendPoint {
  key: string; // YYYY-MM-DD (bucket start)
  label: string; // Short IST label e.g. "12 Dec"
  revenuePaise: number; // net revenue after returns
  cashCollectedPaise: number; // net cash/digital collected
  operatingExpensesPaise: number; // active operating expenses
  grossProfitPaise: number | null; // null when bucket has sold lines with no cost data
}

export interface ZenShieldExpenseCategoryRow {
  category: OperatingExpenseCategory;
  count: number;
  totalPaise: number;
  sharePercent: number;
}

export interface ZenShieldDataAvailability {
  sales: boolean;
  customers: boolean;
  customerPayments: boolean;
  customerLedger: boolean;
  suppliers: boolean;
  supplierPayments: boolean;
  supplierLedger: boolean;
  purchases: boolean;
  returns: boolean;
  batches: boolean;
  products: boolean;
  inventoryAdjustments: boolean;
  stockMovements: boolean;
  operatingExpenses: boolean;
}

export type ZenShieldAttentionSeverity = 'high' | 'medium' | 'low';

export type ZenShieldAttentionCategory =
  | 'overdue_receivables'
  | 'supplier_credits'
  | 'unreconciled_entries'
  | 'inventory_discrepancies'
  | 'missing_financial_info'
  | 'incomplete_records';

export interface ZenShieldAttentionTask {
  id: string;
  fingerprint: string;
  category: ZenShieldAttentionCategory;
  severity: ZenShieldAttentionSeverity;
  title: string;
  description: string;
  amountPaise: number | null;
  count: number;
  actionLabel: string;
  actionPath: string;
}

export interface ZenShieldCalculationParams {
  pharmacy?: Pharmacy | null;
  pharmacySettings?: PharmacySettings | null;
  products?: Product[];
  batches?: Batch[];
  sales: Sale[];
  purchases?: Purchase[];
  customers: Customer[];
  customerPayments?: CustomerPayment[];
  customerLedger?: CustomerLedgerEntry[];
  suppliers: Supplier[];
  supplierPayments?: SupplierPayment[];
  supplierLedger?: SupplierLedgerEntry[];
  returns?: ReturnRecord[];
  generalItemReturns?: GeneralItemReturn[];
  adjustments: InventoryAdjustment[];
  movements: StockMovement[];
  expenses: OperatingExpense[];
  branchId?: string | null;
  defaultBranchId?: string | null;
  dateBounds?: ZenShieldDateBounds;
  collectionStates?: Record<string, CollectionLoadStatus>;
  hasGlobalSyncError?: boolean;
  referenceDate?: Date;
}

export interface ZenShieldSummary {
  dateBounds: ZenShieldDateBounds;
  availability: ZenShieldDataAvailability;

  // Core Financials (strictly integer paise; null when required collection failed to load)
  receivablesPaise: number | null;
  overdueReceivablesPaise: number | null;
  overdueCustomersCount: number;
  overdueInvoicesCount: number;
  legacyOverdueFallbackUsed: boolean;

  supplierPayablesPaise: number | null;
  supplierCreditsPaise: number | null; // advance/overpayment credits owed BY suppliers
  purchaseReturnsDebitNotesPaise: number | null; // debit notes issued in selected period
  purchaseReturnsCount: number;

  billedSalesPaise: number | null;
  salesReturnsPaise: number | null;
  revenuePaise: number | null; // net sales incl. tax after returns
  netRevenueExclTaxPaise: number | null;
  grossProfitPaise: number | null; // null if cost data missing for all lines or sales/batches unavailable
  grossMarginPercent: number | null;
  costCoverageStatus: 'complete' | 'partial' | 'unavailable' | 'no_sales';
  missingCostLinesCount: number;
  totalSoldLinesCount: number;

  cashCollectionPaise: number | null; // net of cash/digital refunds and repayment reversals
  upfrontCollectedPaise: number;
  repaymentReceiptsPaise: number;
  repaymentReversalsPaise: number;
  cashRefundsPaise: number;

  operatingExpensesPaise: number | null; // normal business expenses, NEVER classified as losses
  expensesByCategory: ZenShieldExpenseCategoryRow[];
  operatingExpenseCount: number;

  // Exposure Analysis (strictly separated — zero double counting)
  confirmedLossesPaise: number | null; // write-offs + written-off non-restockable returns at actual cost
  writeOffsPaise: number | null;
  writeOffAdjustmentsCount: number;
  nonRestockableReturnLossPaise: number;
  unvaluedWriteOffCount: number; // write-off adjustments missing batch cost data

  estimatedExposurePaise: number | null; // expired on-hand + quarantined stock at actual cost (NOT confirmed loss, excludes receivables!)
  expiredOnHandExposurePaise: number;
  quarantinedExposurePaise: number;
  nearExpiry30ExposurePaise: number; // informational sub-exposure (active stock expiring <= 30d)
  unvaluedExposureBatchesCount: number;

  discrepanciesCount: number | null; // physical count mismatches + stock ledger mismatches
  inventoryDiscrepancyUnits: number;
  inventoryDiscrepancyNetPaise: number | null;
  stockLedgerMismatchesCount: number;

  unreconciledCount: number | null; // pending return inspections + unallocated payments + ledger variances + draft purchases
  pendingInspectionsCount: number;
  unallocatedPaymentsCount: number;
  customerLedgerVarianceCount: number;
  supplierLedgerVarianceCount: number;
  draftPurchasesCount: number;

  recoveredPaise: number | null; // net Udhaar repayments recovered + supplier debit note recoveries
  recoveredUdhaarPaise: number;
  recoveredSupplierCreditsPaise: number;

  // Period-over-Period Comparisons
  comparisons: {
    revenue: PeriodComparison;
    grossProfit: PeriodComparison;
    cashCollection: PeriodComparison;
    operatingExpenses: PeriodComparison;
    writeOffs: PeriodComparison;
    recovered: PeriodComparison;
  };

  // Charts
  trends: ZenShieldTrendPoint[];
  trendGranularity: 'day' | 'week' | 'month';

  // Prioritized Attention Tasks
  attentionTasks: ZenShieldAttentionTask[];
  attentionTasksCount: number;
}

function isAvailable(
  collectionStates: Record<string, CollectionLoadStatus> | undefined,
  hasGlobalSyncError: boolean,
  names: string[]
): boolean {
  if (hasGlobalSyncError) return false;
  if (!collectionStates) return true;
  return !hasFailedCollection(collectionStates, names);
}

function formatShortIstBucketLabel(dateStr: string, granularity: 'day' | 'week' | 'month'): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return dateStr;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (granularity === 'month') {
    return `${months[monthIdx] || m[2]} '${String(year).slice(-2)}`;
  }
  return `${day} ${months[monthIdx] || m[2]}`;
}

function getBucketKeyForMs(utcMs: number, granularity: 'day' | 'week' | 'month'): string {
  const dateStr = getKolkataDateString(new Date(utcMs));
  if (granularity === 'day') return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (granularity === 'month') {
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  }
  // Week bucket starts Monday (IST)
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function resolveBatchUnitCost(
  batchId: string | undefined,
  snapshotCost: number | undefined | null,
  batchMap: Map<string, Batch>
): number | null {
  if (typeof snapshotCost === 'number' && Number.isFinite(snapshotCost) && snapshotCost > 0) {
    return Math.round(snapshotCost);
  }
  if (batchId) {
    const batch = batchMap.get(batchId);
    if (batch && typeof batch.purchasePricePaise === 'number' && Number.isFinite(batch.purchasePricePaise) && batch.purchasePricePaise > 0) {
      return Math.round(batch.purchasePricePaise);
    }
  }
  return null;
}

interface PeriodFlowMetrics {
  billedSalesPaise: number;
  salesReturnsPaise: number;
  revenuePaise: number;
  netRevenueExclTaxPaise: number;
  grossProfitPaise: number | null;
  grossMarginPercent: number | null;
  costCoverageStatus: 'complete' | 'partial' | 'unavailable' | 'no_sales';
  missingCostLinesCount: number;
  totalSoldLinesCount: number;
  upfrontCollectedPaise: number;
  repaymentReceiptsPaise: number;
  repaymentReversalsPaise: number;
  cashRefundsPaise: number;
  cashCollectionPaise: number;
  operatingExpensesPaise: number;
  operatingExpenseCount: number;
  writeOffsPaise: number;
  writeOffAdjustmentsCount: number;
  nonRestockableReturnLossPaise: number;
  unvaluedWriteOffCount: number;
  purchaseReturnsDebitNotesPaise: number;
  purchaseReturnsCount: number;
  recoveredUdhaarPaise: number;
  recoveredSupplierCreditsPaise: number;
  recoveredPaise: number;
}

function computePeriodFlows(params: {
  startMs: number;
  endMs: number;
  sales: Sale[];
  returns: ReturnRecord[];
  generalItemReturns: GeneralItemReturn[];
  customerPayments: CustomerPayment[];
  customerLedger: CustomerLedgerEntry[];
  adjustments: InventoryAdjustment[];
  expenses: OperatingExpense[];
  batchMap: Map<string, Batch>;
  saleLineCostMap: Map<string, number>;
  branchId?: string | null;
  defaultBranchId?: string | null;
}): PeriodFlowMetrics {
  const {
    startMs,
    endMs,
    sales,
    returns,
    generalItemReturns,
    customerPayments,
    customerLedger,
    adjustments,
    expenses,
    batchMap,
    saleLineCostMap,
    branchId,
    defaultBranchId,
  } = params;

  const inRange = (ms: number) => Number.isFinite(ms) && ms >= startMs && ms <= endMs;

  let billedSalesPaise = 0;
  let grossOutputGstPaise = 0;
  let upfrontCollectedPaise = 0;
  let totalSoldLinesCount = 0;
  let missingCostLinesCount = 0;
  let knownCostRevenueExclTaxPaise = 0;
  let knownCostCogsPaise = 0;

  for (const s of sales) {
    if (s.status === 'cancelled') continue;
    if (!doesRecordMatchBranchFilter(s.branchId, branchId, defaultBranchId)) continue;
    if (!inRange(Date.parse(s.createdAt))) continue;

    billedSalesPaise += Math.round(Number(s.totalPaise) || 0);
    grossOutputGstPaise += Math.round(Number(s.gstPaise) || 0);
    upfrontCollectedPaise += extractSalePaymentBreakdown(s).collectedPaise;

    if (Array.isArray(s.lines)) {
      for (const line of s.lines) {
        totalSoldLinesCount += 1;
        const unitCost = resolveBatchUnitCost(
          line.batchId,
          line.costPricePaiseSnapshot,
          batchMap
        );
        if (unitCost === null) {
          missingCostLinesCount += 1;
        } else {
          const lineRevenueExclTax = Math.round(
            (Number(line.lineTotalPaise) || 0) - (Number(line.gstPaise) || 0)
          );
          knownCostRevenueExclTaxPaise += lineRevenueExclTax;
          knownCostCogsPaise += unitCost * Math.max(0, Number(line.quantity) || 0);
        }
      }
    }
  }

  let salesReturnsPaise = 0;
  let returnTaxAdjustedPaise = 0;
  let cashRefundsPaise = 0;
  let nonRestockableReturnLossPaise = 0;
  let unvaluedWriteOffCount = 0;
  let purchaseReturnsDebitNotesPaise = 0;
  let purchaseReturnsCount = 0;

  for (const r of returns) {
    if (!doesRecordMatchBranchFilter(r.branchId, branchId, defaultBranchId)) continue;
    if (!inRange(Date.parse(r.createdAt))) continue;

    if (r.type === 'sales_return') {
      const retTotal = Math.round(Number(r.totalPaise) || 0);
      salesReturnsPaise += retTotal;
      returnTaxAdjustedPaise += Math.round(Number(r.taxAdjustedPaise) || 0);
      if (r.refundMode !== 'credit_adjustment') {
        cashRefundsPaise += retTotal;
      }

      for (const rl of r.lines || []) {
        const key = `${r.referenceId}::${rl.productId}::${rl.batchId}`;
        const unitCost = resolveBatchUnitCost(
          rl.batchId,
          saleLineCostMap.get(key) ?? null,
          batchMap
        );
        const qty = Math.max(0, Number(rl.quantity) || 0);
        const isRestocked =
          rl.inspectionOutcome === 'restocked' ||
          ((!rl.inspectionOutcome || rl.inspectionOutcome === 'pending') &&
            rl.disposition === 'restockable');

        if (isRestocked) {
          if (unitCost !== null) {
            const lineExclTax = Math.round(
              (Number(rl.lineTotalPaise) || 0) - (Number(rl.taxAdjustedPaise) || 0)
            );
            knownCostRevenueExclTaxPaise -= lineExclTax;
            knownCostCogsPaise -= unitCost * qty;
          }
        } else {
          // Written-off / damaged customer return (not returned to sellable stock)
          const isExplicitWriteOff =
            rl.inspectionOutcome === 'written_off' ||
            ((!rl.inspectionOutcome || rl.inspectionOutcome === 'pending') &&
              rl.disposition === 'written_off');
          if (isExplicitWriteOff) {
            if (unitCost !== null) {
              nonRestockableReturnLossPaise += unitCost * qty;
            } else if (qty > 0) {
              unvaluedWriteOffCount += 1;
            }
          }
        }
      }
    } else if (r.type === 'purchase_return') {
      purchaseReturnsDebitNotesPaise += Math.round(Number(r.totalPaise) || 0);
      purchaseReturnsCount += 1;
    }
  }

  for (const gr of generalItemReturns) {
    if (!doesRecordMatchBranchFilter(gr.branchId, branchId, defaultBranchId)) continue;
    if (!inRange(Date.parse(gr.createdAt))) continue;
    const retTotal = Math.round(Number(gr.totalPaise) || 0);
    salesReturnsPaise += retTotal;
    if (gr.refundMode !== 'credit_adjustment') {
      cashRefundsPaise += retTotal;
    }
  }

  let repaymentReceiptsPaise = 0;
  for (const pay of customerPayments) {
    if (!doesRecordMatchBranchFilter(pay.branchId, branchId, defaultBranchId)) continue;
    if (!inRange(Date.parse(pay.createdAt))) continue;
    repaymentReceiptsPaise += Math.max(0, Math.round(Number(pay.amountPaise) || 0));
  }

  let repaymentReversalsPaise = 0;
  for (const entry of customerLedger) {
    if (entry.entryType !== 'repayment_reversal') continue;
    if (!doesRecordMatchBranchFilter(entry.branchId, branchId, defaultBranchId)) continue;
    if (!inRange(Date.parse(entry.createdAt))) continue;
    repaymentReversalsPaise += Math.abs(Math.round(Number(entry.amountDeltaPaise) || 0));
  }

  let operatingExpensesPaise = 0;
  let operatingExpenseCount = 0;
  for (const exp of expenses) {
    if (exp.status === 'voided') continue;
    if (!doesRecordMatchBranchFilter(exp.branchId, branchId, defaultBranchId)) continue;
    const ms = parseIstBusinessDateMs(exp.expenseDate, exp.createdAt);
    if (!inRange(ms)) continue;
    operatingExpensesPaise += Math.max(0, Math.round(Number(exp.amountPaise) || 0));
    operatingExpenseCount += 1;
  }

  let writeOffAdjustmentsPaise = 0;
  let writeOffAdjustmentsCount = 0;
  for (const adj of adjustments) {
    if (!doesRecordMatchBranchFilter(adj.branchId, branchId, defaultBranchId)) continue;
    if (!inRange(Date.parse(adj.createdAt))) continue;
    const isLossReason =
      adj.reason === 'expired_stock' ||
      adj.reason === 'damage' ||
      adj.reason === 'theft_or_loss' ||
      adj.reason === 'recalled_stock';
    if (!isLossReason || Number(adj.quantityDelta) >= 0) continue;

    writeOffAdjustmentsCount += 1;
    const qty = Math.abs(Math.round(Number(adj.quantityDelta) || 0));
    const unitCost = resolveBatchUnitCost(adj.batchId, null, batchMap);
    if (unitCost === null) {
      unvaluedWriteOffCount += 1;
    } else {
      writeOffAdjustmentsPaise += unitCost * qty;
    }
  }

  const revenuePaise = billedSalesPaise - salesReturnsPaise;
  const netTaxCollectedPaise = grossOutputGstPaise - returnTaxAdjustedPaise;
  const netRevenueExclTaxPaise = revenuePaise - netTaxCollectedPaise;

  let costCoverageStatus: PeriodFlowMetrics['costCoverageStatus'] = 'no_sales';
  let grossProfitPaise: number | null = null;
  let grossMarginPercent: number | null = null;

  if (totalSoldLinesCount === 0) {
    costCoverageStatus = 'no_sales';
    grossProfitPaise = null;
    grossMarginPercent = null;
  } else if (missingCostLinesCount >= totalSoldLinesCount) {
    costCoverageStatus = 'unavailable';
    grossProfitPaise = null;
    grossMarginPercent = null;
  } else {
    costCoverageStatus = missingCostLinesCount > 0 ? 'partial' : 'complete';
    grossProfitPaise = knownCostRevenueExclTaxPaise - knownCostCogsPaise;
    grossMarginPercent =
      knownCostRevenueExclTaxPaise > 0
        ? Math.round((grossProfitPaise / knownCostRevenueExclTaxPaise) * 1000) / 10
        : null;
  }

  const cashCollectionPaise =
    upfrontCollectedPaise + repaymentReceiptsPaise - repaymentReversalsPaise - cashRefundsPaise;
  const recoveredUdhaarPaise = Math.max(0, repaymentReceiptsPaise - repaymentReversalsPaise);
  const recoveredSupplierCreditsPaise = purchaseReturnsDebitNotesPaise;
  const recoveredPaise = recoveredUdhaarPaise + recoveredSupplierCreditsPaise;

  return {
    billedSalesPaise,
    salesReturnsPaise,
    revenuePaise,
    netRevenueExclTaxPaise,
    grossProfitPaise,
    grossMarginPercent,
    costCoverageStatus,
    missingCostLinesCount,
    totalSoldLinesCount,
    upfrontCollectedPaise,
    repaymentReceiptsPaise,
    repaymentReversalsPaise,
    cashRefundsPaise,
    cashCollectionPaise,
    operatingExpensesPaise,
    operatingExpenseCount,
    writeOffsPaise: writeOffAdjustmentsPaise + nonRestockableReturnLossPaise,
    writeOffAdjustmentsCount,
    nonRestockableReturnLossPaise,
    unvaluedWriteOffCount,
    purchaseReturnsDebitNotesPaise,
    purchaseReturnsCount,
    recoveredUdhaarPaise,
    recoveredSupplierCreditsPaise,
    recoveredPaise,
  };
}

export function computeZenShieldSummary(params: ZenShieldCalculationParams): ZenShieldSummary {
  const {
    pharmacy,
    pharmacySettings,
    products = [],
    batches = [],
    sales,
    purchases = [],
    customers,
    customerPayments = [],
    customerLedger = [],
    suppliers,
    supplierLedger = [],
    returns = [],
    generalItemReturns = [],
    adjustments,
    movements,
    expenses,
    branchId,
    defaultBranchId,
    collectionStates,
    hasGlobalSyncError = false,
    referenceDate = new Date(),
  } = params;

  const dateBounds =
    params.dateBounds || resolveZenShieldDateRange('30days', undefined, undefined, referenceDate);

  const availability: ZenShieldDataAvailability = {
    sales: isAvailable(collectionStates, hasGlobalSyncError, ['sales']),
    customers: isAvailable(collectionStates, hasGlobalSyncError, ['customers']),
    customerPayments: isAvailable(collectionStates, hasGlobalSyncError, ['customerPayments']),
    customerLedger: isAvailable(collectionStates, hasGlobalSyncError, ['customerLedger']),
    suppliers: isAvailable(collectionStates, hasGlobalSyncError, ['suppliers']),
    supplierPayments: isAvailable(collectionStates, hasGlobalSyncError, ['supplierPayments']),
    supplierLedger: isAvailable(collectionStates, hasGlobalSyncError, ['supplierLedger']),
    purchases: isAvailable(collectionStates, hasGlobalSyncError, ['purchases']),
    returns: isAvailable(collectionStates, hasGlobalSyncError, ['returns']),
    batches: isAvailable(collectionStates, hasGlobalSyncError, ['batches']),
    products: isAvailable(collectionStates, hasGlobalSyncError, ['products']),
    inventoryAdjustments: isAvailable(collectionStates, hasGlobalSyncError, ['inventoryAdjustments']),
    stockMovements: isAvailable(collectionStates, hasGlobalSyncError, ['stockMovements']),
    operatingExpenses: isAvailable(collectionStates, hasGlobalSyncError, ['operatingExpenses']),
  };

  const batchMap = new Map(batches.map((b) => [b.batchId, b]));
  const saleLineCostMap = new Map<string, number>();
  for (const s of sales) {
    if (s.status === 'cancelled') continue;
    for (const line of s.lines || []) {
      const unitCost = resolveBatchUnitCost(line.batchId, line.costPricePaiseSnapshot, batchMap);
      if (unitCost !== null) {
        saleLineCostMap.set(`${s.saleId}::${line.productId}::${line.batchId}`, unitCost);
      }
    }
  }

  const currentFlows = dateBounds.isValid
    ? computePeriodFlows({
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        sales,
        returns,
        generalItemReturns,
        customerPayments,
        customerLedger,
        adjustments,
        expenses,
        batchMap,
        saleLineCostMap,
        branchId,
        defaultBranchId,
      })
    : null;

  const prevFlows = dateBounds.isValid
    ? computePeriodFlows({
        startMs: dateBounds.prevStartMs,
        endMs: dateBounds.prevEndMs,
        sales,
        returns,
        generalItemReturns,
        customerPayments,
        customerLedger,
        adjustments,
        expenses,
        batchMap,
        saleLineCostMap,
        branchId,
        defaultBranchId,
      })
    : null;

  // ── Receivables & Overdue Customer Credit (Live snapshot) ────────────────
  let receivablesRaw = 0;
  let overdueReceivablesRaw = 0;
  let overdueCustomersCount = 0;
  let overdueInvoicesCount = 0;
  let legacyOverdueFallbackUsed = false;
  const nowMs = referenceDate.getTime();

  const salesByCustomerId = new Map<string, Sale[]>();
  for (const s of sales) {
    if (s.status === 'cancelled' || !s.customerId) continue;
    const arr = salesByCustomerId.get(s.customerId) || [];
    arr.push(s);
    salesByCustomerId.set(s.customerId, arr);
  }

  for (const c of customers) {
    if (c.status === 'archived') continue;
    const due = Math.max(0, Math.round(Number(c.creditBalancePaise) || 0));
    if (due <= 0) continue;
    receivablesRaw += due;

    const creditPeriodDays = resolveCustomerCreditPeriodDays(c, pharmacySettings);
    const custSales = salesByCustomerId.get(c.customerId) || [];
    let custOverdue = 0;
    let custHasUnpaidLinkedSale = false;

    for (const s of custSales) {
      const state = computeSaleCreditState(s, referenceDate, creditPeriodDays);
      if (state.creditRemainingPaise > 0) {
        custHasUnpaidLinkedSale = true;
        if (state.isOverdue) {
          custOverdue += state.creditRemainingPaise;
          overdueInvoicesCount += 1;
        }
      }
    }

    if (!custHasUnpaidLinkedSale && availability.sales) {
      // Legacy balance without individual unpaid invoice records: fall back to age > creditPeriodDays
      const periodDays = creditPeriodDays ?? 30;
      const lastActivityIso = c.lastPaymentAt || c.lastPurchaseAt || c.updatedAt || c.createdAt;
      const lastMs = lastActivityIso ? Date.parse(lastActivityIso) : NaN;
      if (Number.isFinite(lastMs) && nowMs - lastMs > periodDays * DAY_MS) {
        custOverdue = due;
        legacyOverdueFallbackUsed = true;
      }
    }

    if (custOverdue > 0) {
      overdueReceivablesRaw += Math.min(due, custOverdue);
      overdueCustomersCount += 1;
    }
  }

  // ── Supplier Payables vs Credits ─────────────────────────────────────────
  let supplierPayablesRaw = 0;
  let supplierCreditsRaw = 0;
  for (const s of suppliers) {
    if (s.status === 'archived') continue;
    const bal = Math.round(Number(s.payableBalancePaise) || 0);
    if (bal > 0) supplierPayablesRaw += bal;
    else if (bal < 0) supplierCreditsRaw += Math.abs(bal);
  }

  // ── Estimated Inventory Exposure (Expired on hand + Quarantined + Near expiry) ──
  let expiredOnHandExposurePaise = 0;
  let quarantinedExposurePaise = 0;
  let nearExpiry30ExposurePaise = 0;
  let unvaluedExposureBatchesCount = 0;
  let missingCostBatchesCount = 0;
  const ms30 = 30 * DAY_MS;

  for (const b of batches) {
    if (!doesRecordMatchBranchFilter(b.branchId, branchId, defaultBranchId)) continue;
    const onHand = Math.max(0, Math.round(Number(b.quantityOnHand) || 0));
    const quarantined = Math.max(0, Math.round(Number(b.quarantinedQuantity) || 0));
    if (onHand === 0 && quarantined === 0) continue;

    const unitCost =
      typeof b.purchasePricePaise === 'number' && Number.isFinite(b.purchasePricePaise) && b.purchasePricePaise > 0
        ? Math.round(b.purchasePricePaise)
        : null;

    if (unitCost === null && (onHand > 0 || quarantined > 0)) {
      missingCostBatchesCount += 1;
    }

    if (quarantined > 0 || (b.status === 'quarantined' && onHand > 0)) {
      const qQty = b.status === 'quarantined' ? onHand + quarantined : quarantined;
      if (unitCost === null) unvaluedExposureBatchesCount += 1;
      else quarantinedExposurePaise += qQty * unitCost;
    }

    if (b.status === 'active' && onHand > 0) {
      if (isBatchExpired(b.expiryDate, referenceDate)) {
        if (unitCost === null) unvaluedExposureBatchesCount += 1;
        else expiredOnHandExposurePaise += onHand * unitCost;
      } else {
        const expMs = Date.parse(b.expiryDate);
        if (Number.isFinite(expMs) && expMs - nowMs <= ms30 && expMs >= nowMs) {
          if (unitCost !== null) nearExpiry30ExposurePaise += onHand * unitCost;
        }
      }
    }
  }

  // ── Inventory Discrepancies ──────────────────────────────────────────────
  let mismatchAdjCount = 0;
  let inventoryDiscrepancyUnits = 0;
  let discrepancyNetPaise = 0;
  let hasUnvaluedDiscrepancy = false;

  for (const adj of adjustments) {
    if (!doesRecordMatchBranchFilter(adj.branchId, branchId, defaultBranchId)) continue;
    if (adj.reason !== 'physical_count_mismatch') continue;
    if (dateBounds.isValid) {
      const ms = Date.parse(adj.createdAt);
      if (ms < dateBounds.startMs || ms > dateBounds.endMs) continue;
    }
    mismatchAdjCount += 1;
    const delta = Math.round(Number(adj.quantityDelta) || 0);
    inventoryDiscrepancyUnits += Math.abs(delta);
    const unitCost = resolveBatchUnitCost(adj.batchId, null, batchMap);
    if (unitCost === null) {
      hasUnvaluedDiscrepancy = true;
    } else {
      discrepancyNetPaise += delta * unitCost;
    }
  }

  let stockLedgerMismatchesCount = 0;
  if (availability.batches && availability.stockMovements) {
    const branchBatches = batches.filter((b) =>
      doesRecordMatchBranchFilter(b.branchId, branchId, defaultBranchId)
    );
    const branchMovements = movements.filter((m) =>
      doesRecordMatchBranchFilter(m.branchId, branchId, defaultBranchId)
    );
    const recon = reconcileBatchStock({
      batches: branchBatches,
      stockMovements: branchMovements,
      completedSales: [],
      reportedSalesTotalPaise: 0,
      products,
    });
    stockLedgerMismatchesCount = recon.mismatches.length;
  }

  // ── Unreconciled Financial Entries ───────────────────────────────────────
  const pendingInspectionsCount = availability.returns
    ? returns.filter(
        (r) =>
          r.type === 'sales_return' &&
          r.inspectionStatus === 'pending' &&
          doesRecordMatchBranchFilter(r.branchId, branchId, defaultBranchId)
      ).length
    : 0;

  const unallocatedPaymentsCount = availability.customerPayments
    ? customerPayments.filter(
        (p) =>
          p.allocationStrategy === 'unallocated' &&
          doesRecordMatchBranchFilter(p.branchId, branchId, defaultBranchId)
      ).length
    : 0;

  let customerLedgerVarianceCount = 0;
  if (availability.customers && availability.customerLedger && customerLedger.length > 0) {
    const ledgerSums = new Map<string, number>();
    for (const entry of customerLedger) {
      ledgerSums.set(
        entry.customerId,
        (ledgerSums.get(entry.customerId) || 0) + Math.round(Number(entry.amountDeltaPaise) || 0)
      );
    }
    for (const c of customers) {
      if (ledgerSums.has(c.customerId)) {
        const ledgerBal = ledgerSums.get(c.customerId) || 0;
        const docBal = Math.round(Number(c.creditBalancePaise) || 0);
        if (ledgerBal !== docBal) customerLedgerVarianceCount += 1;
      }
    }
  }

  let supplierLedgerVarianceCount = 0;
  if (availability.suppliers && availability.supplierLedger && supplierLedger.length > 0) {
    const ledgerSums = new Map<string, number>();
    for (const entry of supplierLedger) {
      ledgerSums.set(
        entry.supplierId,
        (ledgerSums.get(entry.supplierId) || 0) + Math.round(Number(entry.amountDeltaPaise) || 0)
      );
    }
    for (const s of suppliers) {
      if (ledgerSums.has(s.supplierId)) {
        const ledgerBal = ledgerSums.get(s.supplierId) || 0;
        const docBal = Math.round(Number(s.payableBalancePaise) || 0);
        if (ledgerBal !== docBal) supplierLedgerVarianceCount += 1;
      }
    }
  }

  const draftPurchasesCount = availability.purchases
    ? purchases.filter(
        (p) =>
          p.status === 'draft' &&
          doesRecordMatchBranchFilter(p.branchId, branchId, defaultBranchId)
      ).length
    : 0;

  // ── Operating Expenses Breakdown ─────────────────────────────────────────
  const expByCatMap = new Map<OperatingExpenseCategory, { count: number; totalPaise: number }>();
  if (availability.operatingExpenses && dateBounds.isValid) {
    for (const exp of expenses) {
      if (exp.status === 'voided') continue;
      if (!doesRecordMatchBranchFilter(exp.branchId, branchId, defaultBranchId)) continue;
      const ms = parseIstBusinessDateMs(exp.expenseDate, exp.createdAt);
      if (ms < dateBounds.startMs || ms > dateBounds.endMs) continue;
      const amt = Math.max(0, Math.round(Number(exp.amountPaise) || 0));
      const prev = expByCatMap.get(exp.category) || { count: 0, totalPaise: 0 };
      expByCatMap.set(exp.category, { count: prev.count + 1, totalPaise: prev.totalPaise + amt });
    }
  }
  const totalExpForShare = currentFlows?.operatingExpensesPaise || 0;
  const expensesByCategory: ZenShieldExpenseCategoryRow[] = Array.from(expByCatMap.entries())
    .map(([category, v]) => ({
      category,
      count: v.count,
      totalPaise: v.totalPaise,
      sharePercent:
        totalExpForShare > 0 ? Math.round((v.totalPaise / totalExpForShare) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.totalPaise - a.totalPaise);

  // ── Time-Series Trends (IST) ─────────────────────────────────────────────
  const trendGranularity: 'day' | 'week' | 'month' =
    dateBounds.durationDays <= 31 ? 'day' : dateBounds.durationDays <= 120 ? 'week' : 'month';

  const trendMap = new Map<
    string,
    {
      revenuePaise: number;
      cashCollectedPaise: number;
      operatingExpensesPaise: number;
      knownRevExclTax: number;
      knownCogs: number;
      soldLines: number;
      missingCostLines: number;
    }
  >();

  const ensureBucket = (key: string) => {
    let b = trendMap.get(key);
    if (!b) {
      b = {
        revenuePaise: 0,
        cashCollectedPaise: 0,
        operatingExpensesPaise: 0,
        knownRevExclTax: 0,
        knownCogs: 0,
        soldLines: 0,
        missingCostLines: 0,
      };
      trendMap.set(key, b);
    }
    return b;
  };

  if (dateBounds.isValid) {
    // Pre-populate contiguous buckets so empty days appear honestly as 0 bars
    let cursorMs = dateBounds.startMs;
    const stepDays = trendGranularity === 'day' ? 1 : trendGranularity === 'week' ? 7 : 31;
    let guard = 0;
    while (cursorMs <= dateBounds.endMs && guard < 120) {
      ensureBucket(getBucketKeyForMs(cursorMs, trendGranularity));
      cursorMs += stepDays * DAY_MS;
      guard += 1;
    }
    ensureBucket(getBucketKeyForMs(dateBounds.endMs, trendGranularity));

    const inPeriod = (ms: number) =>
      Number.isFinite(ms) && ms >= dateBounds.startMs && ms <= dateBounds.endMs;

    if (availability.sales) {
      for (const s of sales) {
        if (s.status === 'cancelled') continue;
        if (!doesRecordMatchBranchFilter(s.branchId, branchId, defaultBranchId)) continue;
        const ms = Date.parse(s.createdAt);
        if (!inPeriod(ms)) continue;
        const bucket = ensureBucket(getBucketKeyForMs(ms, trendGranularity));
        bucket.revenuePaise += Math.round(Number(s.totalPaise) || 0);
        bucket.cashCollectedPaise += extractSalePaymentBreakdown(s).collectedPaise;
        for (const line of s.lines || []) {
          bucket.soldLines += 1;
          const unitCost = resolveBatchUnitCost(line.batchId, line.costPricePaiseSnapshot, batchMap);
          if (unitCost === null) {
            bucket.missingCostLines += 1;
          } else {
            bucket.knownRevExclTax += Math.round(
              (Number(line.lineTotalPaise) || 0) - (Number(line.gstPaise) || 0)
            );
            bucket.knownCogs += unitCost * Math.max(0, Number(line.quantity) || 0);
          }
        }
      }
    }

    if (availability.returns) {
      for (const r of returns) {
        if (r.type !== 'sales_return') continue;
        if (!doesRecordMatchBranchFilter(r.branchId, branchId, defaultBranchId)) continue;
        const ms = Date.parse(r.createdAt);
        if (!inPeriod(ms)) continue;
        const bucket = ensureBucket(getBucketKeyForMs(ms, trendGranularity));
        const amt = Math.round(Number(r.totalPaise) || 0);
        bucket.revenuePaise -= amt;
        if (r.refundMode !== 'credit_adjustment') {
          bucket.cashCollectedPaise -= amt;
        }
      }
    }

    for (const gr of generalItemReturns) {
      if (!doesRecordMatchBranchFilter(gr.branchId, branchId, defaultBranchId)) continue;
      const ms = Date.parse(gr.createdAt);
      if (!inPeriod(ms)) continue;
      const bucket = ensureBucket(getBucketKeyForMs(ms, trendGranularity));
      const amt = Math.round(Number(gr.totalPaise) || 0);
      bucket.revenuePaise -= amt;
      if (gr.refundMode !== 'credit_adjustment') {
        bucket.cashCollectedPaise -= amt;
      }
    }

    if (availability.customerPayments) {
      for (const pay of customerPayments) {
        if (!doesRecordMatchBranchFilter(pay.branchId, branchId, defaultBranchId)) continue;
        const ms = Date.parse(pay.createdAt);
        if (!inPeriod(ms)) continue;
        ensureBucket(getBucketKeyForMs(ms, trendGranularity)).cashCollectedPaise += Math.max(
          0,
          Math.round(Number(pay.amountPaise) || 0)
        );
      }
    }

    if (availability.customerLedger) {
      for (const entry of customerLedger) {
        if (entry.entryType !== 'repayment_reversal') continue;
        if (!doesRecordMatchBranchFilter(entry.branchId, branchId, defaultBranchId)) continue;
        const ms = Date.parse(entry.createdAt);
        if (!inPeriod(ms)) continue;
        ensureBucket(getBucketKeyForMs(ms, trendGranularity)).cashCollectedPaise -= Math.abs(
          Math.round(Number(entry.amountDeltaPaise) || 0)
        );
      }
    }

    if (availability.operatingExpenses) {
      for (const exp of expenses) {
        if (exp.status === 'voided') continue;
        if (!doesRecordMatchBranchFilter(exp.branchId, branchId, defaultBranchId)) continue;
        const ms = parseIstBusinessDateMs(exp.expenseDate, exp.createdAt);
        if (!inPeriod(ms)) continue;
        ensureBucket(getBucketKeyForMs(ms, trendGranularity)).operatingExpensesPaise += Math.max(
          0,
          Math.round(Number(exp.amountPaise) || 0)
        );
      }
    }
  }

  const trends: ZenShieldTrendPoint[] = Array.from(trendMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => ({
      key,
      label: formatShortIstBucketLabel(key, trendGranularity),
      revenuePaise: v.revenuePaise,
      cashCollectedPaise: v.cashCollectedPaise,
      operatingExpensesPaise: v.operatingExpensesPaise,
      grossProfitPaise:
        v.soldLines > 0 && v.missingCostLines < v.soldLines
          ? v.knownRevExclTax - v.knownCogs
          : null,
    }));

  // ── Final Nullable Metrics (never show 0 when data failed to load) ────────
  const receivablesPaise = availability.customers ? receivablesRaw : null;
  const overdueReceivablesPaise =
    availability.customers && availability.sales ? overdueReceivablesRaw : null;
  const supplierPayablesPaise = availability.suppliers ? supplierPayablesRaw : null;
  const supplierCreditsPaise = availability.suppliers ? supplierCreditsRaw : null;
  const purchaseReturnsDebitNotesPaise = availability.returns && currentFlows
    ? currentFlows.purchaseReturnsDebitNotesPaise
    : null;

  const revenuePaise = availability.sales && availability.returns && currentFlows
    ? currentFlows.revenuePaise
    : null;
  const prevRevenuePaise = availability.sales && availability.returns && prevFlows
    ? prevFlows.revenuePaise
    : null;

  const billedSalesPaise = availability.sales && currentFlows ? currentFlows.billedSalesPaise : null;
  const salesReturnsPaise = availability.returns && currentFlows ? currentFlows.salesReturnsPaise : null;
  const netRevenueExclTaxPaise = availability.sales && availability.returns && currentFlows
    ? currentFlows.netRevenueExclTaxPaise
    : null;

  const grossProfitPaise =
    availability.sales && availability.batches && availability.returns && currentFlows
      ? currentFlows.grossProfitPaise
      : null;
  const prevGrossProfitPaise =
    availability.sales && availability.batches && availability.returns && prevFlows
      ? prevFlows.grossProfitPaise
      : null;

  const cashCollectionPaise =
    availability.sales && availability.customerPayments && availability.returns && currentFlows
      ? currentFlows.cashCollectionPaise
      : null;
  const prevCashCollectionPaise =
    availability.sales && availability.customerPayments && availability.returns && prevFlows
      ? prevFlows.cashCollectionPaise
      : null;

  const operatingExpensesPaise =
    availability.operatingExpenses && currentFlows ? currentFlows.operatingExpensesPaise : null;
  const prevOperatingExpensesPaise =
    availability.operatingExpenses && prevFlows ? prevFlows.operatingExpensesPaise : null;

  const writeOffsPaise =
    availability.inventoryAdjustments && availability.batches && currentFlows
      ? currentFlows.writeOffsPaise
      : null;
  const prevWriteOffsPaise =
    availability.inventoryAdjustments && availability.batches && prevFlows
      ? prevFlows.writeOffsPaise
      : null;

  const confirmedLossesPaise = writeOffsPaise;
  const estimatedExposurePaise = availability.batches
    ? expiredOnHandExposurePaise + quarantinedExposurePaise
    : null;

  const discrepanciesCount =
    availability.inventoryAdjustments && availability.batches && availability.stockMovements
      ? mismatchAdjCount + stockLedgerMismatchesCount
      : null;
  const inventoryDiscrepancyNetPaise =
    availability.inventoryAdjustments && availability.batches && !hasUnvaluedDiscrepancy
      ? discrepancyNetPaise
      : null;

  const unreconciledCount =
    availability.returns && availability.customerPayments && availability.purchases
      ? pendingInspectionsCount +
        unallocatedPaymentsCount +
        customerLedgerVarianceCount +
        supplierLedgerVarianceCount +
        draftPurchasesCount
      : null;

  const recoveredPaise =
    availability.customerPayments && availability.returns && currentFlows
      ? currentFlows.recoveredPaise
      : null;
  const prevRecoveredPaise =
    availability.customerPayments && availability.returns && prevFlows
      ? prevFlows.recoveredPaise
      : null;

  // ── Prioritized Business Attention Centre Tasks ──────────────────────────
  const attentionTasks: ZenShieldAttentionTask[] = [];

  if (overdueReceivablesPaise !== null && overdueReceivablesPaise > 0) {
    attentionTasks.push({
      id: 'overdue_receivables',
      fingerprint: `${overdueCustomersCount}:${overdueReceivablesPaise}`,
      category: 'overdue_receivables',
      severity: 'high',
      title: 'Overdue Customer Credit (Udhaar)',
      description: `${overdueCustomersCount} customer account${overdueCustomersCount === 1 ? '' : 's'} have overdue balances past their credit period${legacyOverdueFallbackUsed ? ' (some inferred from last activity)' : ''}.`,
      amountPaise: overdueReceivablesPaise,
      count: overdueCustomersCount,
      actionLabel: 'Review Overdue Accounts',
      actionPath: '/sales?tab=customers&filter=overdue',
    });
  }

  if (customerLedgerVarianceCount > 0 || supplierLedgerVarianceCount > 0) {
    const totalVar = customerLedgerVarianceCount + supplierLedgerVarianceCount;
    attentionTasks.push({
      id: 'ledger_variances',
      fingerprint: `${customerLedgerVarianceCount}:${supplierLedgerVarianceCount}`,
      category: 'unreconciled_entries',
      severity: 'high',
      title: 'Party Ledger Balance Discrepancies',
      description: `${customerLedgerVarianceCount} customer and ${supplierLedgerVarianceCount} supplier account${totalVar === 1 ? '' : 's'} differ from the sum of ledger entries.`,
      amountPaise: null,
      count: totalVar,
      actionLabel: customerLedgerVarianceCount > 0 ? 'Inspect Customer Ledgers' : 'Inspect Supplier Ledgers',
      actionPath: customerLedgerVarianceCount > 0 ? '/sales?tab=customers' : '/purchases?tab=suppliers',
    });
  }

  if (discrepanciesCount !== null && discrepanciesCount > 0) {
    attentionTasks.push({
      id: 'inventory_discrepancies',
      fingerprint: `${mismatchAdjCount}:${stockLedgerMismatchesCount}`,
      category: 'inventory_discrepancies',
      severity: 'high',
      title: 'Inventory Discrepancies to Audit',
      description: `${mismatchAdjCount} physical count mismatch adjustment${mismatchAdjCount === 1 ? '' : 's'} and ${stockLedgerMismatchesCount} batch ledger mismatch${stockLedgerMismatchesCount === 1 ? '' : 'es'} detected.`,
      amountPaise: inventoryDiscrepancyNetPaise,
      count: discrepanciesCount,
      actionLabel: 'Audit Stock Records',
      actionPath: '/inventory?tab=adjustments',
    });
  }

  if (availability.batches && expiredOnHandExposurePaise > 0) {
    attentionTasks.push({
      id: 'expired_on_hand',
      fingerprint: `${expiredOnHandExposurePaise}:${unvaluedExposureBatchesCount}`,
      category: 'incomplete_records',
      severity: 'high',
      title: 'Expired Active Stock Still On Hand',
      description: 'Active batches past their expiry month remain in stock and should be quarantined, returned to supplier, or written off.',
      amountPaise: expiredOnHandExposurePaise,
      count: 1,
      actionLabel: 'View Expiry Alerts',
      actionPath: '/alerts?tab=expiring',
    });
  }

  if (pendingInspectionsCount > 0) {
    attentionTasks.push({
      id: 'pending_return_inspections',
      fingerprint: `${pendingInspectionsCount}`,
      category: 'unreconciled_entries',
      severity: 'medium',
      title: 'Sales Returns Pending Inspection',
      description: `${pendingInspectionsCount} customer return credit note${pendingInspectionsCount === 1 ? '' : 's'} have not completed restock/write-off inspection.`,
      amountPaise: null,
      count: pendingInspectionsCount,
      actionLabel: 'Inspect Returns',
      actionPath: '/sales?tab=returns',
    });
  }

  if (unallocatedPaymentsCount > 0) {
    attentionTasks.push({
      id: 'unallocated_customer_payments',
      fingerprint: `${unallocatedPaymentsCount}`,
      category: 'unreconciled_entries',
      severity: 'medium',
      title: 'Unallocated Customer Repayments',
      description: `${unallocatedPaymentsCount} customer receipt${unallocatedPaymentsCount === 1 ? '' : 's'} were recorded without invoice-level allocation.`,
      amountPaise: null,
      count: unallocatedPaymentsCount,
      actionLabel: 'Review Customer Payments',
      actionPath: '/sales?tab=customers',
    });
  }

  if (supplierCreditsPaise !== null && supplierCreditsPaise > 0) {
    attentionTasks.push({
      id: 'supplier_credits_pending',
      fingerprint: `${supplierCreditsPaise}`,
      category: 'supplier_credits',
      severity: 'medium',
      title: 'Pending Supplier Credits to Adjust',
      description: 'Net credit balance is owed by one or more suppliers. Apply these credits against future purchase invoices.',
      amountPaise: supplierCreditsPaise,
      count: 1,
      actionLabel: 'View Suppliers',
      actionPath: '/purchases?tab=suppliers',
    });
  }

  if (draftPurchasesCount > 0) {
    attentionTasks.push({
      id: 'draft_purchases',
      fingerprint: `${draftPurchasesCount}`,
      category: 'incomplete_records',
      severity: 'medium',
      title: 'Draft Purchase Invoices Unposted',
      description: `${draftPurchasesCount} purchase draft${draftPurchasesCount === 1 ? '' : 's'} have not yet been posted into inventory and supplier ledgers.`,
      amountPaise: null,
      count: draftPurchasesCount,
      actionLabel: 'Open Purchase Drafts',
      actionPath: '/purchases?tab=draft',
    });
  }

  const missingProfileFields: string[] = [];
  if (pharmacy) {
    if (!pharmacy.gstin?.trim()) missingProfileFields.push('GSTIN');
    if (!pharmacy.drugLicenceNo?.trim()) missingProfileFields.push('Drug Licence No.');
    if (!pharmacy.addressLine?.trim()) missingProfileFields.push('Address');
  }
  if (missingProfileFields.length > 0) {
    attentionTasks.push({
      id: 'missing_profile_compliance',
      fingerprint: missingProfileFields.join(','),
      category: 'missing_financial_info',
      severity: 'low',
      title: 'Incomplete Pharmacy Compliance Profile',
      description: `Missing on store record: ${missingProfileFields.join(', ')}. Complete these for compliant GST invoices.`,
      amountPaise: null,
      count: missingProfileFields.length,
      actionLabel: 'Update Settings',
      actionPath: '/settings',
    });
  }

  const missingCostTotal =
    (currentFlows?.missingCostLinesCount || 0) + missingCostBatchesCount;
  if (missingCostTotal > 0) {
    attentionTasks.push({
      id: 'missing_cost_data',
      fingerprint: `${currentFlows?.missingCostLinesCount || 0}:${missingCostBatchesCount}`,
      category: 'missing_financial_info',
      severity: 'medium',
      title: 'Missing Purchase Cost Information',
      description: `${missingCostBatchesCount} active batch${missingCostBatchesCount === 1 ? '' : 'es'} and ${currentFlows?.missingCostLinesCount || 0} sold line${(currentFlows?.missingCostLinesCount || 0) === 1 ? '' : 's'} lack purchase cost, so gross profit or write-off values exclude them.`,
      amountPaise: null,
      count: missingCostTotal,
      actionLabel: 'Review Inventory Costs',
      actionPath: '/inventory',
    });
  }

  const sevOrder: Record<ZenShieldAttentionSeverity, number> = { high: 0, medium: 1, low: 2 };
  attentionTasks.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);

  return {
    dateBounds,
    availability,
    receivablesPaise,
    overdueReceivablesPaise,
    overdueCustomersCount,
    overdueInvoicesCount,
    legacyOverdueFallbackUsed,
    supplierPayablesPaise,
    supplierCreditsPaise,
    purchaseReturnsDebitNotesPaise,
    purchaseReturnsCount: currentFlows?.purchaseReturnsCount || 0,
    billedSalesPaise,
    salesReturnsPaise,
    revenuePaise,
    netRevenueExclTaxPaise,
    grossProfitPaise,
    grossMarginPercent:
      grossProfitPaise !== null && currentFlows ? currentFlows.grossMarginPercent : null,
    costCoverageStatus:
      availability.sales && availability.batches && currentFlows
        ? currentFlows.costCoverageStatus
        : 'unavailable',
    missingCostLinesCount: currentFlows?.missingCostLinesCount || 0,
    totalSoldLinesCount: currentFlows?.totalSoldLinesCount || 0,
    cashCollectionPaise,
    upfrontCollectedPaise: currentFlows?.upfrontCollectedPaise || 0,
    repaymentReceiptsPaise: currentFlows?.repaymentReceiptsPaise || 0,
    repaymentReversalsPaise: currentFlows?.repaymentReversalsPaise || 0,
    cashRefundsPaise: currentFlows?.cashRefundsPaise || 0,
    operatingExpensesPaise,
    expensesByCategory,
    operatingExpenseCount: currentFlows?.operatingExpenseCount || 0,
    confirmedLossesPaise,
    writeOffsPaise,
    writeOffAdjustmentsCount: currentFlows?.writeOffAdjustmentsCount || 0,
    nonRestockableReturnLossPaise: currentFlows?.nonRestockableReturnLossPaise || 0,
    unvaluedWriteOffCount: currentFlows?.unvaluedWriteOffCount || 0,
    estimatedExposurePaise,
    expiredOnHandExposurePaise,
    quarantinedExposurePaise,
    nearExpiry30ExposurePaise,
    unvaluedExposureBatchesCount,
    discrepanciesCount,
    inventoryDiscrepancyUnits,
    inventoryDiscrepancyNetPaise,
    stockLedgerMismatchesCount,
    unreconciledCount,
    pendingInspectionsCount,
    unallocatedPaymentsCount,
    customerLedgerVarianceCount,
    supplierLedgerVarianceCount,
    draftPurchasesCount,
    recoveredPaise,
    recoveredUdhaarPaise: currentFlows?.recoveredUdhaarPaise || 0,
    recoveredSupplierCreditsPaise: currentFlows?.recoveredSupplierCreditsPaise || 0,
    comparisons: {
      revenue: computePeriodComparison(revenuePaise, prevRevenuePaise),
      grossProfit: computePeriodComparison(grossProfitPaise, prevGrossProfitPaise),
      cashCollection: computePeriodComparison(cashCollectionPaise, prevCashCollectionPaise),
      operatingExpenses: computePeriodComparison(operatingExpensesPaise, prevOperatingExpensesPaise),
      writeOffs: computePeriodComparison(writeOffsPaise, prevWriteOffsPaise),
      recovered: computePeriodComparison(recoveredPaise, prevRecoveredPaise),
    },
    trends,
    trendGranularity,
    attentionTasks,
    attentionTasksCount: attentionTasks.length,
  };
}
