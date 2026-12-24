import React, { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShoppingCart,
  IndianRupee,
  AlertTriangle,
  Clock,
  Package,
  Search,
  Truck,
  FileText,
  ArrowRight,
  CheckCircle2,
  ReceiptIndianRupee,
} from 'lucide-react';
import { usePharmacy } from '../services/store.tsx';
import { useI18n } from '../i18n/index.tsx';
import { buildDashboardSummary } from '../domain/dashboardSummary.ts';
import { generalItemToBatchView, generalItemToProductView } from '../domain/generalItems.ts';
import { canAccessRoute, formatExpiryDisplay, formatPaise } from '../domain/rules.ts';
import { PageHeader, StatCard } from '../components/ui/Primitives.tsx';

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
    syncError,
    dataLoading,
  } = usePharmacy();
  const { t } = useI18n();
  const navigate = useNavigate();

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
  const hasAnyInventory = allProducts.length > 0 || allBatches.length > 0;
  const isCleanNewWorkspace =
    !syncError && !dataLoading && allProducts.length === 0 && sales.length === 0 && customers.length === 0;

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

      {/* 4 Real-Data KPI Tiles (2 cols mobile, 4 cols desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard
          label={t('dashboard.todaySales')}
          value={formatPaise(summary.todaySalesPaise)}
          sublabel={t('dashboard.billsCompleted', { count: summary.todayBillsCount })}
          icon={IndianRupee}
          tone="teal"
          onClick={() => navigate('/sales')}
        />
        <StatCard
          label={t('dashboard.lowStock')}
          value={String(summary.lowStockCount)}
          sublabel={
            summary.outOfStockCount > 0
              ? `${summary.outOfStockCount} out of stock · At/below threshold`
              : 'At or below reorder threshold'
          }
          icon={AlertTriangle}
          tone={summary.lowStockCount > 0 ? 'amber' : 'neutral'}
          onClick={() => navigate(canViewAlerts ? '/alerts?tab=low_stock' : '/inventory')}
        />
        <StatCard
          label={t('dashboard.expiringSoon')}
          value={String(summary.expiring30Count)}
          sublabel={t('dashboard.expiredCount', { count: summary.expiredCount })}
          icon={Clock}
          tone={summary.expiring30Count > 0 || summary.expiredCount > 0 ? 'rose' : 'neutral'}
          onClick={() => navigate(canViewAlerts ? '/alerts?tab=expiring&window=0_30' : '/inventory')}
        />
        <StatCard
          label={t('dashboard.activeCatalog')}
          value={String(summary.activeProductsCount)}
          sublabel={t('dashboard.catalogSplit', {
            meds: summary.activeMedicinesCount,
            general: summary.activeGeneralItemsCount,
          })}
          icon={Package}
          tone="neutral"
          onClick={() => navigate('/inventory')}
        />
      </div>

      {/* Clean First-Time Workspace Onboarding */}
      {isCleanNewWorkspace && (
        <section className="bg-white rounded-2xl border border-teal-200 shadow-xs p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-slate-900">Get Started with Your Clean Pharmacy Workspace</h2>
            <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
              Your workspace starts completely empty—no sample inventory, customers, or sales have been added. Add your first product or customer to begin billing.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/inventory?new=true')}
              className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold rounded-xl min-h-[40px]"
            >
              Add Product
            </button>
            <button
              type="button"
              onClick={() => navigate('/sales?tab=customers&new=true')}
              className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl min-h-[40px]"
            >
              Add Customer
            </button>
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
            onClick={() => navigate('/pos')}
            className="p-3.5 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
          >
            <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0">
              <ShoppingCart className="w-4 h-4" />
            </div>
            <span className="text-xs font-bold text-teal-950 leading-tight">
              {t('dashboard.newBill')}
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
            onClick={() => navigate('/sales')}
            className="p-3.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left flex items-center gap-3 min-h-[56px] transition"
          >
            <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <span className="text-xs font-bold text-slate-900 leading-tight">
              {t('dashboard.actionViewSales')}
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
            <div className="p-6 text-center text-xs text-slate-500 space-y-3">
              <p>{t('dashboard.noRecentSales')}</p>
              <button
                type="button"
                onClick={() => navigate('/pos')}
                className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold min-h-[36px]"
              >
                {t('dashboard.newBill')}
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

          {!syncError && (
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
                onClick={() => navigate('/inventory')}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold min-h-[36px]"
              >
                Add Product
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
    </div>
  );
};
