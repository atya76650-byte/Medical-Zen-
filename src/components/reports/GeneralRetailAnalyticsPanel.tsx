import React, { useMemo, useState } from 'react';
import { AlertTriangle, Download, Layers, Package, ShoppingBag, TrendingUp } from 'lucide-react';
import type {
  Batch,
  GeneralItemCategory,
  Pharmacy,
  Product,
  ReturnRecord,
  Sale,
  StockMovement,
} from '../../types/pharmacy.ts';
import {
  buildGeneralRetailAnalyticsReport,
  type ProductTypeFilter,
} from '../../domain/generalItemReports.ts';
import { formatPaise } from '../../domain/rules.ts';

function toSafeCsvCell(val: unknown): string {
  const raw = String(val ?? '');
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function buildCsv(headers: string[], rows: unknown[][]): string {
  return [headers.map(toSafeCsvCell).join(','), ...rows.map((r) => r.map(toSafeCsvCell).join(','))].join('\n');
}

interface GeneralRetailAnalyticsPanelProps {
  pharmacy: Pharmacy | null;
  branchLabel: string;
  rangeLabel: string;
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  returns: ReturnRecord[];
  stockMovements: StockMovement[];
  categories: GeneralItemCategory[];
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
  onDownloadCsv: (filename: string, csv: string) => void;
}

export const GeneralRetailAnalyticsPanel: React.FC<GeneralRetailAnalyticsPanelProps> = ({
  pharmacy,
  branchLabel,
  rangeLabel,
  products,
  batches,
  sales,
  returns,
  stockMovements,
  categories,
  startMs,
  endMs,
  isRangeValid,
  branchFilterId,
  defaultBranchId,
  onDownloadCsv,
}) => {
  const [typeFilter, setTypeFilter] = useState<ProductTypeFilter>('all');

  const report = useMemo(
    () =>
      buildGeneralRetailAnalyticsReport({
        products,
        batches,
        sales,
        returns,
        stockMovements,
        categories,
        productTypeFilter: typeFilter,
        startMs,
        endMs,
        isRangeValid,
        branchFilterId,
        defaultBranchId,
      }),
    [
      products,
      batches,
      sales,
      returns,
      stockMovements,
      categories,
      typeFilter,
      startMs,
      endMs,
      isRangeValid,
      branchFilterId,
      defaultBranchId,
    ]
  );

  const handleExportCategories = () => {
    const csv = buildCsv(
      ['Type', 'Category', 'Products', 'Stock Units', 'Stock Cost (INR)', 'Units Sold', 'Revenue (INR)', 'Est. Profit (INR)', 'Returns (INR)'],
      report.categoryPerformance.map((c) => [
        c.productType === 'general' ? 'General Item' : 'Medicine',
        c.categoryName,
        c.productCount,
        c.stockUnits,
        (c.stockCostPaise / 100).toFixed(2),
        c.unitsSold,
        (c.revenuePaise / 100).toFixed(2),
        (c.estimatedProfitPaise / 100).toFixed(2),
        (c.returnsPaise / 100).toFixed(2),
      ])
    );
    const slug = (pharmacy?.name || 'pharmacy').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    onDownloadCsv(`${slug}-category-report-${typeFilter}.csv`, csv);
  };

  const handleExportProducts = () => {
    const csv = buildCsv(
      ['Product', 'Type', 'Category', 'Brand', 'Status', 'Current Stock', 'Units Sold', 'Revenue (INR)', 'Est. Profit (INR)', 'Returns Qty', 'Returns (INR)'],
      report.productPerformance.map((p) => [
        p.productName,
        p.productType === 'general' ? 'General Item' : 'Medicine',
        p.categoryName,
        p.brand || '',
        p.status,
        p.currentStockUnits,
        p.unitsSold,
        (p.revenuePaise / 100).toFixed(2),
        (p.estimatedProfitPaise / 100).toFixed(2),
        p.returnsUnits,
        (p.returnsPaise / 100).toFixed(2),
      ])
    );
    const slug = (pharmacy?.name || 'pharmacy').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    onDownloadCsv(`${slug}-product-performance-${typeFilter}.csv`, csv);
  };

  return (
    <div className="space-y-5">
      {/* Filter & Export Header */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            Retail &amp; Category Performance
          </h2>
          <p className="text-xs text-slate-500">
            {branchLabel} · {rangeLabel} · Line-level split prevents double counting on mixed bills
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-1 bg-slate-100 rounded-xl text-xs font-semibold">
            {(
              [
                { id: 'all', label: 'Both' },
                { id: 'medicine', label: 'Medicines' },
                { id: 'general', label: 'General Items' },
              ] as Array<{ id: ProductTypeFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTypeFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg transition ${
                  typeFilter === opt.id
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCategories}
            className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Categories CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportProducts}
            className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Products CSV</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 uppercase">
            <TrendingUp className="w-3.5 h-3.5 text-teal-700" />
            <span>Gross Sales (Incl. GST)</span>
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
            {formatPaise(report.salesSummary.grossRevenuePaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {report.salesSummary.billCount} bills · {report.salesSummary.unitsSold} units
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 uppercase">
            <Layers className="w-3.5 h-3.5 text-emerald-700" />
            <span>Est. Gross Profit</span>
          </div>
          <div className="text-xl font-bold text-emerald-800 mt-1 tabular-nums">
            {formatPaise(report.salesSummary.estimatedProfitPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Margin {report.salesSummary.marginPercent.toFixed(1)}% · GST {formatPaise(report.salesSummary.gstPaise)}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 uppercase">
            <Package className="w-3.5 h-3.5 text-slate-600" />
            <span>Inventory Cost Value</span>
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1 tabular-nums">
            {formatPaise(report.inventorySummary.costValuationPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {report.inventorySummary.activeCount} active · {report.inventorySummary.totalUnits} units
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 uppercase">
            <ShoppingBag className="w-3.5 h-3.5 text-teal-700" />
            <span>Inventory MRP Value</span>
          </div>
          <div className="text-xl font-bold text-teal-800 mt-1 tabular-nums">
            {formatPaise(report.inventorySummary.mrpValuationPaise)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            Low stock: {report.lowStockItems.length}
          </div>
        </div>
      </div>

      {/* Movements & Returns Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-900">Stock Movements (Selected Period)</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
            <div className="p-2.5 rounded-xl bg-slate-50">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Inward</div>
              <div className="text-sm font-bold text-emerald-700 tabular-nums">
                +{report.stockMovementSummary.inwardUnits}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Outward</div>
              <div className="text-sm font-bold text-slate-800 tabular-nums">
                -{report.stockMovementSummary.outwardUnits}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Returns In</div>
              <div className="text-sm font-bold text-teal-700 tabular-nums">
                +{report.stockMovementSummary.returnInUnits}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Adj. Net</div>
              <div className="text-sm font-bold text-slate-800 tabular-nums">
                {report.stockMovementSummary.adjustmentNetUnits > 0 ? '+' : ''}
                {report.stockMovementSummary.adjustmentNetUnits}
              </div>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-900">Returns Summary (Selected Period)</div>
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="p-2.5 rounded-xl bg-slate-50">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Sales Returns</div>
              <div className="text-sm font-bold text-rose-700 tabular-nums">
                {formatPaise(report.returnsSummary.salesReturnPaise)}
              </div>
              <div className="text-[11px] text-slate-500">
                {report.returnsSummary.salesReturnCount} notes · {report.returnsSummary.salesReturnUnits} units
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">Purchase Returns</div>
              <div className="text-sm font-bold text-slate-800 tabular-nums">
                {formatPaise(report.returnsSummary.purchaseReturnPaise)}
              </div>
              <div className="text-[11px] text-slate-500">
                {report.returnsSummary.purchaseReturnCount} notes · {report.returnsSummary.purchaseReturnUnits} units
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Category-Wise Performance */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 font-bold text-xs text-slate-900">
          Category-Wise Performance ({report.categoryPerformance.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase">
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4 text-right">Items</th>
                <th className="py-2.5 px-4 text-right">Stock Units</th>
                <th className="py-2.5 px-4 text-right">Stock Cost</th>
                <th className="py-2.5 px-4 text-right">Units Sold</th>
                <th className="py-2.5 px-4 text-right">Sales</th>
                <th className="py-2.5 px-4 text-right">Est. Profit</th>
                <th className="py-2.5 px-4 text-right">Returns</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 tabular-nums">
              {report.categoryPerformance.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    No category data for this filter and period.
                  </td>
                </tr>
              ) : (
                report.categoryPerformance.map((row) => (
                  <tr key={`${row.productType}_${row.categoryId}`} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{row.categoryName}</td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                          row.productType === 'general'
                            ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            : 'bg-teal-50 text-teal-800 border border-teal-200'
                        }`}
                      >
                        {row.productType === 'general' ? 'General Item' : 'Medicine'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-right">{row.productCount}</td>
                    <td className="py-2.5 px-4 text-right">{row.stockUnits}</td>
                    <td className="py-2.5 px-4 text-right">{formatPaise(row.stockCostPaise)}</td>
                    <td className="py-2.5 px-4 text-right">{row.unitsSold}</td>
                    <td className="py-2.5 px-4 text-right font-semibold">{formatPaise(row.revenuePaise)}</td>
                    <td className="py-2.5 px-4 text-right text-emerald-700 font-semibold">
                      {formatPaise(row.estimatedProfitPaise)}
                    </td>
                    <td className="py-2.5 px-4 text-right text-rose-600">{formatPaise(row.returnsPaise)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Product-Wise Sales & Low Stock */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 font-bold text-xs text-slate-900">
            Product-Wise Sales ({report.productPerformance.length})
          </div>
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase sticky top-0">
                  <th className="py-2.5 px-4">Product</th>
                  <th className="py-2.5 px-4">Category</th>
                  <th className="py-2.5 px-4 text-right">Sold</th>
                  <th className="py-2.5 px-4 text-right">Revenue</th>
                  <th className="py-2.5 px-4 text-right">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 tabular-nums">
                {report.productPerformance.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      No sales recorded in this range.
                    </td>
                  </tr>
                ) : (
                  report.productPerformance.map((p) => (
                    <tr key={p.productId} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">{p.productName}</div>
                        <div className="text-[10px] text-slate-500">
                          {p.productType === 'general' ? 'General Item' : 'Medicine'}
                          {p.status === 'archived' ? ' · Inactive' : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{p.categoryName}</td>
                      <td className="py-2.5 px-4 text-right">{p.unitsSold}</td>
                      <td className="py-2.5 px-4 text-right font-semibold">{formatPaise(p.revenuePaise)}</td>
                      <td className="py-2.5 px-4 text-right text-emerald-700 font-semibold">
                        {formatPaise(p.estimatedProfitPaise)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 font-bold text-xs text-slate-900 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <span>Low Stock ({report.lowStockItems.length})</span>
          </div>
          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto text-xs">
            {report.lowStockItems.length === 0 ? (
              <div className="py-8 text-center text-slate-400">All items are above reorder levels.</div>
            ) : (
              report.lowStockItems.map((item) => (
                <div key={item.productId} className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">{item.productName}</div>
                    <div className="text-[10px] text-slate-500">
                      {item.productType === 'general' ? 'General Item' : 'Medicine'} · {item.categoryName}
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="font-bold text-amber-700">
                      {item.currentStockUnits} {item.unitLabel}
                    </div>
                    <div className="text-[10px] text-slate-400">Min {item.lowStockThreshold}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
