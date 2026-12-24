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
import { computeZenShieldSummary, resolveZenShieldDateRange } from './zenshield.ts';
import { KOLKATA_OFFSET_MS, getKolkataDateString } from './rules.ts';
import type { CollectionLoadStatus } from './syncLifecycle.ts';

export type ZenScoreStatus = 'ready' | 'insufficient_data' | 'unavailable';
export type ZenScoreBand = 'excellent' | 'good' | 'needs_attention' | 'review_recommended';

export interface ZenScoreCategory {
  id:
    | 'financial_completeness'
    | 'receivables_management'
    | 'accounting_reconciliation'
    | 'expense_completeness'
    | 'data_consistency';
  labelEn: string;
  labelHi: string;
  score: number | null; // null if dataset unavailable or not applicable
  maxScore: number;
  formulaEn: string;
  formulaHi: string;
  detailEn: string;
  detailHi: string;
  available: boolean;
}

export interface ZenScoreTrendPoint {
  monthKey: string; // YYYY-MM
  label: string; // e.g. "Oct '26"
  score: number | null;
  status: ZenScoreStatus;
}

export interface ZenScoreChecklistItem {
  id: string;
  priority: 'high' | 'medium' | 'low';
  titleEn: string;
  titleHi: string;
  descEn: string;
  descHi: string;
  actionLabelEn: string;
  actionLabelHi: string;
  actionPath: string;
}

export interface ZenScoreWeights {
  financialCompleteness: number;
  receivablesManagement: number;
  accountingReconciliation: number;
  expenseCompleteness: number;
  dataConsistency: number;
}

export const DEFAULT_ZENSCORE_WEIGHTS: ZenScoreWeights = {
  financialCompleteness: 25,
  receivablesManagement: 20,
  accountingReconciliation: 20,
  expenseCompleteness: 15,
  dataConsistency: 20,
};

export interface ZenScoreResult {
  status: ZenScoreStatus;
  score: number | null; // 0..100 integer when status === 'ready'
  band: ZenScoreBand | null;
  bandLabelEn: string | null;
  bandLabelHi: string | null;
  previousMonthScore: number | null;
  scoreDelta: number | null;
  deltaExplanationEn: string;
  deltaExplanationHi: string;
  dataCoveragePercent: number; // separate from score!
  categories: ZenScoreCategory[];
  trend: ZenScoreTrendPoint[];
  checklist: ZenScoreChecklistItem[];
  insufficientDataMessageEn: string;
  insufficientDataMessageHi: string;
  disclaimerEn: string;
  disclaimerHi: string;
}

