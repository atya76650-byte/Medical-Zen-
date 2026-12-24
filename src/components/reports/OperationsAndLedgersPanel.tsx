import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  FileText,
  History,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Truck,
  Users,
} from 'lucide-react';
import type {
  BranchComparisonRow,
  CustomerLedgerReport,
} from '../../domain/reportsEngine.ts';
import type { SupplierReportAnalytics } from '../../domain/supplierReports.ts';
import {
  computeReorderSuggestions,
  buildExpiryManagementSummary,
  INVENTORY_ADJUSTMENT_REASON_META,
} from '../../domain/inventoryErp.ts';
import { buildSafeCsv, formatPaise, type StockReconciliationResult } from '../../domain/rules.ts';
import { buildBranchComparisonPdfContent, downloadPdfFile } from '../../lib/pdfExport.ts';
import type {
  AuditLog,
  Batch,
  InventoryAdjustment,
  Pharmacy,
  Product,
  Purchase,
  ReturnRecord,
  Sale,
  StockMovement,
  Supplier,
} from '../../types/pharmacy.ts';

type OperationsSubTab =
  | 'customers'
  | 'suppliers'
  | 'movements'
  | 'expiry'
  | 'reorder'
  | 'returns'
  | 'branches'
  | 'reconciliation'
  | 'audit';

interface OperationsAndLedgersPanelProps {
  pharmacy: Pharmacy | null;
  rangeLabel: string;
  branchFilterId: string | null;
  defaultBranchId: string | null;
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  purchases: Purchase[];
  suppliers: Supplier[];
  returns: ReturnRecord[];
  stockMovements: StockMovement[];
  inventoryAdjustments: InventoryAdjustment[];
  customerLedgerReport: CustomerLedgerReport;
  supplierAnalytics: SupplierReportAnalytics;
  branchComparison: BranchComparisonRow[];
  reconciliation: StockReconciliationResult & {
    adjustmentsInRange: InventoryAdjustment[];
    movementsInRange: StockMovement[];
  };
  auditLogsInRange: AuditLog[];
  onDownloadCsv: (filename: string, csv: string) => void;
}

