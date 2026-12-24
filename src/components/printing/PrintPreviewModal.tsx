import React, { useMemo, useState } from 'react';
import { Download, Printer, Settings2, CheckCircle2, AlertTriangle, Play } from 'lucide-react';
import { AccessibleDialog } from '../common/AccessibleDialog.tsx';
import { PrinterSettingsPanel } from './PrinterSettingsPanel.tsx';
import { useI18n } from '../../i18n/index.tsx';
import type { PrintableDocument } from '../../lib/printDocuments.ts';
import { buildTestPrintDocument } from '../../lib/printDocuments.ts';
import {
  CounterPrinterConfig,
  dispatchPrintDocument,
  loadPrinterConfig,
} from '../../lib/printerService.ts';
import type { Pharmacy } from '../../types/pharmacy.ts';

interface PrintPreviewModalProps {
  open: boolean;
  onClose: () => void;
  document: PrintableDocument | null;
  pharmacy: Pharmacy | null;
  defaultFormat?: 'a4' | 'thermal80';
  onExportPdf?: () => void;
}

export const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({
  open,
  onClose,
  document: doc,
  pharmacy,
  defaultFormat,
  onExportPdf,
}) => {
  const { t, formatMoney, formatDateTime } = useI18n();
  const [printerConfig, setPrinterConfig] = useState<CounterPrinterConfig>(() =>
    loadPrinterConfig()
  );
  const [format, setFormat] = useState<'a4' | 'thermal80'>(
    () => defaultFormat || loadPrinterConfig().defaultFormat
  );
  const [showSetup, setShowSetup] = useState(false);
  const [isTestSlipPreview, setIsTestSlipPreview] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [hardwareNotice, setHardwareNotice] = useState<string | null>(null);
  const [hardwareError, setHardwareError] = useState<string | null>(null);

  const activeDoc = useMemo(() => {
    if (isTestSlipPreview) return buildTestPrintDocument(pharmacy);
    return doc;
  }, [isTestSlipPreview, doc, pharmacy]);

  if (!open || !activeDoc) return null;

  const formattedDate = formatDateTime(activeDoc.dateIso);

  const handleBrowserPrint = () => {
    setHardwareError(null);
    window.print();
  };

  const handleDirectEscPosPrint = async () => {
    setHardwareError(null);
    setHardwareNotice(null);
    setIsSending(true);
    try {
      const effectiveConfig: CounterPrinterConfig =
        printerConfig.connectionMode === 'browser'
          ? printerConfig
          : printerConfig;
      const res = await dispatchPrintDocument(activeDoc, effectiveConfig);
      if (res.byteCount) {
        setHardwareNotice(
          `Printed ${res.byteCount} ESC/POS bytes via ${res.transport.toUpperCase()}.`
        );
      }
    } catch (err: any) {
      setHardwareError(err?.message || 'Unable to send to direct printer.');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <AccessibleDialog
      open={open}
      onClose={() => {
        setIsTestSlipPreview(false);
        setShowSetup(false);
        onClose();
      }}
      title={t('print.modalTitle')}
      subtitle={`${activeDoc.title} · #${activeDoc.docNumber}`}
      maxWidthClass="max-w-4xl"
      isPrintHost
    >
      <div className="space-y-4">
        {/* Toolbar (hidden during browser print) */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
          <div className="flex items-center p-1 bg-slate-100 rounded-xl text-xs font-semibold">
            <button
              type="button"
              onClick={() => setFormat('thermal80')}
              className={`px-3 py-1.5 rounded-lg min-h-[38px] transition ${
                format === 'thermal80' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('print.formatThermal80')}
            </button>
            <button
              type="button"
              onClick={() => setFormat('a4')}
              className={`px-3 py-1.5 rounded-lg min-h-[38px] transition ${
                format === 'a4' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('print.formatA4')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIsTestSlipPreview((prev) => !prev)}
              className={`px-3 py-2 border rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px] ${
                isTestSlipPreview
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Play className="w-3.5 h-3.5" />
              <span>{t('common.testPrint')}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSetup((prev) => !prev)}
              className={`px-3 py-2 border rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px] ${
                showSetup
                  ? 'bg-teal-50 border-teal-300 text-teal-900'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>{t('nav.printerSetup')}</span>
            </button>

            {onExportPdf && !isTestSlipPreview && (
              <button
                type="button"
                onClick={onExportPdf}
                className="px-3 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('common.exportPdf')}</span>
              </button>
            )}

            {printerConfig.connectionMode !== 'browser' && (
              <button
                type="button"
                disabled={isSending}
                onClick={() => void handleDirectEscPosPrint()}
                className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
              >
                <Printer className="w-4 h-4" />
                <span>
                  {isSending ? t('print.sendingToPrinter') : t('print.directEscPosBtn')}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleBrowserPrint}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
            >
              <Printer className="w-4 h-4" />
              <span>
                {t('print.browserPrintBtn', {
                  format: format === 'thermal80' ? '80mm' : 'A4',
                })}
              </span>
            </button>
          </div>
        </div>

        {hardwareNotice && (
          <div className="no-print p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{hardwareNotice}</span>
          </div>
        )}
        {hardwareError && (
          <div className="no-print p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 flex items-start gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
            <span>{hardwareError}</span>
          </div>
        )}

        {showSetup && (
          <div className="no-print p-4 bg-slate-50 border border-slate-200 rounded-2xl">
            <PrinterSettingsPanel
              pharmacy={pharmacy}
              onSaved={(next) => {
                setPrinterConfig(next);
              }}
            />
          </div>
        )}

        {/* Printable Document Preview Surface */}
        <div className="bg-slate-100 p-3 sm:p-5 rounded-2xl overflow-x-auto print:bg-transparent print:p-0">
          <div
            data-testid="print-preview-sheet"
            className={`print-area bg-white border border-slate-300 shadow-sm text-slate-900 relative overflow-hidden ${
              format === 'thermal80'
                ? 'thermal-80mm mx-auto w-[80mm] max-w-full p-4 font-mono text-[11px] space-y-2.5'
                : 'print-a4 mx-auto w-full max-w-[194mm] p-6 sm:p-8 text-xs space-y-5 rounded-xl'
            }`}
          >
            {activeDoc.isCancelled && (
              <div className="border-2 border-red-600 text-red-700 font-bold text-center py-1 rounded">
                CANCELLED
              </div>
            )}

            {/* Pharmacy Branding Header */}
            <div
              className={
                format === 'thermal80'
                  ? 'text-center pb-2 border-b border-dashed border-slate-400 space-y-0.5'
                  : 'flex flex-col sm:flex-row justify-between items-start gap-4 pb-4 border-b border-slate-200'
              }
            >
              <div>
                {format === 'a4' && (
                  <div className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
                    {activeDoc.title}
                  </div>
                )}
                <h3
                  className={
                    format === 'thermal80'
                      ? 'text-sm font-bold text-slate-900'
                      : 'text-lg font-bold text-slate-900'
                  }
                >
                  {activeDoc.pharmacyName}
                </h3>
                {activeDoc.tagline && (
                  <div className="text-[11px] text-teal-800 font-medium">
                    {activeDoc.tagline}
                  </div>
                )}
                <div className="text-[11px] text-slate-600">{activeDoc.address}</div>
                <div className="text-[11px] text-slate-600 space-x-2">
                  {activeDoc.phone && <span>Ph: {activeDoc.phone}</span>}
                  {activeDoc.showGstin && activeDoc.gstin && (
                    <span>GSTIN: {activeDoc.gstin}</span>
                  )}
                  {activeDoc.showDrugLicence && activeDoc.drugLicenceNo && (
                    <span>DL: {activeDoc.drugLicenceNo}</span>
                  )}
                </div>
                {activeDoc.headerNote && (
                  <div className="text-[10px] italic text-slate-500 mt-1">
                    {activeDoc.headerNote}
                  </div>
                )}
              </div>

              <div
                className={
                  format === 'thermal80'
                    ? 'pt-1 text-center font-bold'
                    : 'text-left sm:text-right space-y-0.5'
                }
              >
                {format === 'thermal80' && (
                  <div className="text-[11px] uppercase tracking-wide">{activeDoc.title}</div>
                )}
                <div className="font-mono font-bold text-teal-800">#{activeDoc.docNumber}</div>
                <div className="text-[11px] text-slate-500">{formattedDate}</div>
                <div className="text-[10px] font-bold uppercase text-slate-700">
                  {activeDoc.statusLabel}
                </div>
              </div>
            </div>

            {/* Counterparty & Schedule H Metadata */}
            <div className="space-y-1 text-[11px] border-b border-dashed border-slate-300 pb-2">
              <div className="flex flex-wrap justify-between gap-2">
                <span>
                  {activeDoc.counterpartyLabel}:{' '}
                  <strong className="text-slate-900">{activeDoc.counterpartyName}</strong>
                  {activeDoc.counterpartyPhone ? ` (${activeDoc.counterpartyPhone})` : ''}
                </span>
                {activeDoc.counterpartyGstin && (
                  <span className="font-mono">GSTIN: {activeDoc.counterpartyGstin}</span>
                )}
              </div>
              {activeDoc.referenceSummary && (
                <div className="text-slate-600">{activeDoc.referenceSummary}</div>
              )}
              {activeDoc.scheduleHNote && (
                <div className="text-red-800 font-semibold">{activeDoc.scheduleHNote}</div>
              )}
            </div>

            {/* Line Items */}
            {format === 'thermal80' ? (
              <div className="divide-y divide-dashed divide-slate-300">
                {activeDoc.lines.map((line, idx) => (
                  <div key={idx} className="py-1.5 space-y-0.5">
                    <div className="flex justify-between gap-2 font-bold">
                      <span>
                        {line.name}
                        {line.subline ? ` (${line.subline})` : ''}
                      </span>
                      <span className="tabular-nums shrink-0">{formatMoney(line.totalPaise)}</span>
                    </div>
                    <div className="flex justify-between gap-2 text-[10px] text-slate-600">
                      <span>
                        {[
                          line.batch ? `B:${line.batch}` : null,
                          line.expiry ? `E:${line.expiry}` : null,
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      </span>
                      <span className="tabular-nums">
                        {line.qtyLabel} × {formatMoney(line.unitRatePaise, false)}
                        {typeof line.gstPercent === 'number' ? ` (${line.gstPercent}%)` : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b-2 border-slate-300 text-slate-600 uppercase text-[10px]">
                    <th className="py-2 px-1.5">#</th>
                    <th className="py-2 px-1.5">Description</th>
                    <th className="py-2 px-1.5">Batch / Exp</th>
                    <th className="py-2 px-1.5 text-center">Qty</th>
                    <th className="py-2 px-1.5 text-right">Rate (₹)</th>
                    <th className="py-2 px-1.5 text-right">GST</th>
                    <th className="py-2 px-1.5 text-right">Total (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {activeDoc.lines.map((line, idx) => (
                    <tr key={idx}>
                      <td className="py-2 px-1.5 text-slate-400">{idx + 1}</td>
                      <td className="py-2 px-1.5">
                        <div className="font-semibold text-slate-900">{line.name}</div>
                        {line.subline && (
                          <div className="text-[11px] text-slate-500">{line.subline}</div>
                        )}
                      </td>
                      <td className="py-2 px-1.5 font-mono text-[11px]">
                        {line.batch || '—'}
                        {line.expiry ? ` · ${line.expiry}` : ''}
                      </td>
                      <td className="py-2 px-1.5 text-center font-semibold tabular-nums">
                        {line.qtyLabel}
                      </td>
                      <td className="py-2 px-1.5 text-right tabular-nums">
                        {formatMoney(line.unitRatePaise, false)}
                      </td>
                      <td className="py-2 px-1.5 text-right tabular-nums text-[11px]">
                        {typeof line.gstPercent === 'number'
                          ? `${line.gstPercent}%${
                              typeof line.gstPaise === 'number'
                                ? ` (${formatMoney(line.gstPaise, false)})`
                                : ''
                            }`
                          : '—'}
                      </td>
                      <td className="py-2 px-1.5 text-right font-bold tabular-nums">
                        {formatMoney(line.totalPaise, false)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Totals & Payment Breakdown */}
            <div className="pt-2 border-t border-slate-300 space-y-1">
              {typeof activeDoc.subtotalPaise === 'number' && (
                <div className="flex justify-between text-slate-600">
                  <span>{t('pos.subtotal')}:</span>
                  <span className="tabular-nums">{formatMoney(activeDoc.subtotalPaise)}</span>
                </div>
              )}
              {activeDoc.discountPaise && activeDoc.discountPaise > 0 ? (
                <div className="flex justify-between text-emerald-700">
                  <span>{t('pos.discountRow')}:</span>
                  <span className="tabular-nums">-{formatMoney(activeDoc.discountPaise)}</span>
                </div>
              ) : null}
              {typeof activeDoc.taxPaise === 'number' && activeDoc.taxPaise > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>GST Included:</span>
                  <span className="tabular-nums">{formatMoney(activeDoc.taxPaise)}</span>
                </div>
              )}
              {activeDoc.roundOffPaise ? (
                <div className="flex justify-between text-slate-600">
                  <span>{t('pos.roundOff')}:</span>
                  <span className="tabular-nums">
                    {activeDoc.roundOffPaise > 0 ? '+' : ''}
                    {formatMoney(activeDoc.roundOffPaise)}
                  </span>
                </div>
              ) : null}
              <div className="flex justify-between items-baseline pt-1.5 border-t-2 border-slate-900 font-bold text-sm">
                <span>{activeDoc.grandTotalLabel}:</span>
                <span className="tabular-nums text-teal-800">
                  {formatMoney(activeDoc.grandTotalPaise)}
                </span>
              </div>
            </div>

            {activeDoc.payments.length > 0 && (
              <div className="pt-2 border-t border-dashed border-slate-300 space-y-0.5 text-[11px]">
                {activeDoc.payments.map((p, idx) => (
                  <div key={idx} className="flex justify-between">
                    <span>
                      {p.label}
                      {p.reference ? ` (${p.reference})` : ''}
                    </span>
                    <span className="font-semibold tabular-nums">{formatMoney(p.amountPaise)}</span>
                  </div>
                ))}
                {typeof activeDoc.collectedPaise === 'number' && (
                  <div className="flex justify-between font-semibold">
                    <span>{t('pos.collected')}:</span>
                    <span className="tabular-nums">{formatMoney(activeDoc.collectedPaise)}</span>
                  </div>
                )}
                {activeDoc.creditDuePaise && activeDoc.creditDuePaise > 0 ? (
                  <div className="flex justify-between font-semibold text-amber-800">
                    <span>{t('pos.udhar')}:</span>
                    <span className="tabular-nums">{formatMoney(activeDoc.creditDuePaise)}</span>
                  </div>
                ) : null}
                {activeDoc.changePaise && activeDoc.changePaise > 0 ? (
                  <div className="flex justify-between font-semibold text-teal-800">
                    <span>{t('pos.cashChangeReturned')}:</span>
                    <span className="tabular-nums">{formatMoney(activeDoc.changePaise)}</span>
                  </div>
                ) : null}
              </div>
            )}

            {activeDoc.notes && (
              <div className="text-[11px] text-slate-600 pt-1 border-t border-dashed border-slate-200">
                Note: {activeDoc.notes}
              </div>
            )}

            <div className="pt-2 border-t border-slate-200 text-center text-[10px] text-slate-500 space-y-0.5">
              {activeDoc.termsAndConditions && <p>{activeDoc.termsAndConditions}</p>}
              <p>
                {activeDoc.footerNote ||
                  `Computer-generated document · ${activeDoc.pharmacyName}`}
              </p>
            </div>
          </div>
        </div>
      </div>
    </AccessibleDialog>
  );
};
