import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertOctagon,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  EyeOff,
  History,
  Lock,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShoppingCart,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { usePharmacy } from '../services/store.tsx';
import { useI18n } from '../i18n/index.tsx';
import {
  formatExpiryDisplay,
  formatPaise,
  getKolkataDateRangeBounds,
} from '../domain/rules.ts';
import { doesRecordMatchBranch } from '../domain/inventoryErp.ts';
import {
  computeUnifiedAlertsSummary,
  matchesAlertSearch,
  type ExpiringWindowBucket,
  type UnifiedAlertSeverity,
  type UnifiedInventoryAlert,
} from '../domain/alertsEngine.ts';
import { AccessibleDialog } from '../components/common/AccessibleDialog.tsx';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../firebase.ts';
import { getScopedStorageKey } from '../lib/firebaseConfig.ts';
import { hasFailedCollection } from '../domain/syncLifecycle.ts';

type AlertTab =
  | 'all'
  | 'low_stock'
  | 'out_of_stock'
  | 'expiring'
  | 'expired'
  | 'return_candidates'
  | 'quarantine_writeoff'
  | 'trend_history'
  | 'reorder';

type ExpiringSubFilter = 'all' | ExpiringWindowBucket;
type ItemKindFilter = 'all' | 'medicine' | 'general';
type SeverityFilter = 'all' | UnifiedAlertSeverity;

const VALID_TABS: ReadonlySet<AlertTab> = new Set([
  'all',
  'low_stock',
  'out_of_stock',
  'expiring',
  'expired',
  'return_candidates',
  'quarantine_writeoff',
  'trend_history',
  'reorder',
]);

