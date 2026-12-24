import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ClipboardList,
  Download,
  FileText,
  Printer,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { buildScheduleHRegister } from '../../domain/reportsEngine.ts';
import { buildSafeCsv, getKolkataDateRangeBounds, getKolkataDateString, type ReportDatePreset } from '../../domain/rules.ts';
import { buildScheduleHRegisterPdfContent, downloadPdfFile } from '../../lib/pdfExport.ts';
import type { Branch, Pharmacy, Product, Sale } from '../../types/pharmacy.ts';

interface ScheduleHRegisterPanelProps {
  pharmacy: Pharmacy | null;
  sales: Sale[];
  products: Product[];
  branches?: Branch[];
  defaultBranchId?: string | null;
  selectedBranchId?: string | null;
  startMs?: number;
  endMs?: number;
  isRangeValid?: boolean;
  rangeLabel?: string;
  standalone?: boolean;
  onDownloadCsv?: (filename: string, csv: string) => void;
}

export const ScheduleHRegisterPanel: React.FC<ScheduleHRegisterPanelProps> = ({
  pharmacy,
  sales,
  products,
  branches = [],
  defaultBranchId = null,
  selectedBranchId = 'ALL',
  startMs: propStartMs,
  endMs: propEndMs,
  isRangeValid: propRangeValid,
  rangeLabel: propRangeLabel,
  standalone = false,
  onDownloadCsv,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [includeCancelled, setIncludeCancelled] = useState(false);

  // Standalone controls (when opened directly at /schedule-h-register by Pharmacist/Owner)
  const [preset, setPreset] = useState<ReportDatePreset>('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [localBranchFilter, setLocalBranchFilter] = useState<string>(selectedBranchId || 'ALL');

  const computedBounds = useMemo(
    () => getKolkataDateRangeBounds(preset, customStart, customEnd),
    [preset, customStart, customEnd]
  );

  const computedLabel = computedBounds.isValid
    ? `${getKolkataDateString(new Date(computedBounds.startMs))} to ${getKolkataDateString(new Date(computedBounds.endMs))}`
    : 'Custom Range';
  const startMs = standalone ? computedBounds.startMs : (propStartMs ?? computedBounds.startMs);
  const endMs = standalone ? computedBounds.endMs : (propEndMs ?? computedBounds.endMs);
  const isRangeValid = standalone ? computedBounds.isValid : (propRangeValid ?? computedBounds.isValid);
  const rangeLabel = standalone ? computedLabel : (propRangeLabel ?? computedLabel);
  const activeBranchFilter = standalone ? localBranchFilter : selectedBranchId;

  const branchLabel = useMemo(() => {
    if (!activeBranchFilter || activeBranchFilter === 'ALL') return 'All Branches';
    const found = branches.find((b) => b.branchId === activeBranchFilter);
    return found ? `${found.code} — ${found.name}` : 'Selected Branch';
  }, [activeBranchFilter, branches]);

  const register = useMemo(
    () =>
      buildScheduleHRegister({
        sales,
        products,
        startMs,
        endMs,
        isRangeValid,
        searchQuery,
        includeCancelled,
        branchFilterId: activeBranchFilter,
        defaultBranchId,
      }),
    [sales, products, startMs, endMs, isRangeValid, searchQuery, includeCancelled, activeBranchFilter, defaultBranchId]
  );

  const triggerCsvDownload = (filename: string, csv: string) => {
    if (onDownloadCsv) {
      onDownloadCsv(filename, csv);
      return;
    }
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

  const handleExportCsv = () => {
    const headers = [
      'Dispense Date (IST)',
      'Time (IST)',
      'Invoice Number',
      'Status',
      'Patient Name',
      'Patient Mobile (Masked)',
      'Medicine',
      'Strength',
      'Batch Number',
      'Expiry',
      'Qty Dispensed',
      'Prescriber Name',
      'Prescriber Reg No',
      'Prescription Date',
      'Dispensed By UID',
      'Missing Prescriber Warning',
    ];
    const rows = register.rows.map((r) => [
      r.dispenseDateIst,
      r.dispenseTimeIst,
      r.invoiceNumber,
      r.saleStatus,
      r.patientName,
      r.patientPhoneMasked,
      r.medicineName,
      r.strength,
      r.batchNumber,
      r.expiryDate,
      r.quantityDispensed,
      r.prescriberName,
      r.prescriberRegNumber,
      r.prescriptionDate,
      r.dispensedByUid,
      r.missingPrescriberWarning ? 'YES' : 'NO',
    ]);
    triggerCsvDownload(`schedule-h-register-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportPdf = () => {
    const { title, lines } = buildScheduleHRegisterPdfContent({
      pharmacy,
      branchLabel,
      rangeLabel,
      register,
    });
    downloadPdfFile(`schedule-h-register-${rangeLabel.replace(/\s+/g, '_')}.pdf`, title, lines);
  };

  return (
    <div className={standalone ? 'max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-6 md:pb-8 space-y-5' : 'space-y-5'}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-teal-700" />
            <span>Schedule H Prescription Dispense Register</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Authorized staff workflow record · Masked patient contact details · {branchLabel} · {rangeLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[36px]"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Register</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[36px]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[36px]"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Download PDF</span>
          </button>
        </div>
      </div>

      {/* Standalone Date / Branch Toolbar */}
      {standalone && (
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 flex flex-wrap items-center gap-3 text-xs print:hidden">
          <div className="flex flex-wrap items-center gap-1.5">
            {(['today', '7days', 'month', 'fytd', 'custom'] as ReportDatePreset[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPreset(p)}
                className={`px-2.5 py-1.5 rounded-lg font-semibold transition min-h-[36px] ${
                  preset === p ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {p === 'today' ? 'Today' : p === '7days' ? '7 Days' : p === 'month' ? 'Month' : p === 'fytd' ? 'FYTD' : 'Custom'}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Schedule H start date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono min-h-[36px]"
              />
              <span>to</span>
              <input
                type="date"
                aria-label="Schedule H end date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-mono min-h-[36px]"
              />
            </div>
          )}
          {branches.length > 1 && (
            <select
              aria-label="Filter Schedule H register by branch"
              value={localBranchFilter}
              onChange={(e) => setLocalBranchFilter(e.target.value)}
              className="p-1.5 bg-slate-50 border border-slate-300 rounded-lg font-medium ml-auto min-h-[36px] max-w-[220px] truncate"
            >
              <option value="ALL">All Branches</option>
              {branches.map((b) => (
                <option key={b.branchId} value={b.branchId}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs print:hidden">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            aria-label="Search Schedule H register"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by patient, invoice, medicine, batch, doctor name or reg no..."
            className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs"
          />
        </div>
        <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700">
          <input
            type="checkbox"
            checked={includeCancelled}
            onChange={(e) => setIncludeCancelled(e.target.checked)}
            className="w-4 h-4 rounded text-teal-700"
          />
          <span>Include Cancelled Bills (Audit History)</span>
        </label>
        <div className="flex items-center gap-3 text-slate-600 tabular-nums">
          <span>
            Lines: <strong className="text-slate-900">{register.totalDispenseLines}</strong>
          </span>
          <span>
            Invoices: <strong className="text-slate-900">{register.uniqueInvoicesCount}</strong>
          </span>
        </div>
      </div>

      {/* Missing Prescriber Callout */}
      {register.missingPrescriberCount > 0 && (
        <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
          <span>
            <strong>{register.missingPrescriberCount}</strong> Schedule H dispense line(s) are missing complete prescriber name or registration number and require pharmacist review.
          </span>
        </div>
      )}

      {/* Printable Register Table & Mobile Cards */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {register.rows.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            No Schedule H dispense records matched your filters in this IST date range.
          </div>
        ) : (
          <>
            <div className="md:hidden divide-y divide-slate-100 text-xs">
              {register.rows.map((r, idx) => (
                <div
                  key={`${r.saleId}_${r.batchNumber}_${idx}`}
                  className={`p-4 space-y-2 ${r.missingPrescriberWarning ? 'bg-red-50/40' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 truncate">{r.medicineName}</div>
                      <div className="text-slate-500">
                        {r.strength} · Batch <span className="font-mono">{r.batchNumber}</span> · Qty{' '}
                        <strong className="tabular-nums text-slate-900">{r.quantityDispensed}</strong>
                      </div>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <div className="font-semibold text-teal-800">{r.invoiceNumber}</div>
                      <div className="text-[11px] text-slate-500">{r.dispenseDateIst}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    <div>
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">Patient</span>
                      <span className="font-semibold text-slate-800 block truncate">{r.patientName}</span>
                      <span className="font-mono text-[11px] text-slate-500">{r.patientPhoneMasked}</span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] uppercase font-semibold text-slate-400 block">Prescriber</span>
                      <span
                        className={`font-semibold block truncate ${
                          r.missingPrescriberWarning ? 'text-red-700' : 'text-slate-800'
                        }`}
                      >
                        {r.prescriberName}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{r.prescriberRegNumber}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">Date &amp; Time (IST)</th>
                  <th className="py-2.5 px-3">Invoice</th>
                  <th className="py-2.5 px-3">Patient &amp; Contact</th>
                  <th className="py-2.5 px-3">Schedule H Medicine</th>
                  <th className="py-2.5 px-3">Batch &amp; Exp</th>
                  <th className="py-2.5 px-3 text-right">Qty</th>
                  <th className="py-2.5 px-3">Prescriber &amp; Reg No</th>
                  <th className="py-2.5 px-3">Rx Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {register.rows.map((r, idx) => (
                  <tr
                    key={`${r.saleId}_${r.batchNumber}_${idx}`}
                    className={r.missingPrescriberWarning ? 'bg-red-50/40' : 'hover:bg-slate-50'}
                  >
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                      <div className="text-slate-900">{r.dispenseDateIst}</div>
                      <div className="text-[10px] text-slate-500">{r.dispenseTimeIst}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                      <div className="font-semibold text-slate-900">{r.invoiceNumber}</div>
                      {r.saleStatus === 'cancelled' && (
                        <span className="text-[10px] font-bold text-red-700 uppercase">Cancelled</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{r.patientName}</div>
                      <div className="font-mono text-[11px] text-slate-500">{r.patientPhoneMasked}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{r.medicineName}</div>
                      <div className="text-[11px] text-slate-500">{r.strength}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                      <div className="text-slate-800">{r.batchNumber}</div>
                      <div className="text-[10px] text-slate-500">
                        Exp {r.expiryDate ? r.expiryDate.slice(0, 10) : '—'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                      {r.quantityDispensed}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className={`font-semibold ${r.missingPrescriberWarning ? 'text-red-700' : 'text-slate-900'}`}>
                        {r.prescriberName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-600">{r.prescriberRegNumber}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                      {r.prescriptionDate}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {/* Regulatory Verification Notice */}
      <div className="p-3.5 rounded-2xl bg-slate-100 border border-slate-200 text-xs text-slate-700 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <span>{register.regulatoryNotice}</span>
      </div>
    </div>
  );
};
