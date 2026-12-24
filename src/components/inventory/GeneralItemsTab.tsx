import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ClipboardEdit,
  Edit2,
  History,
  IndianRupee,
  Plus,
  RotateCcw,
  Search,
  ShoppingBag,
  Tag,
} from 'lucide-react';
import type { GeneralItem, GeneralItemCategory, UserRole } from '../../types/pharmacy.ts';
import {
  canPerformGeneralItemAction,
  canSetGeneralItemPrice,
  getCategoryDisplayName,
} from '../../domain/generalItems.ts';
import { formatExpiryDisplay, formatPaise } from '../../domain/rules.ts';

interface GeneralItemsTabProps {
  items: GeneralItem[];
  categories: GeneralItemCategory[];
  currentRole: UserRole | null;
  legacyGeneralCount?: number;
  migratingLegacy?: boolean;
  initialSearch?: string;
  onMigrateLegacy?: () => Promise<void>;
  onAddNew: () => void;
  onManageCategories: () => void;
  onEdit: (item: GeneralItem) => void;
  onSetPrice: (item: GeneralItem) => void;
  onRestock: (item: GeneralItem) => void;
  onAdjustStock: (item: GeneralItem) => void;
  onReturnItem: (item: GeneralItem) => void;
  onViewHistory: (item: GeneralItem) => void;
  onToggleStatus: (item: GeneralItem, nextStatus: 'active' | 'archived') => Promise<void>;
}

