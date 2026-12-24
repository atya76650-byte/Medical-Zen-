import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { usePharmacy } from '../services/store.tsx';
import {
  getKolkataDateRangeBounds,
  getKolkataDateString,
  ReportDatePreset,
} from '../domain/rules.ts';
import {
  buildBranchComparisonReport,
  buildBusinessDashboardMetrics,
  buildCashBookReport,
  buildCustomerLedgerReport,
  buildGstComplianceReport,
  buildInventoryReconciliationSummary,
  buildPaymentCollectionReport,
  doesRecordMatchBranchFilter,
  filterAuditLogsByRange,
} from '../domain/reportsEngine.ts';
import { buildSupplierReportAnalytics } from '../domain/supplierReports.ts';
import { buildBusinessInsightsReport } from '../domain/inventoryIntelligence.ts';
import { BusinessDashboardPanel } from '../components/reports/BusinessDashboardPanel.tsx';
import { ProfitAndCashBookPanel } from '../components/reports/ProfitAndCashBookPanel.tsx';
import { GstCompliancePanel } from '../components/reports/GstCompliancePanel.tsx';
import { ScheduleHRegisterPanel } from '../components/reports/ScheduleHRegisterPanel.tsx';
import { OperationsAndLedgersPanel } from '../components/reports/OperationsAndLedgersPanel.tsx';
import { GeneralRetailAnalyticsPanel } from '../components/reports/GeneralRetailAnalyticsPanel.tsx';
import {
  generalItemMovementToStockMovementView,
  generalItemToBatchView,
  generalItemToProductView,
} from '../domain/generalItems.ts';
import {
  BarChart3,
  CheckCircle2,
  ClipboardList,
  Layers,
  MapPin,
  ReceiptIndianRupee,
  Shield,
  ShieldAlert,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { areCollectionsComplete, areCollectionsReady, hasFailedCollection } from '../domain/syncLifecycle.ts';

type ReportWorkspaceTab =
  | 'dashboard'
  | 'retail_categories'
  | 'pnl_cash'
  | 'gst'
  | 'schedule_h'
  | 'operations';

export const ReportsPage: React.FC = () => {
  const { t } = useI18n();
  const {
    currentPharmacy,
    pharmacySettings,
    branches,
    selectedBranchId,
    products,
    batches,
    generalItems,
    generalItemMovements,
    sales,
    purchases,
    suppliers,
    supplierPayments,
    customers,
    customerPayments,
    customerLedger,
    returns,
    stockMovements,
    inventoryAdjustments,
    operatingExpenses,
    auditLogs,
    currentRole,
    generalCategories,
    recordOperatingExpense,
    voidOperatingExpense,
    syncError,
    dataLoading,
    collectionStates,
    collectionMeta,
    isDemoMode,
    retrySync,
  } = usePharmacy();

  const reportRequiredCollections = useMemo(
    () => [
      'products',
      'batches',
      'generalItems',
      'generalItemMovements',
      'sales',
      'purchases',
      'suppliers',
      'supplierPayments',
      'customers',
      'customerPayments',
      'customerLedger',
      'returns',
      'stockMovements',
      'inventoryAdjustments',
      'operatingExpenses',
      'auditLogs',
    ],
    []
  );
  const reportsIncomplete =
    !isDemoMode &&
    !areCollectionsComplete(collectionStates, collectionMeta, reportRequiredCollections);
  const reportsFailed =
    !isDemoMode &&
    (Boolean(syncError) || hasFailedCollection(collectionStates, reportRequiredCollections));
  const reportsReady =
    isDemoMode ||
    (!reportsFailed &&
      !reportsIncomplete &&
      !dataLoading &&
      areCollectionsReady(collectionStates, reportRequiredCollections));

  const allProducts = useMemo(
    () => [...products, ...generalItems.map(generalItemToProductView)],
    [products, generalItems]
  );
  const allBatches = useMemo(
    () => [...batches, ...generalItems.map(generalItemToBatchView)],
    [batches, generalItems]
  );
  const allMovements = useMemo(
    () => [...stockMovements, ...generalItemMovements.map(generalItemMovementToStockMovementView)],
    [stockMovements, generalItemMovements]
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTabParam = searchParams.get('tab');
  const validReportTabs: ReportWorkspaceTab[] = ['dashboard', 'retail_categories', 'pnl_cash', 'gst', 'schedule_h', 'operations'];
  const [activeTab, setActiveTabState] = useState<ReportWorkspaceTab>(() =>
    requestedTabParam && validReportTabs.includes(requestedTabParam as ReportWorkspaceTab)
      ? (requestedTabParam as ReportWorkspaceTab)
      : 'dashboard'
  );
  useEffect(() => {
    if (requestedTabParam && validReportTabs.includes(requestedTabParam as ReportWorkspaceTab)) {
      setActiveTabState(requestedTabParam as ReportWorkspaceTab);
    }
  }, [requestedTabParam]);
  const setActiveTab = (tab: ReportWorkspaceTab) => {
    setActiveTabState(tab);
    const next = new URLSearchParams(searchParams);
    if (tab === 'dashboard') next.delete('tab');
    else next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };
  const [datePreset, setDatePreset] = useState<ReportDatePreset>('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [branchFilterId, setBranchFilterId] = useState<string>(
    () => selectedBranchId || 'ALL'
  );

  const defaultBranchId =
    pharmacySettings?.defaultBranchId || branches.find((b) => b.isDefault)?.branchId || null;

  const dateBounds = useMemo(
    () => getKolkataDateRangeBounds(datePreset, customStart, customEnd),
    [datePreset, customStart, customEnd]
  );

  const rangeLabel = useMemo(() => {
    if (!dateBounds.isValid) return 'Custom Range';
    const from = getKolkataDateString(new Date(dateBounds.startMs));
    const to = getKolkataDateString(new Date(dateBounds.endMs));
    return from === to ? from : `${from} to ${to}`;
  }, [dateBounds]);

  const branchLabel = useMemo(() => {
    if (!branchFilterId || branchFilterId === 'ALL') return 'All Branches (Consolidated)';
    const b = branches.find((item) => item.branchId === branchFilterId);
    return b ? `${b.code} — ${b.name}` : 'Selected Branch';
  }, [branchFilterId, branches]);

  const dashboardMetrics = useMemo(
    () =>
      buildBusinessDashboardMetrics({
        products: allProducts,
        batches: allBatches,
        sales,
        purchases,
        customers,
        customerPayments,
        suppliers,
        returns,
        stockMovements: allMovements,
        operatingExpenses,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
        branchFilterId,
        defaultBranchId,
      }),
    [
      allProducts,
      allBatches,
      sales,
      purchases,
      customers,
      customerPayments,
      suppliers,
      returns,
      allMovements,
      operatingExpenses,
      dateBounds,
      branchFilterId,
      defaultBranchId,
    ]
  );

  const insightsReport = useMemo(
    () =>
      buildBusinessInsightsReport({
        branchLabel,
        rangeLabel,
        products: allProducts,
        batches: allBatches,
        sales,
        purchases,
        suppliers,
        returns,
        stockMovements: allMovements,
        todaySalesPaise: dashboardMetrics.todaySalesPaise,
        periodNetSalesInclTaxPaise: dashboardMetrics.periodNetSalesInclTaxPaise,
        grossMarginPercent: dashboardMetrics.grossMarginPercent,
        branchId: branchFilterId,
        defaultBranchId,
      }),
    [
      branchLabel,
      rangeLabel,
      allProducts,
      allBatches,
      sales,
      purchases,
      suppliers,
      returns,
      allMovements,
      dashboardMetrics.todaySalesPaise,
      dashboardMetrics.periodNetSalesInclTaxPaise,
      dashboardMetrics.grossMarginPercent,
      branchFilterId,
      defaultBranchId,
    ]
  );

  const gstReport = useMemo(
    () =>
      buildGstComplianceReport({
        pharmacy: currentPharmacy,
        settings: pharmacySettings,
        products: allProducts,
        sales,
        purchases,
        returns,
        customers,
        suppliers,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
        branchFilterId,
        defaultBranchId,
      }),
    [
      currentPharmacy,
      pharmacySettings,
      allProducts,
      sales,
      purchases,
      returns,
      customers,
      suppliers,
      dateBounds,
      branchFilterId,
      defaultBranchId,
    ]
  );

  const cashBookReport = useMemo(
    () =>
      buildCashBookReport({
        sales,
        customerPayments,
        returns,
        supplierPayments,
        operatingExpenses,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
        branchFilterId,
        defaultBranchId,
      }),
    [
      sales,
      customerPayments,
      returns,
      supplierPayments,
      operatingExpenses,
      dateBounds,
      branchFilterId,
      defaultBranchId,
    ]
  );

  const paymentCollectionReport = useMemo(
    () =>
      buildPaymentCollectionReport({
        sales,
        customerPayments,
        returns,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
        branchFilterId,
        defaultBranchId,
      }),
    [sales, customerPayments, returns, dateBounds, branchFilterId, defaultBranchId]
  );

  const customerLedgerReport = useMemo(
    () =>
      buildCustomerLedgerReport({
        customers,
        customerLedger,
        sales,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
      }),
    [customers, customerLedger, sales, dateBounds]
  );

  const scopedPurchases = useMemo(
    () =>
      purchases.filter((p) =>
        doesRecordMatchBranchFilter(p.branchId, branchFilterId, defaultBranchId)
      ),
    [purchases, branchFilterId, defaultBranchId]
  );

  const scopedSupplierPayments = useMemo(
    () =>
      supplierPayments.filter((p) =>
        doesRecordMatchBranchFilter(p.branchId, branchFilterId, defaultBranchId)
      ),
    [supplierPayments, branchFilterId, defaultBranchId]
  );

  const scopedReturns = useMemo(
    () =>
      returns.filter((r) =>
        doesRecordMatchBranchFilter(r.branchId, branchFilterId, defaultBranchId)
      ),
    [returns, branchFilterId, defaultBranchId]
  );

  const supplierAnalytics = useMemo(
    () =>
      buildSupplierReportAnalytics({
        suppliers,
        purchases: scopedPurchases,
        supplierPayments: scopedSupplierPayments,
        returns: scopedReturns,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
      }),
    [suppliers, scopedPurchases, scopedSupplierPayments, scopedReturns, dateBounds]
  );

  const branchComparison = useMemo(
    () =>
      buildBranchComparisonReport({
        branches,
        defaultBranchId,
        products: allProducts,
        batches: allBatches,
        sales,
        purchases,
        customers,
        customerPayments,
        suppliers,
        returns,
        stockMovements: allMovements,
        operatingExpenses,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
      }),
    [
      branches,
      defaultBranchId,
      allProducts,
      allBatches,
      sales,
      purchases,
      customers,
      customerPayments,
      suppliers,
      returns,
      allMovements,
      operatingExpenses,
      dateBounds,
    ]
  );

  const reconciliation = useMemo(
    () =>
      buildInventoryReconciliationSummary({
        batches: allBatches,
        stockMovements: allMovements,
        sales,
        products: allProducts,
        adjustments: inventoryAdjustments,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
        branchFilterId,
        defaultBranchId,
      }),
    [
      allBatches,
      allMovements,
      sales,
      allProducts,
      inventoryAdjustments,
      dateBounds,
      branchFilterId,
      defaultBranchId,
    ]
  );

  const hasCatalogRecords = allProducts.length > 0 || allBatches.length > 0;
  const reconNotVerified =
    reconciliation.pass && reconciliation.checkedBatchCount === 0 && hasCatalogRecords;
  const reconEmpty =
    reconciliation.pass && reconciliation.checkedBatchCount === 0 && !hasCatalogRecords;
  const canExportReports = reportsReady && !reportsFailed && !reportsIncomplete && dateBounds.isValid;

  const auditLogsInRange = useMemo(
    () =>
      filterAuditLogsByRange({
        auditLogs,
        startMs: dateBounds.startMs,
        endMs: dateBounds.endMs,
        isRangeValid: dateBounds.isValid,
      }),
    [auditLogs, dateBounds]
  );

  const handleDownloadCsv = (filename: string, csv: string) => {
    if (!canExportReports) return;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (currentRole !== 'owner') {
    return (
      <div className="max-w-xl mx-auto py-16 px-4 text-center space-y-3">
        <div className="w-12 h-12 bg-amber-50 text-amber-700 rounded-full flex items-center justify-center mx-auto border border-amber-200">
          <Shield className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">Permission Denied</h2>
        <p className="text-xs text-slate-500">
          Only the verified pharmacy owner can access financial, profit, GST compliance, Schedule H, and audit reports.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-6 md:pb-8 space-y-5">
      {/* Header + Health Badge */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-teal-700" />
            <span>{t('reports.title')}</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Asia/Kolkata (IST) business-day accounting ·{' '}
            {reportsFailed || reportsIncomplete
              ? 'Live sync incomplete — totals temporarily unavailable'
              : !reportsReady
                ? 'Loading pharmacy ledgers…'
                : reconEmpty
                  ? 'No stock batches recorded yet'
                  : reconNotVerified
                    ? 'Stock reconciliation pending movement coverage'
                    : reconciliation.pass
                      ? 'Stock ledger verified'
                      : 'Stock discrepancy detected — review before filing'}
          </p>
        </div>

        <div
          className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 ${
            reportsFailed || reportsIncomplete
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : !reportsReady || reconEmpty || reconNotVerified
                ? 'bg-slate-100 border-slate-200 text-slate-700'
                : reconciliation.pass
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {reportsFailed || reportsIncomplete ? (
            <ShieldAlert className="w-4 h-4 text-rose-600" />
          ) : !reportsReady || reconEmpty || reconNotVerified ? (
            <ClipboardList className="w-4 h-4 text-slate-500" />
          ) : reconciliation.pass ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-red-600" />
          )}
          <span>
            {reportsFailed || reportsIncomplete
              ? 'Sync Incomplete — Reconciliation Unavailable'
              : !reportsReady
                ? 'Loading Ledger Data…'
                : reconEmpty
                  ? 'No Batches to Reconcile'
                  : reconNotVerified
                    ? 'No Batches Checked in Scope'
                    : reconciliation.pass
                      ? `Stock Ledger Reconciled (${reconciliation.checkedBatchCount} item batches)`
                      : `${reconciliation.mismatches.length} Stock Mismatch(es)`}
          </span>
        </div>
      </div>

      {/* Unified IST Date Range & Branch Scope Bar */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 flex flex-wrap items-center gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'today', label: 'Today (IST)' },
              { id: '7days', label: 'Last 7 Days' },
              { id: 'month', label: 'This Month' },
              { id: 'fytd', label: 'FYTD (Apr–Mar)' },
              { id: 'custom', label: 'Custom Range' },
            ] as Array<{ id: ReportDatePreset; label: string }>
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setDatePreset(p.id)}
              className={`px-3 py-1.5 rounded-xl font-semibold transition min-h-[36px] ${
                datePreset === p.id
                  ? 'bg-teal-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {datePreset === 'custom' && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              aria-label="Report start date (IST)"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono text-xs min-h-[36px]"
            />
            <span className="text-slate-400">to</span>
            <input
              type="date"
              aria-label="Report end date (IST)"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono text-xs min-h-[36px]"
            />
          </div>
        )}

        <div className="flex items-center gap-2 ml-auto max-w-full">
          <MapPin className="w-3.5 h-3.5 text-teal-700 shrink-0" />
          <select
            aria-label="Report branch scope"
            value={branchFilterId}
            onChange={(e) => setBranchFilterId(e.target.value)}
            className="p-1.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-800 text-xs min-h-[36px] max-w-[220px] truncate"
          >
            <option value="ALL">All Branches (Consolidated)</option>
            {branches.map((b) => (
              <option key={b.branchId} value={b.branchId}>
                {b.code} — {b.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!dateBounds.isValid && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 font-medium">
          Select both a valid start date and end date (start ≤ end) to render custom IST reports.
        </div>
      )}

      {/* Primary Report Workspace Tabs */}
      <div className="relative">
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar border-b border-slate-200 pb-3 pr-8">
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 min-h-[44px] ${
            activeTab === 'dashboard'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>Business Dashboard</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('retail_categories')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 min-h-[44px] ${
            activeTab === 'retail_categories'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <ShoppingBag className="w-4 h-4" />
          <span>Retail &amp; Categories</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('pnl_cash')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 min-h-[44px] ${
            activeTab === 'pnl_cash'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <TrendingUp className="w-4 h-4" />
          <span>P&amp;L, Expenses &amp; Cash Book</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('gst')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 min-h-[44px] ${
            activeTab === 'gst'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <ReceiptIndianRupee className="w-4 h-4" />
          <span>GST &amp; GSTR-1 Prep</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('schedule_h')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 min-h-[44px] ${
            activeTab === 'schedule_h'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <ClipboardList className="w-4 h-4" />
          <span>Schedule H Register</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('operations')}
          className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0 min-h-[44px] ${
            activeTab === 'operations'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>Ledgers, Stock, Branches &amp; Audit</span>
        </button>
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 top-0 bottom-3 w-8 bg-gradient-to-l from-slate-50 to-transparent sm:hidden"
      />
      </div>

      {/* Active Workspace */}
      {reportsFailed || reportsIncomplete ? (
        <div
          role="alert"
          className="bg-white border border-rose-200 rounded-2xl p-8 text-center space-y-3"
        >
          <ShieldAlert className="w-8 h-8 text-rose-600 mx-auto" />
          <h2 className="text-base font-bold text-slate-900">Reports Unavailable</h2>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            {syncError?.message ||
              'One or more required ledgers failed to load or hit a partial sync limit. Totals and exports are paused until complete synchronization succeeds.'}
          </p>
          <button
            type="button"
            onClick={retrySync}
            className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold rounded-xl min-h-[40px]"
          >
            Retry Sync
          </button>
        </div>
      ) : !dateBounds.isValid ? (
        <div
          role="alert"
          className="bg-white border border-amber-200 rounded-2xl p-8 text-center space-y-2"
        >
          <ShieldAlert className="w-8 h-8 text-amber-600 mx-auto" />
          <h2 className="text-base font-bold text-slate-900">Valid Date Range Required</h2>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Reports and exports are disabled until a valid IST start and end date (start ≤ end) are selected.
          </p>
        </div>
      ) : (
        <>
      {activeTab === 'dashboard' && (
        <BusinessDashboardPanel
          pharmacy={currentPharmacy}
          branchLabel={branchLabel}
          rangeLabel={rangeLabel}
          metrics={dashboardMetrics}
          insights={insightsReport}
          onDownloadCsv={handleDownloadCsv}
        />
      )}

      {activeTab === 'retail_categories' && (
        <GeneralRetailAnalyticsPanel
          pharmacy={currentPharmacy}
          branchLabel={branchLabel}
          rangeLabel={rangeLabel}
          products={allProducts}
          batches={allBatches}
          sales={sales}
          returns={scopedReturns}
          stockMovements={allMovements}
          categories={generalCategories}
          startMs={dateBounds.startMs}
          endMs={dateBounds.endMs}
          isRangeValid={dateBounds.isValid}
          branchFilterId={branchFilterId}
          defaultBranchId={defaultBranchId}
          onDownloadCsv={handleDownloadCsv}
        />
      )}

      {activeTab === 'pnl_cash' && (
        <ProfitAndCashBookPanel
          pharmacy={currentPharmacy}
          branchLabel={branchLabel}
          rangeLabel={rangeLabel}
          selectedBranchId={branchFilterId}
          pnl={dashboardMetrics.pnl}
          cashBook={cashBookReport}
          paymentCollection={paymentCollectionReport}
          operatingExpenses={operatingExpenses}
          onRecordExpense={recordOperatingExpense}
          onVoidExpense={(expenseId, reason) =>
            voidOperatingExpense({ expenseId, voidReason: reason })
          }
          onDownloadCsv={handleDownloadCsv}
        />
      )}

      {activeTab === 'gst' && (
        <GstCompliancePanel
          pharmacy={currentPharmacy}
          branchLabel={branchLabel}
          rangeLabel={rangeLabel}
          gst={gstReport}
          onDownloadCsv={handleDownloadCsv}
        />
      )}

      {activeTab === 'schedule_h' && (
        <ScheduleHRegisterPanel
          pharmacy={currentPharmacy}
          sales={sales}
          products={products}
          branches={branches}
          defaultBranchId={defaultBranchId}
          selectedBranchId={branchFilterId}
          startMs={dateBounds.startMs}
          endMs={dateBounds.endMs}
          isRangeValid={dateBounds.isValid}
          rangeLabel={rangeLabel}
          onDownloadCsv={handleDownloadCsv}
        />
      )}

      {activeTab === 'operations' && (
        <OperationsAndLedgersPanel
          pharmacy={currentPharmacy}
          rangeLabel={rangeLabel}
          branchFilterId={branchFilterId}
          defaultBranchId={defaultBranchId}
          products={allProducts}
          batches={allBatches}
          sales={sales}
          purchases={purchases}
          suppliers={suppliers}
          returns={scopedReturns}
          stockMovements={allMovements}
          inventoryAdjustments={inventoryAdjustments}
          customerLedgerReport={customerLedgerReport}
          supplierAnalytics={supplierAnalytics}
          branchComparison={branchComparison}
          reconciliation={reconciliation}
          auditLogsInRange={auditLogsInRange}
          onDownloadCsv={handleDownloadCsv}
        />
      )}
        </>
      )}
    </div>
  );
};
