import type {
  AuditLog,
  Batch,
  Branch,
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  InventoryAdjustment,
  OperatingExpense,
  OperatingExpenseCategory,
  Pharmacy,
  PharmacySettings,
  Product,
  Purchase,
  PurchaseSupplyType,
  ReturnRecord,
  Sale,
  StockMovement,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
  TaxCategory,
} from '../types/pharmacy.ts';
import {
  getKolkataDateRangeBounds,
  getKolkataDateString,
  isBatchExpired,
  isValidGstin,
  maskCustomerPhone,
  reconcileBatchStock,
  type StockReconciliationResult,
} from './rules.ts';
import {
  computeGstTaxSplit,
  getEffectiveTaxRules,
  resolveApplicableTaxRule,
} from './taxRules.ts';

// ── Shared IST Timestamp & Branch Helpers ────────────────────────────────────

export function parseIstBusinessDateMs(
  dateStr?: string | null,
  fallbackIso?: string | null
): number {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    const ms = Date.parse(`${dateStr.trim()}T12:00:00+05:30`);
    if (Number.isFinite(ms)) return ms;
  }
  if (fallbackIso) {
    const ms = Date.parse(fallbackIso);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export function doesRecordMatchBranchFilter(
  recordBranchId: string | null | undefined,
  branchFilterId: string | null | undefined,
  defaultBranchId: string | null | undefined
): boolean {
  if (!branchFilterId || branchFilterId === 'ALL') return true;
  if (recordBranchId === branchFilterId) return true;
  if (!recordBranchId && defaultBranchId && defaultBranchId === branchFilterId) {
    return true;
  }
  return false;
}

export interface SalePaymentBreakdown {
  cashPaise: number;
  upiPaise: number;
  cardPaise: number;
  creditDuePaise: number;
  collectedPaise: number;
}

export function extractSalePaymentBreakdown(sale: Sale): SalePaymentBreakdown {
  if (sale.status === 'cancelled') {
    return { cashPaise: 0, upiPaise: 0, cardPaise: 0, creditDuePaise: 0, collectedPaise: 0 };
  }

  const comps = Array.isArray(sale.paymentComponents) ? sale.paymentComponents : [];
  if (comps.length > 0) {
    const grossCash = comps
      .filter((c) => c.mode === 'cash')
      .reduce((s, c) => s + (Number(c.amountPaise) || 0), 0);
    const upiPaise = comps
      .filter((c) => c.mode === 'upi')
      .reduce((s, c) => s + (Number(c.amountPaise) || 0), 0);
    const cardPaise = comps
      .filter((c) => c.mode === 'card')
      .reduce((s, c) => s + (Number(c.amountPaise) || 0), 0);
    const creditDuePaise = comps
      .filter((c) => c.mode === 'credit')
      .reduce((s, c) => s + (Number(c.amountPaise) || 0), 0);

    const change = Math.max(0, Number(sale.changePaise) || 0);
    const cashPaise = Math.max(0, grossCash - change);
    return {
      cashPaise,
      upiPaise,
      cardPaise,
      creditDuePaise,
      collectedPaise: cashPaise + upiPaise + cardPaise,
    };
  }

  // Legacy Sale without structured paymentComponents
  if (sale.paymentMode === 'upi') {
    return {
      cashPaise: 0,
      upiPaise: sale.totalPaise,
      cardPaise: 0,
      creditDuePaise: 0,
      collectedPaise: sale.totalPaise,
    };
  }
  if (sale.paymentMode === 'card') {
    return {
      cashPaise: 0,
      upiPaise: 0,
      cardPaise: sale.totalPaise,
      creditDuePaise: 0,
      collectedPaise: sale.totalPaise,
    };
  }
  if (sale.paymentMode === 'credit') {
    const upfront = Math.min(sale.totalPaise, Math.max(0, Number(sale.amountPaidPaise) || 0));
    const creditDue = Math.max(0, sale.totalPaise - upfront);
    return {
      cashPaise: upfront,
      upiPaise: 0,
      cardPaise: 0,
      creditDuePaise: creditDue,
      collectedPaise: upfront,
    };
  }
  const netCash = Math.max(
    0,
    (Number(sale.amountPaidPaise) || sale.totalPaise) - Math.max(0, Number(sale.changePaise) || 0)
  );
  return {
    cashPaise: Math.min(sale.totalPaise, netCash),
    upiPaise: 0,
    cardPaise: 0,
    creditDuePaise: 0,
    collectedPaise: Math.min(sale.totalPaise, netCash),
  };
}

// ── 1. Profit & Loss Report ──────────────────────────────────────────────────

export interface OperatingExpenseCategoryBreakdown {
  category: OperatingExpenseCategory;
  count: number;
  totalPaise: number;
}

export interface ProfitAndLossReport {
  grossSalesInclTaxPaise: number; // subtotalPaise before discount
  discountsPaise: number;
  roundOffPaise: number;
  billedSalesPaise: number; // grand total billed
  salesReturnsTotalPaise: number; // sales return credit notes
  netSalesInclTaxPaise: number; // billedSales - salesReturns
  grossOutputGstPaise: number;
  returnTaxAdjustedPaise: number;
  netTaxCollectedPaise: number;
  netRevenueExclTaxPaise: number;
  grossCogsPaise: number;
  returnedRestockedCogsPaise: number;
  nonRestockableReturnCostPaise: number;
  netCogsPaise: number;
  grossProfitPaise: number;
  grossMarginPercent: number;
  operatingExpenses: OperatingExpense[];
  operatingExpensesByCategory: OperatingExpenseCategoryBreakdown[];
  totalOperatingExpensesPaise: number;
  sufficientAccountingData: boolean;
  netProfitPaise: number | null;
  netMarginPercent: number | null;
  accountingDisclaimer: string;
}

export function buildProfitAndLossReport(params: {
  sales: Sale[];
  returns: ReturnRecord[];
  batches: Batch[];
  operatingExpenses: OperatingExpense[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): ProfitAndLossReport {
  const {
    sales,
    returns,
    batches,
    operatingExpenses,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  } = params;

  const batchMap = new Map(batches.map((b) => [b.batchId, b]));
  const inRange = (ms: number) => isRangeValid && ms >= startMs && ms <= endMs;

  const completedSales = sales.filter(
    (s) =>
      s.status === 'completed' &&
      inRange(Date.parse(s.createdAt)) &&
      doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)
  );

  const salesReturns = returns.filter(
    (r) =>
      r.type === 'sales_return' &&
      inRange(Date.parse(r.createdAt)) &&
      doesRecordMatchBranchFilter(r.branchId, branchFilterId, defaultBranchId)
  );

  const activeExpenses = operatingExpenses.filter(
    (e) =>
      e.status === 'active' &&
      inRange(parseIstBusinessDateMs(e.expenseDate, e.createdAt)) &&
      doesRecordMatchBranchFilter(e.branchId, branchFilterId, defaultBranchId)
  );

  let grossSalesInclTaxPaise = 0;
  let discountsPaise = 0;
  let roundOffPaise = 0;
  let billedSalesPaise = 0;
  let grossOutputGstPaise = 0;
  let grossCogsPaise = 0;

  // Map saleId + batchId -> costPerUnit for accurate return COGS lookup
  const saleLineCostMap = new Map<string, number>();

  for (const s of completedSales) {
    grossSalesInclTaxPaise += Number(s.subtotalPaise) || 0;
    discountsPaise += Number(s.discountPaise) || 0;
    roundOffPaise += Number(s.roundOffPaise) || 0;
    billedSalesPaise += Number(s.totalPaise) || 0;
    grossOutputGstPaise += Number(s.gstPaise) || 0;

    for (const line of s.lines) {
      const unitCost =
        typeof line.costPricePaiseSnapshot === 'number' && line.costPricePaiseSnapshot >= 0
          ? line.costPricePaiseSnapshot
          : batchMap.get(line.batchId)?.purchasePricePaise ?? 0;
      grossCogsPaise += unitCost * line.quantity;
      saleLineCostMap.set(`${s.saleId}::${line.productId}::${line.batchId}`, unitCost);
    }
  }

  // Ensure saleLineCostMap also covers sales outside window whose returns occur inside window
  for (const s of sales) {
    if (s.status !== 'completed') continue;
    for (const line of s.lines) {
      const key = `${s.saleId}::${line.productId}::${line.batchId}`;
      if (!saleLineCostMap.has(key)) {
        const unitCost =
          typeof line.costPricePaiseSnapshot === 'number' && line.costPricePaiseSnapshot >= 0
            ? line.costPricePaiseSnapshot
            : batchMap.get(line.batchId)?.purchasePricePaise ?? 0;
        saleLineCostMap.set(key, unitCost);
      }
    }
  }

  let salesReturnsTotalPaise = 0;
  let returnTaxAdjustedPaise = 0;
  let returnedRestockedCogsPaise = 0;
  let nonRestockableReturnCostPaise = 0;

  for (const ret of salesReturns) {
    salesReturnsTotalPaise += Number(ret.totalPaise) || 0;
    returnTaxAdjustedPaise += Number(ret.taxAdjustedPaise) || 0;

    for (const rl of ret.lines) {
      const costPerUnit =
        saleLineCostMap.get(`${ret.referenceId}::${rl.productId}::${rl.batchId}`) ??
        batchMap.get(rl.batchId)?.purchasePricePaise ??
        0;
      const lineCost = costPerUnit * rl.quantity;
      const isRestockedOrPendingRestockable =
        rl.inspectionOutcome === 'restocked' ||
        ((!rl.inspectionOutcome || rl.inspectionOutcome === 'pending') &&
          rl.disposition === 'restockable');

      if (isRestockedOrPendingRestockable) {
        returnedRestockedCogsPaise += lineCost;
      } else {
        nonRestockableReturnCostPaise += lineCost;
      }
    }
  }

  const netSalesInclTaxPaise = billedSalesPaise - salesReturnsTotalPaise;
  const netTaxCollectedPaise = grossOutputGstPaise - returnTaxAdjustedPaise;
  const netRevenueExclTaxPaise = netSalesInclTaxPaise - netTaxCollectedPaise;
  const netCogsPaise = grossCogsPaise - returnedRestockedCogsPaise;
  const grossProfitPaise = netRevenueExclTaxPaise - netCogsPaise;
  const grossMarginPercent =
    netRevenueExclTaxPaise > 0
      ? Math.round((grossProfitPaise / netRevenueExclTaxPaise) * 1000) / 10
      : 0;

  const byCat = new Map<OperatingExpenseCategory, { count: number; totalPaise: number }>();
  let totalOperatingExpensesPaise = 0;
  for (const exp of activeExpenses) {
    totalOperatingExpensesPaise += exp.amountPaise;
    const prev = byCat.get(exp.category) || { count: 0, totalPaise: 0 };
    byCat.set(exp.category, {
      count: prev.count + 1,
      totalPaise: prev.totalPaise + exp.amountPaise,
    });
  }

  const operatingExpensesByCategory = Array.from(byCat.entries())
    .map(([category, v]) => ({ category, count: v.count, totalPaise: v.totalPaise }))
    .sort((a, b) => b.totalPaise - a.totalPaise);

  const sufficientAccountingData = activeExpenses.length > 0;
  const netProfitPaise = sufficientAccountingData
    ? grossProfitPaise - totalOperatingExpensesPaise
    : null;
  const netMarginPercent =
    sufficientAccountingData && netRevenueExclTaxPaise > 0 && netProfitPaise !== null
      ? Math.round((netProfitPaise / netRevenueExclTaxPaise) * 1000) / 10
      : null;

  const accountingDisclaimer = sufficientAccountingData
    ? 'Management estimate only (unaudited): computed from persisted POS invoices, credit notes, batch purchase costs, and recorded operating expenses. Consult a Chartered Accountant for audited net profit.'
    : 'Estimated Gross Profit / Margin only — NOT audited Net Profit. No operating expenses (rent, salaries, utilities) are recorded for this period.';

  return {
    grossSalesInclTaxPaise,
    discountsPaise,
    roundOffPaise,
    billedSalesPaise,
    salesReturnsTotalPaise,
    netSalesInclTaxPaise,
    grossOutputGstPaise,
    returnTaxAdjustedPaise,
    netTaxCollectedPaise,
    netRevenueExclTaxPaise,
    grossCogsPaise,
    returnedRestockedCogsPaise,
    nonRestockableReturnCostPaise,
    netCogsPaise,
    grossProfitPaise,
    grossMarginPercent,
    operatingExpenses: activeExpenses,
    operatingExpensesByCategory,
    totalOperatingExpensesPaise,
    sufficientAccountingData,
    netProfitPaise,
    netMarginPercent,
    accountingDisclaimer,
  };
}

// ── 2. Operational Business Dashboard Metrics ────────────────────────────────

export interface MedicineVelocityRow {
  productId: string;
  productName: string;
  strength: string;
  unitsSold: number;
  revenuePaise: number;
  currentStockUnits: number;
}

export interface LowStockMedicineRow {
  productId: string;
  productName: string;
  strength: string;
  availableUnits: number;
  thresholdUnits: number;
  shortfallUnits: number;
}

export interface BusinessDashboardMetrics {
  todaySalesPaise: number;
  todayBillCount: number;
  weeklySalesPaise: number;
  weeklyBillCount: number;
  monthlySalesPaise: number;
  monthlyBillCount: number;
  periodBilledSalesPaise: number;
  periodNetSalesInclTaxPaise: number;
  periodBillCount: number;
  grossProfitPaise: number;
  grossMarginPercent: number;
  discountsPaise: number;
  cashCollectedPaise: number;
  upiCollectedPaise: number;
  cardCollectedPaise: number;
  bankTransferCollectedPaise: number;
  totalCollectedPaise: number;
  creditExtendedInPeriodPaise: number;
  creditOutstandingPaise: number; // live receivable across active customers
  purchaseTotalsPaise: number;
  purchaseCount: number;
  supplierOutstandingPaise: number; // live payable across active suppliers
  currentStockCostValuationPaise: number;
  currentStockSellingValuationPaise: number;
  currentStockMrpValuationPaise: number;
  missingMrpBatchCount: number;
  mrpValuationComplete: boolean;
  activeStockUnits: number;
  nearExpiry30CostPaise: number;
  nearExpiry60CostPaise: number;
  nearExpiry30BatchCount: number;
  nearExpiry60BatchCount: number;
  nearExpiryBatchCount: number;
  expiredOnHandCostPaise: number;
  writtenOffLossInPeriodPaise: number;
  expiredStockLossTotalPaise: number;
  lowStockMedicines: LowStockMedicineRow[];
  fastMovingMedicines: MedicineVelocityRow[];
  slowMovingMedicines: MedicineVelocityRow[];
  pnl: ProfitAndLossReport;
}

export function buildBusinessDashboardMetrics(params: {
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  purchases: Purchase[];
  customers: Customer[];
  customerPayments: CustomerPayment[];
  suppliers: Supplier[];
  returns: ReturnRecord[];
  stockMovements: StockMovement[];
  operatingExpenses: OperatingExpense[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
  referenceDate?: Date;
}): BusinessDashboardMetrics {
  const {
    products,
    batches,
    sales,
    purchases,
    customers,
    customerPayments,
    suppliers,
    returns,
    stockMovements,
    operatingExpenses,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
    referenceDate = new Date(),
  } = params;

  const todayBounds = getKolkataDateRangeBounds('today', undefined, undefined, referenceDate);
  const weekBounds = getKolkataDateRangeBounds('7days', undefined, undefined, referenceDate);
  const monthBounds = getKolkataDateRangeBounds('month', undefined, undefined, referenceDate);

  const branchSales = sales.filter(
    (s) =>
      s.status === 'completed' &&
      doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)
  );

  let todaySalesPaise = 0;
  let todayBillCount = 0;
  let weeklySalesPaise = 0;
  let weeklyBillCount = 0;
  let monthlySalesPaise = 0;
  let monthlyBillCount = 0;

  let periodBillCount = 0;
  let cashFromSales = 0;
  let upiFromSales = 0;
  let cardFromSales = 0;
  let creditExtendedInPeriodPaise = 0;

  const productVelocityMap = new Map<string, { units: number; revenue: number }>();

  for (const s of branchSales) {
    const ms = Date.parse(s.createdAt);
    if (ms >= todayBounds.startMs && ms <= todayBounds.endMs) {
      todaySalesPaise += s.totalPaise;
      todayBillCount += 1;
    }
    if (ms >= weekBounds.startMs && ms <= weekBounds.endMs) {
      weeklySalesPaise += s.totalPaise;
      weeklyBillCount += 1;
    }
    if (ms >= monthBounds.startMs && ms <= monthBounds.endMs) {
      monthlySalesPaise += s.totalPaise;
      monthlyBillCount += 1;
    }
    if (isRangeValid && ms >= startMs && ms <= endMs) {
      periodBillCount += 1;
      const bd = extractSalePaymentBreakdown(s);
      cashFromSales += bd.cashPaise;
      upiFromSales += bd.upiPaise;
      cardFromSales += bd.cardPaise;
      creditExtendedInPeriodPaise += bd.creditDuePaise;

      for (const l of s.lines) {
        const prev = productVelocityMap.get(l.productId) || { units: 0, revenue: 0 };
        productVelocityMap.set(l.productId, {
          units: prev.units + l.quantity,
          revenue: prev.revenue + l.lineTotalPaise,
        });
      }
    }
  }

  // Udhar repayments collected in selected period
  let cashFromPayments = 0;
  let upiFromPayments = 0;
  let cardFromPayments = 0;
  let bankFromPayments = 0;

  for (const p of customerPayments) {
    if (!doesRecordMatchBranchFilter(p.branchId, branchFilterId, defaultBranchId)) continue;
    const ms = Date.parse(p.createdAt);
    if (!isRangeValid || ms < startMs || ms > endMs) continue;
    if (p.paymentMode === 'cash') cashFromPayments += p.amountPaise;
    else if (p.paymentMode === 'upi') upiFromPayments += p.amountPaise;
    else if (p.paymentMode === 'card') cardFromPayments += p.amountPaise;
    else if (p.paymentMode === 'bank_transfer') bankFromPayments += p.amountPaise;
  }

  const cashCollectedPaise = cashFromSales + cashFromPayments;
  const upiCollectedPaise = upiFromSales + upiFromPayments;
  const cardCollectedPaise = cardFromSales + cardFromPayments;
  const bankTransferCollectedPaise = bankFromPayments;
  const totalCollectedPaise =
    cashCollectedPaise + upiCollectedPaise + cardCollectedPaise + bankTransferCollectedPaise;

  // Posted Purchases in period
  let purchaseTotalsPaise = 0;
  let purchaseCount = 0;
  for (const pur of purchases) {
    if (pur.status !== 'posted') continue;
    if (!doesRecordMatchBranchFilter(pur.branchId, branchFilterId, defaultBranchId)) continue;
    const ms = parseIstBusinessDateMs(pur.purchaseDate, pur.postedAt || pur.createdAt);
    if (isRangeValid && ms >= startMs && ms <= endMs) {
      purchaseTotalsPaise += pur.totalPaise;
      purchaseCount += 1;
    }
  }

  const creditOutstandingPaise = customers
    .filter((c) => c.status !== 'archived')
    .reduce((s, c) => s + Math.max(0, Number(c.creditBalancePaise) || 0), 0);

  const supplierOutstandingPaise = suppliers
    .filter((s) => s.status !== 'archived')
    .reduce((s, sup) => s + Math.max(0, Number(sup.payableBalancePaise) || 0), 0);

  // Batch & stock valuation in branch
  const refMs = referenceDate.getTime();
  const ms30 = 30 * 86400000;
  const ms60 = 60 * 86400000;
  const batchById = new Map(batches.map((b) => [b.batchId, b]));
  const stockByProduct = new Map<string, number>();

  let currentStockCostValuationPaise = 0;
  let currentStockSellingValuationPaise = 0;
  let currentStockMrpValuationPaise = 0;
  let missingMrpBatchCount = 0;
  let activeStockUnits = 0;
  let nearExpiry30CostPaise = 0;
  let nearExpiry60CostPaise = 0;
  let nearExpiry30BatchCount = 0;
  let nearExpiry60BatchCount = 0;
  let nearExpiryBatchCount = 0;
  let expiredOnHandCostPaise = 0;

  for (const b of batches) {
    if (!doesRecordMatchBranchFilter(b.branchId, branchFilterId, defaultBranchId)) continue;
    if (b.status !== 'active' || b.quantityOnHand <= 0) continue;

    const costVal = b.quantityOnHand * b.purchasePricePaise;
    const sellingVal = b.quantityOnHand * b.sellingPricePaise;
    const mrpPaise = b.mrpPaise;
    const hasValidMrp = typeof mrpPaise === 'number' && Number.isFinite(mrpPaise) && mrpPaise >= 0;
    const mrpVal = hasValidMrp ? b.quantityOnHand * mrpPaise : 0;

    if (isBatchExpired(b.expiryDate, referenceDate)) {
      expiredOnHandCostPaise += costVal;
    } else {
      currentStockCostValuationPaise += costVal;
      currentStockSellingValuationPaise += sellingVal;
      if (hasValidMrp) {
        currentStockMrpValuationPaise += mrpVal;
      } else {
        missingMrpBatchCount += 1;
      }
      activeStockUnits += b.quantityOnHand;
      stockByProduct.set(b.productId, (stockByProduct.get(b.productId) || 0) + b.quantityOnHand);

      const expMs = Date.parse(b.expiryDate);
      if (Number.isFinite(expMs)) {
        const diff = expMs - refMs;
        if (diff <= ms30) {
          nearExpiry30CostPaise += costVal;
          nearExpiry60CostPaise += costVal;
          nearExpiry30BatchCount += 1;
          nearExpiry60BatchCount += 1;
          nearExpiryBatchCount += 1;
        } else if (diff <= ms60) {
          nearExpiry60CostPaise += costVal;
          nearExpiry60BatchCount += 1;
          nearExpiryBatchCount += 1;
        }
      }
    }
  }

  let writtenOffLossInPeriodPaise = 0;
  for (const mv of stockMovements) {
    if (!doesRecordMatchBranchFilter(mv.branchId, branchFilterId, defaultBranchId)) continue;
    const ms = Date.parse(mv.createdAt);
    if (!isRangeValid || ms < startMs || ms > endMs) continue;
    const isExpiryOrWriteOff =
      mv.type === 'write_off' ||
      (mv.type === 'adjustment' && (mv.reason || '').includes('expired_stock'));
    if (isExpiryOrWriteOff && mv.quantityDelta < 0) {
      const unitCost = batchById.get(mv.batchId)?.purchasePricePaise ?? 0;
      writtenOffLossInPeriodPaise += Math.abs(mv.quantityDelta) * unitCost;
    }
  }

  const lowStockMedicines: LowStockMedicineRow[] = [];
  const allProductVelocities: MedicineVelocityRow[] = [];

  for (const prod of products) {
    if (prod.status !== 'active') continue;
    const avail = stockByProduct.get(prod.productId) || 0;
    const threshold = prod.minStockUnits ?? prod.lowStockThreshold ?? 10;
    if (avail <= threshold) {
      lowStockMedicines.push({
        productId: prod.productId,
        productName: prod.name,
        strength: prod.strength,
        availableUnits: avail,
        thresholdUnits: threshold,
        shortfallUnits: Math.max(0, threshold - avail),
      });
    }
    const vel = productVelocityMap.get(prod.productId) || { units: 0, revenue: 0 };
    allProductVelocities.push({
      productId: prod.productId,
      productName: prod.name,
      strength: prod.strength,
      unitsSold: vel.units,
      revenuePaise: vel.revenue,
      currentStockUnits: avail,
    });
  }

  lowStockMedicines.sort((a, b) => a.availableUnits - b.availableUnits || b.shortfallUnits - a.shortfallUnits);

  const fastMovingMedicines = allProductVelocities
    .filter((m) => m.unitsSold > 0)
    .sort((a, b) => b.unitsSold - a.unitsSold || b.revenuePaise - a.revenuePaise)
    .slice(0, 10);

  const slowMovingMedicines = allProductVelocities
    .filter((m) => m.currentStockUnits > 0 || m.unitsSold > 0)
    .sort((a, b) => a.unitsSold - b.unitsSold || b.currentStockUnits - a.currentStockUnits)
    .slice(0, 10);

  const pnl = buildProfitAndLossReport({
    sales,
    returns,
    batches,
    operatingExpenses,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  });

  return {
    todaySalesPaise,
    todayBillCount,
    weeklySalesPaise,
    weeklyBillCount,
    monthlySalesPaise,
    monthlyBillCount,
    periodBilledSalesPaise: pnl.billedSalesPaise,
    periodNetSalesInclTaxPaise: pnl.netSalesInclTaxPaise,
    periodBillCount,
    grossProfitPaise: pnl.grossProfitPaise,
    grossMarginPercent: pnl.grossMarginPercent,
    discountsPaise: pnl.discountsPaise,
    cashCollectedPaise,
    upiCollectedPaise,
    cardCollectedPaise,
    bankTransferCollectedPaise,
    totalCollectedPaise,
    creditExtendedInPeriodPaise,
    creditOutstandingPaise,
    purchaseTotalsPaise,
    purchaseCount,
    supplierOutstandingPaise,
    currentStockCostValuationPaise,
    currentStockSellingValuationPaise,
    currentStockMrpValuationPaise,
    missingMrpBatchCount,
    mrpValuationComplete: missingMrpBatchCount === 0,
    activeStockUnits,
    nearExpiry30CostPaise,
    nearExpiry60CostPaise,
    nearExpiry30BatchCount,
    nearExpiry60BatchCount,
    nearExpiryBatchCount,
    expiredOnHandCostPaise,
    writtenOffLossInPeriodPaise,
    expiredStockLossTotalPaise: expiredOnHandCostPaise + writtenOffLossInPeriodPaise,
    lowStockMedicines,
    fastMovingMedicines,
    slowMovingMedicines,
    pnl,
  };
}

// ── 3. Structured GST & GSTR-1 Preparation Report ────────────────────────────

export interface GstSalesRegisterRow {
  saleId: string;
  invoiceNumber: string;
  invoiceDateIst: string;
  customerName: string;
  customerGstin: string | null;
  supplyType: PurchaseSupplyType;
  hsnList: string;
  grossBeforeDiscountPaise: number;
  discountPaise: number;
  taxablePaise: number;
  exemptPaise: number;
  nilRatedPaise: number;
  nonGstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalGstPaise: number;
  roundOffPaise: number;
  invoiceTotalPaise: number;
  paymentStatus: string;
}

export interface GstPurchaseRegisterRow {
  purchaseId: string;
  grnNumber: string;
  supplierInvoiceNo: string;
  purchaseDate: string;
  supplierName: string;
  supplierGstin: string | null;
  supplyType: PurchaseSupplyType;
  itcEligibility: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalGstPaise: number;
  eligibleItcPaise: number;
  totalPaise: number;
}

export interface GstCreditDebitNoteRow {
  returnId: string;
  noteType: 'credit_note' | 'debit_note';
  noteNumber: string;
  noteDateIst: string;
  originalReferenceNo: string;
  partyName: string;
  partyGstin: string | null;
  reason: string;
  taxableAdjustedPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  taxAdjustedPaise: number;
  itcReversalPaise: number;
  totalPaise: number;
}

export interface GstHsnSummaryRow {
  hsnCode: string;
  taxCategory: TaxCategory;
  gstPercent: number;
  uqcDescription: string;
  netQuantity: number;
  totalValuePaise: number;
  taxableValuePaise: number;
  exemptValuePaise: number;
  nilRatedValuePaise: number;
  nonGstValuePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalGstPaise: number;
}

export interface Gstr1B2bRow {
  recipientGstin: string;
  recipientName: string;
  invoiceNumber: string;
  invoiceDateIst: string;
  invoiceTotalPaise: number;
  supplyType: PurchaseSupplyType;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export interface Gstr1B2csRow {
  supplyType: PurchaseSupplyType;
  placeOfSupply: string;
  gstPercent: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalValuePaise: number;
}

export interface GstComplianceReport {
  supplierGstinConfigured: string | null;
  placeOfSupplyDefault: string;
  activeRulesCount: number;
  fallbackRulesUsedCount: number;
  salesRegister: GstSalesRegisterRow[];
  salesTotals: {
    invoiceCount: number;
    grossBeforeDiscountPaise: number;
    discountPaise: number;
    taxablePaise: number;
    exemptPaise: number;
    nilRatedPaise: number;
    nonGstPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalGstPaise: number;
    roundOffPaise: number;
    invoiceTotalPaise: number;
  };
  purchaseRegister: GstPurchaseRegisterRow[];
  purchaseTotals: {
    invoiceCount: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalGstPaise: number;
    eligibleItcPaise: number;
    totalPaise: number;
  };
  creditNotes: GstCreditDebitNoteRow[];
  debitNotes: GstCreditDebitNoteRow[];
  hsnSummary: GstHsnSummaryRow[];
  gstr1: {
    b2b: Gstr1B2bRow[];
    b2cl: GstSalesRegisterRow[];
    b2cs: Gstr1B2csRow[];
    cdnr: GstCreditDebitNoteRow[];
    cdnur: GstCreditDebitNoteRow[];
    nilExemptNonGst: {
      exemptPaise: number;
      nilRatedPaise: number;
      nonGstPaise: number;
    };
    documentSummary: {
      fromInvoice: string | null;
      toInvoice: string | null;
      totalIssuedCount: number;
      cancelledCount: number;
      netIssuedCount: number;
    };
    complianceDisclaimer: string;
  };
}

export function buildGstComplianceReport(params: {
  pharmacy: Pharmacy | null;
  settings: PharmacySettings | null;
  products: Product[];
  sales: Sale[];
  purchases: Purchase[];
  returns: ReturnRecord[];
  customers: Customer[];
  suppliers: Supplier[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): GstComplianceReport {
  const {
    pharmacy,
    settings,
    products,
    sales,
    purchases,
    returns,
    customers,
    suppliers,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  } = params;

  const rules = getEffectiveTaxRules(settings);
  const productMap = new Map(products.map((p) => [p.productId, p]));
  const customerMap = new Map(customers.map((c) => [c.customerId, c]));
  const supplierMap = new Map(suppliers.map((s) => [s.supplierId, s]));
  const saleMap = new Map(sales.map((s) => [s.saleId, s]));
  const purchaseMap = new Map(purchases.map((p) => [p.purchaseId, p]));
  const inRange = (ms: number) => isRangeValid && ms >= startMs && ms <= endMs;

  const placeOfSupplyDefault =
    settings?.defaultSupplyState?.trim() || pharmacy?.state || 'Maharashtra';

  let fallbackRulesUsedCount = 0;

  // Map key: `${hsn}::${taxCategory}::${gstPercent}`
  const hsnAcc = new Map<string, GstHsnSummaryRow>();
  const addHsnContribution = (entry: {
    hsnCode: string;
    taxCategory: TaxCategory;
    gstPercent: number;
    qtyDelta: number;
    totalValueDelta: number;
    taxableDelta: number;
    exemptDelta: number;
    nilRatedDelta: number;
    nonGstDelta: number;
    cgstDelta: number;
    sgstDelta: number;
    igstDelta: number;
    totalGstDelta: number;
  }) => {
    const key = `${entry.hsnCode}::${entry.taxCategory}::${entry.gstPercent}`;
    const prev = hsnAcc.get(key) || {
      hsnCode: entry.hsnCode,
      taxCategory: entry.taxCategory,
      gstPercent: entry.gstPercent,
      uqcDescription: 'UNT-UNITS',
      netQuantity: 0,
      totalValuePaise: 0,
      taxableValuePaise: 0,
      exemptValuePaise: 0,
      nilRatedValuePaise: 0,
      nonGstValuePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalGstPaise: 0,
    };
    prev.netQuantity += entry.qtyDelta;
    prev.totalValuePaise += entry.totalValueDelta;
    prev.taxableValuePaise += entry.taxableDelta;
    prev.exemptValuePaise += entry.exemptDelta;
    prev.nilRatedValuePaise += entry.nilRatedDelta;
    prev.nonGstValuePaise += entry.nonGstDelta;
    prev.cgstPaise += entry.cgstDelta;
    prev.sgstPaise += entry.sgstDelta;
    prev.igstPaise += entry.igstDelta;
    prev.totalGstPaise += entry.totalGstDelta;
    hsnAcc.set(key, prev);
  };

  const allSalesInRange = sales.filter(
    (s) =>
      inRange(Date.parse(s.createdAt)) &&
      doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)
  );
  const completedSalesInRange = allSalesInRange
    .filter((s) => s.status === 'completed')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const salesRegister: GstSalesRegisterRow[] = [];
  const b2b: Gstr1B2bRow[] = [];
  const b2cl: GstSalesRegisterRow[] = [];
  const b2csMap = new Map<string, Gstr1B2csRow>();

  const salesTotals = {
    invoiceCount: completedSalesInRange.length,
    grossBeforeDiscountPaise: 0,
    discountPaise: 0,
    taxablePaise: 0,
    exemptPaise: 0,
    nilRatedPaise: 0,
    nonGstPaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalGstPaise: 0,
    roundOffPaise: 0,
    invoiceTotalPaise: 0,
  };

  for (const sale of completedSalesInRange) {
    const invoiceDateIst = getKolkataDateString(new Date(sale.createdAt));
    const supplyType: PurchaseSupplyType =
      sale.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
    const linkedCustomer = sale.customerId ? customerMap.get(sale.customerId) : undefined;
    const customerGstin =
      (sale.customerGstin && sale.customerGstin.trim().toUpperCase()) ||
      (linkedCustomer?.gstin && linkedCustomer.gstin.trim().toUpperCase()) ||
      null;
    const isB2b = Boolean(customerGstin && isValidGstin(customerGstin));

    const hsnSet = new Set<string>();
    let invTaxable = 0;
    let invExempt = 0;
    let invNil = 0;
    let invNonGst = 0;
    let invCgst = 0;
    let invSgst = 0;
    let invIgst = 0;
    let invGst = 0;

    for (const line of sale.lines) {
      const prod = productMap.get(line.productId);
      const resolved = resolveApplicableTaxRule({
        product: prod,
        lineHsnCode: line.hsnCodeSnapshot,
        lineTaxCategory: line.taxCategorySnapshot,
        lineGstPercent: line.gstPercent,
        rules,
        referenceDateIst: invoiceDateIst,
      });
      if (resolved.usedFallback) fallbackRulesUsedCount += 1;

      const split = computeGstTaxSplit({
        grossInclusivePaise: line.lineTotalPaise,
        gstPercent: resolved.gstPercent,
        taxCategory: resolved.taxCategory,
        supplyType,
      });

      const lineCgst =
        typeof line.cgstPaise === 'number' && typeof line.sgstPaise === 'number'
          ? line.cgstPaise
          : split.cgstPaise;
      const lineSgst =
        typeof line.cgstPaise === 'number' && typeof line.sgstPaise === 'number'
          ? line.sgstPaise
          : split.sgstPaise;
      const lineIgst = typeof line.igstPaise === 'number' ? line.igstPaise : split.igstPaise;
      const lineTotalTax = lineCgst + lineSgst + lineIgst;

      hsnSet.add(resolved.hsnCode);
      invTaxable += split.taxablePaise;
      invExempt += split.exemptPaise;
      invNil += split.nilRatedPaise;
      invNonGst += split.nonGstPaise;
      invCgst += lineCgst;
      invSgst += lineSgst;
      invIgst += lineIgst;
      invGst += lineTotalTax;

      addHsnContribution({
        hsnCode: resolved.hsnCode,
        taxCategory: resolved.taxCategory,
        gstPercent: resolved.gstPercent,
        qtyDelta: line.quantity,
        totalValueDelta: line.lineTotalPaise,
        taxableDelta: split.taxablePaise,
        exemptDelta: split.exemptPaise,
        nilRatedDelta: split.nilRatedPaise,
        nonGstDelta: split.nonGstPaise,
        cgstDelta: lineCgst,
        sgstDelta: lineSgst,
        igstDelta: lineIgst,
        totalGstDelta: lineTotalTax,
      });

      if (!isB2b && resolved.taxCategory === 'taxable') {
        const isLargeInterState = supplyType === 'inter_state' && sale.totalPaise > 25000000;
        if (!isLargeInterState) {
          const pos = sale.placeOfSupplyState || placeOfSupplyDefault;
          const b2csKey = `${supplyType}::${pos}::${resolved.gstPercent}`;
          const prev = b2csMap.get(b2csKey) || {
            supplyType,
            placeOfSupply: pos,
            gstPercent: resolved.gstPercent,
            taxablePaise: 0,
            cgstPaise: 0,
            sgstPaise: 0,
            igstPaise: 0,
            totalValuePaise: 0,
          };
          prev.taxablePaise += split.taxablePaise;
          prev.cgstPaise += lineCgst;
          prev.sgstPaise += lineSgst;
          prev.igstPaise += lineIgst;
          prev.totalValuePaise += line.lineTotalPaise;
          b2csMap.set(b2csKey, prev);
        }
      }
    }

    const row: GstSalesRegisterRow = {
      saleId: sale.saleId,
      invoiceNumber: sale.invoiceNumber,
      invoiceDateIst,
      customerName: sale.customerName || 'Walk-in Patient',
      customerGstin,
      supplyType,
      hsnList: Array.from(hsnSet).join(', ') || '3004',
      grossBeforeDiscountPaise: sale.subtotalPaise,
      discountPaise: sale.discountPaise,
      taxablePaise: invTaxable,
      exemptPaise: invExempt,
      nilRatedPaise: invNil,
      nonGstPaise: invNonGst,
      cgstPaise: invCgst,
      sgstPaise: invSgst,
      igstPaise: invIgst,
      totalGstPaise: invGst,
      roundOffPaise: sale.roundOffPaise,
      invoiceTotalPaise: sale.totalPaise,
      paymentStatus: sale.paymentStatus || sale.paymentMode,
    };
    salesRegister.push(row);

    salesTotals.grossBeforeDiscountPaise += sale.subtotalPaise;
    salesTotals.discountPaise += sale.discountPaise;
    salesTotals.taxablePaise += invTaxable;
    salesTotals.exemptPaise += invExempt;
    salesTotals.nilRatedPaise += invNil;
    salesTotals.nonGstPaise += invNonGst;
    salesTotals.cgstPaise += invCgst;
    salesTotals.sgstPaise += invSgst;
    salesTotals.igstPaise += invIgst;
    salesTotals.totalGstPaise += invGst;
    salesTotals.roundOffPaise += sale.roundOffPaise;
    salesTotals.invoiceTotalPaise += sale.totalPaise;

    if (isB2b && customerGstin) {
      b2b.push({
        recipientGstin: customerGstin,
        recipientName: sale.customerName || linkedCustomer?.name || 'Registered Recipient',
        invoiceNumber: sale.invoiceNumber,
        invoiceDateIst,
        invoiceTotalPaise: sale.totalPaise,
        supplyType,
        taxablePaise: invTaxable,
        cgstPaise: invCgst,
        sgstPaise: invSgst,
        igstPaise: invIgst,
      });
    } else if (supplyType === 'inter_state' && sale.totalPaise > 25000000) {
      b2cl.push(row);
    }
  }

  // Purchase Register (posted GRNs only)
  const postedPurchasesInRange = purchases
    .filter(
      (p) =>
        p.status === 'posted' &&
        inRange(parseIstBusinessDateMs(p.purchaseDate, p.postedAt || p.createdAt)) &&
        doesRecordMatchBranchFilter(p.branchId, branchFilterId, defaultBranchId)
    )
    .sort((a, b) => (a.purchaseDate || '').localeCompare(b.purchaseDate || ''));

  const purchaseRegister: GstPurchaseRegisterRow[] = [];
  const purchaseTotals = {
    invoiceCount: postedPurchasesInRange.length,
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalGstPaise: 0,
    eligibleItcPaise: 0,
    totalPaise: 0,
  };

  for (const pur of postedPurchasesInRange) {
    const supplyType: PurchaseSupplyType =
      pur.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
    const sup = pur.supplierId ? supplierMap.get(pur.supplierId) : undefined;
    const gstin = pur.supplierGstin || sup?.gstin || null;
    const totalGst = pur.gstPaise ?? 0;
    const cgst = pur.cgstPaise ?? (supplyType === 'intra_state' ? Math.floor(totalGst / 2) : 0);
    const sgst = pur.sgstPaise ?? (supplyType === 'intra_state' ? totalGst - cgst : 0);
    const igst = pur.igstPaise ?? (supplyType === 'inter_state' ? totalGst : 0);
    const taxable = pur.taxablePaise ?? Math.max(0, pur.totalPaise - totalGst);
    const itcStatus = pur.itcEligibility ?? (gstin ? 'eligible' : 'ineligible');
    const eligibleItc = pur.itcEligiblePaise ?? (itcStatus === 'eligible' ? totalGst : 0);

    purchaseRegister.push({
      purchaseId: pur.purchaseId,
      grnNumber: pur.grnNumber || pur.purchaseId,
      supplierInvoiceNo: pur.supplierInvoiceNo,
      purchaseDate: pur.purchaseDate,
      supplierName: pur.supplierName,
      supplierGstin: gstin,
      supplyType,
      itcEligibility: itcStatus,
      taxablePaise: taxable,
      cgstPaise: cgst,
      sgstPaise: sgst,
      igstPaise: igst,
      totalGstPaise: totalGst,
      eligibleItcPaise: eligibleItc,
      totalPaise: pur.totalPaise,
    });

    purchaseTotals.taxablePaise += taxable;
    purchaseTotals.cgstPaise += cgst;
    purchaseTotals.sgstPaise += sgst;
    purchaseTotals.igstPaise += igst;
    purchaseTotals.totalGstPaise += totalGst;
    purchaseTotals.eligibleItcPaise += eligibleItc;
    purchaseTotals.totalPaise += pur.totalPaise;
  }

  // Returns: Sales Credit Notes & Purchase Debit Notes
  const returnsInRange = returns
    .filter(
      (r) =>
        inRange(Date.parse(r.createdAt)) &&
        doesRecordMatchBranchFilter(r.branchId, branchFilterId, defaultBranchId)
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const creditNotes: GstCreditDebitNoteRow[] = [];
  const debitNotes: GstCreditDebitNoteRow[] = [];
  const cdnr: GstCreditDebitNoteRow[] = [];
  const cdnur: GstCreditDebitNoteRow[] = [];

  for (const ret of returnsInRange) {
    const noteDateIst = getKolkataDateString(new Date(ret.createdAt));
    if (ret.type === 'sales_return') {
      const origSale = saleMap.get(ret.referenceId);
      const linkedCust = ret.customerId ? customerMap.get(ret.customerId) : undefined;
      const partyGstin = origSale?.customerGstin || linkedCust?.gstin || null;
      const supplyType: PurchaseSupplyType =
        origSale?.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';

      let noteTaxable = 0;
      let noteCgst = 0;
      let noteSgst = 0;
      let noteIgst = 0;
      let noteTaxTotal = 0;

      for (const rl of ret.lines) {
        const prod = productMap.get(rl.productId);
        const origLine = origSale?.lines.find(
          (sl) => sl.productId === rl.productId && sl.batchId === rl.batchId
        );
        const resolved = resolveApplicableTaxRule({
          product: prod,
          lineHsnCode: origLine?.hsnCodeSnapshot,
          lineTaxCategory: origLine?.taxCategorySnapshot,
          lineGstPercent: rl.gstPercent ?? origLine?.gstPercent,
          rules,
          referenceDateIst: noteDateIst,
        });
        const split = computeGstTaxSplit({
          grossInclusivePaise: rl.lineTotalPaise,
          gstPercent: resolved.gstPercent,
          taxCategory: resolved.taxCategory,
          supplyType,
        });
        noteTaxable += split.taxablePaise;
        noteCgst += split.cgstPaise;
        noteSgst += split.sgstPaise;
        noteIgst += split.igstPaise;
        noteTaxTotal += split.gstPaise;

        addHsnContribution({
          hsnCode: resolved.hsnCode,
          taxCategory: resolved.taxCategory,
          gstPercent: resolved.gstPercent,
          qtyDelta: -rl.quantity,
          totalValueDelta: -rl.lineTotalPaise,
          taxableDelta: -split.taxablePaise,
          exemptDelta: -split.exemptPaise,
          nilRatedDelta: -split.nilRatedPaise,
          nonGstDelta: -split.nonGstPaise,
          cgstDelta: -split.cgstPaise,
          sgstDelta: -split.sgstPaise,
          igstDelta: -split.igstPaise,
          totalGstDelta: -split.gstPaise,
        });
      }

      const cnRow: GstCreditDebitNoteRow = {
        returnId: ret.returnId,
        noteType: 'credit_note',
        noteNumber: ret.creditNoteNumber || ret.returnId,
        noteDateIst,
        originalReferenceNo: ret.referenceNumber || ret.referenceId,
        partyName: ret.partyName || origSale?.customerName || 'Walk-in Patient',
        partyGstin,
        reason: ret.reason,
        taxableAdjustedPaise: noteTaxable,
        cgstPaise: noteCgst,
        sgstPaise: noteSgst,
        igstPaise: noteIgst,
        taxAdjustedPaise: noteTaxTotal,
        itcReversalPaise: 0,
        totalPaise: ret.totalPaise,
      };
      creditNotes.push(cnRow);

      if (partyGstin && isValidGstin(partyGstin)) {
        cdnr.push(cnRow);
      } else if (supplyType === 'inter_state' && (origSale?.totalPaise || 0) > 25000000) {
        cdnur.push(cnRow);
      } else {
        // Reduce B2CS bucket by Credit Note for unregistered supplies
        const pos = origSale?.placeOfSupplyState || placeOfSupplyDefault;
        for (const rl of ret.lines) {
          const prod = productMap.get(rl.productId);
          const resolved = resolveApplicableTaxRule({
            product: prod,
            lineGstPercent: rl.gstPercent,
            rules,
            referenceDateIst: noteDateIst,
          });
          if (resolved.taxCategory === 'taxable') {
            const b2csKey = `${supplyType}::${pos}::${resolved.gstPercent}`;
            const bucket = b2csMap.get(b2csKey);
            if (bucket) {
              const split = computeGstTaxSplit({
                grossInclusivePaise: rl.lineTotalPaise,
                gstPercent: resolved.gstPercent,
                taxCategory: resolved.taxCategory,
                supplyType,
              });
              bucket.taxablePaise -= split.taxablePaise;
              bucket.cgstPaise -= split.cgstPaise;
              bucket.sgstPaise -= split.sgstPaise;
              bucket.igstPaise -= split.igstPaise;
              bucket.totalValuePaise -= rl.lineTotalPaise;
            }
          }
        }
      }
    } else {
      const origPur = purchaseMap.get(ret.referenceId);
      const sup = ret.supplierId ? supplierMap.get(ret.supplierId) : undefined;
      const partyGstin = origPur?.supplierGstin || sup?.gstin || null;
      const supplyType: PurchaseSupplyType =
        origPur?.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
      const taxAdj = ret.taxAdjustedPaise ?? 0;
      const cgst = supplyType === 'intra_state' ? Math.floor(taxAdj / 2) : 0;
      const sgst = supplyType === 'intra_state' ? taxAdj - cgst : 0;
      const igst = supplyType === 'inter_state' ? taxAdj : 0;

      debitNotes.push({
        returnId: ret.returnId,
        noteType: 'debit_note',
        noteNumber: ret.debitNoteNumber || ret.returnId,
        noteDateIst,
        originalReferenceNo: ret.referenceNumber || origPur?.supplierInvoiceNo || ret.referenceId,
        partyName: ret.partyName || origPur?.supplierName || 'Supplier',
        partyGstin,
        reason: ret.reason,
        taxableAdjustedPaise: Math.max(0, ret.totalPaise - taxAdj),
        cgstPaise: cgst,
        sgstPaise: sgst,
        igstPaise: igst,
        taxAdjustedPaise: taxAdj,
        itcReversalPaise: ret.itcReversalPaise ?? 0,
        totalPaise: ret.totalPaise,
      });
    }
  }

  const hsnSummary = Array.from(hsnAcc.values()).sort(
    (a, b) => a.hsnCode.localeCompare(b.hsnCode) || a.gstPercent - b.gstPercent
  );

  const b2cs = Array.from(b2csMap.values()).sort(
    (a, b) => a.gstPercent - b.gstPercent || a.supplyType.localeCompare(b.supplyType)
  );

  const sortedInvoices = [...allSalesInRange].sort((a, b) =>
    a.invoiceNumber.localeCompare(b.invoiceNumber)
  );
  const cancelledCount = allSalesInRange.filter((s) => s.status === 'cancelled').length;

  return {
    supplierGstinConfigured: pharmacy?.gstin || null,
    placeOfSupplyDefault,
    activeRulesCount: rules.length,
    fallbackRulesUsedCount,
    salesRegister,
    salesTotals,
    purchaseRegister,
    purchaseTotals,
    creditNotes,
    debitNotes,
    hsnSummary,
    gstr1: {
      b2b,
      b2cl,
      b2cs,
      cdnr,
      cdnur,
      nilExemptNonGst: {
        exemptPaise: salesTotals.exemptPaise,
        nilRatedPaise: salesTotals.nilRatedPaise,
        nonGstPaise: salesTotals.nonGstPaise,
      },
      documentSummary: {
        fromInvoice: sortedInvoices[0]?.invoiceNumber || null,
        toInvoice: sortedInvoices[sortedInvoices.length - 1]?.invoiceNumber || null,
        totalIssuedCount: allSalesInRange.length,
        cancelledCount,
        netIssuedCount: allSalesInRange.length - cancelledCount,
      },
      complianceDisclaimer:
        'GSTR-1 / GST Summary preparation worksheet only. Medical Zen does NOT transmit returns directly to GSTN/IRP. Verify HSN classifications, e-invoicing thresholds, and GSTR-2B reconciliation with your tax advisor before filing.',
    },
  };
}

// ── 4. Schedule H Prescription Register ──────────────────────────────────────

export interface ScheduleHRegisterRow {
  saleId: string;
  dispenseDateIst: string;
  dispenseTimeIst: string;
  invoiceNumber: string;
  saleStatus: string;
  patientName: string;
  patientPhoneMasked: string;
  medicineName: string;
  strength: string;
  batchNumber: string;
  expiryDate: string;
  quantityDispensed: number;
  prescriberName: string;
  prescriberRegNumber: string;
  prescriptionDate: string;
  dispensedByUid: string;
  missingPrescriberWarning: boolean;
}

export interface ScheduleHRegisterReport {
  rows: ScheduleHRegisterRow[];
  totalDispenseLines: number;
  uniqueInvoicesCount: number;
  missingPrescriberCount: number;
  regulatoryNotice: string;
}

export function buildScheduleHRegister(params: {
  sales: Sale[];
  products: Product[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  searchQuery?: string;
  includeCancelled?: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): ScheduleHRegisterReport {
  const {
    sales,
    products,
    startMs,
    endMs,
    isRangeValid,
    searchQuery = '',
    includeCancelled = false,
    branchFilterId,
    defaultBranchId,
  } = params;

  const productMap = new Map(products.map((p) => [p.productId, p]));
  const needle = searchQuery.trim().toLowerCase();
  const rows: ScheduleHRegisterRow[] = [];
  const invoiceSet = new Set<string>();
  let missingPrescriberCount = 0;

  const sortedSales = [...sales]
    .filter((s) => {
      const ms = Date.parse(s.createdAt);
      if (!isRangeValid || ms < startMs || ms > endMs) return false;
      if (!includeCancelled && s.status !== 'completed') return false;
      if (!doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)) return false;
      return true;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  for (const sale of sortedSales) {
    const dt = new Date(sale.createdAt);
    const dispenseDateIst = getKolkataDateString(dt);
    const dispenseTimeIst = dt.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    const prescriberName = sale.scheduleH?.prescriberName?.trim() || '';
    const prescriberRegNumber = sale.scheduleH?.prescriberRegNo?.trim() || '';
    const prescriptionDate = sale.scheduleH?.prescriptionDate?.trim() || '';
    const missingPrescriberWarning = !prescriberName || !prescriberRegNumber;

    for (const line of sale.lines) {
      const prod = productMap.get(line.productId);
      const isSchH = Boolean(prod?.isScheduleH) || Boolean(sale.scheduleH);
      if (!isSchH) continue;

      const patientName = sale.customerName?.trim() || 'Walk-in Patient';
      const patientPhoneMasked = maskCustomerPhone(sale.customerPhone) || 'Not Recorded';

      if (needle) {
        const hay = [
          sale.invoiceNumber,
          patientName,
          line.productNameSnapshot,
          line.batchNumberSnapshot,
          prescriberName,
          prescriberRegNumber,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(needle)) continue;
      }

      invoiceSet.add(sale.saleId);
      if (missingPrescriberWarning) missingPrescriberCount += 1;

      rows.push({
        saleId: sale.saleId,
        dispenseDateIst,
        dispenseTimeIst,
        invoiceNumber: sale.invoiceNumber,
        saleStatus: sale.status,
        patientName,
        patientPhoneMasked,
        medicineName: line.productNameSnapshot,
        strength: line.strengthSnapshot,
        batchNumber: line.batchNumberSnapshot,
        expiryDate: line.expiryDateSnapshot,
        quantityDispensed: line.quantity,
        prescriberName: prescriberName || 'MISSING',
        prescriberRegNumber: prescriberRegNumber || 'MISSING',
        prescriptionDate: prescriptionDate || dispenseDateIst,
        dispensedByUid: sale.createdByUid,
        missingPrescriberWarning,
      });
    }
  }

  return {
    rows,
    totalDispenseLines: rows.length,
    uniqueInvoicesCount: invoiceSet.size,
    missingPrescriberCount,
    regulatoryNotice:
      'Operational Schedule H dispense register only. Patient phone numbers are masked for staff privacy. Have a licensed pharmacist verify state-specific Drugs & Cosmetics Rules (Schedule H, H1, X format & retention mandates) before asserting statutory compliance.',
  };
}

// ── 5. Cash Book & Payment Collection Reports ────────────────────────────────

export interface CashBookEntry {
  entryId: string;
  timestampMs: number;
  dateIst: string;
  voucherNo: string;
  particulars: string;
  category:
    | 'pos_cash_sale'
    | 'customer_udhar_receipt'
    | 'sales_refund_cash'
    | 'supplier_payment_cash'
    | 'operating_expense_cash';
  inflowPaise: number;
  outflowPaise: number;
  runningBalancePaise: number;
}

export interface CashBookReport {
  openingCashBalancePaise: number;
  totalInflowPaise: number;
  totalOutflowPaise: number;
  closingCashBalancePaise: number;
  entries: CashBookEntry[];
}

export function buildCashBookReport(params: {
  sales: Sale[];
  customerPayments: CustomerPayment[];
  returns: ReturnRecord[];
  supplierPayments: SupplierPayment[];
  operatingExpenses: OperatingExpense[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): CashBookReport {
  const {
    sales,
    customerPayments,
    returns,
    supplierPayments,
    operatingExpenses,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  } = params;

  const rawEvents: Array<Omit<CashBookEntry, 'runningBalancePaise'>> = [];

  for (const s of sales) {
    if (s.status !== 'completed') continue;
    if (!doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)) continue;
    const bd = extractSalePaymentBreakdown(s);
    if (bd.cashPaise <= 0) continue;
    const ts = Date.parse(s.createdAt);
    rawEvents.push({
      entryId: `cb_sale_${s.saleId}`,
      timestampMs: ts,
      dateIst: getKolkataDateString(new Date(ts)),
      voucherNo: s.invoiceNumber,
      particulars: `POS Cash Collection${s.customerName ? ` — ${s.customerName}` : ''}`,
      category: 'pos_cash_sale',
      inflowPaise: bd.cashPaise,
      outflowPaise: 0,
    });
  }

  for (const cp of customerPayments) {
    if (cp.paymentMode !== 'cash') continue;
    if (!doesRecordMatchBranchFilter(cp.branchId, branchFilterId, defaultBranchId)) continue;
    const ts = Date.parse(cp.createdAt);
    rawEvents.push({
      entryId: `cb_cp_${cp.paymentId}`,
      timestampMs: ts,
      dateIst: getKolkataDateString(new Date(ts)),
      voucherNo: cp.receiptNumber || cp.paymentId,
      particulars: `Udhar Recovery (Cash) — ${cp.customerNameSnapshot}`,
      category: 'customer_udhar_receipt',
      inflowPaise: cp.amountPaise,
      outflowPaise: 0,
    });
  }

  for (const ret of returns) {
    if (ret.type !== 'sales_return' || ret.refundMode !== 'cash') continue;
    if (!doesRecordMatchBranchFilter(ret.branchId, branchFilterId, defaultBranchId)) continue;
    const ts = Date.parse(ret.createdAt);
    rawEvents.push({
      entryId: `cb_ret_${ret.returnId}`,
      timestampMs: ts,
      dateIst: getKolkataDateString(new Date(ts)),
      voucherNo: ret.creditNoteNumber || ret.returnId,
      particulars: `Sales Return Cash Refund — ${ret.partyName || ret.referenceNumber || ''}`.trim(),
      category: 'sales_refund_cash',
      inflowPaise: 0,
      outflowPaise: ret.totalPaise,
    });
  }

  for (const sp of supplierPayments) {
    if (sp.paymentMode !== 'cash') continue;
    if (!doesRecordMatchBranchFilter(sp.branchId, branchFilterId, defaultBranchId)) continue;
    const ts = parseIstBusinessDateMs(sp.paymentDate, sp.createdAt);
    rawEvents.push({
      entryId: `cb_sp_${sp.paymentId}`,
      timestampMs: ts,
      dateIst: sp.paymentDate || getKolkataDateString(new Date(ts)),
      voucherNo: sp.voucherNumber || sp.paymentId,
      particulars: `Supplier Cash Payment — ${sp.supplierNameSnapshot}`,
      category: 'supplier_payment_cash',
      inflowPaise: 0,
      outflowPaise: sp.amountPaise,
    });
  }

  for (const exp of operatingExpenses) {
    if (exp.status !== 'active' || exp.paymentMode !== 'cash') continue;
    if (!doesRecordMatchBranchFilter(exp.branchId, branchFilterId, defaultBranchId)) continue;
    const ts = parseIstBusinessDateMs(exp.expenseDate, exp.createdAt);
    rawEvents.push({
      entryId: `cb_exp_${exp.expenseId}`,
      timestampMs: ts,
      dateIst: exp.expenseDate,
      voucherNo: exp.voucherNumber || exp.expenseId,
      particulars: `Expense (${exp.category}) — ${exp.description}`,
      category: 'operating_expense_cash',
      inflowPaise: 0,
      outflowPaise: exp.amountPaise,
    });
  }

  rawEvents.sort((a, b) => a.timestampMs - b.timestampMs || a.voucherNo.localeCompare(b.voucherNo));

  let openingCashBalancePaise = 0;
  let running = 0;
  let totalInflowPaise = 0;
  let totalOutflowPaise = 0;
  const entries: CashBookEntry[] = [];

  for (const ev of rawEvents) {
    if (isRangeValid && ev.timestampMs < startMs) {
      openingCashBalancePaise += ev.inflowPaise - ev.outflowPaise;
      running = openingCashBalancePaise;
    } else if (isRangeValid && ev.timestampMs <= endMs) {
      totalInflowPaise += ev.inflowPaise;
      totalOutflowPaise += ev.outflowPaise;
      running += ev.inflowPaise - ev.outflowPaise;
      entries.push({ ...ev, runningBalancePaise: running });
    }
  }

  return {
    openingCashBalancePaise,
    totalInflowPaise,
    totalOutflowPaise,
    closingCashBalancePaise: openingCashBalancePaise + totalInflowPaise - totalOutflowPaise,
    entries,
  };
}

export interface PaymentCollectionModeRow {
  mode: 'cash' | 'upi' | 'card' | 'bank_transfer';
  posCollectedPaise: number;
  udharCollectedPaise: number;
  grossCollectedPaise: number;
  refundsPaidPaise: number;
  netCollectedPaise: number;
}

export interface PaymentCollectionReport {
  modeRows: PaymentCollectionModeRow[];
  totalPosCollectedPaise: number;
  totalUdharCollectedPaise: number;
  totalGrossCollectedPaise: number;
  totalRefundsPaidPaise: number;
  totalNetCollectedPaise: number;
  creditExtendedNotCollectedPaise: number;
}

export function buildPaymentCollectionReport(params: {
  sales: Sale[];
  customerPayments: CustomerPayment[];
  returns: ReturnRecord[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): PaymentCollectionReport {
  const {
    sales,
    customerPayments,
    returns,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  } = params;

  const inRange = (ms: number) => isRangeValid && ms >= startMs && ms <= endMs;

  const acc: Record<
    'cash' | 'upi' | 'card' | 'bank_transfer',
    { pos: number; udhar: number; refund: number }
  > = {
    cash: { pos: 0, udhar: 0, refund: 0 },
    upi: { pos: 0, udhar: 0, refund: 0 },
    card: { pos: 0, udhar: 0, refund: 0 },
    bank_transfer: { pos: 0, udhar: 0, refund: 0 },
  };

  let creditExtendedNotCollectedPaise = 0;

  for (const s of sales) {
    if (s.status !== 'completed') continue;
    if (!inRange(Date.parse(s.createdAt))) continue;
    if (!doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)) continue;
    const bd = extractSalePaymentBreakdown(s);
    acc.cash.pos += bd.cashPaise;
    acc.upi.pos += bd.upiPaise;
    acc.card.pos += bd.cardPaise;
    creditExtendedNotCollectedPaise += bd.creditDuePaise;
  }

  for (const cp of customerPayments) {
    if (!inRange(Date.parse(cp.createdAt))) continue;
    if (!doesRecordMatchBranchFilter(cp.branchId, branchFilterId, defaultBranchId)) continue;
    acc[cp.paymentMode].udhar += cp.amountPaise;
  }

  for (const ret of returns) {
    if (ret.type !== 'sales_return') continue;
    if (!inRange(Date.parse(ret.createdAt))) continue;
    if (!doesRecordMatchBranchFilter(ret.branchId, branchFilterId, defaultBranchId)) continue;
    if (ret.refundMode === 'cash' || ret.refundMode === 'upi' || ret.refundMode === 'card') {
      acc[ret.refundMode].refund += ret.totalPaise;
    }
  }

  const modes: Array<'cash' | 'upi' | 'card' | 'bank_transfer'> = [
    'cash',
    'upi',
    'card',
    'bank_transfer',
  ];

  const modeRows: PaymentCollectionModeRow[] = modes.map((mode) => {
    const pos = acc[mode].pos;
    const udhar = acc[mode].udhar;
    const refund = acc[mode].refund;
    const gross = pos + udhar;
    return {
      mode,
      posCollectedPaise: pos,
      udharCollectedPaise: udhar,
      grossCollectedPaise: gross,
      refundsPaidPaise: refund,
      netCollectedPaise: gross - refund,
    };
  });

  return {
    modeRows,
    totalPosCollectedPaise: modeRows.reduce((s, r) => s + r.posCollectedPaise, 0),
    totalUdharCollectedPaise: modeRows.reduce((s, r) => s + r.udharCollectedPaise, 0),
    totalGrossCollectedPaise: modeRows.reduce((s, r) => s + r.grossCollectedPaise, 0),
    totalRefundsPaidPaise: modeRows.reduce((s, r) => s + r.refundsPaidPaise, 0),
    totalNetCollectedPaise: modeRows.reduce((s, r) => s + r.netCollectedPaise, 0),
    creditExtendedNotCollectedPaise,
  };
}

// ── 6. Customer Ledger Report & Branch Comparisons ───────────────────────────

export interface CustomerLedgerSummaryRow {
  customerId: string;
  name: string;
  phoneMasked: string;
  invoicesCount: number;
  creditChargedInRangePaise: number;
  paymentsInRangePaise: number;
  returnAdjInRangePaise: number;
  currentOutstandingPaise: number;
  lifetimeSpentPaise: number;
}

export interface CustomerLedgerReport {
  summaryRows: CustomerLedgerSummaryRow[];
  filteredEntries: CustomerLedgerEntry[];
  totalOutstandingPaise: number;
}

export function buildCustomerLedgerReport(params: {
  customers: Customer[];
  customerLedger: CustomerLedgerEntry[];
  sales: Sale[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  selectedCustomerId?: string | null;
}): CustomerLedgerReport {
  const {
    customers,
    customerLedger,
    sales,
    startMs,
    endMs,
    isRangeValid,
    selectedCustomerId,
  } = params;

  const inRange = (ms: number) => isRangeValid && ms >= startMs && ms <= endMs;

  const ledgerByCustomer = new Map<
    string,
    { credit: number; paid: number; returnAdj: number }
  >();
  const filteredEntries: CustomerLedgerEntry[] = [];

  for (const entry of customerLedger) {
    if (!inRange(Date.parse(entry.createdAt))) continue;
    const prev = ledgerByCustomer.get(entry.customerId) || {
      credit: 0,
      paid: 0,
      returnAdj: 0,
    };
    if (entry.entryType === 'sale_credit') prev.credit += entry.amountDeltaPaise;
    else if (entry.entryType === 'payment') prev.paid += Math.abs(entry.amountDeltaPaise);
    else prev.returnAdj += Math.abs(entry.amountDeltaPaise);
    ledgerByCustomer.set(entry.customerId, prev);

    if (!selectedCustomerId || selectedCustomerId === 'ALL' || entry.customerId === selectedCustomerId) {
      filteredEntries.push(entry);
    }
  }

  filteredEntries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const invCountByCust = new Map<string, number>();
  for (const s of sales) {
    if (s.status !== 'completed' || !s.customerId) continue;
    if (inRange(Date.parse(s.createdAt))) {
      invCountByCust.set(s.customerId, (invCountByCust.get(s.customerId) || 0) + 1);
    }
  }

  const summaryRows: CustomerLedgerSummaryRow[] = customers
    .map((c) => {
      const stats = ledgerByCustomer.get(c.customerId) || { credit: 0, paid: 0, returnAdj: 0 };
      return {
        customerId: c.customerId,
        name: c.name,
        phoneMasked: maskCustomerPhone(c.phone) || '—',
        invoicesCount: invCountByCust.get(c.customerId) || 0,
        creditChargedInRangePaise: stats.credit,
        paymentsInRangePaise: stats.paid,
        returnAdjInRangePaise: stats.returnAdj,
        currentOutstandingPaise: c.creditBalancePaise || 0,
        lifetimeSpentPaise: c.totalSpentPaise || 0,
      };
    })
    .filter(
      (r) =>
        r.currentOutstandingPaise > 0 ||
        r.creditChargedInRangePaise > 0 ||
        r.paymentsInRangePaise > 0 ||
        r.invoicesCount > 0
    )
    .sort((a, b) => b.currentOutstandingPaise - a.currentOutstandingPaise || a.name.localeCompare(b.name));

  const totalOutstandingPaise = customers.reduce(
    (s, c) => s + Math.max(0, c.creditBalancePaise || 0),
    0
  );

  return { summaryRows, filteredEntries, totalOutstandingPaise };
}

export interface BranchComparisonRow {
  branchId: string;
  branchCode: string;
  branchName: string;
  billCount: number;
  netSalesInclTaxPaise: number;
  collectedPaise: number;
  creditExtendedPaise: number;
  grossProfitPaise: number;
  purchasesPaise: number;
  activeStockCostPaise: number;
  nearExpiry30CostPaise: number;
  expiredOnHandCostPaise: number;
  operatingExpensesPaise: number;
}

export function buildBranchComparisonReport(params: {
  branches: Branch[];
  defaultBranchId?: string | null;
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  purchases: Purchase[];
  customers: Customer[];
  customerPayments: CustomerPayment[];
  suppliers: Supplier[];
  returns: ReturnRecord[];
  stockMovements: StockMovement[];
  operatingExpenses: OperatingExpense[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  referenceDate?: Date;
}): BranchComparisonRow[] {
  const { branches, defaultBranchId } = params;
  const activeBranches = branches.filter((b) => b.status === 'active');

  const targets: Array<{ branchId: string; code: string; name: string }> =
    activeBranches.length > 0
      ? activeBranches.map((b) => ({ branchId: b.branchId, code: b.code, name: b.name }))
      : [{ branchId: 'ALL', code: 'MAIN', name: 'Primary Store' }];

  return targets.map((t) => {
    const metrics = buildBusinessDashboardMetrics({
      ...params,
      branchFilterId: t.branchId,
      defaultBranchId,
    });
    return {
      branchId: t.branchId,
      branchCode: t.code,
      branchName: t.name,
      billCount: metrics.periodBillCount,
      netSalesInclTaxPaise: metrics.periodNetSalesInclTaxPaise,
      collectedPaise: metrics.totalCollectedPaise,
      creditExtendedPaise: metrics.creditExtendedInPeriodPaise,
      grossProfitPaise: metrics.grossProfitPaise,
      purchasesPaise: metrics.purchaseTotalsPaise,
      activeStockCostPaise: metrics.currentStockCostValuationPaise,
      nearExpiry30CostPaise: metrics.nearExpiry30CostPaise,
      expiredOnHandCostPaise: metrics.expiredOnHandCostPaise,
      operatingExpensesPaise: metrics.pnl.totalOperatingExpensesPaise,
    };
  });
}

// ── 7. Full Inventory Reconciliation & Return Summaries ──────────────────────

export function buildInventoryReconciliationSummary(params: {
  batches: Batch[];
  stockMovements: StockMovement[];
  sales: Sale[];
  products: Product[];
  adjustments: InventoryAdjustment[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): StockReconciliationResult & {
  adjustmentsInRange: InventoryAdjustment[];
  movementsInRange: StockMovement[];
} {
  const {
    batches,
    stockMovements,
    sales,
    products,
    adjustments,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  } = params;

  const branchBatches = batches.filter((b) =>
    doesRecordMatchBranchFilter(b.branchId, branchFilterId, defaultBranchId)
  );
  const branchBatchIds = new Set(branchBatches.map((b) => b.batchId));
  const branchMovements = stockMovements.filter(
    (m) =>
      branchBatchIds.has(m.batchId) ||
      doesRecordMatchBranchFilter(m.branchId, branchFilterId, defaultBranchId)
  );

  const completedSales = sales.filter(
    (s) =>
      s.status === 'completed' &&
      doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)
  );
  const reportedTotal = completedSales.reduce((s, x) => s + x.totalPaise, 0);

  const baseRecon = reconcileBatchStock({
    batches: branchBatches,
    stockMovements: branchMovements,
    completedSales,
    reportedSalesTotalPaise: reportedTotal,
    products,
  });

  const inRange = (iso: string) => {
    const ms = Date.parse(iso);
    return isRangeValid && ms >= startMs && ms <= endMs;
  };

  return {
    ...baseRecon,
    adjustmentsInRange: adjustments
      .filter(
        (a) =>
          inRange(a.createdAt) &&
          doesRecordMatchBranchFilter(a.branchId, branchFilterId, defaultBranchId)
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    movementsInRange: branchMovements
      .filter((m) => inRange(m.createdAt))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

export function filterAuditLogsByRange(params: {
  auditLogs: AuditLog[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  actionFilter?: string;
}): AuditLog[] {
  const { auditLogs, startMs, endMs, isRangeValid, actionFilter = '' } = params;
  const needle = actionFilter.trim().toLowerCase();
  return auditLogs
    .filter((log) => {
      const ms = Date.parse(log.createdAt);
      if (!isRangeValid || ms < startMs || ms > endMs) return false;
      if (needle) {
        const hay = `${log.action} ${log.entityType} ${log.entityId} ${log.actorUid} ${log.reason || ''}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
