import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShoppingCart,
  IndianRupee,
  AlertTriangle,
  Clock,
  Package,
  Search,
  Truck,
  ArrowRight,
  CheckCircle2,
  Circle,
  ReceiptIndianRupee,
  Pill,
  ShoppingBag,
  Users,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import { usePharmacy } from '../services/store.tsx';
import { useI18n } from '../i18n/index.tsx';
import { buildDashboardSummary } from '../domain/dashboardSummary.ts';
import { computeZenShieldSummary } from '../domain/zenshield.ts';
import { buildZenPulseBriefing, getYesterdayIstDateString } from '../domain/zenpulse.ts';
import { computeZenScore } from '../domain/zenscore.ts';
import { generalItemToBatchView, generalItemToProductView } from '../domain/generalItems.ts';
import { hasFailedCollection } from '../domain/syncLifecycle.ts';
import { canAccessRoute, formatExpiryDisplay, formatPaise } from '../domain/rules.ts';
import { PageHeader, StatCard } from '../components/ui/Primitives.tsx';
import { AccessibleDialog } from '../components/common/AccessibleDialog.tsx';
import { ZenPulsePanel } from '../components/zenshield/ZenPulsePanel.tsx';

export const DashboardPage: React.FC = () => {
  const {
    currentPharmacy,
    currentRole,
    branches,
    selectedBranchId,
    pharmacySettings,
    products,
    batches,
    generalItems,
    sales,
    customers,
    suppliers,
    returns,
    inventoryAdjustments,
    stockMovements,
    operatingExpenses,
    customerPayments,
    customerLedger,
    supplierLedger,
    purchases,
    syncError,
    dataLoading,
    collectionStates,
    isDataReady,
    retrySync,
  } = usePharmacy();
  const { t } = useI18n();
  const navigate = useNavigate();
  const [isAddProductOpen, setIsAddProductOpen] = useState(false);
  const [pulseDateIst, setPulseDateIst] = useState<string>(() => getYesterdayIstDateString());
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

  useEffect(() => {
    try {
      const flag = window.sessionStorage.getItem('mz_open_easyswitch_after_onboarding');
      if (flag === '1' && canAccessRoute(currentRole, '/easyswitch')) {
        window.sessionStorage.removeItem('mz_open_easyswitch_after_onboarding');
        navigate('/easyswitch');
      }
    } catch {
      // Ignore storage access errors
    }
  }, [currentRole, navigate]);

  const defaultBranchId =
    pharmacySettings?.defaultBranchId || branches.find((b) => b.isDefault)?.branchId || null;

  const activeBranch = useMemo(
    () => branches.find((b) => b.branchId === selectedBranchId) || null,
    [branches, selectedBranchId]
  );

  const allProducts = useMemo(
    () => [...products, ...generalItems.map(generalItemToProductView)],
    [products, generalItems]
  );
  const allBatches = useMemo(
    () => [...batches, ...generalItems.map(generalItemToBatchView)],
    [batches, generalItems]
  );

  const summary = useMemo(
    () =>
      buildDashboardSummary({
        products: allProducts,
        batches: allBatches,
        sales,
        customers,
        suppliers,
        branchId: selectedBranchId,
        defaultBranchId,
        lowStockDefaultThreshold: pharmacySettings?.lowStockDefaultThreshold ?? 0,
        expiryAlertDays: 30,
      }),
    [allProducts, allBatches, sales, customers, suppliers, selectedBranchId, defaultBranchId, pharmacySettings?.lowStockDefaultThreshold]
  );

  const canViewAlerts = canAccessRoute(currentRole, '/alerts');
  const canViewPurchases = canAccessRoute(currentRole, '/purchases');
  const canViewReports = canAccessRoute(currentRole, '/reports');
  const canViewZenShield = canAccessRoute(currentRole, '/zenshield');

  const zenShieldSummary = useMemo(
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
        supplierLedger,
        returns,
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
      supplierLedger,
      returns,
      inventoryAdjustments,
      stockMovements,
      operatingExpenses,
      selectedBranchId,
      defaultBranchId,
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
        supplierLedger,
        returns,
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
      supplierLedger,
      returns,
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
        supplierLedger,
        returns,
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
      supplierLedger,
      returns,
      inventoryAdjustments,
      stockMovements,
      operatingExpenses,
      selectedBranchId,
      defaultBranchId,
      collectionStates,
      syncError,
    ]
  );
  const salesUnavailable =
    Boolean(syncError) || hasFailedCollection(collectionStates, ['sales']);
  const inventoryUnavailable =
    Boolean(syncError) ||
    hasFailedCollection(collectionStates, ['products', 'batches', 'generalItems']);
  const ledgerUnavailable =
    Boolean(syncError) || hasFailedCollection(collectionStates, ['customers', 'suppliers']);
  const hasAnyInventory = allProducts.length > 0 || allBatches.length > 0;
  const profileComplete = Boolean(
    currentPharmacy?.addressLine?.trim() &&
      currentPharmacy?.city?.trim() &&
      currentPharmacy?.state?.trim() &&
      currentPharmacy?.pincode?.trim() &&
      currentPharmacy?.phone?.trim()
  );
  const receiptConfigured = Boolean(
    pharmacySettings?.invoiceBranding?.tagline?.trim() ||
      pharmacySettings?.invoiceBranding?.headerNote?.trim() ||
      pharmacySettings?.invoiceBranding?.footerNote?.trim() ||
      pharmacySettings?.invoiceBranding?.termsAndConditions?.trim() ||
      (pharmacySettings?.invoiceBranding?.defaultPrintFormat &&
        pharmacySettings.invoiceBranding.defaultPrintFormat !== 'a4') ||
      (currentPharmacy?.invoicePrefix && currentPharmacy.invoicePrefix !== 'MZ')
  );
  const checklistSteps = useMemo(
    () => [
      {
        id: 'profile',
        title: t('dashboard.stepProfileTitle'),
        desc: t('dashboard.stepProfileDesc'),
        done: profileComplete,
        onClick: () => navigate('/settings'),
      },
      {
        id: 'product',
        title: t('dashboard.stepProductTitle'),
        desc: t('dashboard.stepProductDesc'),
        done: allProducts.length > 0,
        onClick: () => setIsAddProductOpen(true),
      },
      {
        id: 'customer',
        title: t('dashboard.stepCustomerTitle'),
        desc: t('dashboard.stepCustomerDesc'),
        done: customers.length > 0,
        onClick: () => navigate('/sales?tab=customers&new=true'),
      },
      {
        id: 'billing',
        title: t('dashboard.stepBillingTitle'),
        desc: t('dashboard.stepBillingDesc'),
        done: sales.length > 0,
        onClick: () => navigate('/pos'),
      },
      {
        id: 'receipt',
        title: t('dashboard.stepReceiptTitle'),
        desc: t('dashboard.stepReceiptDesc'),
        done: receiptConfigured,
        onClick: () => navigate('/settings'),
      },
    ],
    [t, profileComplete, allProducts.length, customers.length, sales.length, receiptConfigured, navigate]
  );
  const completedStepsCount = checklistSteps.filter((s) => s.done).length;
  const showOnboardingChecklist =
    isDataReady &&
    !syncError &&
    !dataLoading &&
    !inventoryUnavailable &&
    !salesUnavailable &&
    !ledgerUnavailable &&
    completedStepsCount < checklistSteps.length;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-5">
      <PageHeader
        title={currentPharmacy?.name || t('dashboard.welcome')}
        subtitle={`${activeBranch ? `${activeBranch.code} — ${activeBranch.name} · ` : ''}${t('dashboard.welcome')}`}
        actions={
          <button
            type="button"
            onClick={() => navigate('/pos')}
            className="w-full sm:w-auto px-5 py-2.5 bg-teal-700 hover:bg-teal-800 active:scale-[0.99] text-white text-xs sm:text-sm font-bold rounded-xl shadow-sm flex items-center justify-center gap-2 min-h-[44px] transition"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>{t('dashboard.newBill')}</span>
          </button>
        }
      />

      {(salesUnavailable || inventoryUnavailable || ledgerUnavailable) && (
        <div
          role="alert"
          className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs text-rose-900"
        >
          <div>
            <p className="font-bold">Some dashboard figures are unavailable</p>
            <p className="text-rose-800 mt-0.5">
              Zero balances are hidden until the underlying records load successfully.
            </p>
          </div>
          <button
            type="button"
            onClick={retrySync}
            className="px-3.5 py-2 bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded-xl min-h-[40px]"
          >
            Retry Sync
          </button>
        </div>
      )}

      {/* 4 Real-Data KPI Tiles (2 cols mobile, 4 cols desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard
          label={t('dashboard.todaySales')}
          value={salesUnavailable ? '—' : formatPaise(summary.todaySalesPaise)}
          sublabel={
            salesUnavailable
              ? 'Unavailable — retry sync'
              : t('dashboard.billsCompleted', { count: summary.todayBillsCount })
          }
          icon={IndianRupee}
          tone={salesUnavailable ? 'neutral' : 'teal'}
          onClick={() => navigate('/sales')}
        />
        <StatCard
          label={t('dashboard.lowStock')}
          value={inventoryUnavailable ? '—' : String(summary.lowStockCount)}
          sublabel={
            inventoryUnavailable
              ? 'Unavailable — retry sync'
              : summary.outOfStockCount > 0
                ? `${summary.outOfStockCount} out of stock · At/below threshold`
                : 'At or below reorder threshold'
          }
          icon={AlertTriangle}
          tone={inventoryUnavailable ? 'neutral' : summary.lowStockCount > 0 ? 'amber' : 'neutral'}
          onClick={() => navigate(canViewAlerts ? '/alerts?tab=low_stock' : '/inventory')}
        />
        <StatCard
          label={t('dashboard.expiringSoon')}
          value={inventoryUnavailable ? '—' : String(summary.expiring30Count)}
          sublabel={
            inventoryUnavailable
              ? 'Unavailable — retry sync'
              : t('dashboard.expiredCount', { count: summary.expiredCount })
          }
          icon={Clock}
          tone={
            inventoryUnavailable
              ? 'neutral'
              : summary.expiring30Count > 0 || summary.expiredCount > 0
                ? 'rose'
                : 'neutral'
          }
          onClick={() => navigate(canViewAlerts ? '/alerts?tab=expiring&window=0_30' : '/inventory')}
        />
        <StatCard
          label={t('dashboard.activeCatalog')}
          value={inventoryUnavailable ? '—' : String(summary.activeProductsCount)}
          sublabel={
            inventoryUnavailable
              ? 'Unavailable — retry sync'
              : t('dashboard.catalogSplit', {
                  meds: summary.activeMedicinesCount,
                  general: summary.activeGeneralItemsCount,
                })
          }
          icon={Package}
          tone="neutral"
          onClick={() => navigate('/inventory')}
        />
      </div>

      {/* Compact ZenShield Financial Health Strip */}
      {canViewZenShield && (
        <section
          aria-label="ZenShield Financial Health overview"
          className="bg-white rounded-2xl border border-slate-200 px-4 sm:px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xs font-bold text-slate-900">ZenShield Financial Health</h2>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>
                  Receivables:{' '}
                  <strong className="text-slate-800">
                    {zenShieldSummary.receivablesPaise !== null
                      ? formatPaise(zenShieldSummary.receivablesPaise)
                      : 'Unavailable'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Stock Exposure:{' '}
                  <strong
                    className={
                      zenShieldSummary.estimatedExposurePaise &&
                      zenShieldSummary.estimatedExposurePaise > 0
                        ? 'text-amber-800'
                        : 'text-slate-800'
                    }
                  >
                    {zenShieldSummary.estimatedExposurePaise !== null
                      ? formatPaise(zenShieldSummary.estimatedExposurePaise)
                      : 'Unavailable'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Attention:{' '}
                  <strong
                    className={
                      zenShieldSummary.attentionTasksCount > 0 ? 'text-rose-700' : 'text-emerald-700'
                    }
                  >
                    {zenShieldSummary.attentionTasksCount} open
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  ZenScore:{' '}
                  <strong className="text-teal-800">
                    {zenScoreResult.status === 'ready' && zenScoreResult.score !== null
                      ? `${zenScoreResult.score}/100`
                      : zenScoreResult.status === 'unavailable'
                        ? 'Unavailable'
                        : 'Awaiting data'}
                  </strong>
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('/zenshield')}
            className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 min-h-[38px] whitespace-nowrap shrink-0 transition-colors"
          >
            <span>Open ZenShield</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </section>
      )}

      {/* Compact ZenPulse Daily Briefing Card */}
      {canViewZenShield && (
        <ZenPulsePanel
          briefing={zenPulseBriefing}
          variant="compact"
          selectedDateIst={pulseDateIst}
          onDateChange={setPulseDateIst}
          pharmacyId={currentPharmacy?.pharmacyId}
          onOpenFullView={() => navigate('/zenshield?tab=zenpulse')}
        />
      )}

      {/* Persisted First-Time Onboarding Checklist */}
      {showOnboardingChecklist && (
        <section className="bg-white rounded-2xl border border-teal-200 shadow-xs overflow-hidden">
          <div className="px-4 sm:px-5 py-4 border-b border-teal-100 bg-teal-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">{t('dashboard.checklistTitle')}</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                {t('dashboard.checklistSubtitle', {
                  done: completedStepsCount,
                  total: checklistSteps.length,
                })}
              </p>
            </div>
            <div className="w-full sm:w-40 h-2 bg-teal-100 rounded-full overflow-hidden shrink-0">
              <div
                className="h-full bg-teal-700 rounded-full transition-all duration-300"
                style={{ width: `${Math.round((completedStepsCount / checklistSteps.length) * 100)}%` }}
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100">
            {checklistSteps.map((step) => (
              <button
                key={step.id}
                type="button"
                onClick={step.onClick}
                className="w-full px-4 sm:px-5 py-3 hover:bg-slate-50 text-left flex items-center justify-between gap-3 min-h-[52px] transition"
              >
                <div className="flex items-start gap-3 min-w-0">
                  {step.done ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <Circle className="w-4 h-4 text-slate-300 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <span
                      className={`text-xs font-bold block ${
                        step.done ? 'text-slate-500 line-through' : 'text-slate-900'
                      }`}
                    >
                      {step.title}
                    </span>
                    <span className="text-[11px] text-slate-500 block mt-0.5">{step.desc}</span>
                  </div>
                </div>
                {step.done ? (
                  <span className="text-[11px] font-semibold text-emerald-700 shrink-0">
                    {t('dashboard.stepDone')}
                  </span>
                ) : (
                  <ArrowRight className="w-4 h-4 text-teal-700 shrink-0" />
                )}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Quick Actions */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
          {t('dashboard.quickActions')}
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() => setIsAddProductOpen(true)}
            className="p-3.5 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
          >
            <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0">
              <Plus className="w-4 h-4" />
            </div>
            <span className="text-xs font-bold text-teal-950 leading-tight">
              {t('dashboard.addProduct')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => navigate('/catalogue')}
            className="p-3.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
          >
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Search className="w-4 h-4" />
            </div>
            <span className="text-xs font-bold text-slate-900 leading-tight">
              {t('dashboard.actionSearchMed')}
            </span>
          </button>

          {canViewPurchases ? (
            <button
              type="button"
              onClick={() => navigate('/purchases')}
              className="p-3.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
            >
              <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <Truck className="w-4 h-4" />
              </div>
              <span className="text-xs font-bold text-slate-900 leading-tight">
                {t('dashboard.actionAddPurchase')}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate('/inventory')}
              className="p-3.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
            >
              <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                <Package className="w-4 h-4" />
              </div>
              <span className="text-xs font-bold text-slate-900 leading-tight">
                {t('nav.inventory')}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => navigate('/sales?tab=customers')}
            className="p-3.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
          >
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <span className="text-xs font-bold text-slate-900 leading-tight">
              {t('nav.customers')}
            </span>
          </button>
        </div>
      </section>

      {/* Operational Lists: Recent Bills & Stock Attention */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Recent Bills */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
          <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ReceiptIndianRupee className="w-4 h-4 text-teal-700" />
              <span>{t('dashboard.recentSales')}</span>
            </h2>
            <button
              type="button"
              onClick={() => navigate('/sales')}
              className="text-xs font-semibold text-teal-700 hover:text-teal-800 inline-flex items-center gap-1 min-h-[36px] px-1"
            >
              <span>{t('dashboard.viewAllSales')}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {syncError ? (
            <div className="p-6 text-center text-xs text-rose-700">
              Unable to load recent sales right now. Check the sync error banner above to retry.
            </div>
          ) : summary.recentSales.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 space-y-2">
              <p>{t('dashboard.noRecentSales')}</p>
              <button
                type="button"
                onClick={() => navigate('/pos')}
                className="text-xs font-semibold text-teal-700 hover:underline min-h-[36px] px-2"
              >
                {t('dashboard.stepBillingDesc')}
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {summary.recentSales.map((s) => (
                <button
                  key={s.saleId}
                  type="button"
                  onClick={() => navigate(`/sales/${s.saleId}`)}
                  className="w-full px-4 py-3 hover:bg-slate-50 text-left flex items-center justify-between gap-3 min-h-[56px] transition"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-teal-800 truncate">
                        {s.invoiceNumber}
                      </span>
                      {s.status === 'cancelled' && (
                        <span className="text-[10px] font-bold uppercase text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded">
                          Cancelled
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 truncate mt-0.5">
                      {s.customerName || t('common.walkIn')} ·{' '}
                      <span className="uppercase">{s.paymentMode}</span>
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-bold text-slate-900 tabular-nums">
                      {formatPaise(s.totalPaise)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {new Date(s.createdAt).toLocaleTimeString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          {!ledgerUnavailable && !salesUnavailable && (
            <div className="mt-auto px-4 py-3 bg-slate-50 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-[11px] text-slate-500 block">
                  {t('dashboard.udharSummary')}
                </span>
                <span
                  className={`font-bold tabular-nums ${
                    summary.totalUdharDuePaise > 0 ? 'text-amber-800' : 'text-slate-600'
                  }`}
                >
                  {summary.totalUdharDuePaise > 0
                    ? formatPaise(summary.totalUdharDuePaise)
                    : 'No outstanding dues'}
                </span>
              </div>
              {canViewPurchases && (
                <div className="text-right">
                  <span className="text-[11px] text-slate-500 block">
                    {t('dashboard.payableSummary')}
                  </span>
                  <span className="font-bold text-slate-900 tabular-nums">
                    {formatPaise(summary.totalPayablePaise)}
                  </span>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Stock Attention Needed */}
        <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
          <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <span>{t('dashboard.attentionRequired')}</span>
            </h2>
            <button
              type="button"
              onClick={() => navigate(canViewAlerts ? '/alerts' : '/inventory')}
              className="text-xs font-semibold text-teal-700 hover:text-teal-800 inline-flex items-center gap-1 min-h-[36px] px-1"
            >
              <span>{canViewAlerts ? t('dashboard.actionAlerts') : t('nav.inventory')}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {syncError ? (
            <div className="p-6 text-center text-xs text-rose-700">
              Unable to load inventory alerts right now. Check the sync error banner above to retry.
            </div>
          ) : !hasAnyInventory ? (
            <div className="p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-2.5">
              <Package className="w-7 h-7 text-slate-300" />
              <span>No alerts yet. Add products to monitor low stock and expiry dates.</span>
              <button
                type="button"
                onClick={() => setIsAddProductOpen(true)}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold min-h-[36px]"
              >
                {t('dashboard.addProduct')}
              </button>
            </div>
          ) : summary.lowStockItems.length === 0 && summary.expiringItems.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
              <CheckCircle2 className="w-7 h-7 text-emerald-600" />
              <span>{t('dashboard.allStockHealthy')}</span>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {summary.expiringItems.slice(0, 3).map((item) => (
                <button
                  key={`exp-${item.batchId}`}
                  type="button"
                  onClick={() =>
                    navigate(
                      canViewAlerts
                        ? `/alerts?tab=expiring&search=${encodeURIComponent(item.batchNumber)}`
                        : `/inventory?tab=batches&batchId=${encodeURIComponent(item.batchId)}`
                    )
                  }
                  className="w-full px-4 py-3 hover:bg-slate-50 text-left flex items-center justify-between gap-3 min-h-[54px] transition"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">
                      {item.productName}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono truncate">
                      Batch {item.batchNumber} · Exp {formatExpiryDisplay(item.expiryDate)}
                    </div>
                  </div>
                  <span className="shrink-0 px-2 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-bold tabular-nums">
                    {item.daysLeft === 0 ? 'Today' : `${item.daysLeft}d left`}
                  </span>
                </button>
              ))}

              {summary.lowStockItems.slice(0, 3).map((item) => (
                <button
                  key={`low-${item.productId}`}
                  type="button"
                  onClick={() =>
                    navigate(
                      item.productType === 'general'
                        ? `/inventory?tab=general&itemId=${encodeURIComponent(item.productId)}`
                        : `/inventory?tab=pharmacy&productId=${encodeURIComponent(item.productId)}`
                    )
                  }
                  className="w-full px-4 py-3 hover:bg-slate-50 text-left flex items-center justify-between gap-3 min-h-[54px] transition"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 truncate">{item.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {item.productType === 'general' ? 'General Item' : 'Medicine'} · Min {item.threshold}
                    </div>
                  </div>
                  <span className="shrink-0 px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold tabular-nums">
                    {item.unitsOnHand} left
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      <AccessibleDialog
        open={isAddProductOpen}
        onClose={() => setIsAddProductOpen(false)}
        title={t('dashboard.addProductTitle')}
        subtitle={t('dashboard.addProductSubtitle')}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => {
              setIsAddProductOpen(false);
              navigate('/inventory?tab=pharmacy&new=medicine');
            }}
            className="w-full p-4 rounded-2xl border border-slate-200 hover:border-teal-500 hover:bg-teal-50/40 text-left flex items-start gap-3.5 transition min-h-[68px]"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-700 border border-teal-200 flex items-center justify-center shrink-0">
              <Pill className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="text-sm font-bold text-slate-900 block">
                {t('dashboard.addMedicine')}
              </span>
              <span className="text-xs text-slate-500 leading-relaxed block mt-0.5">
                {t('dashboard.addMedicineDesc')}
              </span>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsAddProductOpen(false);
              navigate('/inventory?tab=general&new=general');
            }}
            className="w-full p-4 rounded-2xl border border-slate-200 hover:border-indigo-400 hover:bg-indigo-50/40 text-left flex items-start gap-3.5 transition min-h-[68px]"
          >
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 flex items-center justify-center shrink-0">
              <ShoppingBag className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="text-sm font-bold text-slate-900 block">
                {t('dashboard.addGeneralItem')}
              </span>
              <span className="text-xs text-slate-500 leading-relaxed block mt-0.5">
                {t('dashboard.addGeneralItemDesc')}
              </span>
            </div>
          </button>
        </div>
      </AccessibleDialog>
    </div>
  );
};
