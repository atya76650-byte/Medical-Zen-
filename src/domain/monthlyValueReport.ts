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
import { formatPaise, getKolkataDateString, KOLKATA_OFFSET_MS } from './rules.ts';
import {
  computePeriodComparison,
  computeZenShieldSummary,
  resolveZenShieldDateRange,
  type PeriodComparison,
} from './zenshield.ts';
import { computeZenScore } from './zenscore.ts';
import type { CollectionLoadStatus } from './syncLifecycle.ts';

export interface MonthlyValueReport {
  monthKey: string; // YYYY-MM
  monthLabelEn: string;
  monthLabelHi: string;
  previousMonthKey: string;
  previousMonthLabelEn: string;
  generatedAtIso: string;
  hasSyncIssues: boolean;

  // Honest separated value buckets (never conflate revenue/repayment with savings or profit!)
  actualRecoveredPaise: number | null;
  customerOutstandingCollectedPaise: number | null;
  supplierCreditsReconciledPaise: number | null;
  discrepanciesResolvedCount: number;
  adminTasksCompletedCount: number;

  confirmedLossesPaise: number | null; // recorded write-offs + written-off returns
  writeOffAdjustmentsCount: number;

  estimatedExposurePaise: number | null; // expired on-hand + quarantined stock at cost
  nearExpiry30ExposurePaise: number | null;

  estimatedAvoidedCostsPaise: null; // explicitly null unless supported by verified evidence — never fabricate savings!
  avoidedCostsNoteEn: string;
  avoidedCostsNoteHi: string;

  // Opening and closing balances (derived honestly without fabrication)
  openingReceivablesPaise: number | null;
  closingReceivablesPaise: number | null;
  closingPayablesPaise: number | null;
  closingSupplierCreditsPaise: number | null;

  // Revenue & expense comparison
  revenuePaise: number | null;
  previousRevenuePaise: number | null;
  revenueComparison: PeriodComparison;

  operatingExpensesPaise: number | null;
  previousOperatingExpensesPaise: number | null;
  expenseComparison: PeriodComparison;

  grossProfitPaise: number | null;
  previousGrossProfitPaise: number | null;

  // ZenScore month-over-month
  zenScoreCurrent: number | null;
  zenScorePrevious: number | null;
  zenScoreDelta: number | null;
  zenScoreStatus: 'ready' | 'insufficient_data' | 'unavailable';

  supportingLinks: Array<{ labelEn: string; labelHi: string; path: string }>;
  honestyStatementEn: string;
  honestyStatementHi: string;
}

export interface MonthlyValueReportParams {
  monthKey?: string; // YYYY-MM (IST)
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
  collectionStates?: Record<string, CollectionLoadStatus>;
  hasGlobalSyncError?: boolean;
  completedAdminTaskCount?: number;
  resolvedDiscrepancyCount?: number;
  referenceDate?: Date;
}

function parseMonthKey(monthKey: string | undefined, referenceDate: Date): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || '').trim());
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12) return { year: y, month: mo };
  }
  const ist = getKolkataDateString(referenceDate);
  const [y, mo] = ist.split('-').map(Number);
  return { year: y, month: mo };
}

function formatMonthLabel(year: number, month: number, locale: 'en' | 'hi'): string {
  const enMonths = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const hiMonths = [
    'जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून',
    'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर',
  ];
  const name = locale === 'hi' ? hiMonths[month - 1] : enMonths[month - 1];
  return `${name || month} ${year}`;
}