export const OperationsAndLedgersPanel: React.FC<OperationsAndLedgersPanelProps> = ({
  pharmacy,
  rangeLabel,
  branchFilterId,
  defaultBranchId,
  products,
  batches,
  sales,
  purchases,
  suppliers,
  returns,
  stockMovements,
  inventoryAdjustments,
  customerLedgerReport,
  supplierAnalytics,
  branchComparison,
  reconciliation,
  auditLogsInRange,
  onDownloadCsv,
}) => {
  const [subTab, setSubTab] = useState<OperationsSubTab>('customers');
  const [movementTypeFilter, setMovementTypeFilter] = useState<string>('ALL');
  const [auditSearch, setAuditSearch] = useState('');

  const productMap = useMemo(() => new Map(products.map((p) => [p.productId, p])), [products]);
  const batchMap = useMemo(() => new Map(batches.map((b) => [b.batchId, b])), [batches]);

  const effectiveBranchForErp =
    branchFilterId && branchFilterId !== 'ALL' ? branchFilterId : null;

  const expirySummary = useMemo(
    () =>
      buildExpiryManagementSummary({
        batches,
        products,
        stockMovements,
        inventoryAdjustments,
        branchId: effectiveBranchForErp,
        defaultBranchId,
      }),
    [batches, products, stockMovements, inventoryAdjustments, effectiveBranchForErp, defaultBranchId]
  );

  const reorderSuggestions = useMemo(
    () =>
      computeReorderSuggestions({
        products,
        batches,
        sales,
        purchases,
        suppliers,
        branchId: effectiveBranchForErp,
        defaultBranchId,
      }),
    [products, batches, sales, purchases, suppliers, effectiveBranchForErp, defaultBranchId]
  );

  const filteredMovements = useMemo(() => {
    if (movementTypeFilter === 'ALL') return reconciliation.movementsInRange;
    return reconciliation.movementsInRange.filter((m) => m.type === movementTypeFilter);
  }, [reconciliation.movementsInRange, movementTypeFilter]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogsInRange;
    return auditLogsInRange.filter((l) =>
      `${l.action} ${l.entityType} ${l.entityId} ${l.actorUid} ${l.reason || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [auditLogsInRange, auditSearch]);

  const returnsInRange = useMemo(
    () =>
      [...returns].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [returns]
  );

  const handleExportCustomerLedgerCsv = () => {
    const headers = ['Customer', 'Phone (Masked)', 'Invoices (Period)', 'Credit Charged', 'Payments', 'Return Adj', 'Current Udhar Due', 'Lifetime Spent'];
    const rows = customerLedgerReport.summaryRows.map((r) => [
      r.name,
      r.phoneMasked,
      r.invoicesCount,
      (r.creditChargedInRangePaise / 100).toFixed(2),
      (r.paymentsInRangePaise / 100).toFixed(2),
      (r.returnAdjInRangePaise / 100).toFixed(2),
      (r.currentOutstandingPaise / 100).toFixed(2),
      (r.lifetimeSpentPaise / 100).toFixed(2),
    ]);
    onDownloadCsv(`medical-zen-customer-ledger-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportSupplierCsv = () => {
    const headers = ['Supplier', 'Code', 'GSTIN', 'GRNs (Period)', 'Purchased', 'Paid', 'Returns', 'Current Payable'];
    const rows = supplierAnalytics.supplierSummaryRows.map((r) => [
      r.supplierName,
      r.supplierCode || '',
      r.gstin || '',
      r.grnCount,
      (r.purchasedPaise / 100).toFixed(2),
      (r.paidInPeriodPaise / 100).toFixed(2),
      (r.returnedInPeriodPaise / 100).toFixed(2),
      (r.currentPayablePaise / 100).toFixed(2),
    ]);
    onDownloadCsv(`medical-zen-supplier-ledger-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportMovementsCsv = () => {
    const headers = ['Timestamp (IST)', 'Type', 'Medicine', 'Batch', 'Qty Delta', 'Reference', 'Reason'];
    const rows = filteredMovements.map((m) => [
      new Date(m.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      m.type,
      productMap.get(m.productId)?.name || m.productId,
      batchMap.get(m.batchId)?.batchNumber || m.batchId,
      m.quantityDelta,
      m.referenceDocument || m.referenceId,
      m.reason || '',
    ]);
    onDownloadCsv(`medical-zen-stock-movements-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportBranchCsv = () => {
    const headers = ['Branch Code', 'Branch Name', 'Bills', 'Net Sales', 'Collected', 'Credit Extended', 'Gross Profit', 'Purchases', 'Stock Valuation (Cost)', 'Near-Expiry 30d', 'Expired On Hand', 'Operating Expenses'];
    const rows = branchComparison.map((r) => [
      r.branchCode,
      r.branchName,
      r.billCount,
      (r.netSalesInclTaxPaise / 100).toFixed(2),
      (r.collectedPaise / 100).toFixed(2),
      (r.creditExtendedPaise / 100).toFixed(2),
      (r.grossProfitPaise / 100).toFixed(2),
      (r.purchasesPaise / 100).toFixed(2),
      (r.activeStockCostPaise / 100).toFixed(2),
      (r.nearExpiry30CostPaise / 100).toFixed(2),
      (r.expiredOnHandCostPaise / 100).toFixed(2),
      (r.operatingExpensesPaise / 100).toFixed(2),
    ]);
    onDownloadCsv(`medical-zen-branch-comparison-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportBranchPdf = () => {
    const { title, lines } = buildBranchComparisonPdfContent({
      pharmacy,
      rangeLabel,
      rows: branchComparison,
    });
    downloadPdfFile(`branch-comparison-${rangeLabel.replace(/\s+/g, '_')}.pdf`, title, lines);
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            { id: 'customers', label: 'Customer Udhar' },
            { id: 'suppliers', label: 'Supplier & Aging' },
            { id: 'movements', label: `Stock Movements (${reconciliation.movementsInRange.length})` },
            { id: 'expiry', label: 'Expiry & Write-Offs' },
            { id: 'reorder', label: `Reorder Suggestions (${reorderSuggestions.length})` },
            { id: 'returns', label: 'Sales & Purchase Returns' },
            { id: 'branches', label: `Branches (${branchComparison.length})` },
            { id: 'reconciliation', label: `Inventory Recon (${reconciliation.pass ? 'PASS' : 'MISMATCH'})` },
            { id: 'audit', label: `Audit Log (${auditLogsInRange.length})` },
          ] as Array<{ id: OperationsSubTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
              subTab === tab.id
                ? 'bg-teal-700 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 1. Customer Ledger */}
      {subTab === 'customers' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Users className="w-4 h-4 text-teal-700" />
                <span>Customer Udhar Ledger Summary</span>
              </h3>
              <p className="text-[11px] text-slate-500">
                Total Active Receivable: <strong className="text-amber-800 font-mono">{formatPaise(customerLedgerReport.totalOutstandingPaise)}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportCustomerLedgerCsv}
              className="px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          </div>
          {customerLedgerReport.summaryRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No customer ledger activity in range.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Customer</th>
                    <th className="py-2 px-3 text-right">Bills</th>
                    <th className="py-2 px-3 text-right">Udhar Added</th>
                    <th className="py-2 px-3 text-right">Collected</th>
                    <th className="py-2 px-3 text-right">Return Adj</th>
                    <th className="py-2 px-3 text-right">Current Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {customerLedgerReport.summaryRows.map((r) => (
                    <tr key={r.customerId} className="hover:bg-slate-50">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">{r.name}</div>
                        <div className="font-mono text-[10px] text-slate-500">{r.phoneMasked}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{r.invoicesCount}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.creditChargedInRangePaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700">{formatPaise(r.paymentsInRangePaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.returnAdjInRangePaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-amber-800">{formatPaise(r.currentOutstandingPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 2. Supplier Ledger & FIFO Aging */}
      {subTab === 'suppliers' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-teal-700" />
                <span>Supplier-Wise Purchases &amp; Payables</span>
              </div>
              <button
                type="button"
                onClick={handleExportSupplierCsv}
                className="px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Supplier</th>
                    <th className="py-2 px-3 text-right">GRNs</th>
                    <th className="py-2 px-3 text-right">Purchased</th>
                    <th className="py-2 px-3 text-right">Paid (Period)</th>
                    <th className="py-2 px-3 text-right">Returns</th>
                    <th className="py-2 px-3 text-right">Live Payable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {supplierAnalytics.supplierSummaryRows.map((r) => (
                    <tr key={r.supplierId} className="hover:bg-slate-50">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">{r.supplierName}</div>
                        <div className="font-mono text-[10px] text-slate-500">{r.supplierCode || '—'} · {r.gstin || 'No GSTIN'}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{r.grnCount}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.purchasedPaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700">{formatPaise(r.paidInPeriodPaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.returnedInPeriodPaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-rose-700">{formatPaise(r.currentPayablePaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 text-xs font-bold text-slate-900">
              FIFO Payable Aging Buckets (Total: {formatPaise(supplierAnalytics.agingTotals.totalOutstandingPaise)})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Supplier</th>
                    <th className="py-2 px-3 text-right">Not Due</th>
                    <th className="py-2 px-3 text-right">0–30d Overdue</th>
                    <th className="py-2 px-3 text-right">31–60d Overdue</th>
                    <th className="py-2 px-3 text-right">60+d Overdue</th>
                    <th className="py-2 px-3 text-right">Total Payable</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {supplierAnalytics.agingRows.map((r) => (
                    <tr key={r.supplierId} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-semibold text-slate-900">
                        {r.supplierName} <span className="text-[10px] text-slate-500 font-normal">({r.paymentTermsDays}d terms)</span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.aging.notDuePaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.aging.bucket0To30Paise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-700">{formatPaise(r.aging.bucket31To60Paise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-rose-700">{formatPaise(r.aging.bucket61To90Paise + r.aging.bucket90PlusPaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(r.aging.totalOutstandingPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 3. Stock Movements */}
      {subTab === 'movements' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-teal-700" />
              <span>Stock Movement Audit Ledger ({filteredMovements.length})</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Filter stock movements by type"
                value={movementTypeFilter}
                onChange={(e) => setMovementTypeFilter(e.target.value)}
                className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg text-xs"
              >
                <option value="ALL">All Movement Types</option>
                <option value="purchase_in">Purchase Inward</option>
                <option value="sale_out">Sale Outward</option>
                <option value="cancel_restore">Cancel Restore</option>
                <option value="return_in">Sales Return In</option>
                <option value="purchase_return_out">Purchase Return Out</option>
                <option value="transfer_out">Transfer Dispatch</option>
                <option value="transfer_in">Transfer Receipt</option>
                <option value="adjustment">Manual Adjustment</option>
                <option value="write_off">Write-Off</option>
              </select>
              <button
                type="button"
                onClick={handleExportMovementsCsv}
                className="px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 rounded-xl font-semibold flex items-center gap-1 min-h-[34px]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
            </div>
          </div>
          {filteredMovements.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No stock movements in this IST range.</div>
          ) : (
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Date (IST)</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3">Medicine &amp; Batch</th>
                    <th className="py-2 px-3 text-right">Delta</th>
                    <th className="py-2 px-3">Ref / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(m.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] uppercase text-slate-700">{m.type}</td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">{productMap.get(m.productId)?.name || m.productId}</div>
                        <div className="font-mono text-[10px] text-slate-500">Batch: {batchMap.get(m.batchId)?.batchNumber || m.batchId}</div>
                      </td>
                      <td className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${m.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {m.quantityDelta >= 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{m.referenceDocument || m.referenceId}{m.reason ? ` · ${m.reason}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 4. Expiry Exposure & Trends */}
      {subTab === 'expiry' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
            <div className="bg-red-50 p-3.5 rounded-2xl border border-red-200">
              <div className="text-[11px] text-red-800 font-semibold">Expired Active Stock</div>
              <div className="text-base font-bold text-red-900 tabular-nums mt-0.5">{formatPaise(expirySummary.expiredCostValuationPaise)}</div>
              <div className="text-[10px] text-red-700">{expirySummary.expiredBatches.length} batches</div>
            </div>
            <div className="bg-amber-50 p-3.5 rounded-2xl border border-amber-200">
              <div className="text-[11px] text-amber-800 font-semibold">≤ 30 Days Window</div>
              <div className="text-base font-bold text-amber-900 tabular-nums mt-0.5">{formatPaise(expirySummary.expiring30CostValuationPaise)}</div>
              <div className="text-[10px] text-amber-700">{expirySummary.expiring30Batches.length} batches</div>
            </div>
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
              <div className="text-[11px] text-slate-500">31–60 Days Window</div>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">{formatPaise(expirySummary.expiring60CostValuationPaise)}</div>
              <div className="text-[10px] text-slate-500">{expirySummary.expiring60Batches.length} batches</div>
            </div>
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
              <div className="text-[11px] text-slate-500">61–90 Days Watchlist</div>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">{formatPaise(expirySummary.expiring90CostValuationPaise)}</div>
              <div className="text-[10px] text-slate-500">{expirySummary.expiring90Batches.length} batches</div>
            </div>
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
              <div className="text-[11px] text-slate-500">Quarantined / Written Off</div>
              <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(expirySummary.quarantinedCostValuationPaise + expirySummary.writtenOffCostValuationPaise)}
              </div>
              <div className="text-[10px] text-slate-500">
                {expirySummary.quarantinedBatches.length} quar · {expirySummary.writtenOffBatches.length} w/o
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 text-xs font-bold text-slate-900">
              6-Month Expiry Exposure Trend
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Bucket</th>
                    <th className="py-2 px-3 text-right">Batches</th>
                    <th className="py-2 px-3 text-right">Units</th>
                    <th className="py-2 px-3 text-right">Cost Value</th>
                    <th className="py-2 px-3 text-right">MRP Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expirySummary.trendBuckets.map((b) => (
                    <tr key={b.monthKey} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-semibold text-slate-900">{b.label}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{b.batchCount}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{b.units}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(b.costValuePaise)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(b.mrpValuePaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 5. Reorder Suggestions */}
      {subTab === 'reorder' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-teal-700" />
                <span>Reorder Suggestions (Owner Approval Required Before Placing PO)</span>
              </h3>
              <p className="text-[11px] text-slate-500">
                Computed from 30d sales velocity, durable non-expiring stock, pending draft POs, supplier lead time &amp; min/max targets.
              </p>
            </div>
          </div>
          {reorderSuggestions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No reorder alerts triggered right now.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3">Medicine &amp; Supplier</th>
                    <th className="py-2 px-3">Urgency</th>
                    <th className="py-2 px-3 text-right">Durable Stock</th>
                    <th className="py-2 px-3 text-right">Suggested Qty</th>
                    <th className="py-2 px-3 text-right">Est. Cost</th>
                    <th className="py-2 px-3">Calculation Rationale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reorderSuggestions.map((s) => (
                    <tr key={s.productId} className="hover:bg-slate-50">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">{s.productName}</div>
                        <div className="text-[10px] text-slate-500">{s.supplierName}</div>
                      </td>
                      <td className="py-2 px-3 uppercase font-bold text-[10px]">
                        <span className={s.urgency === 'critical' ? 'text-red-700' : s.urgency === 'high' ? 'text-amber-700' : 'text-slate-600'}>
                          {s.urgency}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{s.availableNonExpiringStock}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-teal-800">{s.suggestedOrderUnits}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(s.estimatedOrderCostPaise)}</td>
                      <td className="py-2 px-3 text-[11px] text-slate-600">{s.explanation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 6. Sales & Purchase Returns */}
      {subTab === 'returns' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 text-xs font-bold text-slate-900">
            Sales &amp; Purchase Returns Register ({returnsInRange.length})
          </div>
          {returnsInRange.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No returns recorded.</div>
          ) : (
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Date (IST)</th>
                    <th className="py-2 px-3">Type &amp; Note</th>
                    <th className="py-2 px-3">Party</th>
                    <th className="py-2 px-3">Original Ref</th>
                    <th className="py-2 px-3">Reason</th>
                    <th className="py-2 px-3 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {returnsInRange.map((r) => (
                    <tr key={r.returnId} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(r.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900">
                          {r.type === 'sales_return' ? 'Sales Credit Note' : 'Purchase Debit Note'}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">{r.creditNoteNumber || r.debitNoteNumber || r.returnId}</div>
                      </td>
                      <td className="py-2 px-3 text-slate-800">{r.partyName || 'Walk-in'}</td>
                      <td className="py-2 px-3 font-mono text-slate-600">{r.referenceNumber || r.referenceId}</td>
                      <td className="py-2 px-3 text-slate-600">{r.reason}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(r.totalPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 7. Branch Comparison */}
      {subTab === 'branches' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-teal-700" />
              <span>Multi-Branch Operational Comparison</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportBranchCsv}
                className="px-2.5 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1 min-h-[34px]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                onClick={handleExportBranchPdf}
                className="px-2.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1 min-h-[34px]"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>PDF</span>
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">Branch</th>
                  <th className="py-2 px-3 text-right">Bills</th>
                  <th className="py-2 px-3 text-right">Net Sales</th>
                  <th className="py-2 px-3 text-right">Collected</th>
                  <th className="py-2 px-3 text-right">Est. Gross Profit</th>
                  <th className="py-2 px-3 text-right">Purchases</th>
                  <th className="py-2 px-3 text-right">Stock Cost</th>
                  <th className="py-2 px-3 text-right">Near-Exp 30d</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {branchComparison.map((r) => (
                  <tr key={r.branchId} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-semibold text-slate-900">
                      <span className="font-mono text-teal-700">{r.branchCode}</span> · {r.branchName}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.billCount}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.netSalesInclTaxPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700">{formatPaise(r.collectedPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{formatPaise(r.grossProfitPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.purchasesPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.activeStockCostPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-amber-700">{formatPaise(r.nearExpiry30CostPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 8. Inventory & Sales Reconciliation */}
      {subTab === 'reconciliation' && (
        <div className="space-y-4">
          <div
            className={`p-4 rounded-2xl border text-xs flex items-center justify-between gap-3 ${
              !reconciliation.pass
                ? 'bg-red-50 border-red-200 text-red-900'
                : reconciliation.checkedBatchCount === 0
                  ? 'bg-slate-50 border-slate-200 text-slate-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
            }`}
          >
            <div className="flex items-center gap-2 font-bold">
              {!reconciliation.pass ? (
                <AlertTriangle className="w-4 h-4 text-red-700" />
              ) : reconciliation.checkedBatchCount === 0 ? (
                <RefreshCw className="w-4 h-4 text-slate-500" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
              )}
              <span>
                {!reconciliation.pass
                  ? `${reconciliation.mismatches.length} Stock Ledger Mismatch(es) Detected`
                  : reconciliation.checkedBatchCount === 0
                    ? 'No item batches in scope to reconcile'
                    : `Stock Ledger Reconciliation PASSED (${reconciliation.checkedBatchCount} item batches checked)`}
              </span>
            </div>
            <div className="font-mono tabular-nums">
              Movements Audited: {reconciliation.checkedMovementCount}
            </div>
          </div>

          {reconciliation.mismatches.length > 0 && (
            <div className="bg-white rounded-2xl border border-red-200 overflow-hidden">
              <div className="p-3.5 border-b border-red-100 text-xs font-bold text-red-900">
                Stock Mismatches
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-red-50 text-[10px] uppercase text-red-700 border-b border-red-200">
                    <tr>
                      <th className="py-2 px-3">Medicine / Batch</th>
                      <th className="py-2 px-3 text-right">Ledger Expected</th>
                      <th className="py-2 px-3 text-right">Batch On Hand</th>
                      <th className="py-2 px-3 text-right">Variance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-red-100">
                    {reconciliation.mismatches.map((m) => (
                      <tr key={m.batchId}>
                        <td className="py-2 px-3 font-semibold text-slate-900">{m.productName} ({m.batchNumber})</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{m.ledgerQuantity}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{m.recordedQuantity}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-red-700">{m.difference}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {reconciliation.adjustmentsInRange.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
              <div className="p-3.5 border-b border-slate-100 text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <RefreshCw className="w-4 h-4 text-teal-700" />
                <span>Authorized Inventory Adjustments in Period ({reconciliation.adjustmentsInRange.length})</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Medicine &amp; Batch</th>
                      <th className="py-2 px-3">Reason</th>
                      <th className="py-2 px-3">Ref Doc</th>
                      <th className="py-2 px-3 text-right">Prev → Adj</th>
                      <th className="py-2 px-3 text-right">Delta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {reconciliation.adjustmentsInRange.map((a) => (
                      <tr key={a.adjustmentId} className="hover:bg-slate-50">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-slate-900">{a.productNameSnapshot}</div>
                          <div className="font-mono text-[10px] text-slate-500">{a.batchNumberSnapshot}</div>
                        </td>
                        <td className="py-2 px-3 text-slate-700">{INVENTORY_ADJUSTMENT_REASON_META[a.reason]?.label || a.reason}</td>
                        <td className="py-2 px-3 font-mono text-slate-600">{a.referenceDocument}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{a.previousQuantity} → {a.adjustedQuantity}</td>
                        <td className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${a.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {a.quantityDelta >= 0 ? `+${a.quantityDelta}` : a.quantityDelta}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 9. Audit Log */}
      {subTab === 'audit' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-teal-700" />
              <span>Owner Audit Log ({filteredAuditLogs.length})</span>
            </div>
            <input
              type="text"
              aria-label="Filter audit logs"
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
              placeholder="Filter action, entity, or actor..."
              className="px-3 py-1.5 bg-slate-50 border border-slate-300 rounded-xl text-xs min-w-[220px]"
            />
          </div>
          {filteredAuditLogs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
              <History className="w-6 h-6 text-slate-300" />
              <span>No audit log events in this IST range.</span>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Timestamp (IST)</th>
                    <th className="py-2 px-3">Action</th>
                    <th className="py-2 px-3">Entity</th>
                    <th className="py-2 px-3">Actor UID</th>
                    <th className="py-2 px-3">Reason / Context</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredAuditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
                      </td>
                      <td className="py-2 px-3 font-mono font-semibold text-teal-800">{log.action}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-700">{log.entityType}:{log.entityId}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500">{log.actorUid}</td>
                      <td className="py-2 px-3 text-slate-600">{log.reason || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
