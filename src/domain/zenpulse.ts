import type {
  Batch,
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  GeneralItemReturn,
  InventoryAdjustment,
  OperatingExpense,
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
  formatPaise,
  getKolkataDateString,
  kolkataDayEndUtcMs,
  kolkataDayStartUtcMs,
} from './rules.ts';
import {
  computePeriodComparison,
  computeZenShieldSummary,
  resolveZenShieldDateRange,
  type PeriodComparison,
  type ZenShieldDateBounds,
  type ZenShieldSummary,
} from './zenshield.ts';
import {
  doesRecordMatchBranchFilter,
  extractSalePaymentBreakdown,
  parseIstBusinessDateMs,
} from './reportsEngine.ts';
import type { CollectionLoadStatus } from './syncLifecycle.ts';

export type ZenPulseLocale = 'en' | 'hi';

export interface ZenPulseInsight {
  id: string;
  tone: 'positive' | 'caution' | 'warning' | 'neutral';
  titleEn: string;
  titleHi: string;
  summaryEn: string;
  summaryHi: string;
  calculationEn: string;
  calculationHi: string;
  sourceLabelEn: string;
  sourceLabelHi: string;
  sourcePath: string;
  priority: number; // lower = shown first
}

export interface ZenPulseDayMetrics {
  dateIst: string; // YYYY-MM-DD
  revenuePaise: number | null;
  completedInvoicesCount: number | null;
  amountCollectedPaise: number | null;
  operatingExpensesPaise: number | null;
  grossProfitPaise: number | null;
  costCoverageStatus: ZenShieldSummary['costCoverageStatus'];
}

export interface ZenPulseBriefing {
  selectedDateIst: string; // YYYY-MM-DD (defaults to yesterday IST)
  todayIst: string;
  yesterdayIst: string;
  generatedAtIso: string;
  ownerGreetingEn: string;
  ownerGreetingHi: string;
  isOffline: boolean;
  hasAnyBusinessData: boolean;
  hasSyncIssues: boolean;
  dayMetrics: ZenPulseDayMetrics;
  todayMetrics: ZenPulseDayMetrics;
  yesterdayMetrics: ZenPulseDayMetrics;
  weekSummary: {
    bounds: ZenShieldDateBounds;
    revenuePaise: number | null;
    completedInvoicesCount: number | null;
    amountCollectedPaise: number | null;
    expensesPaise: number | null;
    revenueComparison: PeriodComparison;
    collectionComparison: PeriodComparison;
  };
  monthSummary: {
    bounds: ZenShieldDateBounds;
    revenuePaise: number | null;
    expensesPaise: number | null;
    cashCollectionPaise: number | null;
    grossProfitPaise: number | null;
    revenueComparison: PeriodComparison;
    expenseComparison: PeriodComparison;
  };
  balances: {
    receivablesPaise: number | null;
    overdueReceivablesPaise: number | null;
    overdueCustomersCount: number;
    supplierCreditsPaise: number | null;
    supplierPayablesPaise: number | null;
    unreconciledCount: number | null;
    discrepanciesCount: number | null;
    attentionTasksCount: number;
  };
  insights: ZenPulseInsight[];
  topInsights: ZenPulseInsight[];
  sanitizedAiAggregate: {
    periodLabel: string;
    totalRevenuePaise: number;
    grossProfitPaise: number;
    totalExpensesPaise: number;
    pendingReceivablesPaise: number;
    overdueReceivablesPaise: number;
    expiredLossPaise: number;
    nearExpiry30Paise: number;
    lowStockCount: number;
    reconcileAlertCount: number;
  };
}

export type ZenPulseQueryIntent =
  | 'revenue_today'
  | 'revenue_yesterday'
  | 'revenue_week'
  | 'revenue_month'
  | 'outstanding_receivables'
  | 'expenses_month'
  | 'expenses_today'
  | 'expenses_yesterday'
  | 'invoices_week'
  | 'invoices_today'
  | 'invoices_yesterday'
  | 'month_comparison'
  | 'reconciliation'
  | 'gross_profit'
  | 'supplier_credits'
  | 'unknown';

export interface ZenPulseQueryAnswer {
  intent: ZenPulseQueryIntent;
  matched: boolean;
  headlineEn: string;
  headlineHi: string;
  answerEn: string;
  answerHi: string;
  calculationEn: string;
  calculationHi: string;
  sourcePath: string;
  sourceLabelEn: string;
  sourceLabelHi: string;
  primaryValuePaise?: number | null;
  primaryCount?: number | null;
}

export interface ZenPulseInputParams {
  pharmacy?: Pharmacy | null;
  pharmacySettings?: PharmacySettings | null;
  ownerDisplayName?: string | null;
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
  collectionStates?: Record<string, CollectionLoadStatus>;
  hasGlobalSyncError?: boolean;
  isOffline?: boolean;
  selectedDateIst?: string; // defaults to yesterday IST relative to referenceDate
  referenceDate?: Date;
}

const DAY_MS = 86_400_000;

export function getYesterdayIstDateString(referenceDate: Date = new Date()): string {
  const kNow = new Date(referenceDate.getTime() + KOLKATA_OFFSET_MS);
  const dt = new Date(Date.UTC(kNow.getUTCFullYear(), kNow.getUTCMonth(), kNow.getUTCDate() - 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

export function getIstDateBoundsForSingleDay(dateIst: string): {
  valid: boolean;
  startMs: number;
  endMs: number;
} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateIst || '').trim());
  if (!m) return { valid: false, startMs: NaN, endMs: NaN };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { valid: false, startMs: NaN, endMs: NaN };
  }
  const startMs = kolkataDayStartUtcMs(year, month, day);
  const endMs = kolkataDayEndUtcMs(year, month, day);
  return { valid: true, startMs, endMs };
}

function getGreetingParts(referenceDate: Date, ownerName?: string | null): { en: string; hi: string } {
  const kNow = new Date(referenceDate.getTime() + KOLKATA_OFFSET_MS);
  const hour = kNow.getUTCHours();
  const cleanName = ownerName?.trim().split(/\s+/)[0] || '';
  const suffix = cleanName ? `, ${cleanName}` : '';
  if (hour < 12) return { en: `Good morning${suffix}`, hi: `सुप्रभात${suffix}` };
  if (hour < 17) return { en: `Good afternoon${suffix}`, hi: `नमस्कार${suffix}` };
  return { en: `Good evening${suffix}`, hi: `शुभ संध्या${suffix}` };
}

function countCompletedInvoicesInRange(
  sales: Sale[],
  startMs: number,
  endMs: number,
  branchId?: string | null,
  defaultBranchId?: string | null
): number {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
  let count = 0;
  for (const s of sales) {
    if (s.status === 'cancelled') continue;
    if (!doesRecordMatchBranchFilter(s.branchId, branchId, defaultBranchId)) continue;
    const ms = Date.parse(s.createdAt);
    if (Number.isFinite(ms) && ms >= startMs && ms <= endMs) {
      count += 1;
    }
  }
  return count;
}

function computeDateReferenceFromIst(dateIst: string, fallback: Date): Date {
  const bounds = getIstDateBoundsForSingleDay(dateIst);
  if (!bounds.valid) return fallback;
  return new Date(bounds.endMs);
}

