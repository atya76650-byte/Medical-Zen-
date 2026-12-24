import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  CheckCircle2,
  HelpCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { usePharmacy } from '../services/store.tsx';
import {
  computeZenShieldSummary,
  resolveZenShieldDateRange,
  type ZenShieldAttentionTask,
  type ZenShieldDatePreset,
} from '../domain/zenshield.ts';
import { formatPaise, getKolkataDateString } from '../domain/rules.ts';
import { PageHeader } from '../components/ui/Primitives.tsx';
import { AccessibleDialog } from '../components/common/AccessibleDialog.tsx';
import { ZenShieldMetricCard } from '../components/zenshield/ZenShieldMetricCard.tsx';
import { ZenShieldTrendChart } from '../components/zenshield/ZenShieldTrendChart.tsx';
import { ZenPulsePanel } from '../components/zenshield/ZenPulsePanel.tsx';
import { ZenScorePanel } from '../components/zenshield/ZenScorePanel.tsx';
import { MonthlyValueReportPanel } from '../components/zenshield/MonthlyValueReportPanel.tsx';
import { buildZenPulseBriefing, getYesterdayIstDateString } from '../domain/zenpulse.ts';
import { computeZenScore } from '../domain/zenscore.ts';
import { buildMonthlyValueReport } from '../domain/monthlyValueReport.ts';

type ZenShieldTab =
  | 'overview'
  | 'zenpulse'
  | 'zenscore'
  | 'exposure'
  | 'attention'
  | 'monthly_report';
type TaskStatus = 'dismissed' | 'resolved';

interface StoredTaskState {
  status: TaskStatus;
  fingerprint: string;
  updatedAt: string;
}

const EXPENSE_CATEGORY_LABELS: Record<string, string> = {
  rent: 'Rent & Lease',
  salaries: 'Salaries & Wages',
  utilities: 'Electricity & Utilities',
  logistics: 'Freight & Logistics',
  maintenance: 'Store Maintenance',
  software: 'Software & Subscriptions',
  marketing: 'Local Marketing',
  misc: 'Miscellaneous',
};

const EXPLAINERS: Record<string, { title: string; formula: string; notes: string }> = {
  receivables: {
    title: 'Outstanding Customer Receivables',
    formula: 'Sum of positive creditBalancePaise across active customer profiles.',
    notes:
      'Receivables represent money owed to the pharmacy by customers on Udhaar. They are tracked separately from confirmed losses and are never double-counted as write-offs.',
  },
  overdue_receivables: {
    title: 'Overdue Customer Credit',
    formula:
      'Remaining unpaid credit on invoices past creditDueDate (or customer credit period in Asia/Kolkata).',
    notes:
      'When a legacy balance exists without individual unpaid invoice records, ZenShield falls back to checking whether last activity is older than the customer credit period and flags that clearly.',
  },
  supplier_credits: {
    title: 'Supplier Credits & Payables',
    formula:
      'Credits: absolute sum of negative payableBalancePaise owed by suppliers. Payables: positive balances owed to suppliers.',
    notes:
      'Debit notes raised from purchase returns within the selected date window are shown alongside live advance credits so you can adjust them against future supplier invoices.',
  },
  revenue: {
    title: 'Net Revenue (After Returns)',
    formula: 'Completed billed sales total minus sales return credit notes in the selected IST window.',
    notes:
      'Cancelled invoices are excluded completely. General item returns recorded within the window are also subtracted.',
  },
  gross_profit: {
    title: 'Gross Profit (Cost-Verified Only)',
    formula:
      'Ex-tax revenue minus purchase cost snapshot (or batch purchase cost) for sold lines with reliable positive cost data.',
    notes:
      'ZenShield never invents assumed margins or fallback cost percentages. Lines missing purchase cost are excluded and reported under Missing Purchase Cost Information.',
  },
  cash_collection: {
    title: 'Net Cash & Digital Collection',
    formula:
      'Upfront POS tenders collected + customer Udhaar repayments − repayment reversals − non-credit sales refunds.',
    notes:
      'Credit-adjustment returns do not reduce cash collected because no cash left the counter. Reversed repayments are subtracted on their reversal date.',
  },
  operating_expenses: {
    title: 'Operating Expenses',
    formula: 'Sum of active (non-voided) operating expense vouchers dated within the selected IST window.',
    notes:
      'Normal business expenses such as rent, salaries, and utilities are never classified as financial losses.',
  },
  write_offs: {
    title: 'Recorded Inventory Write-Offs',
    formula:
      'Absolute quantityDelta × batch purchasePricePaise for expired, damaged, recalled, or lost stock adjustments, plus explicitly written-off customer returns.',
    notes:
      'ZenShield never assigns arbitrary placeholder unit prices. Any adjustment whose batch lacks purchase cost is counted as unvalued rather than estimated.',
  },
  estimated_exposure: {
    title: 'Estimated Financial Exposure',
    formula:
      'Unsold active expired batches on hand + quarantined inventory, each valued at actual batch purchasePricePaise.',
    notes:
      'This represents stock at risk that has not yet been formally written off or returned to a supplier. It is never added to Confirmed Financial Losses or mixed with customer receivables.',
  },
  discrepancies: {
    title: 'Unresolved Accounting & Stock Discrepancies',
    formula:
      'Physical count mismatch adjustments in period + live batch-to-movement ledger mismatches.',
    notes:
      'Review and resolve discrepancies inside Inventory audit records so stock valuation stays accurate.',
  },
  recovered: {
    title: 'Recovered Amounts',
    formula:
      'Net customer Udhaar repayments (repayments minus reversals) + supplier purchase return debit notes in period.',
    notes:
      'Reported separately from regular POS counter sales to prevent double counting recovered balances as new sales.',
  },
};

