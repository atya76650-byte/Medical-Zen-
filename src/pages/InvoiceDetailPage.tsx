import { computeSaleCreditState } from '../domain/udhaar.ts';
import React, { useState, useMemo, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { usePharmacy } from '../services/store.tsx';
import {
  formatPaise,
  formatExpiryDisplay,
  computeReturnableQuantities,
  prorateSalesReturnLines,
} from '../domain/rules.ts';
import {
  ReturnRefundMode,
  ReturnDisposition,
} from '../types/pharmacy.ts';
import { buildSaleInvoicePdfContent, downloadPdfFile } from '../lib/pdfExport.ts';
import { useI18n } from '../i18n/index.tsx';
import { AccessibleDialog } from '../components/common/AccessibleDialog.tsx';
import { PrintPreviewModal } from '../components/printing/PrintPreviewModal.tsx';
import { buildPrintDocumentFromSale } from '../lib/printDocuments.ts';
import {
  Printer,
  Share2,
  ArrowLeft,
  RotateCw,
  CheckCircle,
  Copy,
  RotateCcw,
  AlertTriangle,
  Download,
} from 'lucide-react';

export const InvoiceDetailPage: React.FC = () => {
  const { saleId } = useParams<{ saleId: string }>();
  const navigate = useNavigate();
  const {
    sales,
    returns,
    currentPharmacy,
    pharmacySettings,
    currentRole,
    revokeShareLink,
    rotateShareLink,
    createReturn,
  } = usePharmacy();

  const branding =
    currentPharmacy?.invoiceBranding || pharmacySettings?.invoiceBranding || {};

  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal80'>(() =>
    branding.defaultPrintFormat === 'thermal80' ? 'thermal80' : 'a4'
  );
  useEffect(() => {
    if (branding.defaultPrintFormat === 'thermal80' || branding.defaultPrintFormat === 'a4') {
      setPrintFormat(branding.defaultPrintFormat);
    }
  }, [branding.defaultPrintFormat]);

  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [isPrintPreviewOpen, setIsPrintPreviewOpen] = useState(false);
  const [confirmLinkAction, setConfirmLinkAction] = useState<'rotate' | 'revoke' | null>(null);
  const [rotateExpiryDays, setRotateExpiryDays] = useState<number>(30);
  const [isLinkBusy, setIsLinkBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [returnDispositions, setReturnDispositions] = useState<Record<string, ReturnDisposition>>({});
  const [returnReason, setReturnReason] = useState('');
  const [refundMode, setRefundMode] = useState<ReturnRefundMode>('cash');
  const [isSubmittingReturn, setIsSubmittingReturn] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);

  const sale = sales.find((s) => s.saleId === saleId);

  const saleReturns = useMemo(
    () =>
      sale
        ? returns.filter((r) => r.type === 'sales_return' && r.referenceId === sale.saleId)
        : [],
    [returns, sale]
  );

  const returnAllowances = useMemo(() => {
    if (!sale) return {};
    const priorLines = saleReturns.flatMap((r) => r.lines);
    return computeReturnableQuantities(sale.lines, priorLines);
  }, [sale, saleReturns]);

  const returnProration = useMemo(() => {
    if (!sale) return null;
    const requested = sale.lines
      .map((l) => {
        const key = `${l.productId}::${l.batchId}`;
        return {
          productId: l.productId,
          batchId: l.batchId,
          quantity: returnQuantities[key] || 0,
          disposition: returnDispositions[key] || 'restockable',
        };
      })
      .filter((l) => l.quantity > 0);
    if (requested.length === 0) return null;
    try {
      return {
        valid: true as const,
        ...prorateSalesReturnLines(
          sale.lines,
          requested,
          saleReturns.flatMap((r) => r.lines)
        ),
      };
    } catch (err: any) {
      return {
        valid: false as const,
        error: err?.message || 'Invalid return quantities',
      };
    }
  }, [sale, saleReturns, returnQuantities, returnDispositions]);

  if (!sale) {
    return (
      <div className="max-w-xl mx-auto py-16 px-4 text-center space-y-4">
        <h2 className="text-lg font-bold text-slate-800">Invoice not found</h2>
        <p className="text-xs text-slate-500">
          This invoice may have been deleted or does not exist.
        </p>
        <button
          type="button"
          onClick={() => navigate('/sales')}
          className="px-4 py-2.5 bg-teal-700 text-white rounded-xl text-xs font-semibold min-h-[44px]"
        >
          {t('sales.backToSales')}
        </button>
      </div>
    );
  }

  const isCancelled = sale.status === 'cancelled';
  const { paymentStatus, creditRemainingPaise, initialCreditPaise } = computeSaleCreditState(sale);
  const collectedPaise =
    typeof sale.collectedPaise === 'number'
      ? sale.collectedPaise
      : Math.max(0, sale.totalPaise - initialCreditPaise);
  const shareUrl = `${window.location.origin}/i/${sale.shareToken}`;

  const showGstin = branding.showGstin !== false;
  const showDl = branding.showDrugLicence !== false;

  const dateIST = new Date(sale.createdAt).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const handlePrint = () => {
    window.print();
  };

  const handleExportPdf = () => {
    const { title, lines } = buildSaleInvoicePdfContent(sale, currentPharmacy);
    downloadPdfFile(`${sale.invoiceNumber.replace(/\//g, '-')}.pdf`, title, lines);
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Invoice ${sale.invoiceNumber}`,
          text: `Your bill from ${currentPharmacy?.name || 'Medical Zen'}, invoice ${sale.invoiceNumber}`,
          url: shareUrl,
        });
        return;
      } catch {
        // User cancelled or share failed; fall back to copy
      }
    }
    handleCopyLink();
  };

  const executeLinkAction = async () => {
    if (!confirmLinkAction) return;
    setIsLinkBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      if (confirmLinkAction === 'rotate') {
        const res = await rotateShareLink(sale.saleId, rotateExpiryDays);
        setActionSuccess(
          `Share link rotated (valid for ${rotateExpiryDays} days${
            res.shareExpiresAt
              ? ` until ${new Date(res.shareExpiresAt).toLocaleDateString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                })}`
              : ''
          }). Old links no longer work.`
        );
      } else {
        await revokeShareLink(sale.saleId);
        setActionSuccess('Share link revoked.');
      }
      setConfirmLinkAction(null);
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update share link');
    } finally {
      setIsLinkBusy(false);
    }
  };

  const openReturnModal = () => {
    const initialQty: Record<string, number> = {};
    const initialDisp: Record<string, ReturnDisposition> = {};
    for (const line of sale.lines) {
      const key = `${line.productId}::${line.batchId}`;
      initialQty[key] = 0;
      initialDisp[key] = 'restockable';
    }
    setReturnQuantities(initialQty);
    setReturnDispositions(initialDisp);
    setReturnReason('');
    setRefundMode(creditRemainingPaise > 0 ? 'credit_adjustment' : 'cash');
    setReturnError(null);
    setIsReturnOpen(true);
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnProration || !returnProration.valid) {
      setReturnError(returnProration?.error || 'Select at least 1 unit to return');
      return;
    }
    if (returnReason.trim().length < 3) {
      setReturnError('Reason must be at least 3 characters');
      return;
    }

    setIsSubmittingReturn(true);
    setReturnError(null);
    try {
      const res = await createReturn({
        type: 'sales_return',
        referenceId: sale.saleId,
        reason: returnReason.trim(),
        refundMode,
        lines: returnProration.lines.map((l) => ({
          productId: l.productId,
          batchId: l.batchId,
          quantity: l.quantity,
          disposition: l.disposition,
        })),
      });
      setIsReturnOpen(false);
      setActionSuccess(
        `Sales return ${res.creditNoteNumber || res.returnId} recorded (${formatPaise(
          res.totalPaise
        )}). Items are Pending Inspection before any shelf restock.`
      );
    } catch (err: any) {
      setReturnError(err?.message || 'Failed to record sales return');
    } finally {
      setIsSubmittingReturn(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 pb-6 md:pb-8 space-y-6">
      {/* Non-print Top Controls Bar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <button
          type="button"
          onClick={() => navigate('/sales')}
          className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 min-h-[44px] px-2 rounded-lg"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{t('sales.backToSales')}</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center p-1 bg-slate-100 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => setPrintFormat('a4')}
              className={`px-3 py-1.5 rounded-md min-h-[36px] transition ${
                printFormat === 'a4' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {t('print.formatA4')}
            </button>
            <button
              type="button"
              onClick={() => setPrintFormat('thermal80')}
              className={`px-3 py-1.5 rounded-md min-h-[36px] transition ${
                printFormat === 'thermal80'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600'
              }`}
            >
              {t('print.formatThermal80')}
            </button>
          </div>

          {!isCancelled && (
            <button
              type="button"
              onClick={openReturnModal}
              className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Record Return</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportPdf}
            className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
          >
            <Download className="w-4 h-4" />
            <span>{t('common.exportPdf')}</span>
          </button>

          <button
            type="button"
            onClick={() => setIsPrintPreviewOpen(true)}
            className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
          >
            <Printer className="w-4 h-4" />
            <span>{t('print.openPreview')}</span>
          </button>

          <button
            type="button"
            onClick={handlePrint}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px] shadow-xs"
          >
            <Printer className="w-4 h-4" />
            <span>{t('common.print')}</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div className="no-print p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {actionSuccess && (
        <div className="no-print p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs font-semibold flex items-center gap-2">
          <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {saleReturns.length > 0 && (
        <div className="no-print p-4 bg-amber-50/70 border border-amber-200 rounded-2xl text-xs space-y-1.5">
          <div className="font-bold text-amber-900">Recorded Returns ({saleReturns.length})</div>
          {saleReturns.map((ret) => (
            <div
              key={ret.returnId}
              className="flex flex-wrap items-center justify-between text-amber-800 gap-2"
            >
              <span>
                <strong className="font-mono">{ret.creditNoteNumber || ret.returnId}</strong> ·{' '}
                {new Date(ret.createdAt).toLocaleDateString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                })}{' '}
                · {ret.reason} ({ret.refundMode.replace(/_/g, ' ')}) ·{' '}
                <span className="uppercase font-semibold">
                  {ret.inspectionStatus === 'inspected' ? 'Inspected' : 'Pending Inspection'}
                </span>
              </span>
              <strong className="tabular-nums">{formatPaise(ret.totalPaise)}</strong>
            </div>
          ))}
        </div>
      )}

      {/* Non-print Share Link & WhatsApp Management Card */}
      <div className="no-print bg-teal-50 border border-teal-200 rounded-2xl p-4 text-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-teal-900">
            <Share2 className="w-4 h-4 text-teal-700" />
            <span>Secure GST Bill Share Link (/i/:token)</span>
          </div>
          <div className="flex items-center gap-2">
            {sale.shareExpiresAt && !sale.shareRevoked && (
              <span className="text-[11px] text-teal-800">
                Expires:{' '}
                {new Date(sale.shareExpiresAt).toLocaleDateString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                })}
              </span>
            )}
            {sale.shareRevoked ? (
              <span className="text-[10px] font-bold text-red-700 bg-red-100 px-2 py-0.5 rounded">
                LINK REVOKED
              </span>
            ) : (
              <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded">
                PUBLIC LINK ACTIVE
              </span>
            )}
          </div>
        </div>

        {!sale.shareRevoked && (
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              aria-label="Public invoice share URL"
              readOnly
              value={shareUrl}
              className="flex-1 p-2 bg-white border border-teal-200 rounded-xl font-mono text-[11px] text-slate-700 select-all"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCopyLink}
                className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold flex items-center gap-1.5 transition min-h-[44px]"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copied ? 'Copied!' : 'Copy'}</span>
              </button>

              {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                <button
                  type="button"
                  onClick={() => void handleNativeShare()}
                  className="px-3.5 py-2 bg-white hover:bg-slate-50 text-teal-900 border border-teal-300 rounded-xl font-semibold flex items-center gap-1.5 transition min-h-[44px]"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Share</span>
                </button>
              )}

              {sale.customerPhone && (
                <a
                  href={`https://wa.me/${sale.customerPhone.replace(/\D/g, '')}?text=${encodeURIComponent(
                    `Your bill from ${currentPharmacy?.name}, invoice ${sale.invoiceNumber}: ${shareUrl}`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-semibold flex items-center gap-1.5 transition min-h-[44px]"
                >
                  <span>WhatsApp</span>
                </a>
              )}
            </div>
          </div>
        )}

        {currentRole === 'owner' && (
          <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
            {confirmLinkAction ? (
              <div className="flex flex-wrap items-center gap-2 bg-white px-3 py-2 rounded-xl border border-teal-200 w-full justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-700">
                    {confirmLinkAction === 'rotate'
                      ? 'Generate a new share link and invalidate the previous one?'
                      : 'Revoke public link access for this invoice?'}
                  </span>
                  {confirmLinkAction === 'rotate' && (
                    <select
                      aria-label="Share link expiry window"
                      value={rotateExpiryDays}
                      onChange={(e) => setRotateExpiryDays(Number(e.target.value))}
                      className="p-1 border border-slate-300 rounded-lg bg-slate-50 font-semibold"
                    >
                      <option value={7}>Valid 7 days</option>
                      <option value={15}>Valid 15 days</option>
                      <option value={30}>Valid 30 days</option>
                      <option value={90}>Valid 90 days</option>
                    </select>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={isLinkBusy}
                    onClick={() => setConfirmLinkAction(null)}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-slate-700 font-semibold min-h-[36px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={isLinkBusy}
                    onClick={() => void executeLinkAction()}
                    className={`px-3 py-1.5 rounded-lg text-white font-semibold min-h-[36px] ${
                      confirmLinkAction === 'revoke' ? 'bg-red-600' : 'bg-teal-700'
                    }`}
                  >
                    {isLinkBusy ? 'Updating...' : 'Confirm'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {!sale.shareRevoked && (
                  <button
                    type="button"
                    onClick={() => setConfirmLinkAction('revoke')}
                    className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 font-semibold min-h-[36px] inline-flex items-center"
                  >
                    Revoke Link Access
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmLinkAction('rotate')}
                  className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-white text-teal-800 hover:bg-teal-50 font-semibold inline-flex items-center gap-1 min-h-[36px]"
                >
                  <RotateCw className="w-3 h-3" />
                  <span>Rotate &amp; Set Expiry</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Print Area: A4 or 80mm Thermal Receipt */}
      <div
        className={`print-area ${
          printFormat === 'thermal80' ? 'thermal-80mm mx-auto' : 'print-a4'
        }`}
      >
        <div
          className={`bg-white rounded-2xl border border-slate-200 shadow-md relative overflow-hidden ${
            printFormat === 'thermal80' ? 'p-4 space-y-3 text-[11px]' : 'p-6 sm:p-8 space-y-6'
          }`}
        >
          {isCancelled && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-15 rotate-[-25deg]">
              <span className="text-7xl sm:text-9xl font-black text-red-600 tracking-widest border-8 border-red-600 px-8 py-4 rounded-3xl">
                CANCELLED
              </span>
            </div>
          )}

          {/* Invoice Header */}
          <div
            className={`pb-4 border-b border-slate-200 ${
              printFormat === 'thermal80'
                ? 'text-center space-y-1.5'
                : 'flex flex-col sm:flex-row justify-between items-start gap-4 pb-6'
            }`}
          >
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
                Tax Invoice / Bill of Supply
              </span>
              <h1
                className={`font-bold text-slate-900 mt-0.5 ${
                  printFormat === 'thermal80' ? 'text-base' : 'text-2xl'
                }`}
              >
                {currentPharmacy?.name}
              </h1>
              {branding.tagline && (
                <div className="text-[11px] font-medium text-teal-800">{branding.tagline}</div>
              )}
              <p className="text-xs text-slate-600 mt-1">
                {currentPharmacy?.addressLine}, {currentPharmacy?.city}, {currentPharmacy?.state} -{' '}
                {currentPharmacy?.pincode}
              </p>
              <div className="text-xs text-slate-600 mt-1.5 space-y-0.5">
                {showGstin && (
                  <div>
                    <strong>GSTIN:</strong> {currentPharmacy?.gstin || 'Not Applicable'}
                  </div>
                )}
                {showDl && (
                  <div>
                    <strong>D.L. No:</strong> {currentPharmacy?.drugLicenceNo || '—'}
                  </div>
                )}
                <div>
                  <strong>Phone:</strong> {currentPharmacy?.phone}
                </div>
              </div>
              {branding.headerNote && (
                <div className="mt-2 text-[11px] italic text-slate-600">{branding.headerNote}</div>
              )}
            </div>

            <div
              className={`${
                printFormat === 'thermal80'
                  ? 'pt-2 border-t border-dashed border-slate-300 text-left space-y-0.5'
                  : 'text-left sm:text-right text-xs space-y-1'
              }`}
            >
              <div className="font-bold text-sm text-teal-800 font-mono">
                Invoice #{sale.invoiceNumber}
              </div>
              <div className="text-slate-500">Date: {dateIST}</div>
              <div className="text-slate-500">F.Y.: {sale.financialYear}</div>
              <div>
                <span
                  className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded ${
                    paymentStatus === 'paid'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : paymentStatus === 'partial'
                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                        : 'bg-red-50 text-red-700 border border-red-200'
                  }`}
                >
                  {paymentStatus}
                </span>
              </div>
              <div className="pt-1">
                <span className="font-semibold text-slate-700">Customer:</span>{' '}
                <span className="text-slate-900 font-bold">
                  {sale.customerName || 'Walk-in Customer'}
                </span>
                {sale.customerPhone && <div className="text-slate-500">{sale.customerPhone}</div>}
              </div>
            </div>
          </div>

          {sale.scheduleH && (
            <div className="p-3 bg-red-50/60 border border-red-200 rounded-xl text-xs space-y-1">
              <span className="font-bold text-red-900">Schedule H Prescription Details:</span>
              <div className="text-slate-700">
                Prescriber: <strong>{sale.scheduleH.prescriberName}</strong> · Reg No:{' '}
                <strong>{sale.scheduleH.prescriberRegNo}</strong> · Date:{' '}
                {sale.scheduleH.prescriptionDate}
              </div>
            </div>
          )}

          {/* Line Items */}
          {printFormat === 'thermal80' ? (
            <div className="divide-y divide-dashed divide-slate-300">
              {sale.lines.map((l, idx) => {
                const isGen = l.productTypeSnapshot === 'general';
                const expText = formatExpiryDisplay(l.expiryDateSnapshot);
                return (
                <div key={idx} className="py-1.5 space-y-0.5">
                  <div className="flex justify-between font-semibold text-slate-900">
                    <span>
                      {l.productNameSnapshot}
                      {!isGen && l.strengthSnapshot ? ` (${l.strengthSnapshot})` : ''}
                      <span className="ml-1 text-[9px] font-medium text-slate-500">
                        [{isGen ? 'General Item' : 'Medicine'}]
                      </span>
                    </span>
                    <span className="tabular-nums">{formatPaise(l.lineTotalPaise)}</span>
                  </div>
                  <div className="flex justify-between text-[10px] text-slate-500">
                    <span>
                      {isGen && l.batchNumberSnapshot === 'GENERAL'
                        ? 'General stock'
                        : `B:${l.batchNumberSnapshot}`}{' '}
                      Exp:{expText}
                    </span>
                    <span className="tabular-nums">
                      {l.quantity} × {formatPaise(l.unitPricePaise, false)} ({l.gstPercent}% GST)
                    </span>
                  </div>
                </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b-2 border-slate-300 text-slate-600 font-bold uppercase">
                    <th className="py-2.5 px-2">#</th>
                    <th className="py-2.5 px-2">Item Description</th>
                    <th className="py-2.5 px-2">Batch</th>
                    <th className="py-2.5 px-2">Exp</th>
                    <th className="py-2.5 px-2 text-center">Qty</th>
                    <th className="py-2.5 px-2 text-right">MRP (₹)</th>
                    <th className="py-2.5 px-2 text-center">GST %</th>
                    <th className="py-2.5 px-2 text-right">GST (₹)</th>
                    <th className="py-2.5 px-2 text-right">Total (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {sale.lines.map((l, idx) => {
                    const isGen = l.productTypeSnapshot === 'general';
                    const expText = formatExpiryDisplay(l.expiryDateSnapshot);
                    const batchText =
                      isGen && l.batchNumberSnapshot === 'GENERAL'
                        ? 'General stock'
                        : l.batchNumberSnapshot;
                    return (
                    <tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2.5 px-2 text-slate-400">{idx + 1}</td>
                      <td className="py-2.5 px-2 font-semibold text-slate-900">
                        <div>
                          {l.productNameSnapshot}
                          {!isGen && l.strengthSnapshot && (
                            <span className="text-slate-500 font-normal ml-1">
                              ({l.strengthSnapshot})
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-medium text-slate-500">
                          {isGen
                            ? `General Item${l.categoryNameSnapshot ? ` · ${l.categoryNameSnapshot}` : ''}`
                            : 'Medicine'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 font-mono">{batchText}</td>
                      <td className="py-2.5 px-2 tabular-nums">{expText}</td>
                      <td className="py-2.5 px-2 text-center font-bold tabular-nums">
                        {l.quantity}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        {formatPaise(l.unitPricePaise, false)}
                      </td>
                      <td className="py-2.5 px-2 text-center tabular-nums">{l.gstPercent}%</td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        {formatPaise(l.gstPaise, false)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-bold tabular-nums">
                        {formatPaise(l.lineTotalPaise, false)}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Grand Totals & Split Tenders Block */}
          <div
            className={`pt-4 border-t border-slate-200 gap-4 text-xs ${
              printFormat === 'thermal80'
                ? 'space-y-3'
                : 'flex flex-col sm:flex-row justify-between'
            }`}
          >
            <div className="space-y-1 text-slate-600">
              <div>
                Payment Mode: <strong className="uppercase">{sale.paymentMode}</strong>
              </div>
              {sale.paymentComponents && sale.paymentComponents.length > 0 && (
                <div className="space-y-0.5 text-[11px]">
                  {sale.paymentComponents.map((c, idx) => (
                    <div key={`${c.mode}_${idx}`}>
                      <span className="uppercase font-semibold">{c.mode}:</span>{' '}
                      <span className="tabular-nums font-bold">{formatPaise(c.amountPaise)}</span>
                      {c.reference ? ` (Ref: ${c.reference})` : ''}
                    </div>
                  ))}
                </div>
              )}
              <div>
                Collected at checkout: <strong className="tabular-nums text-emerald-700">{formatPaise(collectedPaise)}</strong>
              </div>
              {creditRemainingPaise > 0 && (
                <div>
                  Udhar Credit Due:{' '}
                  <strong className="tabular-nums text-amber-700">
                    {formatPaise(creditRemainingPaise)}
                  </strong>
                </div>
              )}
              {sale.changePaise > 0 && (
                <div>
                  Change Returned:{' '}
                  <strong className="tabular-nums text-teal-800">
                    {formatPaise(sale.changePaise)}
                  </strong>
                </div>
              )}
              {sale.status === 'cancelled' && (
                <div className="text-red-700 font-semibold pt-2">
                  Cancelled: {sale.cancelReason} (
                  {new Date(sale.cancelledAt || '').toLocaleString('en-IN')})
                </div>
              )}
            </div>

            <div className={`${printFormat === 'thermal80' ? 'w-full' : 'w-full sm:w-64'} space-y-1.5 text-right`}>
              <div className="flex justify-between">
                <span className="text-slate-500">Subtotal:</span>
                <span className="tabular-nums font-semibold">{formatPaise(sale.subtotalPaise)}</span>
              </div>
              {sale.discountPaise > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Discount:</span>
                  <span className="tabular-nums font-semibold">
                    -{formatPaise(sale.discountPaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-slate-500 text-[11px]">
                <span>Total GST Included:</span>
                <span className="tabular-nums font-semibold">{formatPaise(sale.gstPaise)}</span>
              </div>
              {sale.roundOffPaise !== 0 && (
                <div className="flex justify-between text-slate-500 text-[11px]">
                  <span>Round-off:</span>
                  <span className="tabular-nums font-semibold">
                    {sale.roundOffPaise > 0 ? '+' : ''}
                    {formatPaise(sale.roundOffPaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between items-baseline pt-2 border-t-2 border-slate-900 text-sm font-bold text-slate-900">
                <span>Total Payable:</span>
                <span className="text-lg text-teal-800 tabular-nums">
                  {formatPaise(sale.totalPaise)}
                </span>
              </div>
            </div>
          </div>

          {/* Footer Terms */}
          <div className="pt-4 border-t border-slate-200 text-center text-[10px] text-slate-400 space-y-0.5">
            <p>
              {branding.termsAndConditions ||
                'Subject to Medical Zen terms · Medicines once sold cannot be taken back without original bill'}
            </p>
            <p>
              {branding.footerNote ||
                `This is a computer-generated tax invoice issued by ${currentPharmacy?.name}`}
            </p>
          </div>
        </div>
      </div>

      {/* Print Preview & ESC/POS Modal */}
      <PrintPreviewModal
        open={isPrintPreviewOpen}
        onClose={() => setIsPrintPreviewOpen(false)}
        document={buildPrintDocumentFromSale(sale, currentPharmacy, window.location.origin)}
        pharmacy={currentPharmacy}
        defaultFormat={printFormat}
        onExportPdf={handleExportPdf}
      />

      {/* Sales Return Modal */}
      <AccessibleDialog
        open={isReturnOpen}
        onClose={() => !isSubmittingReturn && setIsReturnOpen(false)}
        title={`Record Sales Return · #${sale.invoiceNumber}`}
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-4 text-xs">

            <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-[11px]">
              Returned lines enter <strong>Pending Inspection</strong> and will not increase saleable shelf stock until inspected by the Pharmacy Owner.
            </div>

            {returnError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium">
                {returnError}
              </div>
            )}

            <form onSubmit={handleSubmitReturn} className="space-y-4">
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {sale.lines.map((line) => {
                  const key = `${line.productId}::${line.batchId}`;
                  const allowance = returnAllowances[key];
                  const remaining = allowance?.remainingQty ?? 0;
                  const qty = returnQuantities[key] || 0;
                  const disp = returnDispositions[key] || 'restockable';

                  return (
                    <div
                      key={key}
                      className="p-3 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                    >
                      <div className="sm:col-span-6 min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          {line.productNameSnapshot}
                          {line.productTypeSnapshot !== 'general' && line.strengthSnapshot
                            ? ` (${line.strengthSnapshot})`
                            : ''}
                          <span className="ml-1.5 text-[10px] font-medium text-slate-500">
                            {line.productTypeSnapshot === 'general' ? 'General Item' : 'Medicine'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {line.productTypeSnapshot === 'general' && line.batchNumberSnapshot === 'GENERAL'
                            ? 'General stock'
                            : `Batch ${line.batchNumberSnapshot}`}{' '}
                          · Sold {line.quantity} · Remaining {remaining}
                        </div>
                      </div>
                      <div className="sm:col-span-2">
                        <input
                          type="number"
                          aria-label={`Return qty for ${line.productNameSnapshot}`}
                          min={0}
                          max={remaining}
                          disabled={remaining === 0}
                          value={qty}
                          onChange={(e) => {
                            const val = Math.max(
                              0,
                              Math.min(remaining, parseInt(e.target.value, 10) || 0)
                            );
                            setReturnQuantities((prev) => ({ ...prev, [key]: val }));
                          }}
                          className="w-full p-2 bg-white border border-slate-300 rounded-lg text-center font-bold tabular-nums"
                        />
                      </div>
                      <div className="sm:col-span-4">
                        <select
                          aria-label={`Disposition for ${line.productNameSnapshot}`}
                          disabled={qty === 0}
                          value={disp}
                          onChange={(e) =>
                            setReturnDispositions((prev) => ({
                              ...prev,
                              [key]: e.target.value as ReturnDisposition,
                            }))
                          }
                          className="w-full p-2 bg-white border border-slate-300 rounded-lg"
                        >
                          <option value="restockable">Restockable</option>
                          <option value="quarantined">Quarantine</option>
                          <option value="written_off">Write Off</option>
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>

              {returnProration && returnProration.valid && (
                <div className="p-2.5 bg-teal-50 border border-teal-200 rounded-xl font-semibold text-teal-950">
                  Prorated Credit Note Value: {formatPaise(returnProration.totalPaise)} (GST Adj:{' '}
                  {formatPaise(returnProration.taxAdjustedPaise)})
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="inv-ret-mode" className="block font-semibold text-slate-700 mb-1">
                    Refund Mode
                  </label>
                  <select
                    id="inv-ret-mode"
                    value={refundMode}
                    onChange={(e) => setRefundMode(e.target.value as ReturnRefundMode)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                  >
                    <option value="cash">Cash Refund</option>
                    <option value="upi">UPI Refund</option>
                    <option value="card">Card Reversal</option>
                    <option value="credit_adjustment">Customer Udhar Adjustment</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="inv-ret-reason" className="block font-semibold text-slate-700 mb-1">
                    Return Reason *
                  </label>
                  <input
                    id="inv-ret-reason"
                    type="text"
                    required
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                    placeholder="e.g. Unopened strip returned"
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSubmittingReturn}
                  onClick={() => setIsReturnOpen(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingReturn || !returnProration?.valid}
                  className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
                >
                  {isSubmittingReturn ? 'Processing Return...' : 'Create Sales Return'}
                </button>
              </div>
            </form>
          </div>
      </AccessibleDialog>
    </div>
  );
};