function computeSingleDayFlows(
  dateIst: string,
  params: ZenPulseInputParams
): { summary: ZenShieldSummary; invoicesCount: number } {
  const dayBounds = getIstDateBoundsForSingleDay(dateIst);
  const safeStart = dayBounds.valid ? dateIst : getYesterdayIstDateString(params.referenceDate);
  const bounds = resolveZenShieldDateRange('custom', safeStart, safeStart, params.referenceDate);
  const summary = computeZenShieldSummary({
    ...params,
    dateBounds: bounds,
  });
  const invoicesCount = bounds.isValid
    ? countCompletedInvoicesInRange(
        params.sales,
        bounds.startMs,
        bounds.endMs,
        params.branchId,
        params.defaultBranchId
      )
    : 0;
  return { summary, invoicesCount };
}

export function buildZenPulseBriefing(params: ZenPulseInputParams): ZenPulseBriefing {
  const referenceDate = params.referenceDate || new Date();
  const todayIst = getKolkataDateString(referenceDate);
  const yesterdayIst = getYesterdayIstDateString(referenceDate);
  const selectedDateIst =
    params.selectedDateIst && getIstDateBoundsForSingleDay(params.selectedDateIst).valid
      ? params.selectedDateIst
      : yesterdayIst;

  const selectedRefDate = computeDateReferenceFromIst(selectedDateIst, referenceDate);

  // 1. Selected Day (default: yesterday IST) plus explicit clock-anchored Today & Yesterday IST
  const dayResult = computeSingleDayFlows(selectedDateIst, params);
  const ds = dayResult.summary;
  const todayResult =
    todayIst === selectedDateIst ? dayResult : computeSingleDayFlows(todayIst, params);
  const yesterdayResult =
    yesterdayIst === selectedDateIst
      ? dayResult
      : yesterdayIst === todayIst
        ? todayResult
        : computeSingleDayFlows(yesterdayIst, params);

  // 2. 7-Day Window ending on selectedDateIst (compared with preceding 7 days)
  const weekBounds = resolveZenShieldDateRange('7days', undefined, undefined, selectedRefDate);
  const weekSummaryData = computeZenShieldSummary({
    ...params,
    dateBounds: weekBounds,
    referenceDate: selectedRefDate,
  });
  const weekInvoicesCount = weekSummaryData.availability.sales
    ? countCompletedInvoicesInRange(
        params.sales,
        weekBounds.startMs,
        weekBounds.endMs,
        params.branchId,
        params.defaultBranchId
      )
    : null;

  // 3. Calendar Month Window containing selectedDateIst (compared with equal-duration prior period)
  const monthBounds = resolveZenShieldDateRange('month', undefined, undefined, selectedRefDate);
  const monthSummaryData = computeZenShieldSummary({
    ...params,
    dateBounds: monthBounds,
    referenceDate: selectedRefDate,
  });

  // Also compute prior full calendar month for clean "this month vs last month" comparison
  const [my, mm] = monthBounds.startDate.split('-').map(Number);
  const prevMonthYear = mm === 1 ? my - 1 : my;
  const prevMonthNum = mm === 1 ? 12 : mm - 1;
  const prevMonthLastDay = new Date(Date.UTC(prevMonthYear, prevMonthNum, 0)).getUTCDate();
  const prevMonthStartStr = `${String(prevMonthYear).padStart(4, '0')}-${String(prevMonthNum).padStart(2, '0')}-01`;
  const prevMonthEndStr = `${String(prevMonthYear).padStart(4, '0')}-${String(prevMonthNum).padStart(2, '0')}-${String(prevMonthLastDay).padStart(2, '0')}`;
  const prevMonthBounds = resolveZenShieldDateRange(
    'custom',
    prevMonthStartStr,
    prevMonthEndStr,
    referenceDate
  );
  const prevMonthData = computeZenShieldSummary({
    ...params,
    dateBounds: prevMonthBounds,
    referenceDate,
  });

  // Detect whether expense entries exist in current month to show accurate month-over-month comparisons
  const monthExpenseComparison = computePeriodComparison(
    monthSummaryData.operatingExpensesPaise,
    prevMonthData.operatingExpensesPaise
  );
  const monthRevenueComparison = computePeriodComparison(
    monthSummaryData.revenuePaise,
    prevMonthData.revenuePaise
  );

  // Check if workspace has any recorded operational activity
  const hasAnyBusinessData =
    params.sales.length > 0 ||
    params.customers.length > 0 ||
    params.suppliers.length > 0 ||
    (params.purchases?.length || 0) > 0 ||
    params.expenses.length > 0 ||
    (params.batches?.length || 0) > 0;

  const hasSyncIssues =
    Boolean(params.hasGlobalSyncError) ||
    Object.values(ds.availability).some((ok) => !ok);

  // Build Deterministic Smart Insights (zero AI dependency, zero fabricated predictions)
  const insights: ZenPulseInsight[] = [];

  if (!hasAnyBusinessData && !hasSyncIssues) {
    insights.push({
      id: 'new_workspace',
      tone: 'neutral',
      titleEn: 'Workspace ready for your first records',
      titleHi: 'आपका वर्कस्पेस पहले रिकॉर्ड के लिए तैयार है',
      summaryEn:
        'No bills, expenses, or ledger entries have been recorded yet. Insights will appear automatically as verified store records are saved.',
      summaryHi:
        'अभी तक कोई बिल, खर्च या खाता एंट्री दर्ज नहीं हुई है। सत्यापित रिकॉर्ड सेव होते ही स्मार्ट इनसाइट्स स्वतः दिखने लगेंगी।',
      calculationEn: 'Checked sales, customers, suppliers, purchases, expenses, and stock batches (0 records found).',
      calculationHi: 'सेल्स, ग्राहक, सप्लायर, खरीद, खर्च और स्टॉक बैच की जाँच की गई (0 रिकॉर्ड मिले)।',
      sourceLabelEn: 'Import Data via EasySwitch',
      sourceLabelHi: 'EasySwitch से डेटा इम्पोर्ट करें',
      sourcePath: '/easyswitch',
      priority: 1,
    });
  }

  // Insight 1: Weekly revenue comparison
  if (weekSummaryData.comparisons.revenue.direction !== 'unavailable') {
    const comp = weekSummaryData.comparisons.revenue;
    if (comp.currentValue !== null && comp.previousValue !== null && (comp.currentValue > 0 || comp.previousValue > 0)) {
      if (comp.direction === 'up') {
        const pct = comp.percentChange !== null ? `${comp.percentChange}%` : formatPaise(comp.deltaValue || 0);
        insights.push({
          id: 'weekly_revenue_up',
          tone: 'positive',
          titleEn: `Revenue rose ${pct} vs previous 7 days`,
          titleHi: `पिछले 7 दिनों की तुलना में रेवेन्यू ${pct} बढ़ा`,
          summaryEn: `Net sales reached ${formatPaise(comp.currentValue)} (${weekBounds.startDate} to ${weekBounds.endDate}) compared with ${formatPaise(comp.previousValue)} in the prior 7-day window.`,
          summaryHi: `नेट बिक्री ${formatPaise(comp.currentValue)} (${weekBounds.startDate} से ${weekBounds.endDate}) रही, जो पिछली 7-दिन अवधि (${formatPaise(comp.previousValue)}) से अधिक है।`,
          calculationEn: `(${formatPaise(comp.currentValue)} − ${formatPaise(comp.previousValue)}) ÷ ${comp.previousValue > 0 ? formatPaise(comp.previousValue) : 'N/A (baseline ₹0)'}`,
          calculationHi: `(${formatPaise(comp.currentValue)} − ${formatPaise(comp.previousValue)}) ÷ ${comp.previousValue > 0 ? formatPaise(comp.previousValue) : 'लागू नहीं (बेसलाइन ₹0)'}`,
          sourceLabelEn: 'View Sales History',
          sourceLabelHi: 'सेल्स इतिहास देखें',
          sourcePath: '/sales',
          priority: 10,
        });
      } else if (comp.direction === 'down') {
        const pct =
          comp.percentChange !== null
            ? `${Math.abs(comp.percentChange)}%`
            : formatPaise(Math.abs(comp.deltaValue || 0));
        insights.push({
          id: 'weekly_revenue_down',
          tone: 'caution',
          titleEn: `Revenue dipped ${pct} vs previous 7 days`,
          titleHi: `पिछले 7 दिनों की तुलना में रेवेन्यू ${pct} कम हुआ`,
          summaryEn: `Net sales were ${formatPaise(comp.currentValue)} compared with ${formatPaise(comp.previousValue)} in the previous 7 days.`,
          summaryHi: `नेट बिक्री ${formatPaise(comp.currentValue)} रही, जबकि पिछली 7-दिन अवधि में ${formatPaise(comp.previousValue)} थी।`,
          calculationEn: `Net billed sales minus sales returns across ${weekBounds.startDate}–${weekBounds.endDate} vs ${weekBounds.prevStartDate}–${weekBounds.prevEndDate}.`,
          calculationHi: `${weekBounds.startDate}–${weekBounds.endDate} बनाम ${weekBounds.prevStartDate}–${weekBounds.prevEndDate} की नेट बिक्री।`,
          sourceLabelEn: 'View Sales History',
          sourceLabelHi: 'सेल्स इतिहास देखें',
          sourcePath: '/sales',
          priority: 12,
        });
      }
    }
  }

  // Insight 2: Overdue customer receivables
  if (
    monthSummaryData.overdueReceivablesPaise !== null &&
    monthSummaryData.overdueReceivablesPaise > 0
  ) {
    insights.push({
      id: 'overdue_receivables',
      tone: 'warning',
      titleEn: `${formatPaise(monthSummaryData.overdueReceivablesPaise)} overdue across ${monthSummaryData.overdueCustomersCount} customer account${monthSummaryData.overdueCustomersCount === 1 ? '' : 's'}`,
      titleHi: `${monthSummaryData.overdueCustomersCount} ग्राहक खातों पर ${formatPaise(monthSummaryData.overdueReceivablesPaise)} बकाया अवधि से अधिक है`,
      summaryEn:
        'Total outstanding Udhaar is not a confirmed loss, but following up on overdue balances helps protect working capital.',
      summaryHi:
        'कुल बकाया उधार नुकसान नहीं है, लेकिन अवधि से अधिक बकाया का समय पर फॉलो-अप नकदी प्रवाह को सुरक्षित रखता है।',
      calculationEn: `Filtered unpaid invoices past creditDueDate (total receivables: ${formatPaise(monthSummaryData.receivablesPaise || 0)}).`,
      calculationHi: `नियत तिथि पार कर चुके अदत्त चालान (कुल प्राप्य राशि: ${formatPaise(monthSummaryData.receivablesPaise || 0)})।`,
      sourceLabelEn: 'Review Overdue Udhaar',
      sourceLabelHi: 'ओवरड्यू उधार देखें',
      sourcePath: '/sales?tab=customers&filter=overdue',
      priority: 5,
    });
  } else if (
    monthSummaryData.receivablesPaise !== null &&
    monthSummaryData.receivablesPaise > 0
  ) {
    insights.push({
      id: 'active_receivables',
      tone: 'neutral',
      titleEn: `${formatPaise(monthSummaryData.receivablesPaise)} active customer Udhaar`,
      titleHi: `${formatPaise(monthSummaryData.receivablesPaise)} ग्राहक उधार बकाया है`,
      summaryEn: 'No active customer credit balances are currently flagged as overdue.',
      summaryHi: 'वर्तमान में कोई ग्राहक बकाया नियत तिथि से अधिक (ओवरड्यू) नहीं है।',
      calculationEn: 'Sum of positive creditBalancePaise on active customer records.',
      calculationHi: 'सक्रिय ग्राहक खातों के सकारात्मक creditBalancePaise का योग।',
      sourceLabelEn: 'View Udhaar Ledger',
      sourceLabelHi: 'उधार खाता देखें',
      sourcePath: '/sales?tab=customers&filter=with_due',
      priority: 25,
    });
  }

  // Insight 3: Expenses exceeded previous month
  if (
    monthExpenseComparison.currentValue !== null &&
    monthExpenseComparison.previousValue !== null &&
    monthExpenseComparison.previousValue > 0 &&
    monthExpenseComparison.deltaValue !== null &&
    monthExpenseComparison.deltaValue > 0
  ) {
    const pct = monthExpenseComparison.percentChange !== null ? `${monthExpenseComparison.percentChange}%` : formatPaise(monthExpenseComparison.deltaValue);
    insights.push({
      id: 'expenses_exceeded_prev_month',
      tone: 'caution',
      titleEn: `Operating expenses exceeded last month by ${pct}`,
      titleHi: `परिचालन खर्च पिछले महीने से ${pct} अधिक हुए`,
      summaryEn: `Recorded ${formatPaise(monthExpenseComparison.currentValue)} in ${monthBounds.startDate.slice(0, 7)} compared with ${formatPaise(monthExpenseComparison.previousValue)} in ${prevMonthBounds.startDate.slice(0, 7)}. Normal expenses are tracked separately from losses.`,
      summaryHi: `${monthBounds.startDate.slice(0, 7)} में ${formatPaise(monthExpenseComparison.currentValue)} खर्च दर्ज हुए, जबकि ${prevMonthBounds.startDate.slice(0, 7)} में ${formatPaise(monthExpenseComparison.previousValue)} थे।`,
      calculationEn: `Active non-voided vouchers: ${formatPaise(monthExpenseComparison.currentValue)} − ${formatPaise(monthExpenseComparison.previousValue)} = +${formatPaise(monthExpenseComparison.deltaValue)}.`,
      calculationHi: `सक्रिय वाउचर: ${formatPaise(monthExpenseComparison.currentValue)} − ${formatPaise(monthExpenseComparison.previousValue)} = +${formatPaise(monthExpenseComparison.deltaValue)}।`,
      sourceLabelEn: 'Open Expense Report',
      sourceLabelHi: 'खर्च रिपोर्ट देखें',
      sourcePath: '/reports?tab=pnl_cash',
      priority: 15,
    });
  }

  // Insight 4: Unreconciled supplier credits
  if (
    monthSummaryData.supplierCreditsPaise !== null &&
    monthSummaryData.supplierCreditsPaise > 0
  ) {
    insights.push({
      id: 'supplier_credits_unreconciled',
      tone: 'caution',
      titleEn: `${formatPaise(monthSummaryData.supplierCreditsPaise)} in supplier credits pending adjustment`,
      titleHi: `सप्लायर क्रेडिट ${formatPaise(monthSummaryData.supplierCreditsPaise)} समायोजन के लिए लंबित`,
      summaryEn: 'Adjust these advance or return credits against upcoming supplier purchase bills so balances stay reconciled.',
      summaryHi: 'आगामी सप्लायर बिलों के विरुद्ध इन क्रेडिट बैलेंस को समायोजित करें ताकि खाता सही रहे।',
      calculationEn: 'Absolute sum of negative payableBalancePaise across active supplier accounts.',
      calculationHi: 'सक्रिय सप्लायर खातों में ऋणात्मक payableBalancePaise का कुल योग।',
      sourceLabelEn: 'View Suppliers',
      sourceLabelHi: 'सप्लायर देखें',
      sourcePath: '/purchases?tab=suppliers',
      priority: 18,
    });
  }

  // Insight 5: Incomplete financial records / discrepancies
  const missingCostCount = monthSummaryData.missingCostLinesCount;
  const unrecTotal =
    (monthSummaryData.unreconciledCount ?? 0) + (monthSummaryData.discrepanciesCount ?? 0);
  if (missingCostCount > 0 || unrecTotal > 0) {
    const partsEn: string[] = [];
    const partsHi: string[] = [];
    if (missingCostCount > 0) {
      partsEn.push(`${missingCostCount} sold line${missingCostCount === 1 ? '' : 's'} missing purchase cost`);
      partsHi.push(`${missingCostCount} बिक्री लाइनों में खरीद लागत अनुपलब्ध`);
    }
    if (monthSummaryData.pendingInspectionsCount > 0) {
      partsEn.push(`${monthSummaryData.pendingInspectionsCount} pending return inspection${monthSummaryData.pendingInspectionsCount === 1 ? '' : 's'}`);
      partsHi.push(`${monthSummaryData.pendingInspectionsCount} लंबित रिटर्न जांच`);
    }
    if (monthSummaryData.draftPurchasesCount > 0) {
      partsEn.push(`${monthSummaryData.draftPurchasesCount} unposted purchase draft${monthSummaryData.draftPurchasesCount === 1 ? '' : 's'}`);
      partsHi.push(`${monthSummaryData.draftPurchasesCount} अनपोस्टेड खरीद ड्राफ्ट`);
    }
    if ((monthSummaryData.discrepanciesCount || 0) > 0) {
      partsEn.push(`${monthSummaryData.discrepanciesCount} stock discrepanc${monthSummaryData.discrepanciesCount === 1 ? 'y' : 'ies'}`);
      partsHi.push(`${monthSummaryData.discrepanciesCount} स्टॉक अंतर`);
    }
    insights.push({
      id: 'incomplete_financial_records',
      tone: 'warning',
      titleEn: 'Some financial records are incomplete or unreconciled',
      titleHi: 'कुछ वित्तीय रिकॉर्ड अधूरे या असमायोजित हैं',
      summaryEn: partsEn.join(' · ') + '. Completing these improves profit accuracy and ledger trust.',
      summaryHi: partsHi.join(' · ') + '। इन्हें पूरा करने से लाभ और खाते की सटीकता बढ़ती है।',
      calculationEn: `Aggregated from ZenShield attention flags for ${monthBounds.startDate} to ${monthBounds.endDate}.`,
      calculationHi: `${monthBounds.startDate} से ${monthBounds.endDate} के ZenShield सत्यापन रिकॉर्ड से संकलित।`,
      sourceLabelEn: 'Open Attention Centre',
      sourceLabelHi: 'अटेंशन सेंटर खोलें',
      sourcePath: '/zenshield?tab=attention',
      priority: 8,
    });
  }

  // Fallback positive insight when workspace has data and no warnings
  if (hasAnyBusinessData && insights.length === 0 && !hasSyncIssues) {
    insights.push({
      id: 'records_clean',
      tone: 'positive',
      titleEn: 'No urgent financial exceptions detected',
      titleHi: 'कोई तात्कालिक वित्तीय समस्या नहीं मिली',
      summaryEn:
        'Overdue receivables, supplier credits, stock mismatches, and missing cost entries are all clear for the selected period.',
      summaryHi:
        'चयनित अवधि में कोई ओवरड्यू बकाया, स्टॉक अंतर या लंबित सप्लायर क्रेडिट नहीं है।',
      calculationEn: 'All ZenShield exception rules returned 0 active items.',
      calculationHi: 'सभी ZenShield जाँच नियमों में 0 सक्रिय अलर्ट पाए गए।',
      sourceLabelEn: 'View ZenShield Overview',
      sourceLabelHi: 'ZenShield ओवरव्यू देखें',
      sourcePath: '/zenshield',
      priority: 50,
    });
  }

  insights.sort((a, b) => a.priority - b.priority);

  const greeting = getGreetingParts(referenceDate, params.ownerDisplayName);

  // Strictly non-PII aggregate payload (never includes customer names, phones, prescriptions, or invoice line details)
  const sanitizedAiAggregate = {
    periodLabel: `${monthBounds.startDate} to ${monthBounds.endDate}`,
    totalRevenuePaise: monthSummaryData.revenuePaise ?? 0,
    grossProfitPaise: monthSummaryData.grossProfitPaise ?? 0,
    totalExpensesPaise: monthSummaryData.operatingExpensesPaise ?? 0,
    pendingReceivablesPaise: monthSummaryData.receivablesPaise ?? 0,
    overdueReceivablesPaise: monthSummaryData.overdueReceivablesPaise ?? 0,
    expiredLossPaise: monthSummaryData.confirmedLossesPaise ?? 0,
    nearExpiry30Paise: monthSummaryData.nearExpiry30ExposurePaise ?? 0,
    lowStockCount: 0,
    reconcileAlertCount:
      (monthSummaryData.unreconciledCount ?? 0) + (monthSummaryData.discrepanciesCount ?? 0),
  };

  const toDayMetrics = (
    dateIst: string,
    res: { summary: ZenShieldSummary; invoicesCount: number }
  ): ZenPulseDayMetrics => ({
    dateIst,
    revenuePaise: res.summary.revenuePaise,
    completedInvoicesCount: res.summary.availability.sales ? res.invoicesCount : null,
    amountCollectedPaise: res.summary.cashCollectionPaise,
    operatingExpensesPaise: res.summary.operatingExpensesPaise,
    grossProfitPaise: res.summary.grossProfitPaise,
    costCoverageStatus: res.summary.costCoverageStatus,
  });

  return {
    selectedDateIst,
    todayIst,
    yesterdayIst,
    generatedAtIso: referenceDate.toISOString(),
    ownerGreetingEn: greeting.en,
    ownerGreetingHi: greeting.hi,
    isOffline: Boolean(params.isOffline),
    hasAnyBusinessData,
    hasSyncIssues,
    dayMetrics: toDayMetrics(selectedDateIst, dayResult),
    todayMetrics: toDayMetrics(todayIst, todayResult),
    yesterdayMetrics: toDayMetrics(yesterdayIst, yesterdayResult),
    weekSummary: {
      bounds: weekBounds,
      revenuePaise: weekSummaryData.revenuePaise,
      completedInvoicesCount: weekInvoicesCount,
      amountCollectedPaise: weekSummaryData.cashCollectionPaise,
      expensesPaise: weekSummaryData.operatingExpensesPaise,
      revenueComparison: weekSummaryData.comparisons.revenue,
      collectionComparison: weekSummaryData.comparisons.cashCollection,
    },
    monthSummary: {
      bounds: monthBounds,
      revenuePaise: monthSummaryData.revenuePaise,
      expensesPaise: monthSummaryData.operatingExpensesPaise,
      cashCollectionPaise: monthSummaryData.cashCollectionPaise,
      grossProfitPaise: monthSummaryData.grossProfitPaise,
      revenueComparison: monthRevenueComparison,
      expenseComparison: monthExpenseComparison,
    },
    balances: {
      receivablesPaise: ds.receivablesPaise,
      overdueReceivablesPaise: ds.overdueReceivablesPaise,
      overdueCustomersCount: ds.overdueCustomersCount,
      supplierCreditsPaise: ds.supplierCreditsPaise,
      supplierPayablesPaise: ds.supplierPayablesPaise,
      unreconciledCount: ds.unreconciledCount,
      discrepanciesCount: ds.discrepanciesCount,
      attentionTasksCount: ds.attentionTasksCount,
    },
    insights,
    topInsights: insights.slice(0, 3),
    sanitizedAiAggregate,
  };
}