function getTaskStorageKey(pharmacyId: string | undefined): string {
  return `mz_zenshield_tasks_${pharmacyId || 'default'}`;
}

function loadStoredTaskStates(pharmacyId: string | undefined): Record<string, StoredTaskState> {
  if (typeof window === 'undefined' || !pharmacyId) return {};
  try {
    const raw = window.localStorage.getItem(getTaskStorageKey(pharmacyId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredTaskState>) : {};
  } catch {
    return {};
  }
}

function saveStoredTaskStates(
  pharmacyId: string | undefined,
  states: Record<string, StoredTaskState>
): void {
  if (typeof window === 'undefined' || !pharmacyId) return;
  try {
    window.localStorage.setItem(getTaskStorageKey(pharmacyId), JSON.stringify(states));
  } catch {
    // Ignore storage quota errors
  }
}

export const ZenShieldPage: React.FC = () => {
  const {
    currentPharmacy,
    pharmacySettings,
    branches,
    selectedBranchId,
    products,
    batches,
    sales,
    purchases,
    customers,
    customerPayments,
    customerLedger,
    suppliers,
    supplierPayments,
    supplierLedger,
    returns,
    generalItemReturns,
    inventoryAdjustments,
    stockMovements,
    operatingExpenses,
    collectionStates,
    syncError,
    lastSyncedAt,
    retrySync,
  } = usePharmacy();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const validTabs: ZenShieldTab[] = [
    'overview',
    'zenpulse',
    'zenscore',
    'exposure',
    'attention',
    'monthly_report',
  ];
  const initialTab = searchParams.get('tab') as ZenShieldTab | null;
  const [activeTab, setActiveTabState] = useState<ZenShieldTab>(
    initialTab && validTabs.includes(initialTab) ? initialTab : 'overview'
  );

  useEffect(() => {
    const tabParam = searchParams.get('tab') as ZenShieldTab | null;
    if (tabParam && validTabs.includes(tabParam)) {
      setActiveTabState(tabParam);
    }
  }, [searchParams]);

  const setActiveTab = (tab: ZenShieldTab) => {
    setActiveTabState(tab);
    const next = new URLSearchParams(searchParams);
    if (tab === 'overview') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  const todayIst = useMemo(() => getKolkataDateString(), []);
  const currentMonthKey = todayIst.slice(0, 7);
  const [pulseDateIst, setPulseDateIst] = useState<string>(() => getYesterdayIstDateString());
  const [reportMonthKey, setReportMonthKey] = useState<string>(currentMonthKey);
  const [isOffline, setIsOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && !navigator.onLine
  );
  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const [datePreset, setDatePreset] = useState<ZenShieldDatePreset>('30days');
  const [customStart, setCustomStart] = useState<string>(() => {
    const d = new Date(Date.now() - 29 * 86_400_000);
    return getKolkataDateString(d);
  });
  const [customEnd, setCustomEnd] = useState<string>(todayIst);
  const [selectedExplainer, setSelectedExplainer] = useState<string | null>(null);
  const [taskFilter, setTaskFilter] = useState<'open' | 'all' | 'closed'>('open');
  const [taskStates, setTaskStates] = useState<Record<string, StoredTaskState>>(() =>
    loadStoredTaskStates(currentPharmacy?.pharmacyId)
  );

  useEffect(() => {
    setTaskStates(loadStoredTaskStates(currentPharmacy?.pharmacyId));
  }, [currentPharmacy?.pharmacyId]);

  const defaultBranchId =
    pharmacySettings?.defaultBranchId || branches.find((b) => b.isDefault)?.branchId || null;

  const dateBounds = useMemo(
    () => resolveZenShieldDateRange(datePreset, customStart, customEnd),
    [datePreset, customStart, customEnd]
  );

  const summary = useMemo(
    () =>
      computeZenShieldSummary({
        pharmacy: currentPharmacy,
        pharmacySettings,
        products,
        batches,
        sales,
        purchases,
        customers,
        customerPayments,
        customerLedger,
        suppliers,
        supplierPayments,
        supplierLedger,
        returns,
        generalItemReturns,
        adjustments: inventoryAdjustments,
        movements: stockMovements,
        expenses: operatingExpenses,
        branchId: selectedBranchId,
        defaultBranchId,
        dateBounds,
        collectionStates,
        hasGlobalSyncError: Boolean(syncError),
      }),
    [
      currentPharmacy,
      pharmacySettings,
      products,
      batches,
      sales,
      purchases,
      customers,
      customerPayments,
      customerLedger,
      suppliers,
      supplierPayments,
      supplierLedger,
      returns,
      generalItemReturns,
      inventoryAdjustments,
      stockMovements,
      operatingExpenses,
      selectedBranchId,
      defaultBranchId,
      dateBounds,
      collectionStates,
      syncError,
    ]
  );

  const zenPulseBriefing = useMemo(
    () =>
      buildZenPulseBriefing({
        pharmacy: currentPharmacy,
        pharmacySettings,
        products,
        batches,
        sales,
        purchases,
        customers,
        customerPayments,
        customerLedger,
        suppliers,
        supplierPayments,
        supplierLedger,
        returns,
        generalItemReturns,
        adjustments: inventoryAdjustments,
        movements: stockMovements,
        expenses: operatingExpenses,
        branchId: selectedBranchId,
        defaultBranchId,
        collectionStates,
        hasGlobalSyncError: Boolean(syncError),
        isOffline,
        selectedDateIst: pulseDateIst,
      }),
    [
      currentPharmacy,
      pharmacySettings,
      products,
      batches,
      sales,
      purchases,
      customers,
      customerPayments,
      customerLedger,
      suppliers,
      supplierPayments,
      supplierLedger,
      returns,
      generalItemReturns,
      inventoryAdjustments,
      stockMovements,
      operatingExpenses,
      selectedBranchId,
      defaultBranchId,
      collectionStates,
      syncError,
      isOffline,
      pulseDateIst,
    ]
  );

  const zenScoreResult = useMemo(
    () =>
      computeZenScore({
        pharmacy: currentPharmacy,
        pharmacySettings,
        products,
        batches,
        sales,
        purchases,
        customers,
        customerPayments,
        customerLedger,
        suppliers,
        supplierPayments,
        supplierLedger,
        returns,
        generalItemReturns,
        adjustments: inventoryAdjustments,
        movements: stockMovements,
        expenses: operatingExpenses,
        branchId: selectedBranchId,
        defaultBranchId,
        collectionStates,
        hasGlobalSyncError: Boolean(syncError),
      }),
    [
      currentPharmacy,
      pharmacySettings,
      products,
      batches,
      sales,
      purchases,
      customers,
      customerPayments,
      customerLedger,
      suppliers,
      supplierPayments,
      supplierLedger,
      returns,
      generalItemReturns,
      inventoryAdjustments,
      stockMovements,
      operatingExpenses,
      selectedBranchId,
      defaultBranchId,
      collectionStates,
      syncError,
    ]
  );

  const resolvedTaskCount = useMemo(
    () => Object.values(taskStates).filter((t) => t.status === 'resolved').length,
    [taskStates]
  );
  const resolvedDiscrepancyCount = useMemo(
    () =>
      taskStates.inventory_discrepancies?.status === 'resolved' ? 1 : 0,
    [taskStates]
  );

  const monthlyValueReport = useMemo(
    () =>
      buildMonthlyValueReport({
        monthKey: reportMonthKey,
        pharmacy: currentPharmacy,
        pharmacySettings,
        products,
        batches,
        sales,
        purchases,
        customers,
        customerPayments,
        customerLedger,
        suppliers,
        supplierPayments,
        supplierLedger,
        returns,
        generalItemReturns,
        adjustments: inventoryAdjustments,
        movements: stockMovements,
        expenses: operatingExpenses,
        branchId: selectedBranchId,
        defaultBranchId,
        collectionStates,
        hasGlobalSyncError: Boolean(syncError),
        completedAdminTaskCount: resolvedTaskCount,
        resolvedDiscrepancyCount,
      }),
    [
      reportMonthKey,
      currentPharmacy,
      pharmacySettings,
      products,
      batches,
      sales,
      purchases,
      customers,
      customerPayments,
      customerLedger,
      suppliers,
      supplierPayments,
      supplierLedger,
      returns,
      generalItemReturns,
      inventoryAdjustments,
      stockMovements,
      operatingExpenses,
      selectedBranchId,
      defaultBranchId,
      collectionStates,
      syncError,
      resolvedTaskCount,
      resolvedDiscrepancyCount,
    ]
  );

  const lastSyncLabel = useMemo(() => {
    if (!lastSyncedAt) return 'Pending sync';
    const ms = Date.parse(lastSyncedAt);
    if (!Number.isFinite(ms)) return 'Pending sync';
    return new Date(ms).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }, [lastSyncedAt]);

  const getEffectiveTaskStatus = (task: ZenShieldAttentionTask): TaskStatus | 'open' => {
    const stored = taskStates[task.id];
    if (!stored) return 'open';
    // Reopen automatically if the underlying count or balance changed
    if (stored.fingerprint !== task.fingerprint) return 'open';
    return stored.status;
  };

  const updateTaskStatus = (task: ZenShieldAttentionTask, nextStatus: TaskStatus | 'open') => {
    setTaskStates((prev) => {
      const updated = { ...prev };
      if (nextStatus === 'open') {
        delete updated[task.id];
      } else {
        updated[task.id] = {
          status: nextStatus,
          fingerprint: task.fingerprint,
          updatedAt: new Date().toISOString(),
        };
      }
      saveStoredTaskStates(currentPharmacy?.pharmacyId, updated);
      return updated;
    });
  };

  const openAttentionCount = useMemo(
    () => summary.attentionTasks.filter((t) => getEffectiveTaskStatus(t) === 'open').length,
    [summary.attentionTasks, taskStates]
  );

  const filteredTasks = useMemo(
    () =>
      summary.attentionTasks.filter((task) => {
        const status = getEffectiveTaskStatus(task);
        if (taskFilter === 'open') return status === 'open';
        if (taskFilter === 'closed') return status !== 'open';
        return true;
      }),
    [summary.attentionTasks, taskStates, taskFilter]
  );

  const anyCollectionUnavailable = useMemo(
    () => Object.values(summary.availability).some((ok) => !ok),
    [summary.availability]
  );

  const activeExplainer = selectedExplainer ? EXPLAINERS[selectedExplainer] : null;

  const presets: Array<{ id: ZenShieldDatePreset; label: string }> = [
    { id: '7days', label: '7D' },
    { id: '30days', label: '30D' },
    { id: 'month', label: 'This Month' },
    { id: 'fytd', label: 'FYTD' },
    { id: 'custom', label: 'Custom' },
  ];

  const grossProfitSubtitle = useMemo(() => {
    if (summary.costCoverageStatus === 'no_sales') return 'No completed sales in selected period';
    if (summary.costCoverageStatus === 'unavailable') {
      return 'Cost data missing on sold lines — not estimated';
    }
    const marginText =
      summary.grossMarginPercent !== null ? `${summary.grossMarginPercent}% margin` : '';
    if (summary.costCoverageStatus === 'partial') {
      return `${marginText ? `${marginText} · ` : ''}Partial (${summary.missingCostLinesCount} line${summary.missingCostLinesCount === 1 ? '' : 's'} lack cost)`;
    }
    return marginText ? `${marginText} · Verified batch cost` : 'Verified batch cost';
  }, [summary]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-5">
      <PageHeader
        title="ZenShield Financial Intelligence"
        subtitle={`${currentPharmacy?.name || 'Pharmacy Workspace'} · Last synced ${lastSyncLabel} (IST)`}
        icon={ShieldCheck}
        actions={
          <button
            type="button"
            onClick={retrySync}
            className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[40px] whitespace-nowrap shrink-0 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5 text-teal-700" />
            <span>Refresh Data</span>
          </button>
        }
      />

      {anyCollectionUnavailable && (
        <div
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-900"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-bold">Some financial datasets could not be loaded</p>
              <p className="text-rose-800">
                Affected metrics display Unavailable rather than zero until Firestore sync succeeds.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={retrySync}
            className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded-xl min-h-[40px] whitespace-nowrap shrink-0"
          >
            Retry Sync
          </button>
        </div>
      )}

      {/* Navigation Tabs + IST Date Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
        <div
          role="tablist"
          aria-label="ZenShield sections"
          className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto no-scrollbar max-w-full"
        >
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'overview'}
            onClick={() => setActiveTab('overview')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              activeTab === 'overview'
                ? 'bg-white text-teal-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Financial Health
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'zenpulse'}
            onClick={() => setActiveTab('zenpulse')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              activeTab === 'zenpulse'
                ? 'bg-white text-teal-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ZenPulse
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'zenscore'}
            onClick={() => setActiveTab('zenscore')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              activeTab === 'zenscore'
                ? 'bg-white text-teal-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ZenScore{zenScoreResult.score !== null ? ` (${zenScoreResult.score})` : ''}
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'exposure'}
            onClick={() => setActiveTab('exposure')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              activeTab === 'exposure'
                ? 'bg-white text-teal-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Exposure Analysis
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'attention'}
            onClick={() => setActiveTab('attention')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              activeTab === 'attention'
                ? 'bg-white text-teal-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Attention ({openAttentionCount})
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={activeTab === 'monthly_report'}
            onClick={() => setActiveTab('monthly_report')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[38px] ${
              activeTab === 'monthly_report'
                ? 'bg-white text-teal-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Monthly Report
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl overflow-x-auto no-scrollbar max-w-full">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setDatePreset(p.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                  datePreset === p.id
                    ? 'bg-teal-700 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="inline-flex items-center gap-1.5 text-slate-600">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                <span className="sr-only">Start date</span>
                <input
                  type="date"
                  value={customStart}
                  max={todayIst}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 min-h-[36px]"
                />
              </label>
              <span className="text-slate-400">to</span>
              <label className="inline-flex items-center gap-1.5 text-slate-600">
                <span className="sr-only">End date</span>
                <input
                  type="date"
                  value={customEnd}
                  max={todayIst}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 min-h-[36px]"
                />
              </label>
            </div>
          )}
        </div>
      </div>

      {!dateBounds.isValid ? (
        <div
          role="alert"
          className="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl p-4 text-xs"
        >
          {dateBounds.error || 'Select a valid Asia/Kolkata date range to calculate ZenShield metrics.'}
        </div>
      ) : (
        <p className="text-xs text-slate-500 tabular-nums">
          Period: <span className="font-medium text-slate-800">{dateBounds.startDate}</span> to{' '}
          <span className="font-medium text-slate-800">{dateBounds.endDate}</span> (IST,{' '}
          {dateBounds.durationDays} day{dateBounds.durationDays === 1 ? '' : 's'})
          <span aria-hidden="true"> · </span>
          Compared against {dateBounds.prevStartDate} to {dateBounds.prevEndDate}
        </p>
      )}

      {/* TAB 1: FINANCIAL HEALTH DASHBOARD */}
      {activeTab === 'overview' && (
        <div className="space-y-5">
          {/* Primary Cash & Revenue Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <ZenShieldMetricCard
              label="Net Revenue"
              valuePaise={summary.revenuePaise}
              subtitle={
                summary.salesReturnsPaise && summary.salesReturnsPaise > 0
                  ? `Billed ${formatPaise(summary.billedSalesPaise || 0)} · Returns ${formatPaise(summary.salesReturnsPaise)}`
                  : 'After sales returns · Excl. cancelled'
              }
              comparison={summary.comparisons.revenue}
              lastSyncLabel={lastSyncLabel}
              targetLabel="Sales"
              tone="teal"
              unavailable={!summary.availability.sales || !summary.availability.returns}
              onNavigate={() => navigate('/sales')}
              onExplain={() => setSelectedExplainer('revenue')}
            />
            <ZenShieldMetricCard
              label="Gross Profit"
              valuePaise={summary.grossProfitPaise}
              valueDisplayOverride={
                summary.costCoverageStatus === 'no_sales'
                  ? '₹0.00'
                  : summary.costCoverageStatus === 'unavailable' &&
                      summary.availability.sales &&
                      summary.availability.batches
                    ? 'Cost missing'
                    : undefined
              }
              subtitle={grossProfitSubtitle}
              comparison={summary.comparisons.grossProfit}
              lastSyncLabel={lastSyncLabel}
              targetLabel="P&L Report"
              tone={summary.costCoverageStatus === 'unavailable' ? 'amber' : 'emerald'}
              unavailable={!summary.availability.sales || !summary.availability.batches}
              onNavigate={() => navigate('/reports?tab=pnl_cash')}
              onExplain={() => setSelectedExplainer('gross_profit')}
            />
            <ZenShieldMetricCard
              label="Cash Collection"
              valuePaise={summary.cashCollectionPaise}
              subtitle={
                summary.cashRefundsPaise > 0 || summary.repaymentReversalsPaise > 0
                  ? `Net of ${formatPaise(summary.cashRefundsPaise + summary.repaymentReversalsPaise)} refunds/reversals`
                  : 'POS tenders + Udhaar repayments'
              }
              comparison={summary.comparisons.cashCollection}
              lastSyncLabel={lastSyncLabel}
              targetLabel="Sales"
              tone="emerald"
              unavailable={
                !summary.availability.sales ||
                !summary.availability.customerPayments ||
                !summary.availability.returns
              }
              onNavigate={() => navigate('/sales')}
              onExplain={() => setSelectedExplainer('cash_collection')}
            />
            <ZenShieldMetricCard
              label="Operating Expenses"
              valuePaise={summary.operatingExpensesPaise}
              subtitle={`${summary.operatingExpenseCount} active voucher${summary.operatingExpenseCount === 1 ? '' : 's'} · Normal business cost`}
              comparison={summary.comparisons.operatingExpenses}
              invertDeltaTone
              lastSyncLabel={lastSyncLabel}
              targetLabel="P&L Report"
              tone="neutral"
              unavailable={!summary.availability.operatingExpenses}
              onNavigate={() => navigate('/reports?tab=pnl_cash')}
              onExplain={() => setSelectedExplainer('operating_expenses')}
            />
          </section>

          {/* Balances, Credits & Controls Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <ZenShieldMetricCard
              label="Customer Receivables"
              valuePaise={summary.receivablesPaise}
              subtitle={
                summary.overdueReceivablesPaise !== null && summary.overdueReceivablesPaise > 0
                  ? `${formatPaise(summary.overdueReceivablesPaise)} overdue · Not a loss`
                  : 'Live Udhaar balance owed by customers'
              }
              lastSyncLabel={lastSyncLabel}
              targetLabel="Udhaar"
              tone={
                summary.overdueReceivablesPaise && summary.overdueReceivablesPaise > 0
                  ? 'amber'
                  : 'neutral'
              }
              unavailable={!summary.availability.customers}
              onNavigate={() => navigate('/sales?tab=customers&filter=with_due')}
              onExplain={() => setSelectedExplainer('receivables')}
            />
            <ZenShieldMetricCard
              label="Overdue Customer Credit"
              valuePaise={summary.overdueReceivablesPaise}
              subtitle={`${summary.overdueCustomersCount} customer${summary.overdueCustomersCount === 1 ? '' : 's'} past due date`}
              lastSyncLabel={lastSyncLabel}
              targetLabel="Follow Up"
              tone={summary.overdueReceivablesPaise && summary.overdueReceivablesPaise > 0 ? 'rose' : 'neutral'}
              unavailable={!summary.availability.customers || !summary.availability.sales}
              onNavigate={() => navigate('/sales?tab=customers&filter=overdue')}
              onExplain={() => setSelectedExplainer('overdue_receivables')}
            />
            <ZenShieldMetricCard
              label="Supplier Credits"
              valuePaise={summary.supplierCreditsPaise}
              subtitle={`Debit notes: ${summary.purchaseReturnsDebitNotesPaise !== null ? formatPaise(summary.purchaseReturnsDebitNotesPaise) : '—'} · Payables: ${summary.supplierPayablesPaise !== null ? formatPaise(summary.supplierPayablesPaise) : '—'}`}
              lastSyncLabel={lastSyncLabel}
              targetLabel="Suppliers"
              tone="teal"
              unavailable={!summary.availability.suppliers}
              onNavigate={() => navigate('/purchases?tab=suppliers')}
              onExplain={() => setSelectedExplainer('supplier_credits')}
            />
            <ZenShieldMetricCard
              label="Inventory Write-Offs"
              valuePaise={summary.writeOffsPaise}
              subtitle={
                summary.unvaluedWriteOffCount > 0
                  ? `${summary.unvaluedWriteOffCount} adjustment${summary.unvaluedWriteOffCount === 1 ? '' : 's'} lack batch cost`
                  : `${summary.discrepanciesCount ?? '—'} discrepanc${summary.discrepanciesCount === 1 ? 'y' : 'ies'} · ${summary.unreconciledCount ?? '—'} unreconciled`
              }
              comparison={summary.comparisons.writeOffs}
              invertDeltaTone
              lastSyncLabel={lastSyncLabel}
              targetLabel="Inventory"
              tone={summary.writeOffsPaise && summary.writeOffsPaise > 0 ? 'rose' : 'neutral'}
              unavailable={!summary.availability.inventoryAdjustments || !summary.availability.batches}
              onNavigate={() => navigate('/inventory?tab=adjustments')}
              onExplain={() => setSelectedExplainer('write_offs')}
            />
          </section>

          {/* Interactive Trend Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <ZenShieldTrendChart
              title="Revenue & Cash Collection Trend"
              subtitle={`Net sales after returns vs cash/digital collected (${summary.trendGranularity} buckets, IST)`}
              data={summary.trends}
              unavailable={
                !summary.availability.sales ||
                !summary.availability.customerPayments ||
                !summary.availability.returns
              }
              emptyLabel="No sales or collection entries recorded in this date window."
              series={[
                { key: 'revenuePaise', label: 'Net Revenue', color: '#0f766e' },
                { key: 'cashCollectedPaise', label: 'Cash Collected', color: '#10b981' },
              ]}
            />
            <ZenShieldTrendChart
              title="Operating Expense Trend"
              subtitle={`Active operating expense vouchers by ${summary.trendGranularity} (IST)`}
              data={summary.trends}
              unavailable={!summary.availability.operatingExpenses}
              emptyLabel="No active operating expenses recorded in this date window."
              series={[{ key: 'operatingExpensesPaise', label: 'Operating Expenses', color: '#475569' }]}
            />
          </div>

          {/* Operating Expenses Breakdown Table */}
          {summary.availability.operatingExpenses && summary.expensesByCategory.length > 0 && (
            <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Operating Expense Breakdown</h3>
                  <p className="text-xs text-slate-500">
                    Normal business operating costs — separated from financial losses.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/reports?tab=pnl_cash')}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[36px]"
                >
                  <span>Manage Expenses</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-100">
                    <tr>
                      <th className="text-left font-semibold px-4 sm:px-5 py-2.5">Category</th>
                      <th className="text-right font-semibold px-4 py-2.5">Entries</th>
                      <th className="text-right font-semibold px-4 py-2.5">Share</th>
                      <th className="text-right font-semibold px-4 sm:px-5 py-2.5">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary.expensesByCategory.map((row) => (
                      <tr key={row.category} className="hover:bg-slate-50/70">
                        <td className="px-4 sm:px-5 py-2.5 font-medium text-slate-900">
                          {EXPENSE_CATEGORY_LABELS[row.category] || row.category}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                          {row.count}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                          {row.sharePercent}%
                        </td>
                        <td className="px-4 sm:px-5 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                          {formatPaise(row.totalPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: FINANCIAL EXPOSURE ANALYSIS */}
      {activeTab === 'exposure' && (
        <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h2 className="text-sm font-bold text-slate-900">
              Non-Overlapping Financial Exposure Analysis
            </h2>
            <p className="text-xs text-slate-600 mt-1 max-w-3xl leading-relaxed">
              Every rupee is assigned to exactly one category below. Customer credit is never treated
              as a confirmed loss, normal operating expenses are excluded, and estimated stock risk is
              kept separate from realized write-offs.
            </p>
          </div>

          <div className="divide-y divide-slate-100">
            {/* 1. Outstanding Receivables */}
            <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">1. Outstanding Receivables</h3>
                  <button
                    type="button"
                    onClick={() => setSelectedExplainer('receivables')}
                    aria-label="Explain Outstanding Receivables"
                    className="text-slate-400 hover:text-teal-700"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Live Udhaar balances owed by customers.
                  {summary.overdueReceivablesPaise !== null && summary.overdueReceivablesPaise > 0 && (
                    <> Includes {formatPaise(summary.overdueReceivablesPaise)} overdue past due date.</>
                  )}
                </p>
              </div>
              <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                <span className="text-lg font-bold text-slate-900 tabular-nums">
                  {summary.receivablesPaise !== null ? formatPaise(summary.receivablesPaise) : 'Unavailable'}
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/sales?tab=customers&filter=with_due')}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>View Accounts</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 2. Confirmed Financial Losses */}
            <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">2. Confirmed Financial Losses</h3>
                  <button
                    type="button"
                    onClick={() => setSelectedExplainer('write_offs')}
                    aria-label="Explain Confirmed Financial Losses"
                    className="text-slate-400 hover:text-teal-700"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Recorded inventory write-offs ({summary.writeOffAdjustmentsCount} adjustments) and
                  non-restockable written-off sales returns ({formatPaise(summary.nonRestockableReturnLossPaise)})
                  valued at actual batch purchase cost.
                  {summary.unvaluedWriteOffCount > 0 && (
                    <> {summary.unvaluedWriteOffCount} item(s) excluded due to missing purchase cost.</>
                  )}
                </p>
              </div>
              <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                <span className="text-lg font-bold text-rose-800 tabular-nums">
                  {summary.confirmedLossesPaise !== null
                    ? formatPaise(summary.confirmedLossesPaise)
                    : 'Unavailable'}
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/inventory?tab=adjustments')}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Inspect Write-Offs</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 3. Estimated Financial Exposure */}
            <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">3. Estimated Financial Exposure</h3>
                  <button
                    type="button"
                    onClick={() => setSelectedExplainer('estimated_exposure')}
                    aria-label="Explain Estimated Financial Exposure"
                    className="text-slate-400 hover:text-teal-700"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Expired stock still on hand ({formatPaise(summary.expiredOnHandExposurePaise)}) +
                  quarantined stock ({formatPaise(summary.quarantinedExposurePaise)}). Not yet confirmed
                  as lost — may still be returned to supplier. Separately, active stock expiring within
                  30 days totals {formatPaise(summary.nearExpiry30ExposurePaise)} at cost.
                </p>
              </div>
              <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                <span className="text-lg font-bold text-amber-900 tabular-nums">
                  {summary.estimatedExposurePaise !== null
                    ? formatPaise(summary.estimatedExposurePaise)
                    : 'Unavailable'}
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/alerts?tab=expiring')}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Expiry Alerts</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 4. Unresolved Accounting Discrepancies */}
            <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    4. Unresolved Accounting Discrepancies
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSelectedExplainer('discrepancies')}
                    aria-label="Explain Unresolved Discrepancies"
                    className="text-slate-400 hover:text-teal-700"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  {summary.discrepanciesCount ?? '—'} inventory count/ledger mismatches ·{' '}
                  {summary.pendingInspectionsCount} pending return inspections ·{' '}
                  {summary.unallocatedPaymentsCount} unallocated receipts ·{' '}
                  {summary.customerLedgerVarianceCount + summary.supplierLedgerVarianceCount} party
                  ledger variances · {summary.draftPurchasesCount} unposted purchase drafts.
                </p>
              </div>
              <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                <span className="text-lg font-bold text-slate-900 tabular-nums">
                  {summary.unreconciledCount !== null && summary.discrepanciesCount !== null
                    ? `${summary.unreconciledCount + summary.discrepanciesCount} item${
                        summary.unreconciledCount + summary.discrepanciesCount === 1 ? '' : 's'
                      }`
                    : 'Unavailable'}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('attention')}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Open Attention Centre</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* 5. Recovered Amounts */}
            <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">5. Recovered Amounts</h3>
                  <button
                    type="button"
                    onClick={() => setSelectedExplainer('recovered')}
                    aria-label="Explain Recovered Amounts"
                    className="text-slate-400 hover:text-teal-700"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Net customer Udhaar repayments collected ({formatPaise(summary.recoveredUdhaarPaise)}) +
                  supplier purchase return debit notes issued ({formatPaise(summary.recoveredSupplierCreditsPaise)}).
                </p>
              </div>
              <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                <span className="text-lg font-bold text-emerald-800 tabular-nums">
                  {summary.recoveredPaise !== null ? formatPaise(summary.recoveredPaise) : 'Unavailable'}
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/purchases?tab=returns')}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Supplier Returns</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: BUSINESS ATTENTION CENTRE */}
      {activeTab === 'attention' && (
        <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Business Attention Centre</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Review, resolve, or dismiss administrative tasks safely. Dismissing a task never modifies
                underlying invoices, stock, or ledgers.
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl shrink-0">
              {(['open', 'all', 'closed'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setTaskFilter(f)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap min-h-[34px] transition-colors ${
                    taskFilter === f
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f === 'open' ? `Open (${openAttentionCount})` : f === 'all' ? 'All' : 'Closed'}
                </button>
              ))}
            </div>
          </div>

          {filteredTasks.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
              <p className="text-sm font-bold text-slate-900">
                {taskFilter === 'open'
                  ? 'No open administrative tasks right now'
                  : 'No tasks match this filter'}
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                ZenShield continuously monitors overdue balances, supplier credits, stock mismatches, and
                missing cost records.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredTasks.map((task) => {
                const status = getEffectiveTaskStatus(task);
                const isClosed = status !== 'open';
                const severityLabel =
                  task.severity === 'high'
                    ? 'High priority'
                    : task.severity === 'medium'
                      ? 'Medium priority'
                      : 'Low priority';
                const severityColor =
                  task.severity === 'high'
                    ? 'text-rose-700'
                    : task.severity === 'medium'
                      ? 'text-amber-800'
                      : 'text-slate-600';

                return (
                  <div
                    key={task.id}
                    className={`p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors ${
                      isClosed ? 'bg-slate-50/70' : 'bg-white hover:bg-slate-50/40'
                    }`}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                        <span className={`font-semibold ${severityColor}`}>{severityLabel}</span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="text-slate-500 capitalize">
                          {task.category.replace(/_/g, ' ')}
                        </span>
                        {isClosed && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="font-semibold text-emerald-700 capitalize">{status}</span>
                          </>
                        )}
                      </div>
                      <h3
                        className={`text-sm font-bold ${
                          isClosed ? 'text-slate-500 line-through' : 'text-slate-900'
                        }`}
                      >
                        {task.title}
                      </h3>
                      <p className="text-xs text-slate-600 leading-relaxed">{task.description}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {task.amountPaise !== null && (
                        <span className="text-sm font-bold text-slate-900 tabular-nums mr-1">
                          {formatPaise(task.amountPaise)}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => navigate(task.actionPath)}
                        className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
                      >
                        {task.actionLabel}
                      </button>
                      {isClosed ? (
                        <button
                          type="button"
                          onClick={() => updateTaskStatus(task, 'open')}
                          className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl min-h-[40px] inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Reopen</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => updateTaskStatus(task, 'resolved')}
                            className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-900 text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
                          >
                            Resolve
                          </button>
                          <button
                            type="button"
                            onClick={() => updateTaskStatus(task, 'dismissed')}
                            className="px-3 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 text-xs font-semibold rounded-xl min-h-[40px] whitespace-nowrap"
                          >
                            Dismiss
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB: ZENPULSE BUSINESS ASSISTANT */}
      {activeTab === 'zenpulse' && (
        <ZenPulsePanel
          briefing={zenPulseBriefing}
          variant="full"
          selectedDateIst={pulseDateIst}
          onDateChange={setPulseDateIst}
          pharmacyId={currentPharmacy?.pharmacyId}
        />
      )}

      {/* TAB: ZENSCORE BUSINESS HEALTH */}
      {activeTab === 'zenscore' && <ZenScorePanel result={zenScoreResult} />}

      {/* TAB: MONTHLY VALUE REPORT */}
      {activeTab === 'monthly_report' && (
        <MonthlyValueReportPanel
          report={monthlyValueReport}
          monthKey={reportMonthKey}
          maxMonthKey={currentMonthKey}
          onMonthChange={setReportMonthKey}
          pharmacyName={currentPharmacy?.name}
        />
      )}

      {/* Calculation Explainer Modal */}
      <AccessibleDialog
        open={Boolean(activeExplainer)}
        onClose={() => setSelectedExplainer(null)}
        title={activeExplainer?.title || 'Metric Calculation'}
        maxWidthClass="max-w-md"
      >
        {activeExplainer && (
          <div className="space-y-3 text-xs text-slate-600 leading-relaxed">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
              <p className="font-semibold text-slate-900 mb-1">Calculation</p>
              <p className="font-mono text-[11px] text-slate-700">{activeExplainer.formula}</p>
            </div>
            <p>{activeExplainer.notes}</p>
            <div className="pt-1 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedExplainer(null)}
                className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-xl min-h-[40px]"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </AccessibleDialog>
    </div>
  );
};
