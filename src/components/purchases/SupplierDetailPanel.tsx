import React, { useMemo, useState } from 'react';
import {
  Pharmacy,
  Purchase,
  ReturnRecord,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
} from '../../types/pharmacy.ts';
import {
  buildSafeCsv,
  computeSupplierPayableAging,
  formatPaise,
  getKolkataDateString,
  reconcileSupplierLedger,
} from '../../domain/rules.ts';
import {
  buildSupplierPaymentReceiptPdfContent,
  buildSupplierStatementPdfContent,
  downloadPdfFile,
} from '../../lib/pdfExport.ts';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Edit3,
  Printer,
  RotateCcw,
  Wallet,
  X,
} from 'lucide-react';

interface SupplierDetailPanelProps {
  supplier: Supplier;
  pharmacy: Pharmacy | null;
  purchases: Purchase[];
  payments: SupplierPayment[];
  ledgerEntries: SupplierLedgerEntry[];
  returns: ReturnRecord[];
  canManage: boolean;
  onClose: () => void;
  onEditSupplier: (supplier: Supplier) => void;
  onPaySupplier: (supplier: Supplier) => void;
  onCreateReturn: (purchase: Purchase) => void;
  onPrintVoucher?: (payment: SupplierPayment, supplier: Supplier) => void;
}