function normalizeQuery(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[?!।.,;:()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyZenPulseIntent(question: string): ZenPulseQueryIntent {
  const q = normalizeQuery(question);
  if (!q) return 'unknown';

  const has = (...terms: string[]) => terms.some((t) => q.includes(t));

  // Month-over-month comparison
  if (
    has('compare', 'comparison', 'vs last month', 'last month', 'previous month', 'तुलना', 'पिछले महीने', 'पिछले माह', 'mahine se tulna', 'pichle mahine')
  ) {
    return 'month_comparison';
  }

  // Reconciliation / discrepancies
  if (
    has('reconcil', 'mismatch', 'discrepanc', 'unreconcil', 'audit', 'समायोजन', 'मिलान', 'अंतर', 'बकाया जांच', 'pending inspection', 'draft purchase', 'milan')
  ) {
    return 'reconciliation';
  }

  // Supplier credits
  if (
    has('supplier credit', 'vendor credit', 'debit note', 'distributor credit', 'सप्लायर क्रेडिट', 'डिस्ट्रीब्यूटर क्रेडिट', 'डेबिट नोट')
  ) {
    return 'supplier_credits';
  }

  // Gross profit
  if (
    has('gross profit', 'profit', 'margin', 'लाभ', 'मुनाफा', 'मार्जिन', 'munafa')
  ) {
    return 'gross_profit';
  }

  const isTodayRef = has('today', 'आज', 'aaj');
  const isYesterdayRef = has('yesterday', 'kal', 'कल');

  // Invoices count
  if (
    has('invoice', 'bill', 'bills', 'चालान', 'बिल', 'कितने बिल', 'kitne bill')
  ) {
    if (isTodayRef) return 'invoices_today';
    if (isYesterdayRef) return 'invoices_yesterday';
    if (has('day')) return 'invoices_yesterday';
    return 'invoices_week';
  }

  // Expenses
  if (
    has('expense', 'expenses', 'spend', 'spent', 'cost', 'खर्च', 'खर्चे', 'kharcha', 'kharch')
  ) {
    if (isTodayRef) return 'expenses_today';
    if (isYesterdayRef || has('day')) return 'expenses_yesterday';
    return 'expenses_month';
  }

  // Outstanding / Udhaar
  if (
    has('outstanding', 'receivable', 'udhaar', 'udhar', 'due', 'dues', 'overdue', 'pending money', 'बकाया', 'उधार', 'बाकी', 'kitna baki', 'baki paisa')
  ) {
    return 'outstanding_receivables';
  }

  // Revenue / sales
  if (
    has('revenue', 'sale', 'sales', 'earning', 'income', 'collection', 'कमाई', 'बिक्री', 'रेवेन्यू', 'आय', 'bikri', 'kamai')
  ) {
    if (has('week', 'हफ्ते', 'सप्ताह', 'hafta', 'hafte')) return 'revenue_week';
    if (has('month', 'महीने', 'माह', 'mahine', 'mahina')) return 'revenue_month';
    if (isTodayRef) return 'revenue_today';
    return 'revenue_yesterday';
  }

  return 'unknown';
}

function fmtMoneyOrUnavailable(val: number | null, locale: ZenPulseLocale): string {
  if (val === null) return locale === 'hi' ? 'उपलब्ध नहीं (सिंक विफल)' : 'Unavailable (sync failed)';
  return formatPaise(val);
}

export function answerZenPulseQuery(
  question: string,
  briefing: ZenPulseBriefing
): ZenPulseQueryAnswer {
  const intent = classifyZenPulseIntent(question);
  const { dayMetrics, todayMetrics, yesterdayMetrics, weekSummary, monthSummary, balances } = briefing;
  const normalizedQ = normalizeQuery(question);
  const explicitYesterday = ['yesterday', 'kal', 'कल'].some((term) => normalizedQ.includes(term));

  switch (intent) {
    case 'revenue_today':
      return {
        intent,
        matched: true,
        headlineEn: `Net revenue today (${todayMetrics.dateIst})`,
        headlineHi: `आज (${todayMetrics.dateIst}) का नेट रेवेन्यू`,
        answerEn: `Recorded net revenue for today, ${todayMetrics.dateIst} (IST), is ${fmtMoneyOrUnavailable(todayMetrics.revenuePaise, 'en')}, with ${fmtMoneyOrUnavailable(todayMetrics.amountCollectedPaise, 'en')} collected across ${todayMetrics.completedInvoicesCount ?? 'Unavailable'} completed invoice(s).`,
        answerHi: `आज ${todayMetrics.dateIst} (IST) को दर्ज नेट रेवेन्यू ${fmtMoneyOrUnavailable(todayMetrics.revenuePaise, 'hi')} है। ${todayMetrics.completedInvoicesCount ?? 'उपलब्ध नहीं'} पूरे चालानों में से ${fmtMoneyOrUnavailable(todayMetrics.amountCollectedPaise, 'hi')} की वसूली हुई।`,
        calculationEn: 'Completed billed sales minus sales return credit notes on today’s IST date (cancelled bills excluded).',
        calculationHi: 'आज की IST तारीख की पूरी बिक्री से सेल्स रिटर्न क्रेडिट नोट घटाकर (रद्द बिल शामिल नहीं)।',
        sourcePath: '/sales',
        sourceLabelEn: 'View Sales History',
        sourceLabelHi: 'सेल्स इतिहास देखें',
        primaryValuePaise: todayMetrics.revenuePaise,
      };

    case 'revenue_yesterday': {
      const targetDay = explicitYesterday ? yesterdayMetrics : dayMetrics;
      const dayLabelEn = explicitYesterday ? 'yesterday' : 'the selected date';
      const dayLabelHi = explicitYesterday ? 'कल' : 'चयनित तारीख';
      return {
        intent,
        matched: true,
        headlineEn: `Net revenue on ${targetDay.dateIst}`,
        headlineHi: `${targetDay.dateIst} का नेट रेवेन्यू`,
        answerEn: `Recorded net revenue for ${dayLabelEn} (${targetDay.dateIst}, IST) is ${fmtMoneyOrUnavailable(targetDay.revenuePaise, 'en')}, with ${fmtMoneyOrUnavailable(targetDay.amountCollectedPaise, 'en')} collected across ${targetDay.completedInvoicesCount ?? 'Unavailable'} completed invoice(s).`,
        answerHi: `${dayLabelHi} (${targetDay.dateIst}, IST) को दर्ज नेट रेवेन्यू ${fmtMoneyOrUnavailable(targetDay.revenuePaise, 'hi')} है। ${targetDay.completedInvoicesCount ?? 'उपलब्ध नहीं'} पूरे चालानों में से ${fmtMoneyOrUnavailable(targetDay.amountCollectedPaise, 'hi')} की वसूली हुई।`,
        calculationEn: 'Completed billed sales minus sales return credit notes on that IST date (cancelled bills excluded).',
        calculationHi: 'उस IST तारीख की पूरी बिक्री से सेल्स रिटर्न क्रेडिट नोट घटाकर (रद्द बिल शामिल नहीं)।',
        sourcePath: '/sales',
        sourceLabelEn: 'View Sales History',
        sourceLabelHi: 'सेल्स इतिहास देखें',
        primaryValuePaise: targetDay.revenuePaise,
      };
    }

    case 'revenue_week':
      return {
        intent,
        matched: true,
        headlineEn: `7-day revenue (${weekSummary.bounds.startDate} to ${weekSummary.bounds.endDate})`,
        headlineHi: `7-दिन रेवेन्यू (${weekSummary.bounds.startDate} से ${weekSummary.bounds.endDate})`,
        answerEn: `Net revenue over this 7-day period is ${fmtMoneyOrUnavailable(weekSummary.revenuePaise, 'en')}, with ${fmtMoneyOrUnavailable(weekSummary.amountCollectedPaise, 'en')} collected.`,
        answerHi: `इस 7-दिन की अवधि का नेट रेवेन्यू ${fmtMoneyOrUnavailable(weekSummary.revenuePaise, 'hi')} है और वसूली ${fmtMoneyOrUnavailable(weekSummary.amountCollectedPaise, 'hi')} रही।`,
        calculationEn: 'Completed sales minus sales returns across the 7-day Asia/Kolkata window.',
        calculationHi: '7-दिन की Asia/Kolkata अवधि में पूरी बिक्री से सेल्स रिटर्न घटाकर।',
        sourcePath: '/zenshield',
        sourceLabelEn: 'Open ZenShield',
        sourceLabelHi: 'ZenShield खोलें',
        primaryValuePaise: weekSummary.revenuePaise,
      };

    case 'revenue_month':
      return {
        intent,
        matched: true,
        headlineEn: `Month-to-date revenue (${monthSummary.bounds.startDate} to ${monthSummary.bounds.endDate})`,
        headlineHi: `इस महीने का रेवेन्यू (${monthSummary.bounds.startDate} से ${monthSummary.bounds.endDate})`,
        answerEn: `Recorded net revenue this month is ${fmtMoneyOrUnavailable(monthSummary.revenuePaise, 'en')}, with ${fmtMoneyOrUnavailable(monthSummary.cashCollectionPaise, 'en')} cash/digital collected.`,
        answerHi: `इस महीने का दर्ज नेट रेवेन्यू ${fmtMoneyOrUnavailable(monthSummary.revenuePaise, 'hi')} है और ${fmtMoneyOrUnavailable(monthSummary.cashCollectionPaise, 'hi')} की नकद/डिजिटल वसूली हुई।`,
        calculationEn: 'Completed billed sales minus sales returns in the selected IST calendar month.',
        calculationHi: 'चयनित IST कैलेंडर माह की पूरी बिक्री से सेल्स रिटर्न घटाकर।',
        sourcePath: '/reports?tab=pnl_cash',
        sourceLabelEn: 'Open P&L Report',
        sourceLabelHi: 'P&L रिपोर्ट देखें',
        primaryValuePaise: monthSummary.revenuePaise,
      };

    case 'outstanding_receivables':
      return {
        intent,
        matched: true,
        headlineEn: 'Outstanding customer receivables (Udhaar)',
        headlineHi: 'ग्राहकों से बकाया राशि (उधार)',
        answerEn: `Total outstanding customer receivables stand at ${fmtMoneyOrUnavailable(balances.receivablesPaise, 'en')}, of which ${fmtMoneyOrUnavailable(balances.overdueReceivablesPaise, 'en')} is overdue across ${balances.overdueCustomersCount} customer account(s). Receivables are tracked separately from losses.`,
        answerHi: `कुल बकाया ग्राहक उधार ${fmtMoneyOrUnavailable(balances.receivablesPaise, 'hi')} है, जिसमें से ${balances.overdueCustomersCount} खातों पर ${fmtMoneyOrUnavailable(balances.overdueReceivablesPaise, 'hi')} नियत तिथि से अधिक (ओवरड्यू) है। इसे नुकसान नहीं माना जाता।`,
        calculationEn: 'Sum of positive credit balances across active customers; overdue compares invoice due date against today (IST).',
        calculationHi: 'सक्रिय ग्राहकों की बकाया उधार राशि का योग; ओवरड्यू नियत तिथि की आज (IST) से तुलना है।',
        sourcePath: '/sales?tab=customers&filter=with_due',
        sourceLabelEn: 'View Udhaar Accounts',
        sourceLabelHi: 'उधार खाते देखें',
        primaryValuePaise: balances.receivablesPaise,
      };

    case 'expenses_month':
      return {
        intent,
        matched: true,
        headlineEn: `Operating expenses (${monthSummary.bounds.startDate.slice(0, 7)})`,
        headlineHi: `परिचालन खर्च (${monthSummary.bounds.startDate.slice(0, 7)})`,
        answerEn: `Active operating expenses recorded this month total ${fmtMoneyOrUnavailable(monthSummary.expensesPaise, 'en')}. Voided vouchers are excluded, and normal operating expenses are not classified as financial losses.`,
        answerHi: `इस महीने दर्ज सक्रिय परिचालन खर्च ${fmtMoneyOrUnavailable(monthSummary.expensesPaise, 'hi')} हैं। रद्द किए गए वाउचर शामिल नहीं हैं।`,
        calculationEn: 'Sum of active (non-voided) operating expense vouchers dated inside the selected IST month.',
        calculationHi: 'चयनित IST माह के सक्रिय (रद्द न किए गए) खर्च वाउचर का योग।',
        sourcePath: '/reports?tab=pnl_cash',
        sourceLabelEn: 'View Expenses',
        sourceLabelHi: 'खर्च देखें',
        primaryValuePaise: monthSummary.expensesPaise,
      };

    case 'expenses_today':
      return {
        intent,
        matched: true,
        headlineEn: `Operating expenses today (${todayMetrics.dateIst})`,
        headlineHi: `आज (${todayMetrics.dateIst}) के परिचालन खर्च`,
        answerEn: `Recorded operating expenses today (${todayMetrics.dateIst}, IST) total ${fmtMoneyOrUnavailable(todayMetrics.operatingExpensesPaise, 'en')}.`,
        answerHi: `आज ${todayMetrics.dateIst} (IST) को दर्ज परिचालन खर्च ${fmtMoneyOrUnavailable(todayMetrics.operatingExpensesPaise, 'hi')} हैं।`,
        calculationEn: 'Sum of active operating expense vouchers dated on today’s IST date.',
        calculationHi: 'आज की IST तारीख के सक्रिय खर्च वाउचर का योग।',
        sourcePath: '/reports?tab=pnl_cash',
        sourceLabelEn: 'View Expenses',
        sourceLabelHi: 'खर्च देखें',
        primaryValuePaise: todayMetrics.operatingExpensesPaise,
      };

    case 'expenses_yesterday': {
      const targetDay = explicitYesterday ? yesterdayMetrics : dayMetrics;
      return {
        intent,
        matched: true,
        headlineEn: `Operating expenses on ${targetDay.dateIst}`,
        headlineHi: `${targetDay.dateIst} के परिचालन खर्च`,
        answerEn: `Recorded operating expenses on ${targetDay.dateIst} (IST) total ${fmtMoneyOrUnavailable(targetDay.operatingExpensesPaise, 'en')}.`,
        answerHi: `${targetDay.dateIst} (IST) को दर्ज परिचालन खर्च ${fmtMoneyOrUnavailable(targetDay.operatingExpensesPaise, 'hi')} हैं।`,
        calculationEn: 'Sum of active operating expense vouchers dated on that IST day.',
        calculationHi: 'उस IST तारीख के सक्रिय खर्च वाउचर का योग।',
        sourcePath: '/reports?tab=pnl_cash',
        sourceLabelEn: 'View Expenses',
        sourceLabelHi: 'खर्च देखें',
        primaryValuePaise: targetDay.operatingExpensesPaise,
      };
    }

    case 'invoices_week':
      return {
        intent,
        matched: true,
        headlineEn: 'Completed invoices (7-day window)',
        headlineHi: 'पूरे किए गए चालान (7-दिन अवधि)',
        answerEn:
          weekSummary.completedInvoicesCount !== null
            ? `${weekSummary.completedInvoicesCount} completed invoice(s) were generated between ${weekSummary.bounds.startDate} and ${weekSummary.bounds.endDate} (IST). Cancelled invoices are excluded.`
            : 'Invoice count is unavailable until sales data finishes syncing.',
        answerHi:
          weekSummary.completedInvoicesCount !== null
            ? `${weekSummary.bounds.startDate} से ${weekSummary.bounds.endDate} (IST) के बीच ${weekSummary.completedInvoicesCount} चालान (बिल) बनाए गए। रद्द बिल शामिल नहीं हैं।`
            : 'सेल्स डेटा सिंक होने तक चालानों की संख्या उपलब्ध नहीं है।',
        calculationEn: 'Count of non-cancelled sales records in the 7-day IST window.',
        calculationHi: '7-दिन IST अवधि में रद्द न किए गए बिक्री बिलों की गिनती।',
        sourcePath: '/sales',
        sourceLabelEn: 'Open Sales History',
        sourceLabelHi: 'सेल्स इतिहास खोलें',
        primaryCount: weekSummary.completedInvoicesCount,
      };

    case 'invoices_today':
      return {
        intent,
        matched: true,
        headlineEn: `Completed invoices today (${todayMetrics.dateIst})`,
        headlineHi: `आज (${todayMetrics.dateIst}) के चालान`,
        answerEn:
          todayMetrics.completedInvoicesCount !== null
            ? `${todayMetrics.completedInvoicesCount} completed invoice(s) were generated today (${todayMetrics.dateIst}, IST).`
            : 'Invoice count is unavailable until sales data finishes syncing.',
        answerHi:
          todayMetrics.completedInvoicesCount !== null
            ? `आज ${todayMetrics.dateIst} (IST) को ${todayMetrics.completedInvoicesCount} चालान बनाए गए।`
            : 'सेल्स डेटा सिंक होने तक चालानों की संख्या उपलब्ध नहीं है।',
        calculationEn: 'Count of non-cancelled sales created on today’s IST date.',
        calculationHi: 'आज की IST तारीख पर रद्द न किए गए बिलों की गिनती।',
        sourcePath: '/sales',
        sourceLabelEn: 'Open Sales History',
        sourceLabelHi: 'सेल्स इतिहास खोलें',
        primaryCount: todayMetrics.completedInvoicesCount,
      };

    case 'invoices_yesterday': {
      const targetDay = explicitYesterday ? yesterdayMetrics : dayMetrics;
      return {
        intent,
        matched: true,
        headlineEn: `Completed invoices on ${targetDay.dateIst}`,
        headlineHi: `${targetDay.dateIst} के चालान`,
        answerEn:
          targetDay.completedInvoicesCount !== null
            ? `${targetDay.completedInvoicesCount} completed invoice(s) were generated on ${targetDay.dateIst} (IST).`
            : 'Invoice count is unavailable until sales data finishes syncing.',
        answerHi:
          targetDay.completedInvoicesCount !== null
            ? `${targetDay.dateIst} (IST) को ${targetDay.completedInvoicesCount} चालान बनाए गए।`
            : 'सेल्स डेटा सिंक होने तक चालानों की संख्या उपलब्ध नहीं है।',
        calculationEn: 'Count of non-cancelled sales created on that IST date.',
        calculationHi: 'उस IST तारीख पर रद्द न किए गए बिलों की गिनती।',
        sourcePath: '/sales',
        sourceLabelEn: 'Open Sales History',
        sourceLabelHi: 'सेल्स इतिहास खोलें',
        primaryCount: targetDay.completedInvoicesCount,
      };
    }

    case 'month_comparison': {
      const rev = monthSummary.revenueComparison;
      const exp = monthSummary.expenseComparison;
      const revPctText =
        rev.percentChange !== null
          ? `${rev.percentChange > 0 ? '+' : ''}${rev.percentChange}%`
          : rev.previousValue === 0
            ? 'no prior-month baseline'
            : 'unavailable';
      const expPctText =
        exp.percentChange !== null
          ? `${exp.percentChange > 0 ? '+' : ''}${exp.percentChange}%`
          : exp.previousValue === 0
            ? 'no prior-month baseline'
            : 'unavailable';
      return {
        intent,
        matched: true,
        headlineEn: 'This month vs previous calendar month',
        headlineHi: 'इस महीने की पिछले महीने से तुलना',
        answerEn: `Revenue: ${fmtMoneyOrUnavailable(rev.currentValue, 'en')} vs ${fmtMoneyOrUnavailable(rev.previousValue, 'en')} (${revPctText}). Expenses: ${fmtMoneyOrUnavailable(exp.currentValue, 'en')} vs ${fmtMoneyOrUnavailable(exp.previousValue, 'en')} (${expPctText}).`,
        answerHi: `रेवेन्यू: ${fmtMoneyOrUnavailable(rev.currentValue, 'hi')} बनाम ${fmtMoneyOrUnavailable(rev.previousValue, 'hi')} (${revPctText})। खर्च: ${fmtMoneyOrUnavailable(exp.currentValue, 'hi')} बनाम ${fmtMoneyOrUnavailable(exp.previousValue, 'hi')} (${expPctText})।`,
        calculationEn: 'Compares IST calendar month-to-date against full previous calendar month. Percentages are shown only when the prior baseline is greater than ₹0.',
        calculationHi: 'वर्तमान IST माह की तुलना पिछले पूरे कैलेंडर माह से। प्रतिशत केवल तभी दिखाया जाता है जब पिछली राशि ₹0 से अधिक हो।',
        sourcePath: '/zenshield?tab=monthly_report',
        sourceLabelEn: 'Open Monthly Report',
        sourceLabelHi: 'मासिक रिपोर्ट खोलें',
        primaryValuePaise: rev.currentValue,
      };
    }

    case 'reconciliation':
      return {
        intent,
        matched: true,
        headlineEn: 'Records requiring reconciliation',
        headlineHi: 'मिलान के लिए लंबित रिकॉर्ड',
        answerEn:
          balances.unreconciledCount !== null && balances.discrepanciesCount !== null
            ? `Found ${balances.unreconciledCount} unreconciled accounting entr${balances.unreconciledCount === 1 ? 'y' : 'ies'} and ${balances.discrepanciesCount} stock discrepanc${balances.discrepanciesCount === 1 ? 'y' : 'ies'} (${balances.attentionTasksCount} active Attention Centre item${balances.attentionTasksCount === 1 ? '' : 's'}).`
            : 'Reconciliation counts are unavailable until required datasets finish syncing.',
        answerHi:
          balances.unreconciledCount !== null && balances.discrepanciesCount !== null
            ? `${balances.unreconciledCount} असमायोजित खाता प्रविष्टियाँ और ${balances.discrepanciesCount} स्टॉक अंतर पाए गए (${balances.attentionTasksCount} सक्रिय अटेंशन आइटम)।`
            : 'आवश्यक डेटा सिंक होने तक मिलान की स्थिति उपलब्ध नहीं है।',
        calculationEn: 'Combines pending return inspections, unallocated customer receipts, party ledger variances, draft purchases, and batch stock mismatches.',
        calculationHi: 'लंबित रिटर्न जांच, अव्यवस्थित भुगतान, खाता अंतर, ड्राफ्ट खरीद और स्टॉक मिलान अंतर का योग।',
        sourcePath: '/zenshield?tab=attention',
        sourceLabelEn: 'Open Attention Centre',
        sourceLabelHi: 'अटेंशन सेंटर खोलें',
        primaryCount:
          balances.unreconciledCount !== null && balances.discrepanciesCount !== null
            ? balances.unreconciledCount + balances.discrepanciesCount
            : null,
      };

    case 'gross_profit':
      return {
        intent,
        matched: true,
        headlineEn: 'Gross profit (cost-verified lines only)',
        headlineHi: 'सकल लाभ (केवल सत्यापित लागत वाली बिक्री)',
        answerEn:
          monthSummary.grossProfitPaise !== null
            ? `Recorded gross profit this month is ${formatPaise(monthSummary.grossProfitPaise)} based strictly on sold lines with verified positive purchase cost.`
            : 'Gross profit is currently unavailable because sales have no verified purchase cost data or required datasets failed to sync. No assumed margin is substituted.',
        answerHi:
          monthSummary.grossProfitPaise !== null
            ? `सत्यापित खरीद लागत वाली बिक्री लाइनों के आधार पर इस महीने का सकल लाभ ${formatPaise(monthSummary.grossProfitPaise)} है।`
            : 'सत्यापित खरीद लागत उपलब्ध न होने या सिंक विफल होने के कारण सकल लाभ उपलब्ध नहीं है। कोई अनुमानित मार्जिन नहीं जोड़ा जाता।',
        calculationEn: 'Ex-tax revenue minus purchase cost snapshot (or batch cost) over cost-verified lines only.',
        calculationHi: 'केवल सत्यापित लागत वाली लाइनों के लिए कर-रहित बिक्री से खरीद लागत घटाकर।',
        sourcePath: '/reports?tab=pnl_cash',
        sourceLabelEn: 'Open P&L Report',
        sourceLabelHi: 'P&L रिपोर्ट खोलें',
        primaryValuePaise: monthSummary.grossProfitPaise,
      };

    case 'supplier_credits':
      return {
        intent,
        matched: true,
        headlineEn: 'Supplier credit balances',
        headlineHi: 'सप्लायर क्रेडिट बैलेंस',
        answerEn: `Suppliers currently hold ${fmtMoneyOrUnavailable(balances.supplierCreditsPaise, 'en')} in advance/return credits owed back to your pharmacy (separate from ${fmtMoneyOrUnavailable(balances.supplierPayablesPaise, 'en')} in payables owed by you).`,
        answerHi: `सप्लायरों के पास आपकी फार्मेसी के ${fmtMoneyOrUnavailable(balances.supplierCreditsPaise, 'hi')} के क्रेडिट बैलेंस लंबित हैं (जो आपके देय ${fmtMoneyOrUnavailable(balances.supplierPayablesPaise, 'hi')} से अलग हैं)।`,
        calculationEn: 'Absolute sum of advance/return credit balances across active supplier profiles.',
        calculationHi: 'सक्रिय सप्लायर खातों के एडवांस या रिटर्न क्रेडिट बैलेंस का कुल योग।',
        sourcePath: '/purchases?tab=suppliers',
        sourceLabelEn: 'View Suppliers',
        sourceLabelHi: 'सप्लायर देखें',
        primaryValuePaise: balances.supplierCreditsPaise,
      };

    case 'unknown':
    default:
      return {
        intent: 'unknown',
        matched: false,
        headlineEn: 'Try one of the supported business questions',
        headlineHi: 'कृपया समर्थित व्यावसायिक प्रश्नों में से एक पूछें',
        answerEn:
          'ZenPulse answers verified questions about revenue (yesterday/week/month), outstanding Udhaar, operating expenses, invoice counts, month-over-month comparisons, gross profit, supplier credits, and reconciliation items.',
        answerHi:
          'ZenPulse कल/सप्ताह/महीने की बिक्री, बकाया उधार, परिचालन खर्च, बिलों की संख्या, मासिक तुलना, सकल लाभ, सप्लायर क्रेडिट और मिलान रिकॉर्ड से जुड़े सत्यापित प्रश्नों के उत्तर देता है।',
        calculationEn: 'Local deterministic intent engine — no external AI required and no fabricated guesses.',
        calculationHi: 'स्थानीय नियम-आधारित इंजन — बिना बाहरी AI और बिना किसी अनुमान के।',
        sourcePath: '/zenshield',
        sourceLabelEn: 'Explore ZenShield',
        sourceLabelHi: 'ZenShield देखें',
      };
  }
}

export const ZENPULSE_SUGGESTED_QUESTIONS: Array<{ en: string; hi: string }> = [
  { en: 'What was my revenue yesterday?', hi: 'कल मेरा रेवेन्यू कितना था?' },
  { en: 'How much money is outstanding?', hi: 'कुल कितना पैसा बकाया है?' },
  { en: 'What were my expenses this month?', hi: 'इस महीने मेरे खर्च कितने रहे?' },
  { en: 'How many invoices were generated this week?', hi: 'इस सप्ताह कितने बिल बने?' },
  { en: 'How does this month compare with last month?', hi: 'इस महीने की पिछले महीने से तुलना कैसी है?' },
  { en: 'Which financial records require reconciliation?', hi: 'किन वित्तीय रिकॉर्ड का मिलान बाकी है?' },
];

export { parseIstBusinessDateMs, extractSalePaymentBreakdown, DAY_MS };
