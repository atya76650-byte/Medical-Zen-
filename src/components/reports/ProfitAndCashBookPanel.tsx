import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Download,
  FileText,
  Plus,
  Trash2,
  Wallet,
} from 'lucide-react';
import type {
  CashBookReport,
  PaymentCollectionReport,
  ProfitAndLossReport,
} from '../../domain/reportsEngine.ts';
import {
  buildSafeCsv,
  formatPaise,
  getKolkataDateString,
  parseRupeesToPaise,
} from '../../domain/rules.ts';
import { buildCashBookPdfContent, downloadPdfFile } from '../../lib/pdfExport.ts';
import type {
  LedgerPaymentMode,
  OperatingExpense,
  OperatingExpenseCategory,
  Pharmacy,
} from '../../types/pharmacy.ts';

const EXPENSE_CATEGORIES: Array<{ value: OperatingExpenseCategory; label: string }> = [
  { value: 'rent', label: 'Store Rent & Lease' },
  { value: 'salaries', label: 'Staff Salaries & Wages' },
  { value: 'utilities', label: 'Electricity, Water & Internet' },
  { value: 'logistics', label: 'Delivery & Courier' },
  { value: 'maintenance', label: 'Repairs & Cold-Chain Maintenance' },
  { value: 'marketing', label: 'Local Promotion & Print' },
  { value: 'software', label: 'Software & POS Subscriptions' },
  { value: 'misc', label: 'Other Operating Expense' },
];

interface ProfitAndCashBookPanelProps {
  pharmacy: Pharmacy | null;
  branchLabel: string;
  rangeLabel: string;
  selectedBranchId: string | null;
  pnl: ProfitAndLossReport;
  cashBook: CashBookReport;
  paymentCollection: PaymentCollectionReport;
  operatingExpenses: OperatingExpense[];
  onRecordExpense: (params: {
    expenseDate: string;
    category: OperatingExpenseCategory;
    description: string;
    vendorName?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
    notes?: string | null;
    branchId?: string | null;
  }) => Promise<{ expenseId: string; voucherNumber: string }>;
  onVoidExpense: (expenseId: string, reason: string) => Promise<void>;
  onDownloadCsv: (filename: string, csv: string) => void;
}