function readDismissedMap(storageKey: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDismissedMap(storageKey: string, map: Record<string, string>): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export const AlertsPage: React.FC = () => {
  const {
    currentUser,
    currentPharmacy,
    batches,
    products,
    generalItems,
    sales,
    purchases,
    suppliers,
    stockMovements,
    inventoryAdjustments,
    pharmacySettings,
    branches,
    selectedBranchId,
    currentRole,
    dataLoading,
    dataSyncStatus,
    collectionStates,
    lastSyncedAt,
    syncError,
    lastMutationError,
    clearMutationError,
    retrySync,
    changeBatchStatus,
    approveReorderDraftPos,
  } = usePharmacy();

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t } = useI18n();

  // One source of truth for dashboard links, reloads and browser navigation.
  const tabParam = searchParams.get('tab') as AlertTab | null;
  const legacyWindow = new Map<string, ExpiringSubFilter>([
    ['30', '0_30'], ['60', '31_60'], ['90', '61_90'],
  ]).get(tabParam ?? '');
  const activeTab: AlertTab = legacyWindow ? 'expiring'
    : tabParam && VALID_TABS.has(tabParam) ? tabParam : 'all';
  const windowParam = searchParams.get('window') ?? legacyWindow;
  const expiringWindowFilter: ExpiringSubFilter =
    windowParam === '0_30' || windowParam === '31_60' || windowParam === '61_90'
      ? windowParam : 'all';
  const searchQuery = searchParams.get('search') || '';
  const setSearchQuery = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set('search', value);
    else next.delete('search');
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };
  const setExpiringWindowFilter = (value: ExpiringSubFilter) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'expiring');
    next.set('window', value);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };
  const [itemKindFilter, setItemKindFilter] = useState<ItemKindFilter>('all');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [showDismissed, setShowDismissed] = useState(false);

  // Periodic live reference clock so expiry boundaries update cleanly
  const [referenceDate, setReferenceDate] = useState<Date>(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setReferenceDate(new Date());
    }, 60000);
    return () => window.clearInterval(timer);
  }, []);

  // Refresh clock whenever persisted inventory records mutate
  useEffect(() => {
    setReferenceDate(new Date());
  }, [products, batches, generalItems, pharmacySettings, selectedBranchId]);

  const handleTabChange = (nextTab: AlertTab) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('tab', nextTab);
        if (nextTab !== 'expiring') next.delete('window');
        return next;
      },
      { replace: true }
    );
  };

  // Dismissed / acknowledged fingerprints scoped per project + database + user + pharmacy + branch
  const dismissStorageKey = getScopedStorageKey(
    `alerts_dismissed_${currentPharmacy?.pharmacyId || 'none'}_${selectedBranchId || 'ALL'}`,
    {
      projectId: FIREBASE_PROJECT_ID,
      databaseId: FIRESTORE_DATABASE_ID,
      uid: currentUser?.uid || 'anon',
    }
  );
  const [dismissedFingerprints, setDismissedFingerprints] = useState<Record<string, string>>(() =>
    readDismissedMap(dismissStorageKey)
  );
  useEffect(() => {
    setDismissedFingerprints(readDismissedMap(dismissStorageKey));
  }, [dismissStorageKey]);

  const handleDismissAlert = (alert: UnifiedInventoryAlert) => {
    const next = { ...dismissedFingerprints, [alert.id]: alert.fingerprint };
    setDismissedFingerprints(next);
    writeDismissedMap(dismissStorageKey, next);
  };

  const handleRestoreAlert = (alertId: string) => {
    const next = { ...dismissedFingerprints };
    delete next[alertId];
    setDismissedFingerprints(next);
    writeDismissedMap(dismissStorageKey, next);
  };

  // Batch disposition modal state
  const [actionModal, setActionModal] = useState<{
    batchId: string;
    productName: string;
    batchNumber: string;
    action: 'quarantine' | 'return' | 'write_off';
  } | null>(null);
  const [actionReason, setActionReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [isActionSubmitting, setIsActionSubmitting] = useState(false);

  // Reorder PO state
  const [selectedReorderIds, setSelectedReorderIds] = useState<Record<string, boolean>>({});
  const [reorderQuantities, setReorderQuantities] = useState<Record<string, number>>({});
  const [reorderBusy, setReorderBusy] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);
  const [reorderNotice, setReorderNotice] = useState<{
    message: string;
    poNumbers: string[];
  } | null>(null);

  const unified = useMemo(
    () =>
      computeUnifiedAlertsSummary({
        products,
        batches,
        generalItems,
        branches,
        branchId: selectedBranchId,
        pharmacySettings,
        stockMovements,
        inventoryAdjustments,
        sales,
        purchases,
        suppliers,
        referenceDate,
        dismissedFingerprints,
      }),
    [
      products,
      batches,
      generalItems,
      branches,
      selectedBranchId,
      pharmacySettings,
      stockMovements,
      inventoryAdjustments,
      sales,
      purchases,
      suppliers,
      referenceDate,
      dismissedFingerprints,
    ]
  );

  // Auto-prune stale dismissed fingerprints once underlying inventory changes resolve them
  useEffect(() => {
    const liveFingerprintById = new Map(unified.allAlerts.map((a) => [a.id, a.fingerprint]));
    let changed = false;
    const pruned: Record<string, string> = {};
    for (const [id, fp] of Object.entries(dismissedFingerprints)) {
      if (liveFingerprintById.get(id) === fp) {
        pruned[id] = fp;
      } else {
        changed = true;
      }
    }
    if (changed) {
      setDismissedFingerprints(pruned);
      writeDismissedMap(dismissStorageKey, pruned);
    }
  }, [unified.allAlerts, dismissedFingerprints, dismissStorageKey]);

  useEffect(() => {
    setReorderQuantities((prev) => {
      const next = { ...prev };
      for (const s of unified.reorderSuggestions) {
        if (next[s.productId] === undefined) {
          next[s.productId] = s.suggestedOrderUnits;
        }
      }
      return next;
    });
  }, [unified.reorderSuggestions]);

  const todaySalesSummary = useMemo(() => {
    const todayBounds = getKolkataDateRangeBounds('today', undefined, undefined, referenceDate);
    const todaySales = sales.filter((s) => {
      if (s.status !== 'completed') return false;
      if (!doesRecordMatchBranch(s.branchId, selectedBranchId, unified.defaultBranchId)) return false;
      const createdMs = new Date(s.createdAt).getTime();
      return createdMs >= todayBounds.startMs && createdMs <= todayBounds.endMs;
    });
    return {
      count: todaySales.length,
      totalPaise: todaySales.reduce((acc, s) => acc + s.totalPaise, 0),
    };
  }, [sales, selectedBranchId, unified.defaultBranchId, referenceDate]);

  const filteredAlerts = useMemo(() => {
    const pool =
      activeTab === 'low_stock'
        ? unified.lowStockAlerts
        : activeTab === 'out_of_stock'
          ? unified.outOfStockAlerts
          : activeTab === 'expiring'
            ? unified.expiringSoonAlerts.filter((a) =>
                expiringWindowFilter === 'all' ? true : a.expiringWindow === expiringWindowFilter
              )
            : activeTab === 'expired'
              ? unified.expiredAlerts
              : unified.allAlerts;

    return pool.filter((alert) => {
      if (!showDismissed && alert.isDismissed) return false;
      if (itemKindFilter !== 'all' && alert.itemKind !== itemKindFilter) return false;
      if (severityFilter !== 'all' && alert.severity !== severityFilter) return false;
      return matchesAlertSearch(alert, searchQuery);
    });
  }, [
    activeTab,
    unified,
    expiringWindowFilter,
    showDismissed,
    itemKindFilter,
    severityFilter,
    searchQuery,
  ]);

  const filteredReturnCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unified.expirySummary.supplierReturnCandidates.filter((item) => {
      if (!q) return true;
      return (
        item.productName.toLowerCase().includes(q) ||
        item.batch.batchNumber.toLowerCase().includes(q) ||
        (item.batch.supplierName || '').toLowerCase().includes(q)
      );
    });
  }, [unified.expirySummary.supplierReturnCandidates, searchQuery]);

  const filteredReorderSuggestions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return unified.reorderSuggestions.filter((s) => {
      if (!q) return true;
      return (
        s.productName.toLowerCase().includes(q) ||
        s.supplierName.toLowerCase().includes(q) ||
        (s.strength || '').toLowerCase().includes(q)
      );
    });
  }, [unified.reorderSuggestions, searchQuery]);

  const selectedReorderList = useMemo(
    () => unified.reorderSuggestions.filter((s) => selectedReorderIds[s.productId]),
    [unified.reorderSuggestions, selectedReorderIds]
  );

  // Navigation deep-link helpers preserving productId, batchId, pharmacy/branch context
  const handleViewProduct = (alert: UnifiedInventoryAlert) => {
    if (alert.itemKind === 'general') {
      navigate(`/inventory?tab=general&itemId=${encodeURIComponent(alert.productId)}`);
    } else {
      navigate(`/inventory?tab=pharmacy&productId=${encodeURIComponent(alert.productId)}`);
    }
  };

  const handleViewBatch = (alert: UnifiedInventoryAlert) => {
    if (alert.itemKind === 'general') {
      navigate(`/inventory?tab=general&itemId=${encodeURIComponent(alert.productId)}`);
    } else if (alert.batchId) {
      navigate(`/inventory?tab=batches&batchId=${encodeURIComponent(alert.batchId)}`);
    } else {
      navigate(`/inventory?tab=batches&productId=${encodeURIComponent(alert.productId)}`);
    }
  };

  const handleRestockAction = (alert: UnifiedInventoryAlert) => {
    if (alert.itemKind === 'general') {
      navigate(`/inventory?tab=general&itemId=${encodeURIComponent(alert.productId)}&action=restock`);
      return;
    }
    if (currentRole === 'owner') {
      navigate(`/purchases?productId=${encodeURIComponent(alert.productId)}`);
    } else {
      navigate(`/inventory?tab=pharmacy&productId=${encodeURIComponent(alert.productId)}`);
    }
  };

  const handleAdjustStockAction = (alert: UnifiedInventoryAlert) => {
    if (alert.itemKind === 'general') {
      navigate(`/inventory?tab=general&itemId=${encodeURIComponent(alert.productId)}&action=adjust`);
      return;
    }
    if (alert.batchId) {
      navigate(
        `/inventory?tab=batches&batchId=${encodeURIComponent(alert.batchId)}&action=adjust`
      );
    } else {
      navigate(`/inventory?tab=batches&productId=${encodeURIComponent(alert.productId)}`);
    }
  };

  const openDispositionModal = (
    batchId: string,
    productName: string,
    batchNumber: string,
    action: 'quarantine' | 'return' | 'write_off'
  ) => {
    setActionError(null);
    setActionReason('');
    setActionModal({ batchId, productName, batchNumber, action });
  };

  const handleExecuteBatchAction = async () => {
    if (!actionModal) return;
    if (
      (actionModal.action === 'write_off' || actionModal.action === 'return') &&
      !actionReason.trim()
    ) {
      setActionError('Reason is required for this action.');
      return;
    }
    setActionError(null);
    setIsActionSubmitting(true);
    try {
      await changeBatchStatus(actionModal.batchId, actionModal.action, actionReason.trim());
      setActionModal(null);
      setActionReason('');
    } catch (err: any) {
      setActionError(err?.message || 'Batch disposition failed.');
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const handleApproveDraftPos = async () => {
    if (currentRole !== 'owner') {
      setReorderError('Owner approval is required before creating Purchase Orders.');
      return;
    }
    if (selectedReorderList.length === 0) {
      setReorderError('Select at least one medicine suggestion first.');
      return;
    }
    setReorderError(null);
    setReorderBusy(true);
    try {
      const res = await approveReorderDraftPos({
        branchId: selectedBranchId ?? unified.defaultBranchId,
        items: selectedReorderList.map((s) => {
          const qty = Math.max(1, Math.round(reorderQuantities[s.productId] ?? s.suggestedOrderUnits));
          const unitPricePaise = Math.max(
            1,
            Math.round(s.estimatedOrderCostPaise / Math.max(1, s.suggestedOrderUnits))
          );
          return {
            productId: s.productId,
            supplierId: s.supplierId,
            supplierName: s.supplierName,
            quantity: qty,
            purchasePricePaise: unitPricePaise,
            notes: s.explanation,
          };
        }),
      });
      setSelectedReorderIds({});
      setReorderNotice({
        message: `Created ${res.createdPurchaseIds.length} Draft Purchase Order(s) pending stock inward GRN.`,
        poNumbers: res.poNumbers,
      });
    } catch (err: any) {
      setReorderError(err?.message || 'Failed to create draft POs.');
    } finally {
      setReorderBusy(false);
    }
  };

  const isAlertListTab =
    activeTab === 'all' ||
    activeTab === 'low_stock' ||
    activeTab === 'out_of_stock' ||
    activeTab === 'expiring' ||
    activeTab === 'expired';

  const hasPersistedData =
    products.length > 0 || batches.length > 0 || generalItems.length > 0;
  const isInitialLoading = dataLoading && !hasPersistedData;

  const urgentReorderCount = unified.reorderSuggestions.filter(
    (r) => r.urgency === 'critical' || r.urgency === 'high'
  ).length;

  const renderSeverityPill = (severity: UnifiedAlertSeverity, categoryLabel: string) => {
    const tone =
      severity === 'critical'
        ? 'bg-red-50 text-red-800 border-red-200'
        : severity === 'high'
          ? 'bg-amber-50 text-amber-900 border-amber-200'
          : 'bg-slate-100 text-slate-800 border-slate-200';
    return (
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold whitespace-nowrap ${tone}`}
      >
        {severity === 'critical' ? (
          <AlertOctagon className="w-3 h-3 shrink-0" />
        ) : severity === 'high' ? (
          <AlertTriangle className="w-3 h-3 shrink-0" />
        ) : (
          <Clock className="w-3 h-3 shrink-0" />
        )}
        <span>{categoryLabel}</span>
      </span>
    );
  };

  const categoryShortLabel = (cat: UnifiedInventoryAlert['category']): string => {
    switch (cat) {
      case 'expired':
        return 'Expired';
      case 'out_of_stock':
        return 'Out of Stock';
      case 'expiring_soon':
        return 'Expiring Soon';
      case 'low_stock':
        return 'Low Stock';
    }
  };

  const renderAlertActions = (alert: UnifiedInventoryAlert, compact = false) => {
    const btnBase = compact
      ? 'px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 min-h-[44px] transition'
      : 'px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1 min-h-[34px] transition';

    return (
      <div className={`flex flex-wrap items-center ${compact ? 'gap-2 pt-2' : 'justify-end gap-1.5'}`}>
        {(alert.category === 'low_stock' || alert.category === 'out_of_stock') && (
          <>
            <button
              type="button"
              onClick={() => handleViewProduct(alert)}
              className={`${btnBase} border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}
            >
              <span>View Product</span>
            </button>
            <button
              type="button"
              onClick={() => handleRestockAction(alert)}
              className={`${btnBase} border-teal-700 bg-teal-700 text-white hover:bg-teal-800`}
            >
              <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
              <span>Restock</span>
            </button>
            {(currentRole === 'owner' || alert.itemKind === 'general') && (
              <button
                type="button"
                onClick={() => handleAdjustStockAction(alert)}
                className={`${btnBase} border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100`}
              >
                <span>Adjust Stock</span>
              </button>
            )}
          </>
        )}

        {alert.category === 'expiring_soon' && (
          <>
            <button
              type="button"
              onClick={() => handleViewBatch(alert)}
              className={`${btnBase} border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}
            >
              <span>{alert.itemKind === 'general' ? 'View Item' : 'View Batch'}</span>
            </button>
            {alert.itemKind === 'medicine' && alert.batchId && currentRole === 'owner' && (
              <button
                type="button"
                onClick={() =>
                  openDispositionModal(
                    alert.batchId!,
                    alert.productName,
                    alert.batchNumber || '—',
                    'quarantine'
                  )
                }
                className={`${btnBase} border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100`}
              >
                <span>Quarantine</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => handleAdjustStockAction(alert)}
              className={`${btnBase} border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100`}
            >
              <span>Review Expiry</span>
            </button>
          </>
        )}

        {alert.category === 'expired' && (
          <>
            <button
              type="button"
              onClick={() => handleViewBatch(alert)}
              className={`${btnBase} border-slate-200 bg-white text-slate-700 hover:bg-slate-50`}
            >
              <span>{alert.itemKind === 'general' ? 'View Item' : 'View Batch'}</span>
            </button>
            {alert.itemKind === 'medicine' && alert.batchId && currentRole === 'owner' ? (
              <>
                <button
                  type="button"
                  onClick={() =>
                    openDispositionModal(
                      alert.batchId!,
                      alert.productName,
                      alert.batchNumber || '—',
                      'quarantine'
                    )
                  }
                  className={`${btnBase} border-slate-200 bg-slate-100 text-slate-800 hover:bg-slate-200`}
                >
                  <span>Quarantine</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openDispositionModal(
                      alert.batchId!,
                      alert.productName,
                      alert.batchNumber || '—',
                      'write_off'
                    )
                  }
                  className={`${btnBase} border-red-200 bg-red-50 text-red-700 hover:bg-red-100`}
                >
                  <span>Write Off</span>
                </button>
              </>
            ) : alert.itemKind === 'general' ? (
              <button
                type="button"
                onClick={() => handleAdjustStockAction(alert)}
                className={`${btnBase} border-red-200 bg-red-50 text-red-700 hover:bg-red-100`}
              >
                <span>Adjust Stock</span>
              </button>
            ) : null}
          </>
        )}

        {alert.isDismissed ? (
          <button
            type="button"
            onClick={() => handleRestoreAlert(alert.id)}
            className={`${btnBase} border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100`}
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>Restore</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => handleDismissAlert(alert)}
            aria-label={`Dismiss alert for ${alert.productName}`}
            className={`${btnBase} border-slate-200 bg-white text-slate-500 hover:text-slate-800 hover:bg-slate-50`}
          >
            <EyeOff className="w-3.5 h-3.5 shrink-0" />
            <span>Dismiss</span>
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 py-4 sm:py-6 pb-8 space-y-5 overflow-x-hidden">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            {t('alerts.title')}
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
            Branch: <span className="font-semibold text-slate-800">{unified.branchName}</span> ·
            Business date:{' '}
            <span className="font-medium text-slate-700 tabular-nums">
              {referenceDate.toLocaleDateString('en-IN', {
                timeZone: 'Asia/Kolkata',
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })}
            </span>{' '}
            · {unified.counts.activeVisibleCount} active · {unified.warningWindowDays}d expiry window
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            className={`text-[11px] font-medium tabular-nums ${
              syncError ||
              hasFailedCollection(collectionStates, ['products', 'batches', 'generalItems'])
                ? 'text-rose-700'
                : dataSyncStatus === 'network_unavailable'
                  ? 'text-amber-700'
                  : 'text-slate-500'
            }`}
          >
            {dataSyncStatus === 'permission_denied' || syncError
              ? 'Sync failed — Retry required'
              : dataSyncStatus === 'network_unavailable'
                ? 'Offline — cached view'
                : dataSyncStatus === 'missing_index'
                  ? 'Index required — Retry after update'
                  : dataSyncStatus === 'error'
                    ? 'Sync error — Retry required'
                    : dataLoading || !lastSyncedAt
                      ? 'Loading live inventory…'
                      : dataSyncStatus === 'subscription_restricted'
                        ? 'Read-only (subscription restricted)'
                        : `Synced ${new Date(lastSyncedAt).toLocaleTimeString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            hour: '2-digit',
                            minute: '2-digit',
                          })} IST`}
          </span>
          <button
            type="button"
            onClick={() => {
              setReferenceDate(new Date());
              retrySync();
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${dataLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Real Firestore Sync / Mutation Error Banner (never replaced with mock data) */}
      {(syncError || lastMutationError) && (
        <div
          role="alert"
          className="p-4 rounded-2xl border border-red-200 bg-red-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-900"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-bold">
                {syncError
                  ? `Unable to load live inventory (${syncError.path})`
                  : 'Unable to save last update'}
              </p>
              <p className="text-red-800 break-words">
                {syncError?.message || lastMutationError}
              </p>
            </div>
          </div>
          {syncError ? (
            <button
              type="button"
              onClick={() => {
                setReferenceDate(new Date());
                retrySync();
              }}
              className="px-3.5 py-2 rounded-xl bg-red-700 hover:bg-red-800 text-white font-semibold shrink-0 min-h-[40px]"
            >
              Retry Sync
            </button>
          ) : (
            <button
              type="button"
              onClick={clearMutationError}
              className="px-3.5 py-2 rounded-xl bg-red-700 hover:bg-red-800 text-white font-semibold shrink-0 min-h-[40px]"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* KPI Strip (Unified Counts, Responsive Grid) */}
      {(() => {
        const alertsUnavailable =
          Boolean(syncError) ||
          hasFailedCollection(collectionStates, ['products', 'batches', 'generalItems']);
        const salesUnavailable =
          Boolean(syncError) || hasFailedCollection(collectionStates, ['sales']);
        return (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
            <button
              type="button"
              onClick={() => handleTabChange('expired')}
              className="p-4 bg-white rounded-2xl border border-slate-200 hover:border-red-300 text-left space-y-1 transition min-w-0"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-red-700">
                <span className="truncate">Expired Stock</span>
                <AlertOctagon className="w-4 h-4 text-red-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums">
                {alertsUnavailable ? '—' : unified.counts.expired}
              </div>
              <div className="text-[11px] text-slate-500 font-medium tabular-nums truncate">
                {alertsUnavailable
                  ? 'Unavailable — retry sync'
                  : `Cost ${formatPaise(unified.expirySummary.expiredCostValuationPaise)}`}
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('out_of_stock')}
              className="p-4 bg-white rounded-2xl border border-slate-200 hover:border-red-300 text-left space-y-1 transition min-w-0"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-red-700">
                <span className="truncate">Out of Stock</span>
                <Archive className="w-4 h-4 text-red-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums">
                {alertsUnavailable ? '—' : unified.counts.outOfStock}
              </div>
              <div className="text-[11px] text-slate-500 font-medium truncate">
                {alertsUnavailable ? 'Unavailable — retry sync' : 'Zero sellable inventory'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('low_stock')}
              className="p-4 bg-white rounded-2xl border border-slate-200 hover:border-amber-300 text-left space-y-1 transition min-w-0"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-amber-800">
                <span className="truncate">Low Stock</span>
                <TrendingDown className="w-4 h-4 text-amber-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums">
                {alertsUnavailable ? '—' : unified.counts.lowStock}
              </div>
              <div className="text-[11px] text-slate-500 font-medium truncate">
                {alertsUnavailable ? 'Unavailable — retry sync' : 'At or below reorder threshold'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('expiring')}
              className="p-4 bg-white rounded-2xl border border-slate-200 hover:border-amber-300 text-left space-y-1 transition min-w-0"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-amber-800">
                <span className="truncate">Expiring ≤{unified.warningWindowDays}d</span>
                <Clock className="w-4 h-4 text-amber-600 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-slate-900 tabular-nums">
                {alertsUnavailable ? '—' : unified.counts.expiringSoon}
              </div>
              <div className="text-[11px] text-slate-500 font-medium tabular-nums truncate">
                {alertsUnavailable
                  ? 'Unavailable — retry sync'
                  : `${unified.counts.expiring30} critical ≤30d`}
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleTabChange('reorder')}
              className="col-span-2 md:col-span-1 p-4 bg-slate-900 text-white rounded-2xl text-left space-y-1 hover:bg-slate-800 transition min-w-0"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-teal-300">
                <span className="truncate">Reorder &amp; Sales</span>
                <ShoppingCart className="w-4 h-4 text-teal-400 shrink-0" />
              </div>
              <div className="text-2xl font-bold tabular-nums">
                {alertsUnavailable ? '—' : `${unified.counts.reorder} POs`}
              </div>
              <div className="text-[11px] text-slate-300 tabular-nums truncate">
                {alertsUnavailable || salesUnavailable
                  ? 'Unavailable — retry sync'
                  : `${urgentReorderCount} urgent · Today ${formatPaise(todaySalesSummary.totalPaise)}`}
              </div>
            </button>
          </div>
        );
      })()}

      {/* Category Tabs (Horizontal scroll safe on 320px+, wrap cleanly on desktop) */}
      <div
        role="tablist"
        aria-label="Alert categories"
        className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl w-full overflow-x-auto lg:flex-wrap lg:overflow-visible no-scrollbar text-xs font-semibold"
      >
        {(
          [
            { id: 'all', label: `All Alerts (${unified.counts.all})` },
            { id: 'low_stock', label: `Low Stock (${unified.counts.lowStock})` },
            { id: 'out_of_stock', label: `Out of Stock (${unified.counts.outOfStock})` },
            { id: 'expiring', label: `Expiring Soon (${unified.counts.expiringSoon})` },
            { id: 'expired', label: `Expired Stock (${unified.counts.expired})` },
            {
              id: 'return_candidates',
              label: `Return Candidates (${unified.counts.returnCandidates})`,
            },
            {
              id: 'quarantine_writeoff',
              label: `Quarantine & Write-Off (${unified.counts.quarantined + unified.counts.writtenOff})`,
            },
            {
              id: 'trend_history',
              label: `Trends & History (${unified.expirySummary.actionHistory.length})`,
            },
            { id: 'reorder', label: `Reorder POs (${unified.counts.reorder})` },
          ] as Array<{ id: AlertTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => handleTabChange(tab.id)}
            className={`px-3 py-2 rounded-lg transition whitespace-nowrap shrink-0 min-h-[40px] ${
              activeTab === tab.id
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Filter Toolbar (Search, Type, Severity, Expiring Window, Dismissed Toggle) */}
      {(isAlertListTab || activeTab === 'return_candidates' || activeTab === 'reorder') && (
        <div className="bg-white rounded-2xl border border-slate-200 p-3 sm:p-4 space-y-3">
          <div className="flex flex-col md:flex-row md:items-center gap-2.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search alerts by product, SKU, barcode, or batch"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search product name, SKU, barcode, batch #..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white min-h-[42px]"
              />
            </div>

            {isAlertListTab && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
                  <select
                    aria-label="Filter by product type"
                    value={itemKindFilter}
                    onChange={(e) => setItemKindFilter(e.target.value as ItemKindFilter)}
                    className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 min-h-[42px]"
                  >
                    <option value="all">All Types</option>
                    <option value="medicine">Medicines</option>
                    <option value="general">General Items</option>
                  </select>
                </div>

                <select
                  aria-label="Filter by alert severity"
                  value={severityFilter}
                  onChange={(e) => setSeverityFilter(e.target.value as SeverityFilter)}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 min-h-[42px]"
                >
                  <option value="all">All Severities</option>
                  <option value="critical">Critical</option>
                  <option value="high">High</option>
                  <option value="warning">Warning</option>
                </select>

                {unified.counts.dismissedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowDismissed((prev) => !prev)}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold min-h-[42px] transition ${
                      showDismissed
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {showDismissed
                      ? `Hiding Dismissed (${unified.counts.dismissedCount})`
                      : `Show Dismissed (${unified.counts.dismissedCount})`}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Expiring Window Sub-Filter */}
          {activeTab === 'expiring' && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 text-xs">
              <span className="text-[11px] font-semibold text-slate-500 mr-1">Window:</span>
              {(
                [
                  { id: 'all', label: `All ≤${unified.warningWindowDays}d (${unified.counts.expiringSoon})` },
                  { id: '0_30', label: `0–30d (${unified.counts.expiring30})` },
                  { id: '31_60', label: `31–60d (${unified.counts.expiring60})` },
                  { id: '61_90', label: `61–90d (${unified.counts.expiring90})` },
                ] as Array<{ id: ExpiringSubFilter; label: string }>
              ).map((win) => (
                <button
                  key={win.id}
                  type="button"
                  onClick={() => setExpiringWindowFilter(win.id)}
                  className={`px-3 py-1.5 rounded-lg border font-semibold min-h-[36px] transition ${
                    expiringWindowFilter === win.id
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {win.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Content Card */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {/* Initial Loading Skeleton */}
        {isInitialLoading && (
          <div className="p-6 space-y-3" data-testid="alerts-loading">
            {[1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className="h-16 rounded-xl bg-slate-100 animate-pulse border border-slate-200/70"
              />
            ))}
          </div>
        )}

        {/* Unified Alert Feed (All Alerts / Low Stock / Out of Stock / Expiring Soon / Expired Stock) */}
        {!isInitialLoading && isAlertListTab && (
          <>
            {syncError ? (
              <div className="py-12 px-4 text-center space-y-2 text-xs text-rose-700">
                <p className="text-sm font-bold">Unable to load inventory alerts</p>
                <p className="max-w-md mx-auto">
                  {syncError.message || 'Check your connection or permissions and retry.'}
                </p>
              </div>
            ) : products.length === 0 && generalItems.length === 0 && batches.length === 0 ? (
              <div className="py-12 px-4 text-center space-y-3 text-xs text-slate-500">
                <Package className="w-9 h-9 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-slate-800">No inventory records yet</p>
                <p className="text-slate-500 max-w-md mx-auto">
                  Add your first product or stock batch to activate low-stock, out-of-stock, and expiry alerts.
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/inventory')}
                  className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold min-h-[40px]"
                >
                  Add Product
                </button>
              </div>
            ) : filteredAlerts.length === 0 ? (
              <div className="py-12 px-4 text-center space-y-2 text-xs text-slate-500">
                <CheckCircle2 className="w-9 h-9 text-emerald-600 mx-auto" />
                <p className="text-sm font-bold text-slate-800">
                  {searchQuery.trim() || itemKindFilter !== 'all' || severityFilter !== 'all'
                    ? 'No alerts match your current filters.'
                    : `No ${
                        activeTab === 'all'
                          ? 'active inventory alerts'
                          : activeTab === 'low_stock'
                            ? 'low stock alerts'
                            : activeTab === 'out_of_stock'
                              ? 'out of stock items'
                              : activeTab === 'expiring'
                                ? 'batches expiring soon'
                                : 'expired active batches'
                      } in ${unified.branchName}.`}
                </p>
                <p className="text-slate-500 max-w-md mx-auto">
                  {searchQuery.trim()
                    ? 'Try clearing your search query or switching product type/severity filters.'
                    : 'All persisted inventory and expiry thresholds in this branch are healthy.'}
                </p>
                {(searchQuery.trim() || itemKindFilter !== 'all' || severityFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setItemKindFilter('all');
                      setSeverityFilter('all');
                    }}
                    className="mt-2 px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold min-h-[40px]"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Mobile & Tablet Stacked Alert Cards (< lg / < 1024px) */}
                <div className="lg:hidden divide-y divide-slate-200" data-testid="alerts-mobile-list">
                  {filteredAlerts.map((alert) => (
                    <article
                      key={alert.id}
                      className={`p-4 space-y-2.5 text-xs ${alert.isDismissed ? 'opacity-65 bg-slate-50/70' : 'bg-white'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {renderSeverityPill(alert.severity, categoryShortLabel(alert.category))}
                            <span className="text-[11px] font-medium text-slate-500">
                              {alert.itemKind === 'general' ? 'General Item' : 'Medicine'} · {alert.branchName}
                            </span>
                          </div>
                          <h3 className="text-sm font-bold text-slate-900 mt-1.5 break-words">
                            {alert.productName}
                          </h3>
                          <p className="text-[11px] text-slate-500 break-words">
                            {alert.subtitle}
                            {alert.sku ? ` · SKU ${alert.sku}` : ''}
                            {alert.barcode ? ` · ${alert.barcode}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 rounded-xl bg-slate-50 border border-slate-200 p-2.5 tabular-nums">
                        <div>
                          <span className="text-[10px] uppercase tracking-wide text-slate-500 block">
                            {alert.category === 'expired' || alert.category === 'expiring_soon'
                              ? 'Batch Qty'
                              : 'Sellable Stock'}
                          </span>
                          <span
                            className={`text-sm font-bold ${
                              alert.currentStock === 0 ? 'text-red-700' : 'text-slate-900'
                            }`}
                          >
                            {alert.currentStock} {alert.baseUnit}
                          </span>
                        </div>

                        {alert.category === 'low_stock' || alert.category === 'out_of_stock' ? (
                          <div>
                            <span className="text-[10px] uppercase tracking-wide text-slate-500 block">
                              Threshold / Need
                            </span>
                            <span className="text-sm font-bold text-slate-800">
                              {alert.reorderThreshold} min · +{alert.deficitUnits}
                            </span>
                          </div>
                        ) : (
                          <div>
                            <span className="text-[10px] uppercase tracking-wide text-slate-500 block">
                              Expiry / Days
                            </span>
                            <span
                              className={`text-sm font-bold ${
                                (alert.daysRemaining ?? 0) < 0 ? 'text-red-700' : 'text-amber-800'
                              }`}
                            >
                              {alert.expiryDisplay || '—'} ·{' '}
                              {alert.daysRemaining === null
                                ? '—'
                                : alert.daysRemaining < 0
                                  ? `${Math.abs(alert.daysRemaining)}d ago`
                                  : `${alert.daysRemaining}d left`}
                            </span>
                          </div>
                        )}

                        <div className="col-span-2 sm:col-span-1">
                          <span className="text-[10px] uppercase tracking-wide text-slate-500 block">
                            {alert.batchNumber ? 'Batch' : 'Batches'}
                          </span>
                          <span className="text-xs font-mono font-semibold text-slate-800 break-all">
                            {alert.batchNumber
                              ? alert.batchNumber
                              : alert.batchCount > 0
                                ? `${alert.batchCount} active batch(es)`
                                : 'No active batches'}
                          </span>
                        </div>
                      </div>

                      <p className="text-xs text-slate-600 leading-relaxed">{alert.explanation}</p>

                      {renderAlertActions(alert, true)}
                    </article>
                  ))}
                </div>

                {/* Desktop Table Layout (lg: 1024px+) */}
                <div className="hidden lg:block overflow-x-auto" data-testid="alerts-desktop-table">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                        <th className="py-3 px-4">Product &amp; Identifiers</th>
                        <th className="py-3 px-4">Category &amp; Branch</th>
                        <th className="py-3 px-4">Batch / Distribution</th>
                        <th className="py-3 px-4 text-right">Stock / Threshold</th>
                        <th className="py-3 px-4">Expiry &amp; Status</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredAlerts.map((alert) => (
                        <tr
                          key={alert.id}
                          className={`align-top hover:bg-slate-50/70 transition ${
                            alert.isDismissed ? 'opacity-65 bg-slate-50/50' : ''
                          }`}
                        >
                          <td className="py-3.5 px-4 max-w-[260px]">
                            <div className="font-bold text-slate-900 text-[13px]">
                              {alert.productName}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {alert.itemKind === 'general' ? 'General Item' : 'Medicine'} · {alert.subtitle}
                            </div>
                            {(alert.sku || alert.barcode) && (
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                {alert.sku ? `SKU: ${alert.sku}` : ''}
                                {alert.sku && alert.barcode ? ' · ' : ''}
                                {alert.barcode ? `Barcode: ${alert.barcode}` : ''}
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4">
                            {renderSeverityPill(alert.severity, categoryShortLabel(alert.category))}
                            <div className="text-[11px] text-slate-500 mt-1.5">
                              {alert.branchName}
                            </div>
                          </td>

                          <td className="py-3.5 px-4">
                            {alert.batchNumber ? (
                              <div className="font-mono font-semibold text-slate-800">
                                {alert.batchNumber}
                              </div>
                            ) : (
                              <div className="text-slate-600">
                                {alert.batchCount > 0
                                  ? `${alert.batchCount} batch(es)`
                                  : 'No sellable batches'}
                              </div>
                            )}
                            {alert.batches.length > 1 && (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {alert.batches
                                  .slice(0, 2)
                                  .map((b) => `${b.batchNumber}: ${b.quantityOnHand}`)
                                  .join(' · ')}
                                {alert.batches.length > 2
                                  ? ` +${alert.batches.length - 2} more`
                                  : ''}
                              </div>
                            )}
                            {alert.supplierName && (
                              <div className="text-[11px] text-slate-500 truncate max-w-[170px] mt-0.5">
                                {alert.supplierName}
                              </div>
                            )}
                          </td>

                          <td className="py-3.5 px-4 text-right tabular-nums whitespace-nowrap">
                            <div
                              className={`font-bold text-sm ${
                                alert.currentStock === 0 ? 'text-red-700' : 'text-slate-900'
                              }`}
                            >
                              {alert.currentStock} {alert.baseUnit}
                            </div>
                            {alert.category === 'low_stock' || alert.category === 'out_of_stock' ? (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {alert.deficitUnits === 0 && alert.currentStock === alert.reorderThreshold
                                  ? `At reorder level (Min ${alert.reorderThreshold})`
                                  : `Min ${alert.reorderThreshold} · Deficit +${alert.deficitUnits}`}
                              </div>
                            ) : (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Cost {formatPaise(alert.costValuePaise)}
                              </div>
                            )}
                            {(alert.expiredUnits > 0 || alert.quarantinedUnits > 0) &&
                              (alert.category === 'low_stock' ||
                                alert.category === 'out_of_stock') && (
                                <div className="text-[10px] text-red-700 font-medium mt-0.5">
                                  {alert.expiredUnits > 0 ? `${alert.expiredUnits} expired ` : ''}
                                  {alert.quarantinedUnits > 0
                                    ? `${alert.quarantinedUnits} quarantined`
                                    : ''}
                                </div>
                              )}
                          </td>

                          <td className="py-3.5 px-4 max-w-[230px]">
                            {alert.expiryDisplay ? (
                              <div
                                className={`font-semibold tabular-nums ${
                                  (alert.daysRemaining ?? 0) < 0 ? 'text-red-700' : 'text-amber-800'
                                }`}
                              >
                                {alert.expiryDisplay}{' '}
                                {alert.daysRemaining !== null && (
                                  <span>
                                    (
                                    {alert.daysRemaining < 0
                                      ? `${Math.abs(alert.daysRemaining)}d ago`
                                      : `${alert.daysRemaining}d left`}
                                    )
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="font-semibold text-slate-700">
                                {alert.statusLabel}
                              </div>
                            )}
                            <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                              {alert.explanation}
                            </p>
                          </td>

                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {renderAlertActions(alert, false)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}

        {/* Supplier Return Candidates */}
        {!isInitialLoading && activeTab === 'return_candidates' && (
          <div>
            {filteredReturnCandidates.length === 0 ? (
              <div className="py-12 px-4 text-center text-slate-500 space-y-2 text-xs">
                <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                <p className="font-semibold text-slate-800">
                  No supplier return candidates right now.
                </p>
              </div>
            ) : (
              <>
                <div className="lg:hidden divide-y divide-slate-200">
                  {filteredReturnCandidates.map((item) => (
                    <div key={item.batch.batchId} className="p-4 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="font-bold text-sm text-slate-900 truncate">
                            {item.productName}
                          </h3>
                          <p className="text-[11px] text-slate-500 font-mono">
                            Batch {item.batch.batchNumber} · {item.batch.supplierName || 'Supplier'}
                          </p>
                        </div>
                        <span className="font-bold tabular-nums text-slate-900">
                          {formatPaise(item.costValuePaise)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                        <span>Qty: {item.batch.quantityOnHand} units</span>
                        <span className={item.daysLeft < 0 ? 'text-red-700 font-bold' : 'text-amber-800 font-bold'}>
                          Exp {formatExpiryDisplay(item.batch.expiryDate)} (
                          {item.daysLeft < 0
                            ? `${Math.abs(item.daysLeft)}d ago`
                            : `${item.daysLeft}d left`}
                          )
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            navigate(`/inventory?tab=batches&batchId=${encodeURIComponent(item.batch.batchId)}`)
                          }
                          className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold"
                        >
                          View Batch
                        </button>
                        {currentRole === 'owner' && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                openDispositionModal(
                                  item.batch.batchId,
                                  item.productName,
                                  item.batch.batchNumber,
                                  'return'
                                )
                              }
                              className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-semibold"
                            >
                              Mark Return
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate('/purchases')}
                              className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-teal-700 text-white font-semibold"
                            >
                              Debit Note
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden lg:block overflow-x-auto text-xs">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider text-[11px]">
                        <th className="py-3 px-4">Product</th>
                        <th className="py-3 px-4">Batch #</th>
                        <th className="py-3 px-4">Supplier</th>
                        <th className="py-3 px-4">Expiry Window</th>
                        <th className="py-3 px-4 text-right">Qty</th>
                        <th className="py-3 px-4 text-right">Recoverable Cost</th>
                        <th className="py-3 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredReturnCandidates.map((item) => (
                        <tr key={item.batch.batchId} className="hover:bg-slate-50/60">
                          <td className="py-3.5 px-4 font-bold text-slate-900">
                            {item.productName}
                            <div className="text-[11px] text-slate-500 font-normal">
                              {item.strength}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono font-semibold text-slate-800">
                            {item.batch.batchNumber}
                          </td>
                          <td className="py-3.5 px-4 text-slate-700 font-medium">
                            {item.batch.supplierName || 'Supplier'}
                          </td>
                          <td className="py-3.5 px-4 tabular-nums">
                            <span
                              className={`font-bold ${
                                item.daysLeft < 0 ? 'text-red-700' : 'text-amber-700'
                              }`}
                            >
                              {formatExpiryDisplay(item.batch.expiryDate)}
                            </span>
                            <span className="text-slate-500 ml-1">
                              ({item.daysLeft < 0
                                ? `${Math.abs(item.daysLeft)}d ago`
                                : `${item.daysLeft}d left`}
                              )
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right font-bold tabular-nums">
                            {item.batch.quantityOnHand} u
                          </td>
                          <td className="py-3.5 px-4 text-right font-bold tabular-nums text-slate-900">
                            {formatPaise(item.costValuePaise)}
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {currentRole === 'owner' ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    openDispositionModal(
                                      item.batch.batchId,
                                      item.productName,
                                      item.batch.batchNumber,
                                      'return'
                                    )
                                  }
                                  className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg font-semibold"
                                >
                                  Mark Return
                                </button>
                                <button
                                  type="button"
                                  onClick={() => navigate('/purchases')}
                                  className="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg font-semibold"
                                >
                                  Debit Note
                                </button>
                              </div>
                            ) : (
                              <span className="text-slate-400 italic">Owner only</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* Quarantine & Written-Off Stock */}
        {!isInitialLoading && activeTab === 'quarantine_writeoff' && (
          <div className="p-4 sm:p-5 space-y-6 text-xs">
            <div className="space-y-3">
              <h2 className="font-bold text-sm text-slate-900">
                Quarantined Batches ({unified.expirySummary.quarantinedBatches.length}) ·{' '}
                {formatPaise(unified.expirySummary.quarantinedCostValuationPaise)}
              </h2>
              {unified.expirySummary.quarantinedBatches.length === 0 ? (
                <p className="text-slate-500 py-2">No quarantined batches in {unified.branchName}.</p>
              ) : (
                <>
                  <div className="lg:hidden space-y-2.5">
                    {unified.expirySummary.quarantinedBatches.map((q) => (
                      <div
                        key={q.batch.batchId}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-bold text-slate-900">{q.productName}</span>
                          <span className="font-bold text-amber-800 tabular-nums">
                            {q.units} units
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-600 font-mono">
                          <span>Batch {q.batch.batchNumber}</span>
                          <span>Exp {formatExpiryDisplay(q.batch.expiryDate)}</span>
                        </div>
                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[11px] font-semibold text-slate-700 tabular-nums">
                            Cost: {formatPaise(q.costValuePaise)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              navigate(`/inventory?tab=batches&batchId=${encodeURIComponent(q.batch.batchId)}`)
                            }
                            className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold min-h-[36px]"
                          >
                            View Batch
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden lg:block overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2.5 px-3">Medicine</th>
                          <th className="py-2.5 px-3">Batch #</th>
                          <th className="py-2.5 px-3">Expiry</th>
                          <th className="py-2.5 px-3">Qty Quarantined</th>
                          <th className="py-2.5 px-3 text-right">Cost Value</th>
                          <th className="py-2.5 px-3 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {unified.expirySummary.quarantinedBatches.map((q) => (
                          <tr key={q.batch.batchId}>
                            <td className="py-2.5 px-3 font-semibold text-slate-900">
                              {q.productName}{' '}
                              <span className="text-slate-400 font-normal">{q.strength}</span>
                            </td>
                            <td className="py-2.5 px-3 font-mono">{q.batch.batchNumber}</td>
                            <td className="py-2.5 px-3 font-mono">
                              {formatExpiryDisplay(q.batch.expiryDate)}
                            </td>
                            <td className="py-2.5 px-3 font-bold tabular-nums text-amber-700">
                              {q.units} units
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums font-semibold">
                              {formatPaise(q.costValuePaise)}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  navigate(`/inventory?tab=batches&batchId=${encodeURIComponent(q.batch.batchId)}`)
                                }
                                className="px-2.5 py-1 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold"
                              >
                                View Batch
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            <div className="space-y-3">
              <h2 className="font-bold text-sm text-slate-900">
                Written-Off Batches ({unified.expirySummary.writtenOffBatches.length}) ·{' '}
                {formatPaise(unified.expirySummary.writtenOffCostValuationPaise)}
              </h2>
              {unified.expirySummary.writtenOffBatches.length === 0 ? (
                <p className="text-slate-500 py-2">
                  No written-off batches recorded in {unified.branchName}.
                </p>
              ) : (
                <>
                  <div className="lg:hidden space-y-2.5">
                    {unified.expirySummary.writtenOffBatches.map((w) => (
                      <div
                        key={w.batch.batchId}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-bold text-slate-900">{w.productName}</span>
                          <span className="font-bold text-red-700 tabular-nums">
                            {w.unitsRemoved} units
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-600 font-mono">
                          <span>Batch {w.batch.batchNumber}</span>
                          <span>Write-off: {formatPaise(w.costValuePaise)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden lg:block overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2.5 px-3">Medicine</th>
                          <th className="py-2.5 px-3">Batch #</th>
                          <th className="py-2.5 px-3">Expiry</th>
                          <th className="py-2.5 px-3">Units Written Off</th>
                          <th className="py-2.5 px-3 text-right">Write-Off Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {unified.expirySummary.writtenOffBatches.map((w) => (
                          <tr key={w.batch.batchId}>
                            <td className="py-2.5 px-3 font-semibold text-slate-900">
                              {w.productName}{' '}
                              <span className="text-slate-400 font-normal">{w.strength}</span>
                            </td>
                            <td className="py-2.5 px-3 font-mono">{w.batch.batchNumber}</td>
                            <td className="py-2.5 px-3 font-mono">
                              {formatExpiryDisplay(w.batch.expiryDate)}
                            </td>
                            <td className="py-2.5 px-3 font-bold tabular-nums text-red-700">
                              {w.unitsRemoved} units
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums font-semibold">
                              {formatPaise(w.costValuePaise)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* 6-Month Expiry Trend & Action History */}
        {!isInitialLoading && activeTab === 'trend_history' && (
          <div className="p-4 sm:p-5 space-y-6 text-xs">
            <div>
              <div className="flex items-center gap-2 font-bold text-sm text-slate-900 mb-3">
                <TrendingUp className="w-4 h-4 text-teal-700" />
                <span>6-Month Expiry Exposure Trend (Cost &amp; MRP)</span>
              </div>

              <div className="lg:hidden grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {unified.expirySummary.trendBuckets.map((bucket) => (
                  <div
                    key={bucket.monthKey}
                    className={`p-3 rounded-xl border ${
                      bucket.monthKey === 'EXPIRED' && bucket.units > 0
                        ? 'border-red-200 bg-red-50/40'
                        : 'border-slate-200 bg-slate-50/60'
                    } space-y-1`}
                  >
                    <div className="flex items-center justify-between font-bold text-slate-900">
                      <span>{bucket.label}</span>
                      <span className="tabular-nums">{bucket.batchCount} batches</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
                      <span>{bucket.units} units at risk</span>
                      <span className="font-bold text-slate-900">
                        Cost {formatPaise(bucket.costValuePaise)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="hidden lg:block overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                      <th className="py-2.5 px-3">Window / Month</th>
                      <th className="py-2.5 px-3 text-right">Batches</th>
                      <th className="py-2.5 px-3 text-right">Units at Risk</th>
                      <th className="py-2.5 px-3 text-right">Cost Value</th>
                      <th className="py-2.5 px-3 text-right">MRP Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unified.expirySummary.trendBuckets.map((bucket) => (
                      <tr
                        key={bucket.monthKey}
                        className={
                          bucket.monthKey === 'EXPIRED' && bucket.units > 0 ? 'bg-red-50/40' : ''
                        }
                      >
                        <td className="py-2.5 px-3 font-semibold text-slate-900">{bucket.label}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums">{bucket.batchCount}</td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-semibold">
                          {bucket.units}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums font-bold text-slate-900">
                          {formatPaise(bucket.costValuePaise)}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                          {formatPaise(bucket.mrpValuePaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <div className="flex items-center gap-2 font-bold text-sm text-slate-900 mb-3">
                <History className="w-4 h-4 text-teal-700" />
                <span>
                  Expiry &amp; Disposition Action History ({unified.expirySummary.actionHistory.length})
                </span>
              </div>
              {unified.expirySummary.actionHistory.length === 0 ? (
                <p className="text-slate-500 py-2">
                  No quarantine, return, or write-off actions logged yet.
                </p>
              ) : (
                <>
                  <div className="lg:hidden space-y-2.5">
                    {unified.expirySummary.actionHistory.map((h) => (
                      <div
                        key={h.id}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60 space-y-1"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-bold text-slate-900">{h.actionLabel}</span>
                          <span className="font-mono font-bold text-red-700 tabular-nums">
                            {h.quantityDelta}
                          </span>
                        </div>
                        <div className="text-slate-800 font-semibold">
                          {h.productName}{' '}
                          <span className="font-mono text-[11px] text-slate-500">
                            ({h.batchNumber})
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600">{h.reason}</p>
                        <p className="text-[10px] font-mono text-slate-400">
                          {new Date(h.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                        </p>
                      </div>
                    ))}
                  </div>
                  <div className="hidden lg:block overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                          <th className="py-2.5 px-3">Timestamp (IST)</th>
                          <th className="py-2.5 px-3">Action</th>
                          <th className="py-2.5 px-3">Medicine &amp; Batch</th>
                          <th className="py-2.5 px-3 text-right">Qty Delta</th>
                          <th className="py-2.5 px-3">Reference / Reason</th>
                          <th className="py-2.5 px-3">Actor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {unified.expirySummary.actionHistory.map((h) => (
                          <tr key={h.id}>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                              {new Date(h.createdAt).toLocaleString('en-IN', {
                                timeZone: 'Asia/Kolkata',
                              })}
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-900">
                              {h.actionLabel}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className="font-semibold text-slate-800">{h.productName}</span>
                              <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                                ({h.batchNumber})
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-red-700 tabular-nums">
                              {h.quantityDelta}
                            </td>
                            <td className="py-2.5 px-3 text-slate-700">
                              {h.referenceDocument && (
                                <span className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded mr-1.5">
                                  {h.referenceDocument}
                                </span>
                              )}
                              <span>{h.reason}</span>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                              {h.actorUid}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Reorder Suggestions Tab (Owner-Gated Draft PO Creation) */}
        {!isInitialLoading && activeTab === 'reorder' && (
          <div className="p-4 sm:p-5 space-y-4 text-xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-slate-200">
              <div>
                <h2 className="font-bold text-sm text-slate-900">
                  Explainable Smart Reorder Suggestions
                </h2>
                <p className="text-slate-500 mt-0.5">{t('ai.reorder.forecastCaveat')}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {currentRole === 'owner' ? (
                  <button
                    type="button"
                    disabled={reorderBusy || selectedReorderList.length === 0}
                    onClick={() => void handleApproveDraftPos()}
                    className="w-full sm:w-auto px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white rounded-xl font-semibold inline-flex items-center justify-center gap-1.5 min-h-[44px]"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    <span>
                      {reorderBusy
                        ? 'Creating Draft POs...'
                        : `Approve & Create Draft POs (${selectedReorderList.length})`}
                    </span>
                  </button>
                ) : (
                  <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-semibold inline-flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-700" />
                    <span>Owner approval required to place draft POs</span>
                  </div>
                )}
              </div>
            </div>

            {reorderError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{reorderError}</span>
              </div>
            )}

            {reorderNotice && (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 font-semibold flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>
                    {reorderNotice.message} ({reorderNotice.poNumbers.join(', ')})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/purchases?tab=draft')}
                  className="px-3 py-2 bg-white border border-emerald-300 rounded-lg text-emerald-800 hover:bg-emerald-100 min-h-[40px]"
                >
                  Open Draft POs
                </button>
              </div>
            )}

            {filteredReorderSuggestions.length === 0 ? (
              <div className="py-12 text-center text-slate-500 space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                <p className="font-semibold text-slate-800">
                  All medicines meet reorder &amp; lead-time coverage.
                </p>
              </div>
            ) : (
              <>
                <div className="lg:hidden space-y-3">
                  {filteredReorderSuggestions.map((s) => {
                    const orderQty = reorderQuantities[s.productId] ?? s.suggestedOrderUnits;
                    const unitCost = Math.round(
                      s.estimatedOrderCostPaise / Math.max(1, s.suggestedOrderUnits)
                    );
                    const checked = Boolean(selectedReorderIds[s.productId]);
                    return (
                      <div
                        key={s.productId}
                        className="p-3.5 rounded-xl border border-slate-200 space-y-2.5 bg-white"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <label className="flex items-start gap-2.5 min-w-0 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedReorderIds((prev) => ({
                                  ...prev,
                                  [s.productId]: e.target.checked,
                                }))
                              }
                              className="w-5 h-5 mt-0.5 rounded text-teal-700 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 text-sm">
                                {s.productName}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {s.strength} · {s.supplierName} ({s.leadTimeDays}d SLA)
                              </div>
                            </div>
                          </label>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                              s.urgency === 'critical'
                                ? 'bg-red-100 text-red-800'
                                : s.urgency === 'high'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {s.urgency}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{s.explanation}</p>
                        <div className="flex items-center justify-between gap-3 pt-1">
                          <div className="tabular-nums text-[11px] text-slate-600">
                            Stock: <strong>{s.availableNonExpiringStock}</strong> {s.baseUnit} · Est:{' '}
                            <strong>{formatPaise(orderQty * unitCost)}</strong>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-slate-500">Qty</span>
                            <input
                              type="number"
                              min={1}
                              aria-label={`Order quantity for ${s.productName}`}
                              value={orderQty}
                              onChange={(e) =>
                                setReorderQuantities((prev) => ({
                                  ...prev,
                                  [s.productId]: Math.max(1, parseInt(e.target.value, 10) || 1),
                                }))
                              }
                              className="w-20 p-2 bg-slate-50 border border-slate-300 rounded-lg tabular-nums text-right font-bold min-h-[40px]"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden lg:block overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                        <th className="py-3 px-3 w-8">
                          <input
                            type="checkbox"
                            aria-label="Select all reorder suggestions"
                            checked={
                              unified.reorderSuggestions.length > 0 &&
                              selectedReorderList.length === unified.reorderSuggestions.length
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              const next: Record<string, boolean> = {};
                              if (checked) {
                                for (const s of unified.reorderSuggestions) next[s.productId] = true;
                              }
                              setSelectedReorderIds(next);
                            }}
                            className="w-4 h-4 rounded text-teal-700"
                          />
                        </th>
                        <th className="py-3 px-3">Medicine &amp; Rationale</th>
                        <th className="py-3 px-3">Supplier / Lead Time</th>
                        <th className="py-3 px-3 text-right">30d Velocity</th>
                        <th className="py-3 px-3 text-right">Durable / Pending</th>
                        <th className="py-3 px-3 text-right">Order Qty</th>
                        <th className="py-3 px-3 text-right">Est. Cost</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredReorderSuggestions.map((s) => {
                        const orderQty = reorderQuantities[s.productId] ?? s.suggestedOrderUnits;
                        const unitCost = Math.round(
                          s.estimatedOrderCostPaise / Math.max(1, s.suggestedOrderUnits)
                        );
                        return (
                          <tr key={s.productId} className="hover:bg-slate-50/70 align-top">
                            <td className="py-3.5 px-3">
                              <input
                                type="checkbox"
                                aria-label={`Select ${s.productName} for draft PO`}
                                checked={Boolean(selectedReorderIds[s.productId])}
                                onChange={(e) =>
                                  setSelectedReorderIds((prev) => ({
                                    ...prev,
                                    [s.productId]: e.target.checked,
                                  }))
                                }
                                className="w-4 h-4 rounded text-teal-700"
                              />
                            </td>
                            <td className="py-3.5 px-3 space-y-1.5 max-w-lg">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-slate-900">{s.productName}</span>
                                <span className="text-[11px] text-slate-500">{s.strength}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                    s.urgency === 'critical'
                                      ? 'bg-red-100 text-red-800'
                                      : s.urgency === 'high'
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  {s.urgency}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-700 leading-relaxed">
                                {s.explanation}
                              </div>
                              <div className="pt-1 border-t border-slate-100 space-y-0.5 text-[11px] text-slate-500">
                                {s.evidence.map((ev, idx) => (
                                  <div key={`${ev.label}_${idx}`}>
                                    <span className="font-semibold text-slate-700">
                                      {ev.label}:
                                    </span>{' '}
                                    <span>{ev.value}</span>
                                  </div>
                                ))}
                              </div>
                            </td>
                            <td className="py-3.5 px-3">
                              <div className="font-semibold text-slate-800">{s.supplierName}</div>
                              <div className="text-[11px] text-slate-500">
                                {s.leadTimeDays}d (
                                {s.leadTimeSource === 'supplier_configured'
                                  ? 'Supplier SLA'
                                  : 'Default'}
                                )
                              </div>
                              {s.supplierDelayNote && (
                                <div className="text-[10px] text-amber-800 font-medium mt-0.5">
                                  {s.supplierDelayNote}
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-3 text-right tabular-nums">
                              <div className="font-semibold text-slate-800">
                                {s.unitsSoldLast30Days}u / 30d
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {s.dailyVelocity}/day · 7d: {s.unitsSold7d} · 90d: {s.unitsSold90d}
                              </div>
                            </td>
                            <td className="py-3.5 px-3 text-right tabular-nums">
                              <div className="font-bold text-slate-900">
                                {s.availableNonExpiringStock} {s.baseUnit}
                              </div>
                              {s.expiringWithin30Units > 0 && (
                                <div className="text-[10px] text-amber-700 font-semibold">
                                  Excl. {s.expiringWithin30Units} exp ≤30d
                                </div>
                              )}
                              {s.pendingDraftPoUnits > 0 && (
                                <div className="text-[10px] text-teal-700 font-semibold">
                                  +{s.pendingDraftPoUnits} on draft PO
                                </div>
                              )}
                            </td>
                            <td className="py-3.5 px-3 text-right">
                              <input
                                type="number"
                                min={1}
                                aria-label={`Order quantity for ${s.productName}`}
                                value={orderQty}
                                onChange={(e) =>
                                  setReorderQuantities((prev) => ({
                                    ...prev,
                                    [s.productId]: Math.max(1, parseInt(e.target.value, 10) || 1),
                                  }))
                                }
                                className="w-20 p-1.5 bg-white border border-slate-300 rounded-lg tabular-nums text-right font-bold"
                              />
                              <div className="text-[10px] text-slate-400 mt-0.5">{s.baseUnit}</div>
                            </td>
                            <td className="py-3.5 px-3 text-right font-bold tabular-nums text-slate-900">
                              {formatPaise(orderQty * unitCost)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Batch Disposition Modal (Quarantine, Return, Write-Off) */}
      <AccessibleDialog
        open={Boolean(actionModal)}
        onClose={() => {
          setActionModal(null);
          setActionError(null);
        }}
        title={
          actionModal
            ? `${actionModal.action.replace('_', ' ')} Batch ${actionModal.batchNumber}`
            : ''
        }
        subtitle={actionModal ? `Product: ${actionModal.productName}` : undefined}
        maxWidthClass="max-w-md"
      >
        {actionModal && (
          <div className="space-y-4 text-xs">
            {actionModal.action === 'write_off' && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 font-medium">
                Warning: Writing off sets batch quantity to 0 and records a write_off movement in
                the stock ledger. This cannot be undone.
              </div>
            )}

            <div>
              <label htmlFor="alert-action-reason" className="block font-semibold text-slate-700 mb-1">
                Reason {actionModal.action !== 'quarantine' ? '*' : '(Optional)'}
              </label>
              <textarea
                id="alert-action-reason"
                rows={3}
                required={actionModal.action !== 'quarantine'}
                value={actionReason}
                onChange={(e) => setActionReason(e.target.value)}
                placeholder="e.g. Broken foil packaging / Supplier return accepted"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs"
              />
            </div>

            {actionError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium">
                {actionError}
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                disabled={isActionSubmitting}
                onClick={() => {
                  setActionModal(null);
                  setActionError(null);
                }}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isActionSubmitting}
                onClick={() => void handleExecuteBatchAction()}
                className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
              >
                {isActionSubmitting ? 'Updating Batch...' : 'Confirm Action'}
              </button>
            </div>
          </div>
        )}
      </AccessibleDialog>
    </div>
  );
};
