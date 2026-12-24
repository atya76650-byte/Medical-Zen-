import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { usePharmacy } from '../services/store.tsx';
import { formatPaise, formatExpiryDisplay } from '../domain/rules.ts';
import { SharedInvoiceData } from '../types/pharmacy.ts';
import { buildSharedInvoicePdfContent, downloadPdfFile } from '../lib/pdfExport.ts';
import { Printer, AlertCircle, ShieldCheck, Download } from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';

export const PublicSharePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const { getSharedInvoiceAsync } = usePharmacy();
  const { t } = useI18n();
  const [invoiceData, setInvoiceData] = useState<SharedInvoiceData | null>(null);
  const [isChecking, setIsChecking] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [serviceUnavailable, setServiceUnavailable] = useState(false);
  const [retryCounter, setRetryCounter] = useState(0);
  const [formatMode, setFormatMode] = useState<'a4' | 'thermal80'>('a4');

  useEffect(() => {
    let metaRobots = document.querySelector('meta[name="robots"]');
    if (!metaRobots) {
      metaRobots = document.createElement('meta');
      metaRobots.setAttribute('name', 'robots');
      document.head.appendChild(metaRobots);
    }
    metaRobots.setAttribute('content', 'noindex, nofollow');

    let metaReferrer = document.querySelector('meta[name="referrer"]');
    if (!metaReferrer) {
      metaReferrer = document.createElement('meta');
      metaReferrer.setAttribute('name', 'referrer');
      document.head.appendChild(metaReferrer);
    }
    metaReferrer.setAttribute('content', 'no-referrer');

    let cancelled = false;
    const loadInvoice = async () => {
      if (!token) {
        setInvoiceData(null);
        setIsChecking(false);
        return;
      }
      setIsChecking(true);
      setFetchError(null);
      setServiceUnavailable(false);
      try {
        const data = await getSharedInvoiceAsync(token);
        if (!cancelled) {
          setInvoiceData(data);
          if (data?.invoiceBranding?.defaultPrintFormat === 'thermal80') {
            setFormatMode('thermal80');
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          const code = String(err?.code || '').toLowerCase();
          const msg = String(err?.message || '').toLowerCase();
          if (
            code.includes('not-found') ||
            code.includes('permission-denied') ||
            msg.includes('no longer active') ||
            msg.includes('expired') ||
            msg.includes('invalid')
          ) {
            setInvoiceData(null);
          } else if (
            code === 'unavailable' ||
            code.includes('unavailable') ||
            msg.includes('temporarily unavailable') ||
            msg.includes('not active')
          ) {
            setServiceUnavailable(true);
            setFetchError(
              err?.message ||
                'Shared invoice links are temporarily unavailable. Please request a printed or PDF copy directly from the pharmacy.'
            );
          } else {
            setServiceUnavailable(false);
            setFetchError(err?.message || 'Unable to load invoice right now. Please try again.');
          }
        }
      } finally {
        if (!cancelled) {
          setIsChecking(false);
        }
      }
    };

    void loadInvoice();
    return () => {
      cancelled = true;
    };
  }, [token, getSharedInvoiceAsync, retryCounter]);

  if (isChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50 text-xs text-slate-500">
        Loading shared tax invoice...
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50">
        <div className="w-full max-w-sm bg-white rounded-2xl shadow-md p-6 text-center space-y-3 border border-slate-200">
          <div className="w-12 h-12 bg-amber-50 text-amber-600 rounded-full flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-slate-900">
            {serviceUnavailable ? 'Shared Invoice Unavailable' : 'Unable to load invoice'}
          </h2>
          <p className="text-xs text-slate-500">{fetchError}</p>
          {!serviceUnavailable && (
            <button
              type="button"
              onClick={() => setRetryCounter((n) => n + 1)}
              className="w-full py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl min-h-[40px]"
            >
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!invoiceData) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-50">
        <div className="w-full max-w-sm bg-white rounded-2xl shadow-md p-6 text-center space-y-3 border border-slate-200">
          <div className="w-12 h-12 bg-slate-100 text-slate-400 rounded-full flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-slate-900">Link Inactive</h2>
          <p className="text-xs text-slate-500">
            This invoice share link has expired, been revoked, or is no longer active.
          </p>
        </div>
      </div>
    );
  }

  const isCancelled = invoiceData.status === 'cancelled';
  const branding = invoiceData.invoiceBranding || {};
  const showGstin = branding.showGstin !== false;
  const showDl = branding.showDrugLicence !== false;
  const collectedPaise = invoiceData.collectedPaise ?? invoiceData.amountPaidPaise;
  const creditDuePaise = invoiceData.creditDuePaise ?? 0;
  const paymentStatus =
    invoiceData.paymentStatus ||
    (isCancelled ? 'cancelled' : creditDuePaise > 0 ? (collectedPaise > 0 ? 'partial' : 'credit') : 'paid');

  const dateFormatted = new Date(invoiceData.date).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const handleExportPdf = () => {
    const { title, lines } = buildSharedInvoicePdfContent(invoiceData);
    downloadPdfFile(`${invoiceData.invoiceNumber.replace(/\//g, '-')}.pdf`, title, lines);
  };

  return (
    <div className="min-h-screen bg-slate-100 py-8 px-4 sm:px-6">
      <div className="max-w-2xl mx-auto space-y-4">
        {/* Top Controls */}
        <div className="no-print flex flex-wrap items-center justify-between gap-2 bg-white px-4 py-3 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-teal-800">
            <ShieldCheck className="w-4 h-4 text-teal-600" />
            <span>Verified Medical Zen Invoice</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center p-1 bg-slate-100 rounded-lg text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setFormatMode('a4')}
                className={`px-3 py-1.5 rounded-md min-h-[36px] ${
                  formatMode === 'a4' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                A4
              </button>
              <button
                type="button"
                onClick={() => setFormatMode('thermal80')}
                className={`px-3 py-1.5 rounded-md min-h-[36px] ${
                  formatMode === 'thermal80'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                80mm
              </button>
            </div>
            <button
              type="button"
              onClick={handleExportPdf}
              className="px-3.5 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px]"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('common.exportPdf')}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[44px]"
            >
              <Printer className="w-4 h-4" />
              <span>{t('common.print')}</span>
            </button>
          </div>
        </div>

        {/* Invoice Document */}
        <div
          className={`print-area ${
            formatMode === 'thermal80' ? 'thermal-80mm mx-auto' : 'print-a4'
          } bg-white rounded-2xl border border-slate-200 shadow-md p-6 sm:p-8 space-y-6 relative overflow-hidden text-xs`}
        >
          {isCancelled && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-15 rotate-[-25deg]">
              <span className="text-7xl sm:text-8xl font-black text-red-600 tracking-widest border-8 border-red-600 px-6 py-3 rounded-3xl">
                CANCELLED
              </span>
            </div>
          )}

          {/* Header */}
          <div className="flex flex-col sm:flex-row justify-between items-start gap-4 pb-5 border-b border-slate-200">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-teal-700">
                Tax Invoice
              </span>
              <h1 className="text-xl font-bold text-slate-900 mt-0.5">
                {invoiceData.pharmacyName}
              </h1>
              {branding.tagline && (
                <div className="text-[11px] font-medium text-teal-800">{branding.tagline}</div>
              )}
              <p className="text-slate-600 text-[11px] max-w-sm mt-1">{invoiceData.address}</p>
              <div className="text-[11px] text-slate-500 mt-2 space-y-0.5">
                {showGstin && invoiceData.gstin && (
                  <div>
                    GSTIN: <strong>{invoiceData.gstin}</strong>
                  </div>
                )}
                {showDl && invoiceData.drugLicenceNo && (
                  <div>
                    D.L. No: <strong>{invoiceData.drugLicenceNo}</strong>
                  </div>
                )}
                <div>Phone: {invoiceData.phone}</div>
              </div>
              {branding.headerNote && (
                <div className="mt-2 text-[11px] italic text-slate-500">{branding.headerNote}</div>
              )}
            </div>

            <div className="text-left sm:text-right space-y-1">
              <div className="font-mono font-bold text-sm text-teal-800">
                #{invoiceData.invoiceNumber}
              </div>
              <div className="text-slate-500 text-[11px]">Date: {dateFormatted}</div>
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
              <div className="pt-1 text-[11px]">
                <span className="text-slate-500">Customer:</span>{' '}
                <strong className="text-slate-800">
                  {invoiceData.customerName || 'Walk-in Customer'}
                </strong>
                {invoiceData.customerPhoneMasked && (
                  <div className="text-slate-400 font-mono">{invoiceData.customerPhoneMasked}</div>
                )}
              </div>
              {invoiceData.shareExpiresAt && (
                <div className="text-[10px] text-slate-400">
                  Link valid until{' '}
                  {new Date(invoiceData.shareExpiresAt).toLocaleDateString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Items Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-300 text-slate-600 font-bold uppercase text-[11px]">
                  <th className="py-2 px-1">#</th>
                  <th className="py-2 px-2">Medicine</th>
                  <th className="py-2 px-2 font-mono">Batch</th>
                  <th className="py-2 px-2">Exp</th>
                  <th className="py-2 px-2 text-center">Qty</th>
                  <th className="py-2 px-2 text-right">Rate</th>
                  <th className="py-2 px-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoiceData.items.map((item, idx) => (
                  <tr key={idx}>
                    <td className="py-2.5 px-1 text-slate-400">{idx + 1}</td>
                    <td className="py-2.5 px-2 font-semibold text-slate-900">
                      {item.productName}{' '}
                      <span className="text-slate-500 font-normal">({item.strength})</span>
                    </td>
                    <td className="py-2.5 px-2 font-mono text-[11px]">{item.batchNumber}</td>
                    <td className="py-2.5 px-2 tabular-nums">
                      {formatExpiryDisplay(item.expiryDate)}
                    </td>
                    <td className="py-2.5 px-2 text-center font-bold tabular-nums">
                      {item.quantity}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums">
                      {formatPaise(item.unitPricePaise, false)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-bold tabular-nums">
                      {formatPaise(item.lineTotalPaise, false)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex flex-col sm:flex-row justify-between pt-4 border-t border-slate-200 gap-4">
            <div className="space-y-1 text-[11px] text-slate-500">
              <div>
                Payment Mode:{' '}
                <strong className="uppercase text-slate-700">{invoiceData.paymentMode}</strong>
              </div>
              {invoiceData.paymentComponents && invoiceData.paymentComponents.length > 0 && (
                <div className="space-y-0.5">
                  {invoiceData.paymentComponents.map((c, idx) => (
                    <div key={`${c.mode}_${idx}`}>
                      <span className="uppercase">{c.mode}:</span>{' '}
                      <strong className="tabular-nums text-slate-700">
                        {formatPaise(c.amountPaise)}
                      </strong>
                    </div>
                  ))}
                </div>
              )}
              <div>
                Collected:{' '}
                <strong className="tabular-nums text-emerald-700">
                  {formatPaise(collectedPaise)}
                </strong>
              </div>
              {creditDuePaise > 0 && (
                <div>
                  Udhar Credit Due:{' '}
                  <strong className="tabular-nums text-amber-700">
                    {formatPaise(creditDuePaise)}
                  </strong>
                </div>
              )}
              {invoiceData.changePaise > 0 && (
                <div>
                  Change Returned:{' '}
                  <strong className="tabular-nums text-teal-700">
                    {formatPaise(invoiceData.changePaise)}
                  </strong>
                </div>
              )}
            </div>

            <div className="w-full sm:w-56 space-y-1.5 text-right">
              <div className="flex justify-between">
                <span className="text-slate-500">Subtotal:</span>
                <span className="tabular-nums font-medium">
                  {formatPaise(invoiceData.subtotalPaise)}
                </span>
              </div>
              {invoiceData.discountPaise > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Discount:</span>
                  <span className="tabular-nums font-medium">
                    -{formatPaise(invoiceData.discountPaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-slate-400 text-[11px]">
                <span>GST Included:</span>
                <span className="tabular-nums font-medium">{formatPaise(invoiceData.gstPaise)}</span>
              </div>
              {invoiceData.roundOffPaise !== 0 && (
                <div className="flex justify-between text-slate-400 text-[11px]">
                  <span>Round-off:</span>
                  <span className="tabular-nums font-medium">
                    {invoiceData.roundOffPaise > 0 ? '+' : ''}
                    {formatPaise(invoiceData.roundOffPaise)}
                  </span>
                </div>
              )}
              <div className="flex justify-between items-baseline pt-2 border-t-2 border-slate-900 text-sm font-bold text-slate-900">
                <span>Invoice Total:</span>
                <span className="text-base text-teal-800 tabular-nums">
                  {formatPaise(invoiceData.totalPaise)}
                </span>
              </div>
            </div>
          </div>

          <div className="pt-6 border-t border-slate-200 text-center text-[10px] text-slate-400 space-y-0.5">
            {branding.termsAndConditions && <p>{branding.termsAndConditions}</p>}
            <p>
              {branding.footerNote ||
                `Subject to Medical Zen terms · Thank you for visiting ${invoiceData.pharmacyName}`}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