export function buildMonthlyValueReport(params: MonthlyValueReportParams): MonthlyValueReport {
  const referenceDate = params.referenceDate || new Date();
  const { year, month } = parseMonthKey(params.monthKey, referenceDate);
  const mm = String(month).padStart(2, '0');
  const monthKey = `${year}-${mm}`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startStr = `${year}-${mm}-01`;
  const endStr = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;

  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevMm = String(prevMonth).padStart(2, '0');
  const previousMonthKey = `${prevYear}-${prevMm}`;
  const prevLastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  const prevStartStr = `${prevYear}-${prevMm}-01`;
  const prevEndStr = `${prevYear}-${prevMm}-${String(prevLastDay).padStart(2, '0')}`;

  const curBounds = resolveZenShieldDateRange('custom', startStr, endStr, referenceDate);
  const prevBounds = resolveZenShieldDateRange('custom', prevStartStr, prevEndStr, referenceDate);

  const curSummary = computeZenShieldSummary({
    ...params,
    dateBounds: curBounds,
    referenceDate,
  });
  const prevSummary = computeZenShieldSummary({
    ...params,
    dateBounds: prevBounds,
    referenceDate,
  });

  // Compute opening receivables accurately when customerLedger is available; otherwise null
  let openingReceivablesPaise: number | null = null;
  if (curSummary.availability.customers && curSummary.availability.customerLedger && (params.customerLedger?.length || 0) > 0) {
    let openSum = 0;
    const customerActiveIds = new Set(
      params.customers.filter((c) => c.status !== 'archived').map((c) => c.customerId)
    );
    for (const entry of params.customerLedger || []) {
      if (!customerActiveIds.has(entry.customerId)) continue;
      const ms = Date.parse(entry.createdAt);
      if (Number.isFinite(ms) && ms < curBounds.startMs) {
        openSum += Math.round(Number(entry.amountDeltaPaise) || 0);
      }
    }
    openingReceivablesPaise = Math.max(0, openSum);
  }

  const refForScore = new Date(
    Math.min(
      referenceDate.getTime(),
      Date.UTC(year, month - 1, lastDay, 23, 59, 59) - KOLKATA_OFFSET_MS
    )
  );
  const zenScoreResult = computeZenScore({
    ...params,
    referenceDate: refForScore,
  });

  const hasSyncIssues =
    Boolean(params.hasGlobalSyncError) ||
    Object.values(curSummary.availability).some((ok) => !ok);

  const customerOutstandingCollectedPaise = curSummary.availability.customerPayments
    ? curSummary.recoveredUdhaarPaise
    : null;
  const supplierCreditsReconciledPaise = curSummary.availability.returns
    ? curSummary.recoveredSupplierCreditsPaise
    : null;
  const actualRecoveredPaise = curSummary.recoveredPaise;

  return {
    monthKey,
    monthLabelEn: formatMonthLabel(year, month, 'en'),
    monthLabelHi: formatMonthLabel(year, month, 'hi'),
    previousMonthKey,
    previousMonthLabelEn: formatMonthLabel(prevYear, prevMonth, 'en'),
    generatedAtIso: referenceDate.toISOString(),
    hasSyncIssues,
    actualRecoveredPaise,
    customerOutstandingCollectedPaise,
    supplierCreditsReconciledPaise,
    discrepanciesResolvedCount: Math.max(0, Math.round(params.resolvedDiscrepancyCount || 0)),
    adminTasksCompletedCount: Math.max(0, Math.round(params.completedAdminTaskCount || 0)),
    confirmedLossesPaise: curSummary.confirmedLossesPaise,
    writeOffAdjustmentsCount: curSummary.writeOffAdjustmentsCount,
    estimatedExposurePaise: curSummary.estimatedExposurePaise,
    nearExpiry30ExposurePaise: curSummary.availability.batches ? curSummary.nearExpiry30ExposurePaise : null,
    estimatedAvoidedCostsPaise: null,
    avoidedCostsNoteEn: 'Not claimed — no verified counterfactual evidence recorded.',
    avoidedCostsNoteHi: 'दावा नहीं किया गया — कोई सत्यापित साक्ष्य उपलब्ध नहीं है।',
    openingReceivablesPaise,
    closingReceivablesPaise: curSummary.receivablesPaise,
    closingPayablesPaise: curSummary.supplierPayablesPaise,
    closingSupplierCreditsPaise: curSummary.supplierCreditsPaise,
    revenuePaise: curSummary.revenuePaise,
    previousRevenuePaise: prevSummary.revenuePaise,
    revenueComparison: computePeriodComparison(curSummary.revenuePaise, prevSummary.revenuePaise),
    operatingExpensesPaise: curSummary.operatingExpensesPaise,
    previousOperatingExpensesPaise: prevSummary.operatingExpensesPaise,
    expenseComparison: computePeriodComparison(
      curSummary.operatingExpensesPaise,
      prevSummary.operatingExpensesPaise
    ),
    grossProfitPaise: curSummary.grossProfitPaise,
    previousGrossProfitPaise: prevSummary.grossProfitPaise,
    zenScoreCurrent: zenScoreResult.score,
    zenScorePrevious: zenScoreResult.previousMonthScore,
    zenScoreDelta: zenScoreResult.scoreDelta,
    zenScoreStatus: zenScoreResult.status,
    supportingLinks: [
      { labelEn: 'Sales & Udhaar Ledger', labelHi: 'सेल्स व उधार खाता', path: '/sales?tab=customers' },
      { labelEn: 'Supplier Returns & Credits', labelHi: 'सप्लायर रिटर्न व क्रेडिट', path: '/purchases?tab=returns' },
      { labelEn: 'Inventory Write-Offs', labelHi: 'इन्वेंट्री राइट-ऑफ', path: '/inventory?tab=adjustments' },
      { labelEn: 'Operating Expenses & P&L', labelHi: 'खर्च और P&L रिपोर्ट', path: '/reports?tab=pnl_cash' },
      { labelEn: 'ZenShield Attention Centre', labelHi: 'ZenShield अटेंशन सेंटर', path: '/zenshield?tab=attention' },
    ],
    honestyStatementEn:
      'Ordinary sales revenue is never counted as money saved, and customer credit repayments are never counted as additional profit. This report summarizes verified pharmacy records without attributing causal savings claims.',
    honestyStatementHi:
      'सामान्य बिक्री को कभी बचत नहीं माना जाता और ग्राहक उधार की वसूली को अतिरिक्त लाभ नहीं माना जाता। यह रिपोर्ट बिना किसी काल्पनिक बचत दावे के केवल सत्यापित फ़ार्मेसी रिकॉर्ड का सारांश प्रस्तुत करती है।',
  };
}

