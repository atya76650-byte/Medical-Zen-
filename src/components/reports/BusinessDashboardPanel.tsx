import React from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Calendar,
  CreditCard,
  Download,
  FileText,
  Package,
  Smartphone,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Loader2,
} from 'lucide-react';
import type { BusinessDashboardMetrics } from '../../domain/reportsEngine.ts';
import type { BusinessInsightsReport } from '../../domain/inventoryIntelligence.ts';
import { buildSafeCsv, formatPaise } from '../../domain/rules.ts';
import { buildProfitAndDashboardPdfContent, downloadPdfFile } from '../../lib/pdfExport.ts';
import { type AiInsightsResponse, summarizeInsightsWithAiApi } from '../../lib/aiApi.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { Pharmacy } from '../../types/pharmacy.ts';

interface BusinessDashboardPanelProps {
  pharmacy: Pharmacy | null;
  branchLabel: string;
  rangeLabel: string;
  metrics: BusinessDashboardMetrics;
  insights: BusinessInsightsReport;
  onDownloadCsv: (filename: string, csv: string) => void;
}

export const BusinessDashboardPanel: React.FC<BusinessDashboardPanelProps> = ({
  pharmacy,
  branchLabel,
  rangeLabel,
  metrics,
  insights,
  onDownloadCsv,
}) => {
  const { locale, t } = useI18n();
  const [aiBrief, setAiBrief] = React.useState<AiInsightsResponse | null>(null);
  const [isRefiningAi, setIsRefiningAi] = React.useState(false);
  const [aiBriefError, setAiBriefError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setAiBrief(null);
    setAiBriefError(null);
  }, [insights]);

  const handleRefineInsightsWithAi = async () => {
    setIsRefiningAi(true);
    setAiBriefError(null);
    try {
      const res = await summarizeInsightsWithAiApi({
        pharmacyId: pharmacy?.pharmacyId,
        language: locale === 'hi' ? 'hi' : 'en',
        payload: insights.sanitizedAiPayload,
      });
      setAiBrief(res);
    } catch (err: any) {
      setAiBriefError(err?.message || 'AI summary unavailable — deterministic operational cards remain active.');
    } finally {
      setIsRefiningAi(false);
    }
  };
  const handleExportSummaryCsv = () => {
    const headers = ['Metric', 'Value / Amount', 'Notes'];
    const rows: Array<Array<string | number>> = [
      ['Today Sales (IST)', (metrics.todaySalesPaise / 100).toFixed(2), `${metrics.todayBillCount} bills`],
      ['Last 7 Days Sales (IST)', (metrics.weeklySalesPaise / 100).toFixed(2), `${metrics.weeklyBillCount} bills`],
      ['Current Month Sales (IST)', (metrics.monthlySalesPaise / 100).toFixed(2), `${metrics.monthlyBillCount} bills`],
      ['Selected Period Net Sales (Incl. GST)', (metrics.periodNetSalesInclTaxPaise / 100).toFixed(2), `${metrics.periodBillCount} bills`],
      ['Discounts Allowed (Period)', (metrics.discountsPaise / 100).toFixed(2), 'POS invoice discounts'],
      ['Estimated Gross Profit (Unaudited)', (metrics.grossProfitPaise / 100).toFixed(2), `${metrics.grossMarginPercent.toFixed(1)}% margin on net excl. tax`],
      ['Cash Collected (POS + Udhar)', (metrics.cashCollectedPaise / 100).toFixed(2), 'Excludes Udhar credit extended'],
      ['UPI Collected (POS + Udhar)', (metrics.upiCollectedPaise / 100).toFixed(2), ''],
      ['Card Collected (POS + Udhar)', (metrics.cardCollectedPaise / 100).toFixed(2), ''],
      ['Bank Transfer Collected (Udhar)', (metrics.bankTransferCollectedPaise / 100).toFixed(2), ''],
      ['Total Money Collected', (metrics.totalCollectedPaise / 100).toFixed(2), ''],
      ['Credit Extended in Period (Udhar)', (metrics.creditExtendedInPeriodPaise / 100).toFixed(2), 'Not counted as collected cash'],
      ['Live Customer Credit Outstanding', (metrics.creditOutstandingPaise / 100).toFixed(2), 'Total active customer Udhar'],
      ['Posted Purchases (Period)', (metrics.purchaseTotalsPaise / 100).toFixed(2), `${metrics.purchaseCount} GRNs`],
      ['Live Supplier Outstanding Payable', (metrics.supplierOutstandingPaise / 100).toFixed(2), 'Total active supplier payable'],
      ['Active Stock Cost Valuation', (metrics.currentStockCostValuationPaise / 100).toFixed(2), `${metrics.activeStockUnits} base units`],
      ['Active Stock Selling Valuation', (metrics.currentStockSellingValuationPaise / 100).toFixed(2), 'At selling price'],
      ['Active Stock MRP Valuation', (metrics.currentStockMrpValuationPaise / 100).toFixed(2), metrics.mrpValuationComplete ? 'Complete MRP data' : `Incomplete (${metrics.missingMrpBatchCount} batch(es) missing MRP)`],
      ['Near-Expiry 30d Cost Exposure', (metrics.nearExpiry30CostPaise / 100).toFixed(2), `${metrics.nearExpiry30BatchCount} batches within 30d`],
      ['Near-Expiry 60d Cost Exposure', (metrics.nearExpiry60CostPaise / 100).toFixed(2), `${metrics.nearExpiry60BatchCount} batches within 60d`],
      ['Expired + Written-Off Stock Loss', (metrics.expiredStockLossTotalPaise / 100).toFixed(2), `On-hand expired ${(metrics.expiredOnHandCostPaise / 100).toFixed(2)} + write-offs ${(metrics.writtenOffLossInPeriodPaise / 100).toFixed(2)}`],
    ];
    onDownloadCsv(`medical-zen-dashboard-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportPdf = () => {
    const { title, lines } = buildProfitAndDashboardPdfContent({
      pharmacy,
      branchLabel,
      rangeLabel,
      metrics,
    });
    downloadPdfFile(`business-dashboard-${rangeLabel.replace(/\s+/g, '_')}.pdf`, title, lines);
  };

  const handleExportVelocityCsv = (kind: 'fast' | 'slow') => {
    const list = kind === 'fast' ? metrics.fastMovingMedicines : metrics.slowMovingMedicines;
    const headers = ['Medicine', 'Strength', 'Units Sold', 'Revenue (INR)', 'Current Stock Units'];
    const rows = list.map((r) => [
      r.productName,
      r.strength,
      r.unitsSold,
      (r.revenuePaise / 100).toFixed(2),
      r.currentStockUnits,
    ]);
    onDownloadCsv(`medical-zen-${kind}-moving.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportLowStockCsv = () => {
    const headers = ['Medicine', 'Strength', 'Available Units', 'Min Threshold', 'Shortfall Units'];
    const rows = metrics.lowStockMedicines.map((r) => [
      r.productName,
      r.strength,
      r.availableUnits,
      r.thresholdUnits,
      r.shortfallUnits,
    ]);
    onDownloadCsv('medical-zen-low-stock.csv', buildSafeCsv(headers, rows, true));
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Operational Business Snapshot</h2>
          <p className="text-xs text-slate-500">
            Reconciled strictly from persisted POS bills, returns, purchases, ledgers, and active stock · {branchLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportSummaryCsv}
            className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[36px]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export KPIs CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[36px]"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Download Dashboard PDF</span>
          </button>
        </div>
      </div>

      {/* Row 1: Revenue Cadence & Margin */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-1">
          <div className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5 text-teal-600" />
            <span>Today&apos;s Sales (IST)</span>
          </div>
          <div className="text-xl font-bold text-slate-900 tabular-nums">
            {formatPaise(metrics.todaySalesPaise)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {metrics.todayBillCount} completed bill{metrics.todayBillCount === 1 ? '' : 's'}
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-1">
          <div className="text-[11px] font-semibold text-slate-500">Weekly Sales (7d IST)</div>
          <div className="text-xl font-bold text-slate-900 tabular-nums">
            {formatPaise(metrics.weeklySalesPaise)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {metrics.weeklyBillCount} bills
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-1">
          <div className="text-[11px] font-semibold text-slate-500">Monthly Sales (MTD IST)</div>
          <div className="text-xl font-bold text-slate-900 tabular-nums">
            {formatPaise(metrics.monthlySalesPaise)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {metrics.monthlyBillCount} bills
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-teal-200 space-y-1">
          <div className="text-[11px] font-semibold text-teal-700 flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Est. Gross Profit (Period)</span>
          </div>
          <div className="text-xl font-bold text-teal-800 tabular-nums">
            {formatPaise(metrics.grossProfitPaise)}
          </div>
          <div className="text-[11px] text-slate-600 tabular-nums">
            {metrics.grossMarginPercent.toFixed(1)}% margin · Excl. tax &amp; COGS
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-1">
          <div className="text-[11px] font-semibold text-slate-500">Discounts (Period)</div>
          <div className="text-xl font-bold text-slate-900 tabular-nums">
            {formatPaise(metrics.discountsPaise)}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            Period Net Sales: {formatPaise(metrics.periodNetSalesInclTaxPaise)}
          </div>
        </div>
      </div>

      {/* Row 2: Collections vs Receivables & Payables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
              Money Collected in Period (POS + Udhar Receipts)
            </h3>
            <span className="text-xs font-bold text-emerald-700 tabular-nums">
              {formatPaise(metrics.totalCollectedPaise)}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                <Banknote className="w-3.5 h-3.5 text-emerald-600" />
                <span>Cash</span>
              </div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(metrics.cashCollectedPaise)}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                <Smartphone className="w-3.5 h-3.5 text-teal-600" />
                <span>UPI</span>
              </div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(metrics.upiCollectedPaise)}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                <CreditCard className="w-3.5 h-3.5 text-indigo-600" />
                <span>Card</span>
              </div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(metrics.cardCollectedPaise)}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Bank Transfer</div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(metrics.bankTransferCollectedPaise)}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-600">
            <span>
              Credit Extended in Period (Not Collected):{' '}
              <strong className="text-amber-700 tabular-nums">
                {formatPaise(metrics.creditExtendedInPeriodPaise)}
              </strong>
            </span>
            <span>
              Total Active Customer Udhar Due:{' '}
              <strong className="text-amber-800 tabular-nums">
                {formatPaise(metrics.creditOutstandingPaise)}
              </strong>
            </span>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
              Procurement, Stock Valuation &amp; Expiry Exposure
            </h3>
            <span className="text-[11px] text-slate-500 tabular-nums">
              {metrics.activeStockUnits.toLocaleString('en-IN')} active units
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Purchases (Period)</div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(metrics.purchaseTotalsPaise)}
              </div>
              <div className="text-[10px] text-slate-500">{metrics.purchaseCount} posted GRNs</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Supplier Outstanding</div>
              <div className="font-bold text-rose-700 tabular-nums mt-0.5">
                {formatPaise(metrics.supplierOutstandingPaise)}
              </div>
              <div className="text-[10px] text-slate-500">Live payable balance</div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Stock Valuation (Cost)</div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(metrics.currentStockCostValuationPaise)}
              </div>
              <div className="text-[10px] text-slate-500 tabular-nums">
                Selling: {formatPaise(metrics.currentStockSellingValuationPaise)} · MRP:{' '}
                {formatPaise(metrics.currentStockMrpValuationPaise)}
                {!metrics.mrpValuationComplete && (
                  <span className="text-amber-700 font-semibold"> ({metrics.missingMrpBatchCount} missing MRP)</span>
                )}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
              <div className="text-[11px] text-amber-800">Near-Expiry ≤ 30d ({metrics.nearExpiry30BatchCount})</div>
              <div className="font-bold text-amber-900 tabular-nums mt-0.5">
                {formatPaise(metrics.nearExpiry30CostPaise)}
              </div>
              <div className="text-[10px] text-amber-700">60d ({metrics.nearExpiry60BatchCount}): {formatPaise(metrics.nearExpiry60CostPaise)}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 sm:col-span-2">
              <div className="text-[11px] text-red-800 font-semibold">
                Expired &amp; Written-Off Stock Loss
              </div>
              <div className="font-bold text-red-900 tabular-nums mt-0.5">
                {formatPaise(metrics.expiredStockLossTotalPaise)}
              </div>
              <div className="text-[10px] text-red-700 tabular-nums">
                On-hand expired: {formatPaise(metrics.expiredOnHandCostPaise)} · Period write-offs: {formatPaise(metrics.writtenOffLossInPeriodPaise)}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Low-Stock + Fast-Moving + Slow-Moving Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Low Stock */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col">
          <div className="p-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-slate-900">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <span>Low-Stock Medicines ({metrics.lowStockMedicines.length})</span>
            </div>
            <button
              type="button"
              onClick={handleExportLowStockCsv}
              className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 hover:bg-teal-100 text-[11px] font-semibold text-teal-800 inline-flex items-center justify-center min-h-[34px] min-w-[44px]"
            >
              CSV
            </button>
          </div>
          {metrics.lowStockMedicines.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              All active medicines meet configured minimum stock thresholds.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Medicine</th>
                    <th className="py-2 px-2 text-right">Avail</th>
                    <th className="py-2 px-3 text-right">Min</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.lowStockMedicines.map((row) => (
                    <tr key={row.productId} className="hover:bg-slate-50">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 truncate max-w-[170px]">{row.productName}</div>
                        <div className="text-[10px] text-slate-500">{row.strength}</div>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-bold text-red-700">
                        {row.availableUnits}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                        {row.thresholdUnits}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Fast Moving */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col">
          <div className="p-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-slate-900">
              <ArrowUpRight className="w-4 h-4 text-emerald-600" />
              <span>Fast-Moving Medicines (Period)</span>
            </div>
            <button
              type="button"
              onClick={() => handleExportVelocityCsv('fast')}
              className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 hover:bg-teal-100 text-[11px] font-semibold text-teal-800 inline-flex items-center justify-center min-h-[34px] min-w-[44px]"
            >
              CSV
            </button>
          </div>
          {metrics.fastMovingMedicines.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No completed sales recorded in the selected IST range.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Medicine</th>
                    <th className="py-2 px-2 text-right">Sold</th>
                    <th className="py-2 px-3 text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.fastMovingMedicines.map((row) => (
                    <tr key={row.productId} className="hover:bg-slate-50">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 truncate max-w-[165px]">{row.productName}</div>
                        <div className="text-[10px] text-slate-500">Stock: {row.currentStockUnits}u</div>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-bold text-emerald-700">
                        {row.unitsSold}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800">
                        {formatPaise(row.revenuePaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Slow Moving */}
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden flex flex-col">
          <div className="p-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-xs text-slate-900">
              <ArrowDownLeft className="w-4 h-4 text-slate-500" />
              <span>Slow-Moving Stock (On Hand)</span>
            </div>
            <button
              type="button"
              onClick={() => handleExportVelocityCsv('slow')}
              className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50/70 hover:bg-teal-100 text-[11px] font-semibold text-teal-800 inline-flex items-center justify-center min-h-[34px] min-w-[44px]"
            >
              CSV
            </button>
          </div>
          {metrics.slowMovingMedicines.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No active on-hand products available for velocity ranking.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Medicine</th>
                    <th className="py-2 px-2 text-right">Sold</th>
                    <th className="py-2 px-3 text-right">On Hand</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.slowMovingMedicines.map((row) => (
                    <tr key={row.productId} className="hover:bg-slate-50">
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 truncate max-w-[165px]">{row.productName}</div>
                        <div className="text-[10px] text-slate-500">{row.strength}</div>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600">
                        {row.unitsSold}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {row.currentStockUnits}u
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Plain-Language Operational Insights */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-teal-700" />
              <span>{t('ai.insights.title')}</span>
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">{t('ai.insights.disclaimer')}</p>
          </div>
          <button
            type="button"
            disabled={isRefiningAi}
            onClick={() => void handleRefineInsightsWithAi()}
            className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[38px]"
          >
            {isRefiningAi ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-teal-300" />
            )}
            <span>{isRefiningAi ? t('ai.insights.refining') : t('ai.insights.refineBtn')}</span>
          </button>
        </div>

        {aiBriefError && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
            {aiBriefError}
          </div>
        )}

        {aiBrief && (
          <div className="p-3.5 bg-teal-50/70 border border-teal-200 rounded-xl space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-teal-950">
                {aiBrief.headline || 'Operational Summary'}
              </span>
              <span className="text-[10px] font-mono text-teal-800">
                {aiBrief.aiUsed
                  ? 'Gemini Executive Summary'
                  : `Deterministic Fallback${aiBrief.fallbackReason ? ` (${aiBrief.fallbackReason})` : ''}`}
              </span>
            </div>
            <p className="text-slate-800 leading-relaxed">{aiBrief.narrative}</p>
            {aiBrief.bullets && aiBrief.bullets.length > 0 && (
              <ul className="space-y-1 text-[11px] text-slate-700 list-disc pl-4">
                {aiBrief.bullets.map((b, idx) => (
                  <li key={idx}>{b}</li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-teal-900 font-medium">{aiBrief.uncertaintyDisclaimer}</p>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {insights.cards.map((card) => {
            const cardTone =
              card.severity === 'critical'
                ? 'border-red-200 bg-red-50/40'
                : card.severity === 'warning'
                  ? 'border-amber-200 bg-amber-50/40'
                  : card.severity === 'positive'
                    ? 'border-emerald-200 bg-emerald-50/40'
                    : 'border-slate-200 bg-slate-50/60';
            return (
              <div key={card.id} className={`p-3.5 rounded-xl border ${cardTone} space-y-1.5 text-xs`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="font-bold text-slate-900">{card.title}</div>
                  {card.dataStatus === 'insufficient_data' && (
                    <span className="text-[10px] font-semibold text-slate-500 shrink-0">
                      Limited data
                    </span>
                  )}
                </div>
                <p className="text-slate-700 leading-relaxed">{card.summary}</p>
                <p className="text-[11px] text-slate-500 pt-1 border-t border-slate-200/70">
                  {card.evidence}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {/* Explicit accounting disclaimer */}
      <div className="p-3.5 rounded-2xl bg-slate-100 border border-slate-200 text-xs text-slate-700 flex items-start gap-2.5">
        <Package className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
            <span>Accounting Basis Notice</span>
            {metrics.pnl.netProfitPaise !== null ? (
              <span className="text-emerald-700 font-semibold">
                · Est. Net Operating Profit: {formatPaise(metrics.pnl.netProfitPaise)} ({metrics.pnl.netMarginPercent?.toFixed(1)}%)
              </span>
            ) : (
              <span className="text-amber-700 font-semibold flex items-center gap-1">
                <TrendingDown className="w-3.5 h-3.5" />
                <span>· Operating Expenses Not Recorded Yet</span>
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-600">{metrics.pnl.accountingDisclaimer}</p>
        </div>
      </div>
    </div>
  );
};