export const GeneralItemsTab: React.FC<GeneralItemsTabProps> = ({
  items,
  categories,
  currentRole,
  legacyGeneralCount = 0,
  migratingLegacy = false,
  initialSearch = '',
  onMigrateLegacy,
  onAddNew,
  onManageCategories,
  onEdit,
  onSetPrice,
  onRestock,
  onAdjustStock,
  onReturnItem,
  onViewHistory,
  onToggleStatus,
}) => {
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'pending_price' | 'archived' | 'all'>('active');

  useEffect(() => {
    if (initialSearch) {
      setSearchQuery(initialSearch);
    }
  }, [initialSearch]);

  const canCreate = canPerformGeneralItemAction(currentRole, 'create');
  const canEdit = canPerformGeneralItemAction(currentRole, 'edit_details');
  const canPrice = canSetGeneralItemPrice(currentRole);
  const canStock = canPerformGeneralItemAction(currentRole, 'add_stock');
  const canManageCategories = canPerformGeneralItemAction(currentRole, 'manage_categories');

  const brands = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.brand && item.brand.trim()) set.add(item.brand.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const metrics = useMemo(() => {
    const active = items.filter((i) => i.status === 'active');
    const pendingPrice = active.filter((i) => i.pricingStatus !== 'configured');
    const lowStock = active.filter((i) => i.currentStockQty <= i.reorderLevel);
    const costValue = active.reduce(
      (sum, i) => sum + Math.max(0, i.currentStockQty) * Math.max(0, i.purchaseCostPaise),
      0
    );
    const mrpValue = active.reduce(
      (sum, i) =>
        sum +
        Math.max(0, i.currentStockQty) *
          Math.max(0, i.pricingStatus === 'configured' ? i.mrpPaise ?? 0 : 0),
      0
    );
    return {
      activeCount: active.length,
      pendingCount: pendingPrice.length,
      lowStockCount: lowStock.length,
      costValue,
      mrpValue,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (statusFilter === 'active' && item.status !== 'active') return false;
      if (statusFilter === 'archived' && item.status !== 'archived') return false;
      if (
        statusFilter === 'pending_price' &&
        (item.status !== 'active' || item.pricingStatus === 'configured')
      ) {
        return false;
      }
      if (categoryFilter !== 'all' && item.categoryId !== categoryFilter) return false;
      if (brandFilter !== 'all' && (item.brand || '').trim() !== brandFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.brand || '').toLowerCase().includes(q) ||
        (item.sku || '').toLowerCase().includes(q) ||
        (item.barcode || '').toLowerCase().includes(q) ||
        (item.categoryName || '').toLowerCase().includes(q)
      );
    });
  }, [items, searchQuery, categoryFilter, brandFilter, statusFilter]);

  return (
    <div className="space-y-4">
      {/* Owner-only safe migration banner when legacy general products exist */}
      {legacyGeneralCount > 0 && currentRole === 'owner' && onMigrateLegacy && (
        <div className="p-4 rounded-2xl bg-indigo-50 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-indigo-950">
            <AlertTriangle className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {legacyGeneralCount} legacy general {legacyGeneralCount === 1 ? 'item' : 'items'} available to migrate
              </p>
              <p className="text-indigo-800 mt-0.5">
                Copies old general items into the new independent General Items collection. Original
                records and past invoices remain completely untouched.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={migratingLegacy}
            onClick={onMigrateLegacy}
            className="px-4 py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 disabled:bg-indigo-300 text-white text-xs font-semibold min-h-[40px] shrink-0"
          >
            {migratingLegacy ? 'Migrating...' : 'Migrate Safely'}
          </button>
        </div>
      )}

      {/* Compact KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Active Items</div>
          <div className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
            {metrics.activeCount}
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            setStatusFilter((prev) => (prev === 'pending_price' ? 'active' : 'pending_price'))
          }
          className={`text-left rounded-2xl border p-3.5 transition ${
            metrics.pendingCount > 0
              ? 'bg-amber-50 border-amber-200 hover:border-amber-300'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="text-[11px] font-semibold text-slate-600">Pending Price</div>
          <div
            className={`text-xl font-bold tabular-nums mt-0.5 ${
              metrics.pendingCount > 0 ? 'text-amber-800' : 'text-slate-900'
            }`}
          >
            {metrics.pendingCount}
          </div>
        </button>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Low Stock</div>
          <div
            className={`text-xl font-bold tabular-nums mt-0.5 ${
              metrics.lowStockCount > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {metrics.lowStockCount}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <div className="text-[11px] font-semibold text-slate-500">Stock Cost Value</div>
          <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(metrics.costValue)}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 col-span-2 lg:col-span-1">
          <div className="text-[11px] font-semibold text-slate-500">Stock MRP Value</div>
          <div className="text-lg font-bold text-teal-800 tabular-nums mt-0.5">
            {formatPaise(metrics.mrpValue)}
          </div>
        </div>
      </div>

      {/* Filters & Actions */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, brand, SKU, barcode..."
              aria-label="Search general items"
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white min-h-[40px]"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl min-h-[40px]"
          >
            <option value="all">All Categories</option>
            {categories.map((c) => (
              <option key={c.categoryId} value={c.categoryId}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={brandFilter}
            onChange={(e) => setBrandFilter(e.target.value)}
            aria-label="Filter by brand"
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl min-h-[40px]"
          >
            <option value="all">All Brands</option>
            {brands.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            aria-label="Filter by status"
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl min-h-[40px]"
          >
            <option value="active">Active</option>
            <option value="pending_price">Pending Price</option>
            <option value="archived">Archived</option>
            <option value="all">All Statuses</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManageCategories && (
            <button
              type="button"
              onClick={onManageCategories}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
            >
              <Tag className="w-3.5 h-3.5" />
              <span>Categories</span>
            </button>
          )}
          {canCreate && (
            <button
              type="button"
              onClick={onAddNew}
              className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
            >
              <Plus className="w-4 h-4" />
              <span>Add General Item</span>
            </button>
          )}
        </div>
      </div>

      {/* Empty State */}
      {filteredItems.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2">
          <ShoppingBag className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-700">No general items found</p>
          <p className="text-xs text-slate-500">
            {items.length === 0
              ? 'Add personal care, hygiene, oral care, baby care, or household retail items here.'
              : 'Adjust your search or filters to view matching items.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {filteredItems.map((item) => {
              const isPending = item.pricingStatus !== 'configured';
              const isLow = item.status === 'active' && item.currentStockQty <= item.reorderLevel;
              return (
                <div
                  key={item.itemId}
                  className={`bg-white rounded-2xl border p-4 space-y-3 text-xs ${
                    item.status === 'archived' ? 'border-slate-200 opacity-75' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 truncate">{item.name}</div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {item.brand ? `${item.brand} · ` : ''}
                        {getCategoryDisplayName(categories, item.categoryId, item.categoryName)}
                        {item.sku ? ` · ${item.sku}` : ''}
                      </div>
                    </div>
                    {isPending ? (
                      <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold shrink-0">
                        Pending Price
                      </span>
                    ) : item.status === 'archived' ? (
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-semibold shrink-0">
                        Archived
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold shrink-0">
                        Active
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    <div>
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                        Stock
                      </span>
                      <span
                        className={`font-bold tabular-nums ${
                          isLow ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {item.currentStockQty} {item.unit}
                      </span>
                      {item.trackBatchExpiry && (item.batchNumber || item.expiryDate) && (
                        <span className="block text-[10px] text-slate-500 font-mono">
                          {item.batchNumber || '—'}
                          {item.expiryDate ? ` · ${formatExpiryDisplay(item.expiryDate)}` : ''}
                        </span>
                      )}
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                        Price
                      </span>
                      {isPending ? (
                        <span className="text-amber-700 font-semibold">Pending owner</span>
                      ) : (
                        <>
                          <span className="font-bold text-slate-900 tabular-nums">
                            {formatPaise(item.sellingPricePaise ?? 0)}
                          </span>
                          <span className="block text-[10px] text-slate-500 tabular-nums">
                            MRP {formatPaise(item.mrpPaise ?? 0)} · GST {item.gstPercent}%
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {canPrice && isPending && (
                      <button
                        type="button"
                        onClick={() => onSetPrice(item)}
                        className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-amber-600 text-white font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <IndianRupee className="w-3.5 h-3.5" />
                        <span>Set Price</span>
                      </button>
                    )}
                    {canStock && item.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => onRestock(item)}
                        className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-teal-700 text-white font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Restock</span>
                      </button>
                    )}
                    {canStock && item.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => onAdjustStock(item)}
                        className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold"
                      >
                        Adjust
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => onEdit(item)}
                        className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold"
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onViewHistory(item)}
                      className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-600 font-semibold"
                      aria-label={`View history for ${item.name}`}
                    >
                      <History className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider">
                    <th className="py-3 px-4">Item</th>
                    <th className="py-3 px-4">Category</th>
                    <th className="py-3 px-4">Stock</th>
                    <th className="py-3 px-4">Cost</th>
                    <th className="py-3 px-4">Selling / MRP</th>
                    <th className="py-3 px-4">GST</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((item) => {
                    const isPending = item.pricingStatus !== 'configured';
                    const isLow =
                      item.status === 'active' && item.currentStockQty <= item.reorderLevel;
                    return (
                      <tr
                        key={item.itemId}
                        className={`hover:bg-slate-50/70 transition ${
                          item.status === 'archived' ? 'opacity-65' : ''
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{item.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {item.brand || 'No brand'}
                            {item.sku ? ` · SKU: ${item.sku}` : ''}
                            {item.barcode ? ` · ${item.barcode}` : ''}
                          </div>
                          {item.trackBatchExpiry && (item.batchNumber || item.expiryDate) && (
                            <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                              Batch: {item.batchNumber || '—'}
                              {item.expiryDate ? ` · Exp ${formatExpiryDisplay(item.expiryDate)}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          {getCategoryDisplayName(categories, item.categoryId, item.categoryName)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`font-bold tabular-nums ${
                              isLow ? 'text-red-700' : 'text-slate-900'
                            }`}
                          >
                            {item.currentStockQty} {item.unit}
                          </span>
                          {isLow && (
                            <div className="text-[10px] font-semibold text-red-600">
                              Low (≤ {item.reorderLevel})
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 tabular-nums text-slate-600">
                          {formatPaise(item.purchaseCostPaise)}
                        </td>
                        <td className="py-3 px-4 tabular-nums">
                          {isPending ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold">
                              Pending Price
                            </span>
                          ) : (
                            <>
                              <div className="font-bold text-slate-900">
                                {formatPaise(item.sellingPricePaise ?? 0)}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                MRP {formatPaise(item.mrpPaise ?? 0)}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="py-3 px-4 tabular-nums text-slate-600">
                          {item.gstPercent}%
                          <div className="text-[10px] capitalize text-slate-400">
                            {item.taxCategory.replace('_', ' ')}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          {item.status === 'active' ? (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                              Active
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-semibold">
                              Archived
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {canPrice && isPending && (
                              <button
                                type="button"
                                onClick={() => onSetPrice(item)}
                                className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                              >
                                <IndianRupee className="w-3 h-3" />
                                <span>Set Price</span>
                              </button>
                            )}
                            {canPrice && !isPending && (
                              <button
                                type="button"
                                onClick={() => onSetPrice(item)}
                                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                                title="Update Price"
                                aria-label={`Update price for ${item.name}`}
                              >
                                <IndianRupee className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canStock && item.status === 'active' && (
                              <button
                                type="button"
                                onClick={() => onRestock(item)}
                                className="px-2 py-1.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-800 hover:bg-teal-100 text-[11px] font-semibold"
                              >
                                + Stock
                              </button>
                            )}
                            {canStock && item.status === 'active' && (
                              <button
                                type="button"
                                onClick={() => onAdjustStock(item)}
                                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                                title="Adjust Stock Count"
                                aria-label={`Adjust stock for ${item.name}`}
                              >
                                <ClipboardEdit className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {item.status === 'active' && (
                              <button
                                type="button"
                                onClick={() => onReturnItem(item)}
                                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                                title="Record Customer Return"
                                aria-label={`Record return for ${item.name}`}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onViewHistory(item)}
                              className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                              title="Movement History"
                              aria-label={`View history for ${item.name}`}
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => onEdit(item)}
                                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                                title="Edit Details"
                                aria-label={`Edit ${item.name}`}
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() =>
                                  void onToggleStatus(
                                    item,
                                    item.status === 'active' ? 'archived' : 'active'
                                  )
                                }
                                className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-amber-700 hover:bg-amber-50"
                                title={item.status === 'active' ? 'Archive' : 'Reactivate'}
                                aria-label={
                                  item.status === 'active'
                                    ? `Archive ${item.name}`
                                    : `Reactivate ${item.name}`
                                }
                              >
                                <Archive className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