export interface ZenScoreParams {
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
  weights?: ZenScoreWeights;
  referenceDate?: Date;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function classifyBand(score: number): {
  band: ZenScoreBand;
  labelEn: string;
  labelHi: string;
} {
  if (score >= 85) return { band: 'excellent', labelEn: 'Excellent', labelHi: 'उत्कृष्ट' };
  if (score >= 70) return { band: 'good', labelEn: 'Good', labelHi: 'अच्छा' };
  if (score >= 50) return { band: 'needs_attention', labelEn: 'Needs attention', labelHi: 'ध्यान आवश्यक' };
  return { band: 'review_recommended', labelEn: 'Review recommended', labelHi: 'समीक्षा अनुशंसित' };
}

function getMonthRangeIst(year: number, month1Based: number): {
  monthKey: string;
  label: string;
  startStr: string;
  endStr: string;
} {
  const lastDay = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  const mm = String(month1Based).padStart(2, '0');
  const startStr = `${year}-${mm}-01`;
  const endStr = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return {
    monthKey: `${year}-${mm}`,
    label: `${months[month1Based - 1] || mm} '${String(year).slice(-2)}`,
    startStr,
    endStr,
  };
}

function computeSingleMonthZenScore(
  params: ZenScoreParams,
  startStr: string,
  endStr: string,
  refDate: Date
): {
  status: ZenScoreStatus;
  score: number | null;
  dataCoveragePercent: number;
  categories: ZenScoreCategory[];
  checklist: ZenScoreChecklistItem[];
} {
  const weights = params.weights || DEFAULT_ZENSCORE_WEIGHTS;
  const dateBounds = resolveZenShieldDateRange('custom', startStr, endStr, refDate);
  const summary = computeZenShieldSummary({
    ...params,
    dateBounds,
    referenceDate: refDate,
  });

  const avail = summary.availability;
  const coreDatasetsOk = avail.sales && avail.customers && avail.batches && avail.operatingExpenses;

  // Check data coverage strictly across active modules
  const availableCount = [
    avail.sales,
    avail.customers,
    avail.suppliers,
    avail.batches,
    avail.returns,
    avail.purchases,
    avail.inventoryAdjustments,
    avail.stockMovements,
    avail.operatingExpenses,
  ].filter(Boolean).length;
  const dataCoveragePercent = Math.round((availableCount / 9) * 100);

  if (params.hasGlobalSyncError || !coreDatasetsOk) {
    return {
      status: 'unavailable',
      score: null,
      dataCoveragePercent,
      categories: [],
      checklist: [],
    };
  }

  // Exclude any month strictly before the pharmacy was created (IST)
  const pharmacyCreatedMs =
    params.pharmacy?.createdAt ? Date.parse(String(params.pharmacy.createdAt)) : NaN;
  if (Number.isFinite(pharmacyCreatedMs)) {
    const createdIstMonth = getKolkataDateString(new Date(pharmacyCreatedMs)).slice(0, 7);
    const targetMonth = startStr.slice(0, 7);
    if (targetMonth < createdIstMonth) {
      return {
        status: 'insufficient_data',
        score: null,
        dataCoveragePercent,
        categories: [],
        checklist: [],
      };
    }
  }

  // Require real operational records dated within THIS month before awarding any score
  const activeRecordsCount =
    summary.totalSoldLinesCount +
    params.customers.length +
    params.suppliers.length +
    (params.batches?.length || 0) +
    summary.operatingExpenseCount;

  const hasMonthActivity =
    summary.totalSoldLinesCount > 0 || summary.operatingExpenseCount > 0;
  const hasEnoughRecords =
    hasMonthActivity && activeRecordsCount >= 3;

  if (!hasEnoughRecords) {
    return {
      status: 'insufficient_data',
      score: null,
      dataCoveragePercent,
      categories: [],
      checklist: [],
    };
  }

  const checklist: ZenScoreChecklistItem[] = [];

  // ── 1. Financial record completeness (25 pts) ────────────────────────────
  // Checks cost completeness on sold lines + valuation completeness on write-offs & stock exposure
  let cat1Score = weights.financialCompleteness;
  const soldLines = summary.totalSoldLinesCount;
  const missingCostLines = summary.missingCostLinesCount;
  if (soldLines > 0) {
    const costCompletenessRatio = (soldLines - missingCostLines) / soldLines;
    cat1Score = Math.round(weights.financialCompleteness * clamp(costCompletenessRatio, 0, 1));
  }
  const unvaluedPenalty = Math.min(8, (summary.unvaluedWriteOffCount + summary.unvaluedExposureBatchesCount) * 2);
  cat1Score = clamp(cat1Score - unvaluedPenalty, 0, weights.financialCompleteness);

  if (missingCostLines > 0 || summary.unvaluedWriteOffCount > 0 || summary.unvaluedExposureBatchesCount > 0) {
    checklist.push({
      id: 'complete_cost_records',
      priority: missingCostLines > 5 ? 'high' : 'medium',
      titleEn: 'Complete missing purchase cost records',
      titleHi: 'अनुपलब्ध खरीद लागत रिकॉर्ड पूरे करें',
      descEn: `${missingCostLines} sold line(s) and ${summary.unvaluedWriteOffCount + summary.unvaluedExposureBatchesCount} write-off/exposure batch(es) lack purchase cost.`,
      descHi: `${missingCostLines} बिक्री लाइनों और ${summary.unvaluedWriteOffCount + summary.unvaluedExposureBatchesCount} राइट-ऑफ/एक्सपोजर बैचों में खरीद लागत दर्ज नहीं है।`,
      actionLabelEn: 'Review Inventory',
      actionLabelHi: 'इन्वेंट्री देखें',
      actionPath: '/inventory',
    });
  }

  // ── 2. Receivables management (20 pts) ───────────────────────────────────
  // Measures share of receivables that are NOT overdue (never penalizes low revenue or zero credit!)
  let cat2Score = weights.receivablesManagement;
  const totalRec = summary.receivablesPaise ?? 0;
  const overdueRec = summary.overdueReceivablesPaise ?? 0;
  if (totalRec > 0) {
    const onTimeRatio = clamp((totalRec - overdueRec) / totalRec, 0, 1);
    cat2Score = Math.round(weights.receivablesManagement * onTimeRatio);
  }
  if (overdueRec > 0) {
    checklist.push({
      id: 'review_overdue_balances',
      priority: overdueRec > totalRec * 0.4 ? 'high' : 'medium',
      titleEn: 'Review overdue customer balances',
      titleHi: 'अवधि से अधिक बकाया ग्राहक खातों की समीक्षा करें',
      descEn: `${summary.overdueCustomersCount} customer account(s) have overdue balances past their credit period.`,
      descHi: `${summary.overdueCustomersCount} ग्राहक खातों पर नियत अवधि से अधिक बकाया राशि है।`,
      actionLabelEn: 'Open Udhaar List',
      actionLabelHi: 'उधार सूची खोलें',
      actionPath: '/sales?tab=customers&filter=overdue',
    });
  }

  // ── 3. Accounting reconciliation (20 pts) ────────────────────────────────
  // Deducts for unresolved discrepancies, pending return inspections, unallocated receipts, ledger variances, draft POs
  let cat3Score = weights.accountingReconciliation;
  const reconIssues =
    (summary.discrepanciesCount ?? 0) +
    summary.pendingInspectionsCount +
    summary.unallocatedPaymentsCount +
    summary.customerLedgerVarianceCount +
    summary.supplierLedgerVarianceCount +
    summary.draftPurchasesCount;
  const reconPenalty = Math.min(weights.accountingReconciliation, reconIssues * 4);
  cat3Score = clamp(cat3Score - reconPenalty, 0, weights.accountingReconciliation);

  if (reconIssues > 0) {
    checklist.push({
      id: 'reconcile_discrepancies',
      priority: (summary.discrepanciesCount ?? 0) > 0 || summary.customerLedgerVarianceCount > 0 ? 'high' : 'medium',
      titleEn: 'Reconcile recorded discrepancies',
      titleHi: 'दर्ज किए गए खाता व स्टॉक अंतर का मिलान करें',
      descEn: `${reconIssues} unreconciled item(s) across stock mismatches, return inspections, unallocated payments, ledger variances, or draft purchases.`,
      descHi: `स्टॉक अंतर, लंबित रिटर्न जांच, अव्यवस्थित भुगतान, खाता अंतर या ड्राफ्ट खरीद में कुल ${reconIssues} असमायोजित मदें हैं।`,
      actionLabelEn: 'Open Attention Centre',
      actionLabelHi: 'अटेंशन सेंटर खोलें',
      actionPath: '/zenshield?tab=attention',
    });
  }

  // ── 4. Expense record completeness (15 pts) ──────────────────────────────
  // Rewards well-documented expenses (description, vendor/reference, date) — never penalizes legitimate expense amounts!
  let cat4Score = weights.expenseCompleteness;
  const monthActiveExpenses = (params.expenses || []).filter((e) => {
    if (e.status === 'voided') return false;
    const d = e.expenseDate || e.createdAt.slice(0, 10);
    return d >= startStr && d <= endStr;
  });
  let incompleteExpenseCount = 0;
  if (monthActiveExpenses.length > 0) {
    let completeCount = 0;
    for (const e of monthActiveExpenses) {
      const hasDesc = Boolean(e.description && e.description.trim().length >= 3);
      const hasDate = Boolean(e.expenseDate && /^\d{4}-\d{2}-\d{2}$/.test(e.expenseDate));
      const hasMode = Boolean(e.paymentMode);
      if (hasDesc && hasDate && hasMode) completeCount += 1;
      else incompleteExpenseCount += 1;
    }
    cat4Score = Math.round(weights.expenseCompleteness * (completeCount / monthActiveExpenses.length));
  }
  if (incompleteExpenseCount > 0) {
    checklist.push({
      id: 'verify_expense_docs',
      priority: 'low',
      titleEn: 'Verify expense documentation',
      titleHi: 'खर्च वाउचर विवरण सत्यापित करें',
      descEn: `${incompleteExpenseCount} expense record(s) are missing a clear description, valid IST date, or payment mode.`,
      descHi: `${incompleteExpenseCount} खर्च प्रविष्टियों में स्पष्ट विवरण, सही तारीख या भुगतान माध्यम अधूरा है।`,
      actionLabelEn: 'Open Expenses',
      actionLabelHi: 'खर्च देखें',
      actionPath: '/reports?tab=pnl_cash',
    });
  }

  // ── 5. Business data consistency (20 pts) ────────────────────────────────
  // Checks store compliance profile, phone/name quality on customers/suppliers, expired active stock handling
  let cat5Score = weights.dataConsistency;
  const missingProfileFields: string[] = [];
  if (params.pharmacy) {
    if (!params.pharmacy.addressLine?.trim()) missingProfileFields.push('address');
    if (!params.pharmacy.phone?.trim()) missingProfileFields.push('phone');
    if (!params.pharmacy.gstin?.trim()) missingProfileFields.push('GSTIN');
    if (!params.pharmacy.drugLicenceNo?.trim()) missingProfileFields.push('Drug Licence');
  }
  const profilePenalty = Math.min(8, missingProfileFields.length * 2);

  let badPartyCount = 0;
  for (const c of params.customers) {
    if (c.status === 'archived') continue;
    if (!c.name?.trim() || !c.phone?.trim()) badPartyCount += 1;
  }
  for (const s of params.suppliers) {
    if (s.status === 'archived') continue;
    if (!s.name?.trim()) badPartyCount += 1;
  }
  const partyPenalty = Math.min(6, badPartyCount * 2);
  const expiredActivePenalty = summary.expiredOnHandExposurePaise > 0 ? 6 : 0;
  cat5Score = clamp(
    cat5Score - profilePenalty - partyPenalty - expiredActivePenalty,
    0,
    weights.dataConsistency
  );

  if (missingProfileFields.length > 0 || badPartyCount > 0) {
    checklist.push({
      id: 'review_account_info',
      priority: 'low',
      titleEn: 'Review incomplete account information',
      titleHi: 'अधूरी खाता जानकारी की समीक्षा करें',
      descEn: `${missingProfileFields.length > 0 ? `Store missing: ${missingProfileFields.join(', ')}. ` : ''}${badPartyCount > 0 ? `${badPartyCount} party record(s) missing name or phone.` : ''}`.trim(),
      descHi: `${missingProfileFields.length > 0 ? `स्टोर में अनुपलब्ध: ${missingProfileFields.join(', ')}। ` : ''}${badPartyCount > 0 ? `${badPartyCount} पार्टी रिकॉर्ड में नाम या फ़ोन अधूरा है।` : ''}`.trim(),
      actionLabelEn: 'Update Settings',
      actionLabelHi: 'सेटिंग्स अपडेट करें',
      actionPath: '/settings',
    });
  }

  const categories: ZenScoreCategory[] = [
    {
      id: 'financial_completeness',
      labelEn: 'Financial record completeness',
      labelHi: 'वित्तीय रिकॉर्ड पूर्णता',
      score: cat1Score,
      maxScore: weights.financialCompleteness,
      formulaEn: 'Weighted % of sold lines with verified positive purchase cost minus 2 pts per unvalued write-off/exposure batch (max −8).',
      formulaHi: 'सत्यापित खरीद लागत वाली बिक्री लाइनों का प्रतिशत minus प्रत्येक अ-मूल्यांकित बैच पर 2 अंक (अधिकतम −8)।',
      detailEn:
        soldLines > 0
          ? `${soldLines - missingCostLines}/${soldLines} sold lines cost-verified`
          : 'No sold lines in period — awaiting billing cost data',
      detailHi:
        soldLines > 0
          ? `${soldLines - missingCostLines}/${soldLines} बिक्री लाइनों की लागत सत्यापित`
          : 'अवधि में कोई बिक्री लाइन नहीं',
      available: avail.sales && avail.batches,
    },
    {
      id: 'receivables_management',
      labelEn: 'Receivables management',
      labelHi: 'बकाया (उधार) प्रबंधन',
      score: cat2Score,
      maxScore: weights.receivablesManagement,
      formulaEn: 'Share of active customer credit that is within its due period (total − overdue) ÷ total. Zero credit scores full points.',
      formulaHi: 'नियत अवधि के भीतर ग्राहक उधार का अनुपात (कुल − ओवरड्यू) ÷ कुल।',
      detailEn:
        totalRec > 0
          ? `${Math.round(clamp((totalRec - overdueRec) / totalRec, 0, 1) * 100)}% of receivables within credit period`
          : 'No overdue customer credit balances',
      detailHi:
        totalRec > 0
          ? `${Math.round(clamp((totalRec - overdueRec) / totalRec, 0, 1) * 100)}% उधार समय-सीमा के भीतर`
          : 'कोई ओवरड्यू ग्राहक बकाया नहीं',
      available: avail.customers && avail.sales,
    },
    {
      id: 'accounting_reconciliation',
      labelEn: 'Accounting reconciliation',
      labelHi: 'खाता और स्टॉक मिलान',
      score: cat3Score,
      maxScore: weights.accountingReconciliation,
      formulaEn: 'Starts at 20 pts; subtracts 4 pts per unresolved discrepancy, pending return inspection, unallocated receipt, ledger variance, or unposted purchase draft.',
      formulaHi: '20 अंकों से शुरू; प्रत्येक असमायोजित अंतर, लंबित जांच, अव्यवस्थित भुगतान या ड्राफ्ट खरीद पर 4 अंक कम।',
      detailEn:
        reconIssues === 0
          ? 'All checked ledgers and stock counts are reconciled'
          : `${reconIssues} unresolved reconciliation item(s)`,
      detailHi:
        reconIssues === 0
          ? 'सभी जाँचे गए खाते और स्टॉक मिलान सही हैं'
          : `${reconIssues} असमायोजित मिलान मदें`,
      available: avail.returns && avail.customerPayments && avail.purchases && avail.stockMovements,
    },
    {
      id: 'expense_completeness',
      labelEn: 'Expense record completeness',
      labelHi: 'खर्च रिकॉर्ड पूर्णता',
      score: cat4Score,
      maxScore: weights.expenseCompleteness,
      formulaEn: '% of active expense vouchers with clear description, valid IST date, and payment mode. Expense amount itself is never penalized.',
      formulaHi: 'स्पष्ट विवरण, सही IST तारीख और भुगतान माध्यम वाले सक्रिय खर्च वाउचर का प्रतिशत। खर्च की राशि पर कोई कटौती नहीं।',
      detailEn:
        monthActiveExpenses.length > 0
          ? `${monthActiveExpenses.length - incompleteExpenseCount}/${monthActiveExpenses.length} expense vouchers complete`
          : 'No active expenses logged in period',
      detailHi:
        monthActiveExpenses.length > 0
          ? `${monthActiveExpenses.length - incompleteExpenseCount}/${monthActiveExpenses.length} खर्च वाउचर पूर्ण`
          : 'इस अवधि में कोई सक्रिय खर्च दर्ज नहीं',
      available: avail.operatingExpenses,
    },
    {
      id: 'data_consistency',
      labelEn: 'Business data consistency',
      labelHi: 'व्यवसाय डेटा एकरूपता',
      score: cat5Score,
      maxScore: weights.dataConsistency,
      formulaEn: 'Checks pharmacy profile fields (−2 each, max −8), customer/supplier completeness (−2 each, max −6), and active expired stock handling (−6 if active expired stock remains on hand).',
      formulaHi: 'स्टोर प्रोफ़ाइल विवरण (−2 प्रत्येक, अधिकतम −8), पार्टी रिकॉर्ड पूर्णता (−2 प्रत्येक, अधिकतम −6), और एक्सपायर्ड स्टॉक प्रबंधन (−6 यदि सक्रिय एक्सपायर्ड स्टॉक बाकी हो)।',
      detailEn:
        missingProfileFields.length === 0 && badPartyCount === 0 && expiredActivePenalty === 0
          ? 'Profile, party records, and expiry statuses look consistent'
          : `${missingProfileFields.length} missing store field(s) · ${badPartyCount} incomplete party record(s)${expiredActivePenalty > 0 ? ' · Expired active stock on hand' : ''}`,
      detailHi:
        missingProfileFields.length === 0 && badPartyCount === 0 && expiredActivePenalty === 0
          ? 'प्रोफ़ाइल, पार्टी रिकॉर्ड और एक्सपायरी स्थिति एकरूप हैं'
          : `${missingProfileFields.length} अधूरे स्टोर विवरण · ${badPartyCount} अधूरे पार्टी रिकॉर्ड${expiredActivePenalty > 0 ? ' · एक्सपायर्ड स्टॉक मौजूद' : ''}`,
      available: true,
    },
  ];

  const totalScore = clamp(
    Math.round(categories.reduce((acc, c) => acc + (c.score ?? 0), 0)),
    0,
    100
  );

  const prioOrder = { high: 0, medium: 1, low: 2 };
  checklist.sort((a, b) => prioOrder[a.priority] - prioOrder[b.priority]);

  return {
    status: 'ready',
    score: totalScore,
    dataCoveragePercent,
    categories,
    checklist,
  };
}

export function computeZenScore(params: ZenScoreParams): ZenScoreResult {
  const referenceDate = params.referenceDate || new Date();
  const kNow = new Date(referenceDate.getTime() + KOLKATA_OFFSET_MS);
  const curYear = kNow.getUTCFullYear();
  const curMonth = kNow.getUTCMonth() + 1;

  const currentRange = getMonthRangeIst(curYear, curMonth);
  const current = computeSingleMonthZenScore(params, currentRange.startStr, currentRange.endStr, referenceDate);

  // Build 4-month historical trend (oldest -> newest)
  const trend: ZenScoreTrendPoint[] = [];
  for (let offset = 3; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(curYear, curMonth - 1 - offset, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const range = getMonthRangeIst(y, m);
    if (offset === 0) {
      trend.push({
        monthKey: range.monthKey,
        label: range.label,
        score: current.score,
        status: current.status,
      });
    } else {
      const mEndRef = new Date(
        Date.UTC(y, m - 1, new Date(Date.UTC(y, m, 0)).getUTCDate(), 23, 59, 59) - KOLKATA_OFFSET_MS
      );
      const past = computeSingleMonthZenScore(params, range.startStr, range.endStr, mEndRef);
      trend.push({
        monthKey: range.monthKey,
        label: range.label,
        score: past.score,
        status: past.status,
      });
    }
  }

  const prevTrend = trend.length >= 2 ? trend[trend.length - 2] : null;
  const previousMonthScore = prevTrend?.status === 'ready' ? prevTrend.score : null;
  const scoreDelta =
    current.status === 'ready' && current.score !== null && previousMonthScore !== null
      ? current.score - previousMonthScore
      : null;

  let deltaExplanationEn = 'No previous-month score available yet for comparison.';
  let deltaExplanationHi = 'तुलना के लिए पिछले महीने का ZenScore अभी उपलब्ध नहीं है।';
  if (scoreDelta !== null) {
    if (scoreDelta > 0) {
      deltaExplanationEn = `Improved by +${scoreDelta} points compared with ${prevTrend?.label}. Higher scores reflect cleaner reconciliation and record completeness.`;
      deltaExplanationHi = `${prevTrend?.label} की तुलना में +${scoreDelta} अंक का सुधार। अधिक स्कोर बेहतर रिकॉर्ड पूर्णता और मिलान को दर्शाता है।`;
    } else if (scoreDelta < 0) {
      deltaExplanationEn = `Decreased by ${scoreDelta} points compared with ${prevTrend?.label}. Review the improvement checklist below to spot open discrepancies or missing costs.`;
      deltaExplanationHi = `${prevTrend?.label} की तुलना में ${scoreDelta} अंक की कमी। खुले अंतर या अधूरी लागत देखने के लिए नीचे सुधार सूची देखें।`;
    } else {
      deltaExplanationEn = `Unchanged from ${prevTrend?.label} (${previousMonthScore}/100).`;
      deltaExplanationHi = `${prevTrend?.label} (${previousMonthScore}/100) के समान।`;
    }
  }

  const bandInfo = current.score !== null ? classifyBand(current.score) : null;

  return {
    status: current.status,
    score: current.score,
    band: bandInfo?.band ?? null,
    bandLabelEn: bandInfo?.labelEn ?? null,
    bandLabelHi: bandInfo?.labelHi ?? null,
    previousMonthScore,
    scoreDelta,
    deltaExplanationEn,
    deltaExplanationHi,
    dataCoveragePercent: current.dataCoveragePercent,
    categories: current.categories,
    trend,
    checklist: current.checklist,
    insufficientDataMessageEn:
      'ZenScore will become available when sufficient business records are available.',
    insufficientDataMessageHi:
      'पर्याप्त व्यावसायिक रिकॉर्ड उपलब्ध होने पर ZenScore दिखाया जाएगा।',
    disclaimerEn:
      'Internal administrative indicator for the pharmacy owner only. Not a credit rating, lending assessment, predictive forecast, industry benchmark, or medical score.',
    disclaimerHi:
      'यह केवल फ़ार्मेसी स्वामी के लिए आंतरिक प्रशासनिक संकेतक है। यह क्रेडिट रेटिंग, ऋण मूल्यांकन, भविष्यवाणी, उद्योग बेंचमार्क या मेडिकल स्कोर नहीं है।',
  };
}