function escapeCsvCell(value: string): string {
  const raw = String(value ?? '');
  // Neutralize Excel formula injection
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportMonthlyValueReportCsv(
  report: MonthlyValueReport,
  locale: 'en' | 'hi',
  pharmacyName?: string | null
): string {
  const fmt = (p: number | null) => (p === null ? (locale === 'hi' ? 'उपलब्ध नहीं' : 'Unavailable') : formatPaise(p));
  const rows: Array<[string, string, string]> =
    locale === 'hi'
      ? [
          ['अनुभाग', 'विवरण', 'मान'],
          ['रिपोर्ट', 'फ़ार्मेसी', pharmacyName || 'Medical Zen'],
          ['रिपोर्ट', 'माह (IST)', report.monthLabelHi],
          ['रिपोर्ट', 'तुलनात्मक माह', report.previousMonthKey],
          ['वसूली', 'वास्तविक वसूली (उधार + डेबिट नोट)', fmt(report.actualRecoveredPaise)],
          ['वसूली', 'ग्राहक बकाया वसूली (अतिरिक्त लाभ नहीं)', fmt(report.customerOutstandingCollectedPaise)],
          ['वसूली', 'सप्लायर क्रेडिट/डेबिट नोट', fmt(report.supplierCreditsReconciledPaise)],
          ['नुकसान', 'पुष्टि किए गए नुकसान (राइट-ऑफ)', fmt(report.confirmedLossesPaise)],
          ['जोखिम', 'अनुमानित स्टॉक जोखिम (एक्सपायर्ड/क्वारंटीन)', fmt(report.estimatedExposurePaise)],
          ['जोखिम', '30 दिन में एक्सपायरी स्टॉक (सूचनार्थ)', fmt(report.nearExpiry30ExposurePaise)],
          ['बचत', 'अनुमानित टाली गई लागत', report.avoidedCostsNoteHi],
          ['बैलेंस', 'प्रारंभिक ग्राहक बकाया', fmt(report.openingReceivablesPaise)],
          ['बैलेंस', 'अंतिम ग्राहक बकाया', fmt(report.closingReceivablesPaise)],
          ['बैलेंस', 'सप्लायर देय राशि', fmt(report.closingPayablesPaise)],
          ['बैलेंस', 'सप्लायर क्रेडिट बैलेंस', fmt(report.closingSupplierCreditsPaise)],
          ['वित्तीय', 'नेट रेवेन्यू (वर्तमान माह)', fmt(report.revenuePaise)],
          ['वित्तीय', 'नेट रेवेन्यू (पिछला माह)', fmt(report.previousRevenuePaise)],
          ['वित्तीय', 'परिचालन खर्च (वर्तमान माह)', fmt(report.operatingExpensesPaise)],
          ['वित्तीय', 'परिचालन खर्च (पिछला माह)', fmt(report.previousOperatingExpensesPaise)],
          ['वित्तीय', 'सकल लाभ (सत्यापित लागत)', fmt(report.grossProfitPaise)],
          ['संचालन', 'पूर्ण प्रशासनिक कार्य', String(report.adminTasksCompletedCount)],
          ['संचालन', 'समायोजित अंतर', String(report.discrepanciesResolvedCount)],
          ['ZenScore', 'वर्तमान स्कोर', report.zenScoreCurrent !== null ? String(report.zenScoreCurrent) : 'पर्याप्त डेटा नहीं'],
          ['ZenScore', 'पिछले माह का स्कोर', report.zenScorePrevious !== null ? String(report.zenScorePrevious) : 'उपलब्ध नहीं'],
        ]
      : [
          ['Category', 'Metric', 'Value'],
          ['Report', 'Pharmacy', pharmacyName || 'Medical Zen'],
          ['Report', 'Month (IST)', report.monthLabelEn],
          ['Report', 'Comparison Month', report.previousMonthLabelEn],
          ['Recovered', 'Actual Recovered Amounts (Udhaar + Debit Notes)', fmt(report.actualRecoveredPaise)],
          ['Recovered', 'Customer Outstanding Collected (Not Extra Profit)', fmt(report.customerOutstandingCollectedPaise)],
          ['Recovered', 'Supplier Credits / Debit Notes Issued', fmt(report.supplierCreditsReconciledPaise)],
          ['Losses', 'Confirmed Losses (Inventory Write-Offs)', fmt(report.confirmedLossesPaise)],
          ['Exposure', 'Estimated Stock Exposure (Expired + Quarantined)', fmt(report.estimatedExposurePaise)],
          ['Exposure', 'Near-Expiry Stock (<= 30 days, Informational)', fmt(report.nearExpiry30ExposurePaise)],
          ['Avoided Costs', 'Estimated Avoided Costs', report.avoidedCostsNoteEn],
          ['Balances', 'Opening Customer Receivables', fmt(report.openingReceivablesPaise)],
          ['Balances', 'Closing Customer Receivables', fmt(report.closingReceivablesPaise)],
          ['Balances', 'Closing Supplier Payables', fmt(report.closingPayablesPaise)],
          ['Balances', 'Closing Supplier Credits', fmt(report.closingSupplierCreditsPaise)],
          ['Financials', 'Net Revenue (Current Month)', fmt(report.revenuePaise)],
          ['Financials', 'Net Revenue (Previous Month)', fmt(report.previousRevenuePaise)],
          ['Financials', 'Operating Expenses (Current Month)', fmt(report.operatingExpensesPaise)],
          ['Financials', 'Operating Expenses (Previous Month)', fmt(report.previousOperatingExpensesPaise)],
          ['Financials', 'Gross Profit (Cost-Verified Only)', fmt(report.grossProfitPaise)],
          ['Operations', 'Administrative Tasks Completed', String(report.adminTasksCompletedCount)],
          ['Operations', 'Financial Discrepancies Resolved', String(report.discrepanciesResolvedCount)],
          ['ZenScore', 'Current Month Score', report.zenScoreCurrent !== null ? String(report.zenScoreCurrent) : 'Insufficient data'],
          ['ZenScore', 'Previous Month Score', report.zenScorePrevious !== null ? String(report.zenScorePrevious) : 'Unavailable'],
        ];

  return '\uFEFF' + rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
}