export const ProfitAndCashBookPanel: React.FC<ProfitAndCashBookPanelProps> = ({
  pharmacy,
  branchLabel,
  rangeLabel,
  selectedBranchId,
  pnl,
  cashBook,
  paymentCollection,
  operatingExpenses,
  onRecordExpense,
  onVoidExpense,
  onDownloadCsv,
}) => {
  const [expenseDate, setExpenseDate] = useState(() => getKolkataDateString());
  const [category, setCategory] = useState<OperatingExpenseCategory>('rent');
  const [description, setDescription] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [amountRupees, setAmountRupees] = useState('');
  const [paymentMode, setPaymentMode] = useState<LedgerPaymentMode>('cash');
  const [referenceNo, setReferenceNo] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [expenseError, setExpenseError] = useState<string | null>(null);
  const [expenseFeedback, setExpenseFeedback] = useState<string | null>(null);

  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [isVoiding, setIsVoiding] = useState(false);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setExpenseError(null);
    setExpenseFeedback(null);

    let amountPaise = 0;
    try {
      amountPaise = parseRupeesToPaise(amountRupees);
    } catch {
      amountPaise = 0;
    }
    if (amountPaise <= 0) {
      setExpenseError('Enter a valid positive expense amount in INR.');
      return;
    }
    if (description.trim().length < 2) {
      setExpenseError('Enter a brief expense description.');
      return;
    }

    setIsSaving(true);
    try {
      const res = await onRecordExpense({
        expenseDate,
        category,
        description: description.trim(),
        vendorName: vendorName.trim() || null,
        amountPaise,
        paymentMode,
        referenceNo: referenceNo.trim() || null,
        branchId: selectedBranchId && selectedBranchId !== 'ALL' ? selectedBranchId : null,
      });
      setExpenseFeedback(`Recorded operating expense voucher ${res.voucherNumber}.`);
      setDescription('');
      setVendorName('');
      setAmountRupees('');
      setReferenceNo('');
    } catch (err: any) {
      setExpenseError(err?.message || 'Failed to save operating expense');
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmVoid = async (expenseId: string) => {
    if (voidReason.trim().length < 3) {
      setExpenseError('Enter at least 3 characters explaining why this expense is being voided.');
      return;
    }
    setIsVoiding(true);
    setExpenseError(null);
    try {
      await onVoidExpense(expenseId, voidReason.trim());
      setVoidingId(null);
      setVoidReason('');
      setExpenseFeedback('Operating expense voucher voided.');
    } catch (err: any) {
      setExpenseError(err?.message || 'Failed to void expense');
    } finally {
      setIsVoiding(false);
    }
  };

  const handleExportPnlCsv = () => {
    const headers = ['Line Item', 'Amount (INR)', 'Notes'];
    const rows: Array<Array<string | number>> = [
      ['Gross Sales (Before Discount, Incl. Tax)', (pnl.grossSalesInclTaxPaise / 100).toFixed(2), ''],
      ['Less: POS Discounts Allowed', (-pnl.discountsPaise / 100).toFixed(2), ''],
      ['Bill Round-Off Adjustment', (pnl.roundOffPaise / 100).toFixed(2), ''],
      ['Less: Sales Returns / Credit Notes', (-pnl.salesReturnsTotalPaise / 100).toFixed(2), ''],
      ['Net Sales (Incl. GST)', (pnl.netSalesInclTaxPaise / 100).toFixed(2), ''],
      ['Less: Net Output GST Collected', (-pnl.netTaxCollectedPaise / 100).toFixed(2), 'Gross GST minus return GST adjustment'],
      ['Net Revenue (Excl. GST)', (pnl.netRevenueExclTaxPaise / 100).toFixed(2), ''],
      ['Gross Cost of Goods Sold (COGS)', (pnl.grossCogsPaise / 100).toFixed(2), ''],
      ['Less: Restocked Return COGS Credit', (-pnl.returnedRestockedCogsPaise / 100).toFixed(2), 'Only restockable / restocked returns reduce COGS'],
      ['Net COGS', (-pnl.netCogsPaise / 100).toFixed(2), ''],
      ['Estimated Gross Profit (Unaudited)', (pnl.grossProfitPaise / 100).toFixed(2), `${pnl.grossMarginPercent.toFixed(1)}% gross margin`],
      ['Recorded Operating Expenses', (-pnl.totalOperatingExpensesPaise / 100).toFixed(2), `${pnl.operatingExpenses.length} active vouchers`],
      [
        'Estimated Net Operating Profit (Unaudited)',
        pnl.netProfitPaise !== null ? (pnl.netProfitPaise / 100).toFixed(2) : 'UNAVAILABLE',
        pnl.sufficientAccountingData ? `${pnl.netMarginPercent?.toFixed(1) ?? '0.0'}% net margin` : 'No operating expenses recorded',
      ],
    ];
    onDownloadCsv(`medical-zen-pnl-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportExpensesCsv = () => {
    const headers = ['Voucher No', 'Date (IST)', 'Category', 'Description', 'Vendor', 'Mode', 'Reference', 'Amount (INR)', 'Status'];
    const rows = operatingExpenses.map((e) => [
      e.voucherNumber || e.expenseId,
      e.expenseDate,
      e.category,
      e.description,
      e.vendorName || '',
      e.paymentMode,
      e.referenceNo || '',
      (e.amountPaise / 100).toFixed(2),
      e.status,
    ]);
    onDownloadCsv(`medical-zen-expenses-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportCashBookCsv = () => {
    const headers = ['Date (IST)', 'Voucher No', 'Category', 'Particulars', 'Cash Inflow (INR)', 'Cash Outflow (INR)', 'Running Cash Balance (INR)'];
    const rows: Array<Array<string | number>> = [
      ['Opening', '-', 'opening_balance', 'Opening Cash Before Period', '0.00', '0.00', (cashBook.openingCashBalancePaise / 100).toFixed(2)],
      ...cashBook.entries.map((e) => [
        e.dateIst,
        e.voucherNo,
        e.category,
        e.particulars,
        (e.inflowPaise / 100).toFixed(2),
        (e.outflowPaise / 100).toFixed(2),
        (e.runningBalancePaise / 100).toFixed(2),
      ]),
    ];
    onDownloadCsv(`medical-zen-cash-book-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportCashBookPdf = () => {
    const { title, lines } = buildCashBookPdfContent({
      pharmacy,
      branchLabel,
      rangeLabel,
      cashBook,
    });
    downloadPdfFile(`cash-book-${rangeLabel.replace(/\s+/g, '_')}.pdf`, title, lines);
  };

  return (
    <div className="space-y-6">
      {/* Section 1: P&L Waterfall + Expense Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Profit &amp; Loss Statement (Unaudited Management View)</h2>
              <p className="text-[11px] text-slate-500">
                Distinguishes Gross Sales, Discounts, Output GST, Restock-Adjusted COGS, Gross Profit &amp; Operating Expenses
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportPnlCsv}
              className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>P&amp;L CSV</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2.5 px-4 text-slate-700">Gross Sales (Before Discount, Tax-Inclusive)</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatPaise(pnl.grossSalesInclTaxPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 text-slate-600 pl-7">Less: POS Discounts Allowed</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                    − {formatPaise(pnl.discountsPaise)}
                  </td>
                </tr>
                {pnl.roundOffPaise !== 0 && (
                  <tr>
                    <td className="py-2.5 px-4 text-slate-600 pl-7">Bill Round-Off Adjustment</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {pnl.roundOffPaise >= 0 ? '+' : '−'} {formatPaise(Math.abs(pnl.roundOffPaise))}
                    </td>
                  </tr>
                )}
                <tr>
                  <td className="py-2.5 px-4 text-slate-600 pl-7">Less: Sales Returns / Credit Notes</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                    − {formatPaise(pnl.salesReturnsTotalPaise)}
                  </td>
                </tr>
                <tr className="bg-slate-50/70 font-semibold">
                  <td className="py-2.5 px-4 text-slate-900">Net Sales (Tax-Inclusive)</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                    {formatPaise(pnl.netSalesInclTaxPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 text-slate-600 pl-7">
                    Less: Net Output GST Collected (Gross {formatPaise(pnl.grossOutputGstPaise)} − Return Adj {formatPaise(pnl.returnTaxAdjustedPaise)})
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                    − {formatPaise(pnl.netTaxCollectedPaise)}
                  </td>
                </tr>
                <tr className="bg-slate-50 font-bold">
                  <td className="py-2.5 px-4 text-slate-900">Net Revenue (Excl. Tax)</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                    {formatPaise(pnl.netRevenueExclTaxPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 text-slate-600 pl-7">
                    Less: Cost of Goods Sold (Gross {formatPaise(pnl.grossCogsPaise)} − Restocked Return Credit {formatPaise(pnl.returnedRestockedCogsPaise)})
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                    − {formatPaise(pnl.netCogsPaise)}
                  </td>
                </tr>
                {pnl.nonRestockableReturnCostPaise > 0 && (
                  <tr>
                    <td className="py-2 px-4 text-[11px] text-amber-800 pl-7">
                      Memo: Non-Restockable Returned Goods Cost (Quarantined / Written Off — retained in COGS)
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-[11px] text-amber-800">
                      {formatPaise(pnl.nonRestockableReturnCostPaise)}
                    </td>
                  </tr>
                )}
                <tr className="bg-teal-50/70 font-bold">
                  <td className="py-3 px-4 text-teal-900">
                    Estimated Gross Profit ({pnl.grossMarginPercent.toFixed(1)}% Margin)
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-teal-900">
                    {formatPaise(pnl.grossProfitPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 text-slate-600 pl-7">
                    Less: Recorded Operating Expenses ({pnl.operatingExpenses.length} vouchers)
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                    − {formatPaise(pnl.totalOperatingExpensesPaise)}
                  </td>
                </tr>
                <tr className="bg-slate-900 text-white font-bold">
                  <td className="py-3 px-4">
                    {pnl.sufficientAccountingData && pnl.netProfitPaise !== null
                      ? `Estimated Net Operating Profit (Unaudited · ${pnl.netMarginPercent?.toFixed(1) ?? '0.0'}%)`
                      : 'Net Profit Unavailable (Record Operating Expenses)'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {pnl.sufficientAccountingData && pnl.netProfitPaise !== null
                      ? formatPaise(pnl.netProfitPaise)
                      : '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="p-3 bg-amber-50 border-t border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>{pnl.accountingDisclaimer}</span>
          </div>
        </div>

        {/* Operating Expense Entry & Breakdown */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-1.5 font-bold text-sm text-slate-900">
              <Wallet className="w-4 h-4 text-teal-700" />
              <span>Record Operating Expense</span>
            </div>
            <button
              type="button"
              onClick={handleExportExpensesCsv}
              className="text-xs font-semibold text-teal-700 hover:underline"
            >
              Expenses CSV
            </button>
          </div>

          {expenseError && (
            <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-medium">
              {expenseError}
            </div>
          )}
          {expenseFeedback && (
            <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-medium">
              {expenseFeedback}
            </div>
          )}

          <form onSubmit={handleAddExpense} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div>
              <label htmlFor="exp-date" className="block font-semibold text-slate-700 mb-1">
                Expense Date (IST) *
              </label>
              <input
                id="exp-date"
                type="date"
                required
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div>
              <label htmlFor="exp-category" className="block font-semibold text-slate-700 mb-1">
                Category *
              </label>
              <select
                id="exp-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as OperatingExpenseCategory)}
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="exp-desc" className="block font-semibold text-slate-700 mb-1">
                Description *
              </label>
              <input
                id="exp-desc"
                type="text"
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="e.g. Monthly shop rent or pharmacist payroll"
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label htmlFor="exp-amount" className="block font-semibold text-slate-700 mb-1">
                Amount (₹) *
              </label>
              <input
                id="exp-amount"
                type="text"
                required
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                placeholder="e.g. 15000.00"
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl tabular-nums font-mono"
              />
            </div>
            <div>
              <label htmlFor="exp-mode" className="block font-semibold text-slate-700 mb-1">
                Payment Mode *
              </label>
              <select
                id="exp-mode"
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as LedgerPaymentMode)}
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl"
              >
                <option value="cash">Cash (Deducts from Cash Book)</option>
                <option value="upi">UPI</option>
                <option value="bank_transfer">Bank Transfer / NEFT</option>
                <option value="card">Card</option>
              </select>
            </div>
            <div>
              <label htmlFor="exp-vendor" className="block font-semibold text-slate-700 mb-1">
                Payee / Vendor (Opt.)
              </label>
              <input
                id="exp-vendor"
                type="text"
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="Landlord / Staff / MSEDCL"
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label htmlFor="exp-ref" className="block font-semibold text-slate-700 mb-1">
                Reference / UTR (Opt.)
              </label>
              <input
                id="exp-ref"
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="Receipt / UTR #"
                className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div className="sm:col-span-2 pt-1">
              <button
                type="submit"
                disabled={isSaving}
                className="w-full py-2.5 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold rounded-xl flex items-center justify-center gap-1.5 min-h-[40px]"
              >
                <Plus className="w-4 h-4" />
                <span>{isSaving ? 'Recording Voucher...' : 'Record Operating Expense'}</span>
              </button>
            </div>
          </form>

          {/* Period Expense Vouchers */}
          <div className="border-t border-slate-100 pt-3 space-y-2">
            <div className="text-[11px] font-bold uppercase text-slate-500">
              Active Expenses in Period ({pnl.operatingExpenses.length})
            </div>
            {pnl.operatingExpenses.length === 0 ? (
              <p className="text-xs text-slate-400 py-2">
                No operating expenses recorded in this IST date range.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {pnl.operatingExpenses.map((exp) => (
                  <div
                    key={exp.expenseId}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">{exp.description}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {exp.voucherNumber || exp.expenseId} · {exp.expenseDate} · {exp.category} · {exp.paymentMode.toUpperCase()}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-bold text-slate-900 tabular-nums">
                          {formatPaise(exp.amountPaise)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setVoidingId(voidingId === exp.expenseId ? null : exp.expenseId);
                            setVoidReason('');
                          }}
                          title="Void Expense Voucher"
                          className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center p-1 text-slate-400 hover:text-red-600 rounded-lg"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    {voidingId === exp.expenseId && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-200">
                        <input
                          type="text"
                          aria-label="Void reason"
                          value={voidReason}
                          onChange={(e) => setVoidReason(e.target.value)}
                          placeholder="Reason to void (min 3 chars)"
                          className="flex-1 min-w-[140px] px-2 py-1.5 bg-white border border-red-300 rounded-lg text-[11px] min-h-[36px]"
                        />
                        <button
                          type="button"
                          disabled={isVoiding}
                          onClick={() => void handleConfirmVoid(exp.expenseId)}
                          className="px-2.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-[11px] font-semibold min-h-[36px]"
                        >
                          {isVoiding ? '...' : 'Confirm Void'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Section 2: Payment Collection Report (POS + Udhar - Refunds, Separate Credit) */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Payment Collection Breakdown by Tender Mode</h3>
            <p className="text-[11px] text-slate-500">
              Reconciles POS collections + Udhar receipts minus Refunds. Credit extended ({formatPaise(paymentCollection.creditExtendedNotCollectedPaise)}) is kept strictly separate.
            </p>
          </div>
          <div className="text-xs font-bold text-emerald-700 tabular-nums">
            Net Collected: {formatPaise(paymentCollection.totalNetCollectedPaise)}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                <th className="py-2.5 px-4">Tender Mode</th>
                <th className="py-2.5 px-4 text-right">POS Sales Collected</th>
                <th className="py-2.5 px-4 text-right">Udhar Receipts</th>
                <th className="py-2.5 px-4 text-right">Gross Inflow</th>
                <th className="py-2.5 px-4 text-right">Cash/Bank Refunds</th>
                <th className="py-2.5 px-4 text-right">Net Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paymentCollection.modeRows.map((row) => (
                <tr key={row.mode} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-semibold text-slate-900 uppercase">{row.mode.replace('_', ' ')}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaise(row.posCollectedPaise)}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaise(row.udharCollectedPaise)}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaise(row.grossCollectedPaise)}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                    {row.refundsPaidPaise > 0 ? `− ${formatPaise(row.refundsPaidPaise)}` : '₹0.00'}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                    {formatPaise(row.netCollectedPaise)}
                  </td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-bold">
                <td className="py-2.5 px-4 text-slate-900">TOTAL COLLECTED</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaise(paymentCollection.totalPosCollectedPaise)}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaise(paymentCollection.totalUdharCollectedPaise)}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums">{formatPaise(paymentCollection.totalGrossCollectedPaise)}</td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums text-rose-700">
                  − {formatPaise(paymentCollection.totalRefundsPaidPaise)}
                </td>
                <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                  {formatPaise(paymentCollection.totalNetCollectedPaise)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 3: Physical Cash Book */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 font-bold text-sm text-slate-900">
              <BookOpen className="w-4 h-4 text-teal-700" />
              <span>Cash Book (IST Chronological Cash Drawer Ledger)</span>
            </div>
            <p className="text-[11px] text-slate-500">
              Opening Cash: <strong className="font-mono">{formatPaise(cashBook.openingCashBalancePaise)}</strong> · Inflow:{' '}
              <strong className="font-mono text-emerald-700">{formatPaise(cashBook.totalInflowPaise)}</strong> · Outflow:{' '}
              <strong className="font-mono text-rose-700">{formatPaise(cashBook.totalOutflowPaise)}</strong> · Closing Cash:{' '}
              <strong className="font-mono text-slate-900">{formatPaise(cashBook.closingCashBalancePaise)}</strong>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCashBookCsv}
              className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Cash Book CSV</span>
            </button>
            <button
              type="button"
              onClick={handleExportCashBookPdf}
              className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Cash Book PDF</span>
            </button>
          </div>
        </div>

        {cashBook.entries.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            No cash inflows or outflows recorded during this IST period.
          </div>
        ) : (
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="py-2.5 px-4">Date (IST)</th>
                  <th className="py-2.5 px-4">Voucher</th>
                  <th className="py-2.5 px-4">Particulars</th>
                  <th className="py-2.5 px-4 text-right">Inflow</th>
                  <th className="py-2.5 px-4 text-right">Outflow</th>
                  <th className="py-2.5 px-4 text-right">Running Cash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cashBook.entries.map((entry) => (
                  <tr key={entry.entryId} className="hover:bg-slate-50">
                    <td className="py-2 px-4 font-mono text-slate-600 whitespace-nowrap">{entry.dateIst}</td>
                    <td className="py-2 px-4 font-mono font-semibold text-slate-800 whitespace-nowrap">{entry.voucherNo}</td>
                    <td className="py-2 px-4 text-slate-700">{entry.particulars}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-emerald-700">
                      {entry.inflowPaise > 0 ? formatPaise(entry.inflowPaise) : '—'}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-rose-700">
                      {entry.outflowPaise > 0 ? formatPaise(entry.outflowPaise) : '—'}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                      {formatPaise(entry.runningBalancePaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