export const SupplierDetailPanel: React.FC<SupplierDetailPanelProps> = ({
  supplier,
  pharmacy,
  purchases,
  payments,
  ledgerEntries,
  returns,
  canManage,
  onClose,
  onEditSupplier,
  onPaySupplier,
  onCreateReturn,
  onPrintVoucher,
}) => {
  const [subView, setSubView] = useState<'ledger' | 'purchases' | 'payments'>('ledger');

  const supplierPurchases = useMemo(
    () => purchases.filter((p) => p.supplierId === supplier.supplierId),
    [purchases, supplier.supplierId]
  );

  const supplierPayments = useMemo(
    () => payments.filter((p) => p.supplierId === supplier.supplierId),
    [payments, supplier.supplierId]
  );

  const supplierReturns = useMemo(() => {
    const purIds = new Set(supplierPurchases.map((p) => p.purchaseId));
    return returns.filter(
      (r) =>
        r.type === 'purchase_return' &&
        (r.supplierId === supplier.supplierId || purIds.has(r.referenceId))
    );
  }, [returns, supplier.supplierId, supplierPurchases]);

  const sortedLedger = useMemo(
    () =>
      [...ledgerEntries]
        .filter((e) => e.supplierId === supplier.supplierId)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [ledgerEntries, supplier.supplierId]
  );

  const aging = useMemo(
    () =>
      computeSupplierPayableAging({
        openingBalancePaise: supplier.openingBalancePaise ?? 0,
        supplierCreatedAt: supplier.createdAt,
        purchases: supplierPurchases,
        payments: supplierPayments,
        returns: supplierReturns,
      }),
    [supplier, supplierPurchases, supplierPayments, supplierReturns]
  );

  const ledgerCheck = useMemo(
    () => reconcileSupplierLedger(supplier.payableBalancePaise, sortedLedger),
    [supplier.payableBalancePaise, sortedLedger]
  );

  const handleDownloadStatementPdf = () => {
    const { title, lines } = buildSupplierStatementPdfContent(supplier, sortedLedger, pharmacy);
    downloadPdfFile(
      `supplier-statement-${(supplier.supplierCode || supplier.name).replace(/\s+/g, '-').toLowerCase()}.pdf`,
      title,
      lines
    );
  };

  const handleExportStatementCsv = () => {
    const chronological = [...sortedLedger].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
    const csv = buildSafeCsv(
      ['Date (IST)', 'Entry Type', 'Reference', 'Invoice #', 'Due Date', 'Mode', 'Delta (₹)', 'Running Balance (₹)', 'Notes'],
      chronological.map((e) => [
        new Date(e.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        e.entryType,
        e.referenceNumber || e.referenceId,
        e.invoiceNumber || '',
        e.dueDate || '',
        e.paymentMode || '',
        (e.amountDeltaPaise / 100).toFixed(2),
        (e.balanceAfterPaise / 100).toFixed(2),
        e.notes || '',
      ]),
      true
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `supplier_ledger_${(supplier.supplierCode || supplier.supplierId)}_${getKolkataDateString()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-label={`Supplier ledger and profile for ${supplier.name}`}
      className="bg-white rounded-2xl border border-slate-200 p-5 space-y-5 text-xs"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-4 border-b border-slate-200">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-bold text-slate-900">{supplier.name}</h3>
            {supplier.supplierCode && (
              <span className="font-mono text-slate-600">{supplier.supplierCode}</span>
            )}
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span
              className={`font-semibold ${
                supplier.status === 'active' ? 'text-emerald-700' : 'text-slate-500'
              }`}
            >
              {supplier.status === 'active' ? 'Active' : 'Archived'}
            </span>
          </div>
          <p className="text-slate-600">
            {[
              supplier.contactPerson && `Contact: ${supplier.contactPerson}`,
              supplier.phone && `Ph: ${supplier.phone}`,
              supplier.gstin && `GSTIN: ${supplier.gstin}`,
              supplier.drugLicenceNo && `DL: ${supplier.drugLicenceNo}`,
              `Terms: ${supplier.paymentTermsDays ?? 0} days`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {(supplier.address || supplier.notes) && (
            <p className="text-slate-500">
              {[supplier.address, supplier.notes].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManage && supplier.payableBalancePaise > 0 && (
            <button
              type="button"
              onClick={() => onPaySupplier(supplier)}
              className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>Record Payment</span>
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => onEditSupplier(supplier)}
              className="px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-xl font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[40px]"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit Profile</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadStatementPdf}
            className="px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-xl font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Statement PDF</span>
          </button>
          <button
            type="button"
            onClick={handleExportStatementCsv}
            className="px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-xl font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Statement CSV</span>
          </button>
          <button
            type="button"
            aria-label="Close supplier ledger panel"
            onClick={onClose}
            className="p-2 border border-slate-200 hover:bg-slate-100 rounded-xl text-slate-500 min-h-[40px] min-w-[40px] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">Outstanding Payable</div>
          <div
            className={`text-base font-bold tabular-nums mt-0.5 ${
              supplier.payableBalancePaise > 0 ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {formatPaise(supplier.payableBalancePaise)}
          </div>
        </div>
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">Total Purchased</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(supplier.totalPurchasedPaise)}
          </div>
        </div>
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">Total Paid</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(supplier.totalPaidPaise ?? 0)}
          </div>
        </div>
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">Returns / Debit Notes</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(supplier.totalReturnedPaise ?? 0)}
          </div>
        </div>
        <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
          <div className="text-[11px] font-semibold text-slate-500">Opening Balance</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(supplier.openingBalancePaise ?? 0)}
          </div>
        </div>
      </div>

      {/* FIFO Aging & Reconciliation Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        <div className="lg:col-span-9 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900">FIFO Payable Aging</span>
            <span className="text-[11px] text-slate-500 tabular-nums">
              Overdue: {formatPaise(aging.overdueTotalPaise)}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
            <div className="p-2 bg-white rounded-lg border border-slate-200">
              <div className="text-slate-500">Not Due</div>
              <div className="font-bold text-slate-900 tabular-nums mt-0.5">
                {formatPaise(aging.notDuePaise)}
              </div>
            </div>
            <div className="p-2 bg-white rounded-lg border border-slate-200">
              <div className="text-slate-500">0–30 Days</div>
              <div className="font-bold text-amber-700 tabular-nums mt-0.5">
                {formatPaise(aging.bucket0To30Paise)}
              </div>
            </div>
            <div className="p-2 bg-white rounded-lg border border-slate-200">
              <div className="text-slate-500">31–60 Days</div>
              <div className="font-bold text-amber-800 tabular-nums mt-0.5">
                {formatPaise(aging.bucket31To60Paise)}
              </div>
            </div>
            <div className="p-2 bg-white rounded-lg border border-slate-200">
              <div className="text-slate-500">61–90 Days</div>
              <div className="font-bold text-red-700 tabular-nums mt-0.5">
                {formatPaise(aging.bucket61To90Paise)}
              </div>
            </div>
            <div className="p-2 bg-white rounded-lg border border-slate-200">
              <div className="text-slate-500">90+ Days</div>
              <div className="font-bold text-red-800 tabular-nums mt-0.5">
                {formatPaise(aging.bucket90PlusPaise)}
              </div>
            </div>
          </div>
        </div>

        <div
          className={`lg:col-span-3 p-3.5 rounded-xl border flex flex-col justify-center ${
            ledgerCheck.pass
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-center gap-1.5 font-bold">
            {ledgerCheck.pass ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
            )}
            <span>{ledgerCheck.pass ? 'Ledger Reconciled' : 'Ledger Discrepancy'}</span>
          </div>
          <p className="text-[11px] mt-1 tabular-nums">
            {ledgerCheck.pass
              ? `${ledgerCheck.entryCount} entries match ${formatPaise(ledgerCheck.recordedPayablePaise)}`
              : `Diff ${formatPaise(ledgerCheck.discrepancyPaise)} across ${ledgerCheck.entryCount} entries`}
          </p>
        </div>
      </div>

      {/* Sub-view Switcher */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl w-fit max-w-full overflow-x-auto no-scrollbar">
        {(
          [
            { id: 'ledger', label: `Append-Only Ledger (${sortedLedger.length})` },
            { id: 'purchases', label: `Invoices & POs (${supplierPurchases.length})` },
            { id: 'payments', label: `Payment Vouchers (${supplierPayments.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubView(tab.id)}
            className={`px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap shrink-0 transition ${
              subView === tab.id
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Sub-view Content */}
      {subView === 'ledger' && (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <th className="py-2.5 px-3">Date (IST)</th>
                <th className="py-2.5 px-3">Entry Type</th>
                <th className="py-2.5 px-3">Reference / Invoice</th>
                <th className="py-2.5 px-3">Due / Notes</th>
                <th className="py-2.5 px-3 text-right">Amount Delta</th>
                <th className="py-2.5 px-3 text-right">Payable Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedLedger.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    No ledger entries recorded for this supplier yet.
                  </td>
                </tr>
              ) : (
                sortedLedger.map((entry) => (
                  <tr key={entry.entryId} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap font-mono">
                      {new Date(entry.createdAt).toLocaleString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-slate-800 capitalize">
                      {entry.entryType.replace(/_/g, ' ')}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-teal-800">
                      <div>{entry.referenceNumber || entry.referenceId}</div>
                      {entry.invoiceNumber && (
                        <div className="text-[11px] text-slate-500">Inv: {entry.invoiceNumber}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {entry.dueDate && (
                        <span className="font-mono text-slate-700 mr-2">Due {entry.dueDate}</span>
                      )}
                      {entry.paymentMode && (
                        <span className="uppercase text-slate-500 mr-2">
                          {entry.paymentMode.replace(/_/g, ' ')}
                        </span>
                      )}
                      {entry.notes || ''}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-bold tabular-nums ${
                        entry.amountDeltaPaise >= 0 ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {entry.amountDeltaPaise >= 0 ? '+' : '-'}
                      {formatPaise(Math.abs(entry.amountDeltaPaise))}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-slate-900 tabular-nums">
                      {formatPaise(entry.balanceAfterPaise)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {subView === 'purchases' && (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <th className="py-2.5 px-3">Date / Due</th>
                <th className="py-2.5 px-3">GRN / PO #</th>
                <th className="py-2.5 px-3">Supplier Invoice</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Total</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {supplierPurchases.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    No purchase orders or GRNs recorded for this supplier.
                  </td>
                </tr>
              ) : (
                supplierPurchases.map((pur) => (
                  <tr key={pur.purchaseId} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                      <div>{pur.purchaseDate}</div>
                      {pur.dueDate && <div className="text-[11px] text-slate-400">Due {pur.dueDate}</div>}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-teal-800">
                      <div>{pur.grnNumber || pur.poNumber || '—'}</div>
                      {pur.grnNumber && pur.poNumber && (
                        <div className="text-[11px] text-slate-400">{pur.poNumber}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">{pur.supplierInvoiceNo || '—'}</td>
                    <td className="py-2.5 px-3 capitalize font-semibold">
                      <span className={pur.status === 'posted' ? 'text-emerald-700' : 'text-amber-700'}>
                        {pur.status === 'posted' ? 'Posted GRN' : 'Draft PO'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold tabular-nums text-slate-900">
                      {formatPaise(pur.totalPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {pur.status === 'posted' && canManage && (
                        <button
                          type="button"
                          onClick={() => onCreateReturn(pur)}
                          className="px-2.5 py-1 border border-amber-300 text-amber-800 hover:bg-amber-50 rounded-lg font-semibold inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Return</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {subView === 'payments' && (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Voucher #</th>
                <th className="py-2.5 px-3">Mode &amp; Reference</th>
                <th className="py-2.5 px-3 text-right">Amount Paid</th>
                <th className="py-2.5 px-3 text-right">Receipt PDF</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {supplierPayments.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-400">
                    No payments recorded for this supplier yet.
                  </td>
                </tr>
              ) : (
                supplierPayments.map((pay) => (
                  <tr key={pay.paymentId} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                      {pay.paymentDate ||
                        new Date(pay.createdAt).toLocaleDateString('en-IN', {
                          timeZone: 'Asia/Kolkata',
                        })}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold text-teal-800">
                      {pay.voucherNumber || pay.paymentId}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      <span className="uppercase font-semibold mr-2">
                        {pay.paymentMode.replace(/_/g, ' ')}
                      </span>
                      {pay.referenceNo && <span className="font-mono">#{pay.referenceNo}</span>}
                      {pay.notes && <span className="ml-2 text-slate-500">· {pay.notes}</span>}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-emerald-700 tabular-nums">
                      {formatPaise(pay.amountPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {onPrintVoucher && (
                          <button
                            type="button"
                            onClick={() => onPrintVoucher(pay, supplier)}
                            className="px-2.5 py-1 border border-teal-200 bg-teal-50 hover:bg-teal-100 rounded-lg font-semibold text-teal-800 inline-flex items-center gap-1 min-h-[34px]"
                          >
                            <Printer className="w-3 h-3" />
                            <span>Print</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            const { title, lines } = buildSupplierPaymentReceiptPdfContent(
                              pay,
                              supplier,
                              pharmacy
                            );
                            downloadPdfFile(
                              `voucher-${(pay.voucherNumber || pay.paymentId).replace(/\//g, '-')}.pdf`,
                              title,
                              lines
                            );
                          }}
                          className="px-2.5 py-1 border border-slate-200 hover:bg-slate-50 rounded-lg font-semibold text-slate-700 inline-flex items-center gap-1 min-h-[34px]"
                        >
                          <Download className="w-3 h-3" />
                          <span>Voucher PDF</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
