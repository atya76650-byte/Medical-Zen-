import React, { useState } from 'react';
import { AlertTriangle, Download, FileText, ReceiptIndianRupee } from 'lucide-react';
import type { GstComplianceReport } from '../../domain/reportsEngine.ts';
import { buildSafeCsv, formatPaise } from '../../domain/rules.ts';
import { buildGstCompliancePdfContent, downloadPdfFile } from '../../lib/pdfExport.ts';
import type { Pharmacy } from '../../types/pharmacy.ts';

interface GstCompliancePanelProps {
  pharmacy: Pharmacy | null;
  branchLabel: string;
  rangeLabel: string;
  gst: GstComplianceReport;
  onDownloadCsv: (filename: string, csv: string) => void;
}

type GstSubTab = 'gstr1' | 'hsn' | 'sales' | 'purchases' | 'notes';

export const GstCompliancePanel: React.FC<GstCompliancePanelProps> = ({
  pharmacy,
  branchLabel,
  rangeLabel,
  gst,
  onDownloadCsv,
}) => {
  const [subTab, setSubTab] = useState<GstSubTab>('gstr1');

  const handleExportPdf = () => {
    const { title, lines } = buildGstCompliancePdfContent({
      pharmacy,
      branchLabel,
      rangeLabel,
      gst,
    });
    downloadPdfFile(`gst-gstr1-prep-${rangeLabel.replace(/\s+/g, '_')}.pdf`, title, lines);
  };

  const handleExportSalesRegisterCsv = () => {
    const headers = [
      'Invoice Number',
      'Date (IST)',
      'Customer',
      'Customer GSTIN',
      'Supply Type',
      'HSN Codes',
      'Gross Before Discount',
      'Discount',
      'Taxable Value',
      'Exempt',
      'Nil-Rated',
      'Non-GST',
      'CGST',
      'SGST',
      'IGST',
      'Total GST',
      'Round-Off',
      'Invoice Total',
      'Payment Status',
    ];
    const rows = gst.salesRegister.map((r) => [
      r.invoiceNumber,
      r.invoiceDateIst,
      r.customerName,
      r.customerGstin || '',
      r.supplyType,
      r.hsnList,
      (r.grossBeforeDiscountPaise / 100).toFixed(2),
      (r.discountPaise / 100).toFixed(2),
      (r.taxablePaise / 100).toFixed(2),
      (r.exemptPaise / 100).toFixed(2),
      (r.nilRatedPaise / 100).toFixed(2),
      (r.nonGstPaise / 100).toFixed(2),
      (r.cgstPaise / 100).toFixed(2),
      (r.sgstPaise / 100).toFixed(2),
      (r.igstPaise / 100).toFixed(2),
      (r.totalGstPaise / 100).toFixed(2),
      (r.roundOffPaise / 100).toFixed(2),
      (r.invoiceTotalPaise / 100).toFixed(2),
      r.paymentStatus,
    ]);
    onDownloadCsv(`medical-zen-gst-sales-register-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportHsnCsv = () => {
    const headers = [
      'HSN Code',
      'Tax Category',
      'GST Rate %',
      'UQC',
      'Net Quantity',
      'Total Value (INR)',
      'Taxable Value (INR)',
      'Exempt Value (INR)',
      'Nil-Rated Value (INR)',
      'Non-GST Value (INR)',
      'CGST (INR)',
      'SGST (INR)',
      'IGST (INR)',
      'Total Tax (INR)',
    ];
    const rows = gst.hsnSummary.map((r) => [
      r.hsnCode,
      r.taxCategory,
      r.gstPercent,
      r.uqcDescription,
      r.netQuantity,
      (r.totalValuePaise / 100).toFixed(2),
      (r.taxableValuePaise / 100).toFixed(2),
      (r.exemptValuePaise / 100).toFixed(2),
      (r.nilRatedValuePaise / 100).toFixed(2),
      (r.nonGstValuePaise / 100).toFixed(2),
      (r.cgstPaise / 100).toFixed(2),
      (r.sgstPaise / 100).toFixed(2),
      (r.igstPaise / 100).toFixed(2),
      (r.totalGstPaise / 100).toFixed(2),
    ]);
    onDownloadCsv(`medical-zen-hsn-summary-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportGstr1Csv = () => {
    const headers = [
      'GSTR-1 Table',
      'Recipient GSTIN',
      'Party / Place of Supply',
      'Invoice / Note No',
      'Date (IST)',
      'Supply Type',
      'Rate %',
      'Taxable Value (INR)',
      'CGST (INR)',
      'SGST (INR)',
      'IGST (INR)',
      'Invoice / Total Value (INR)',
    ];
    const rows: Array<Array<string | number>> = [
      ...gst.gstr1.b2b.map((r) => [
        'B2B (4A)',
        r.recipientGstin,
        r.recipientName,
        r.invoiceNumber,
        r.invoiceDateIst,
        r.supplyType,
        'Mixed',
        (r.taxablePaise / 100).toFixed(2),
        (r.cgstPaise / 100).toFixed(2),
        (r.sgstPaise / 100).toFixed(2),
        (r.igstPaise / 100).toFixed(2),
        (r.invoiceTotalPaise / 100).toFixed(2),
      ]),
      ...gst.gstr1.b2cl.map((r) => [
        'B2CL (5A)',
        '',
        r.customerName,
        r.invoiceNumber,
        r.invoiceDateIst,
        r.supplyType,
        'Mixed',
        (r.taxablePaise / 100).toFixed(2),
        (r.cgstPaise / 100).toFixed(2),
        (r.sgstPaise / 100).toFixed(2),
        (r.igstPaise / 100).toFixed(2),
        (r.invoiceTotalPaise / 100).toFixed(2),
      ]),
      ...gst.gstr1.b2cs.map((r) => [
        'B2CS (7)',
        '',
        r.placeOfSupply,
        'CONSOLIDATED',
        rangeLabel,
        r.supplyType,
        r.gstPercent,
        (r.taxablePaise / 100).toFixed(2),
        (r.cgstPaise / 100).toFixed(2),
        (r.sgstPaise / 100).toFixed(2),
        (r.igstPaise / 100).toFixed(2),
        (r.totalValuePaise / 100).toFixed(2),
      ]),
      ...gst.gstr1.cdnr.map((r) => [
        'CDNR (9B)',
        r.partyGstin || '',
        r.partyName,
        r.noteNumber,
        r.noteDateIst,
        '-',
        '-',
        (-r.taxableAdjustedPaise / 100).toFixed(2),
        (-r.cgstPaise / 100).toFixed(2),
        (-r.sgstPaise / 100).toFixed(2),
        (-r.igstPaise / 100).toFixed(2),
        (-r.totalPaise / 100).toFixed(2),
      ]),
    ];
    onDownloadCsv(`medical-zen-gstr1-prep-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  const handleExportPurchaseRegisterCsv = () => {
    const headers = [
      'GRN Number',
      'Supplier Invoice No',
      'Date (IST)',
      'Supplier Name',
      'Supplier GSTIN',
      'Supply Type',
      'ITC Treatment',
      'Taxable (INR)',
      'CGST (INR)',
      'SGST (INR)',
      'IGST (INR)',
      'Total GST (INR)',
      'Eligible ITC (INR)',
      'Gross Total (INR)',
    ];
    const rows = gst.purchaseRegister.map((p) => [
      p.grnNumber,
      p.supplierInvoiceNo,
      p.purchaseDate,
      p.supplierName,
      p.supplierGstin || '',
      p.supplyType,
      p.itcEligibility,
      (p.taxablePaise / 100).toFixed(2),
      (p.cgstPaise / 100).toFixed(2),
      (p.sgstPaise / 100).toFixed(2),
      (p.igstPaise / 100).toFixed(2),
      (p.totalGstPaise / 100).toFixed(2),
      (p.eligibleItcPaise / 100).toFixed(2),
      (p.totalPaise / 100).toFixed(2),
    ]);
    onDownloadCsv(`medical-zen-gst-purchase-register-${rangeLabel.replace(/\s+/g, '_')}.csv`, buildSafeCsv(headers, rows, true));
  };

  return (
    <div className="space-y-5">
      {/* Compliance Preparation Disclaimer */}
      <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-bold">
              GST &amp; GSTR-1 Preparation Worksheet · GSTIN:{' '}
              <span className="font-mono">{gst.supplierGstinConfigured || 'NOT CONFIGURED'}</span> · Home State:{' '}
              <span>{gst.placeOfSupplyDefault}</span>
            </div>
            <p className="text-[11px] text-amber-900 leading-relaxed">
              {gst.gstr1.complianceDisclaimer}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportGstr1Csv}
            className="px-3 py-1.5 bg-white hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-semibold rounded-xl flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" />
            <span>GSTR-1 CSV</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>GST PDF</span>
          </button>
        </div>
      </div>

      {/* Top Tax Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] text-slate-500">Outward Taxable Value</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(gst.salesTotals.taxablePaise)}
          </div>
          <div className="text-[10px] text-slate-500">{gst.salesTotals.invoiceCount} invoices</div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] text-slate-500">CGST + SGST (Intra)</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(gst.salesTotals.cgstPaise + gst.salesTotals.sgstPaise)}
          </div>
          <div className="text-[10px] text-slate-500 tabular-nums">
            {formatPaise(gst.salesTotals.cgstPaise)} + {formatPaise(gst.salesTotals.sgstPaise)}
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] text-slate-500">IGST (Inter-State)</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(gst.salesTotals.igstPaise)}
          </div>
          <div className="text-[10px] text-slate-500">B2B + Inter-State B2C</div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] text-slate-500">Exempt / Nil / Non-GST</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(gst.salesTotals.exemptPaise + gst.salesTotals.nilRatedPaise + gst.salesTotals.nonGstPaise)}
          </div>
          <div className="text-[10px] text-slate-500 tabular-nums">
            Ex: {formatPaise(gst.salesTotals.exemptPaise)} · Nil: {formatPaise(gst.salesTotals.nilRatedPaise)}
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] text-slate-500">Input GST (Purchases)</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {formatPaise(gst.purchaseTotals.totalGstPaise)}
          </div>
          <div className="text-[10px] text-emerald-700 font-semibold tabular-nums">
            Eligible ITC: {formatPaise(gst.purchaseTotals.eligibleItcPaise)}
          </div>
        </div>
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200">
          <div className="text-[11px] text-slate-500">Tax Rules Applied</div>
          <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
            {gst.activeRulesCount} Rules
          </div>
          <div className="text-[10px] text-slate-500">
            Fallback lines: {gst.fallbackRulesUsedCount}
          </div>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {(
          [
            { id: 'gstr1', label: 'GSTR-1 Prep Tables' },
            { id: 'hsn', label: `HSN Summary (${gst.hsnSummary.length})` },
            { id: 'sales', label: `Sales Register (${gst.salesRegister.length})` },
            { id: 'purchases', label: `Purchase & ITC Register (${gst.purchaseRegister.length})` },
            { id: 'notes', label: `Credit & Debit Notes (${gst.creditNotes.length + gst.debitNotes.length})` },
          ] as Array<{ id: GstSubTab; label: string }>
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

      {subTab === 'gstr1' && (
        <div className="space-y-4">
          {/* B2B */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 flex items-center justify-between">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <ReceiptIndianRupee className="w-4 h-4 text-teal-700" />
                <span>Table 4A — B2B Registered Supplies ({gst.gstr1.b2b.length})</span>
              </div>
              <span className="text-[11px] text-slate-500">Invoices with valid 15-char buyer GSTIN</span>
            </div>
            {gst.gstr1.b2b.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No B2B GSTIN invoices recorded in this IST range.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Recipient GSTIN</th>
                      <th className="py-2 px-3">Party Name</th>
                      <th className="py-2 px-3">Invoice</th>
                      <th className="py-2 px-3">Date (IST)</th>
                      <th className="py-2 px-3 text-right">Taxable</th>
                      <th className="py-2 px-3 text-right">CGST</th>
                      <th className="py-2 px-3 text-right">SGST</th>
                      <th className="py-2 px-3 text-right">IGST</th>
                      <th className="py-2 px-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {gst.gstr1.b2b.map((r) => (
                      <tr key={r.invoiceNumber} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono font-semibold text-teal-800">{r.recipientGstin}</td>
                        <td className="py-2 px-3 text-slate-900">{r.recipientName}</td>
                        <td className="py-2 px-3 font-mono text-slate-700">{r.invoiceNumber}</td>
                        <td className="py-2 px-3 font-mono text-slate-500">{r.invoiceDateIst}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.taxablePaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.cgstPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.sgstPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.igstPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(r.invoiceTotalPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* B2CS Consolidated */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 flex items-center justify-between">
              <div className="text-xs font-bold text-slate-900">
                Table 7 — B2CS Consolidated (Net of Unregistered Credit Notes · {gst.gstr1.b2cs.length} rate buckets)
              </div>
              <span className="text-[11px] text-slate-500">
                Doc Range: {gst.gstr1.documentSummary.fromInvoice || '—'} to {gst.gstr1.documentSummary.toInvoice || '—'} ({gst.gstr1.documentSummary.netIssuedCount} net issued, {gst.gstr1.documentSummary.cancelledCount} cancelled)
              </span>
            </div>
            {gst.gstr1.b2cs.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No taxable B2CS supplies in this IST period.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Supply Type</th>
                      <th className="py-2 px-3">Place of Supply</th>
                      <th className="py-2 px-3 text-right">Rate %</th>
                      <th className="py-2 px-3 text-right">Taxable Value</th>
                      <th className="py-2 px-3 text-right">CGST</th>
                      <th className="py-2 px-3 text-right">SGST</th>
                      <th className="py-2 px-3 text-right">IGST</th>
                      <th className="py-2 px-3 text-right">Total Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {gst.gstr1.b2cs.map((r, idx) => (
                      <tr key={`${r.supplyType}_${r.placeOfSupply}_${r.gstPercent}_${idx}`} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-medium text-slate-800">{r.supplyType.replace('_', '-')}</td>
                        <td className="py-2 px-3 text-slate-700">{r.placeOfSupply}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{r.gstPercent}%</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.taxablePaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.cgstPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.sgstPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.igstPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(r.totalValuePaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'hsn' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-900">HSN-Wise Outward Summary (Net of Credit Notes)</h3>
            <button
              type="button"
              onClick={handleExportHsnCsv}
              className="px-2.5 py-1 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>HSN CSV</span>
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-3">HSN</th>
                  <th className="py-2 px-3">Category</th>
                  <th className="py-2 px-3 text-right">Rate</th>
                  <th className="py-2 px-3 text-right">Net Qty</th>
                  <th className="py-2 px-3 text-right">Taxable</th>
                  <th className="py-2 px-3 text-right">Exempt / Nil</th>
                  <th className="py-2 px-3 text-right">CGST</th>
                  <th className="py-2 px-3 text-right">SGST</th>
                  <th className="py-2 px-3 text-right">IGST</th>
                  <th className="py-2 px-3 text-right">Total Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gst.hsnSummary.map((r) => (
                  <tr key={`${r.hsnCode}_${r.taxCategory}_${r.gstPercent}`} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono font-bold text-slate-900">{r.hsnCode}</td>
                    <td className="py-2 px-3 capitalize text-slate-700">{r.taxCategory.replace('_', ' ')}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.gstPercent}%</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{r.netQuantity}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.taxableValuePaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                      {formatPaise(r.exemptValuePaise + r.nilRatedValuePaise + r.nonGstValuePaise)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.cgstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.sgstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.igstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(r.totalValuePaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'sales' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-900">Invoice-Level GST Sales Register</h3>
            <button
              type="button"
              onClick={handleExportSalesRegisterCsv}
              className="px-2.5 py-1 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Sales Register CSV</span>
            </button>
          </div>
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="py-2 px-3">Invoice</th>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Party / GSTIN</th>
                  <th className="py-2 px-3">HSN</th>
                  <th className="py-2 px-3 text-right">Taxable</th>
                  <th className="py-2 px-3 text-right">Exempt/Nil</th>
                  <th className="py-2 px-3 text-right">CGST</th>
                  <th className="py-2 px-3 text-right">SGST</th>
                  <th className="py-2 px-3 text-right">IGST</th>
                  <th className="py-2 px-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gst.salesRegister.map((r) => (
                  <tr key={r.saleId} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">{r.invoiceNumber}</td>
                    <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">{r.invoiceDateIst}</td>
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-900">{r.customerName}</div>
                      {r.customerGstin && <div className="font-mono text-[10px] text-teal-700">{r.customerGstin}</div>}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] text-slate-600">{r.hsnList}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.taxablePaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600">
                      {formatPaise(r.exemptPaise + r.nilRatedPaise + r.nonGstPaise)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.cgstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.sgstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(r.igstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(r.invoiceTotalPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'purchases' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="p-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-900">Purchase Register &amp; Input Tax Credit (ITC) Treatment</h3>
            <button
              type="button"
              onClick={handleExportPurchaseRegisterCsv}
              className="px-2.5 py-1 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg text-xs font-semibold flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Purchase CSV</span>
            </button>
          </div>
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="py-2 px-3">GRN / Sup. Inv</th>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Supplier / GSTIN</th>
                  <th className="py-2 px-3">ITC Status</th>
                  <th className="py-2 px-3 text-right">Taxable</th>
                  <th className="py-2 px-3 text-right">Total GST</th>
                  <th className="py-2 px-3 text-right">Eligible ITC</th>
                  <th className="py-2 px-3 text-right">Gross Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gst.purchaseRegister.map((p) => (
                  <tr key={p.purchaseId} className="hover:bg-slate-50">
                    <td className="py-2 px-3">
                      <div className="font-mono font-semibold text-slate-900">{p.grnNumber}</div>
                      <div className="font-mono text-[10px] text-slate-500">Inv: {p.supplierInvoiceNo}</div>
                    </td>
                    <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">{p.purchaseDate}</td>
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-900">{p.supplierName}</div>
                      <div className="font-mono text-[10px] text-slate-500">{p.supplierGstin || 'Unregistered / Missing GSTIN'}</div>
                    </td>
                    <td className="py-2 px-3 capitalize font-medium text-slate-700">{p.itcEligibility.replace(/_/g, ' ')}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(p.taxablePaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(p.totalGstPaise)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      {formatPaise(p.eligibleItcPaise)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(p.totalPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'notes' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 text-xs font-bold text-slate-900">
              Sales Credit Notes ({gst.creditNotes.length})
            </div>
            {gst.creditNotes.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">No sales return credit notes in period.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Credit Note</th>
                      <th className="py-2 px-3">Orig. Invoice</th>
                      <th className="py-2 px-3 text-right">Tax Adj</th>
                      <th className="py-2 px-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {gst.creditNotes.map((cn) => (
                      <tr key={cn.returnId} className="hover:bg-slate-50">
                        <td className="py-2 px-3">
                          <div className="font-mono font-semibold text-slate-900">{cn.noteNumber}</div>
                          <div className="text-[10px] text-slate-500">{cn.noteDateIst} · {cn.partyName}</div>
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">{cn.originalReferenceNo}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{formatPaise(cn.taxAdjustedPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(cn.totalPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="p-3.5 border-b border-slate-100 text-xs font-bold text-slate-900">
              Purchase Debit Notes &amp; ITC Reversals ({gst.debitNotes.length})
            </div>
            {gst.debitNotes.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">No purchase debit notes in period.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 px-3">Debit Note</th>
                      <th className="py-2 px-3">Supplier Inv</th>
                      <th className="py-2 px-3 text-right">ITC Reversal</th>
                      <th className="py-2 px-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {gst.debitNotes.map((dn) => (
                      <tr key={dn.returnId} className="hover:bg-slate-50">
                        <td className="py-2 px-3">
                          <div className="font-mono font-semibold text-slate-900">{dn.noteNumber}</div>
                          <div className="text-[10px] text-slate-500">{dn.noteDateIst} · {dn.partyName}</div>
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600">{dn.originalReferenceNo}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-rose-700">{formatPaise(dn.itcReversalPaise)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{formatPaise(dn.totalPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
