import React from 'react';
import { Purchase, Supplier } from '../../types/pharmacy.ts';
import { formatExpiryDisplay, formatPaise } from '../../domain/rules.ts';
import { ArrowRightCircle, Edit3, RotateCcw, X } from 'lucide-react';

interface PurchaseDetailModalProps {
  purchase: Purchase | null;
  supplier: Supplier | null;
  canManage: boolean;
  onClose: () => void;
  onEditDraft?: (purchase: Purchase) => void;
  onConvertDraftToGrn?: (purchase: Purchase) => void;
  onCreateReturn?: (purchase: Purchase) => void;
}

const ITC_LABELS: Record<string, string> = {
  eligible: 'Eligible ITC',
  pending_gstr2b: 'Pending GSTR-2B Match',
  blocked_17_5: 'Blocked u/s 17(5)',
  ineligible: 'Ineligible (Unregistered / Exempt)',
};

export const PurchaseDetailModal: React.FC<PurchaseDetailModalProps> = ({
  purchase,
  supplier,
  canManage,
  onClose,
  onEditDraft,
  onConvertDraftToGrn,
  onCreateReturn,
}) => {
  if (!purchase) return null;

  const isPosted = purchase.status === 'posted';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="purchase-detail-title"
        className="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 my-auto overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 bg-slate-900 text-white">
          <div>
            <h3 id="purchase-detail-title" className="text-sm font-semibold">
              {isPosted ? 'Posted GRN / Inward Invoice' : 'Draft Purchase Order'} ·{' '}
              {purchase.grnNumber || purchase.poNumber || purchase.purchaseId}
            </h3>
            <p className="text-[11px] text-slate-300 mt-0.5">
              {purchase.supplierName}
              {purchase.supplierGstin ? ` · GSTIN ${purchase.supplierGstin}` : ''}
              {supplier?.supplierCode ? ` · ${supplier.supplierCode}` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close purchase details"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-white p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 text-xs max-h-[82vh] overflow-y-auto">
          {/* Metadata grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-[11px] text-slate-500">PO / GRN Reference</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {purchase.poNumber || '—'}
              </div>
              {purchase.grnNumber && (
                <div className="font-mono text-[11px] text-teal-800">{purchase.grnNumber}</div>
              )}
            </div>
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-[11px] text-slate-500">Supplier Invoice</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {purchase.supplierInvoiceNo || 'Pending'}
              </div>
              <div className="font-mono text-[11px] text-slate-500">
                Inv Date: {purchase.purchaseDate}
              </div>
            </div>
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-[11px] text-slate-500">Receiving &amp; Due Date</div>
              <div className="font-mono font-bold text-slate-900 mt-0.5">
                {isPosted ? `GRN ${purchase.receivedDate || purchase.purchaseDate}` : 'Not received yet'}
              </div>
              <div className="font-mono text-[11px] text-slate-500">
                Due: {purchase.dueDate || purchase.purchaseDate} ({purchase.paymentTermsDays ?? 0}d)
              </div>
            </div>
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-[11px] text-slate-500">Tax &amp; ITC Status</div>
              <div className="font-semibold text-slate-900 mt-0.5">
                {purchase.supplyType === 'inter_state' ? 'Inter-State (IGST)' : 'Intra-State (CGST+SGST)'}
              </div>
              <div className="text-[11px] text-slate-600">
                {ITC_LABELS[purchase.itcEligibility || 'ineligible']}
              </div>
            </div>
          </div>

          {purchase.notes && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-700">
              <span className="font-semibold text-slate-900">Notes: </span>
              {purchase.notes}
            </div>
          )}

          {purchase.expiredExceptionReason && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-900">
              <span className="font-semibold">Expired Batch Exception Reason: </span>
              {purchase.expiredExceptionReason}
            </div>
          )}

          {/* Lines Table */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold">
                  <th className="py-2.5 px-3">Medicine</th>
                  <th className="py-2.5 px-3">Batch / Exp</th>
                  <th className="py-2.5 px-3 text-right">Paid + Free</th>
                  <th className="py-2.5 px-3 text-right">Rate / Eff. Cost</th>
                  <th className="py-2.5 px-3 text-right">Taxable</th>
                  <th className="py-2.5 px-3 text-right">GST</th>
                  <th className="py-2.5 px-3 text-right">Line Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchase.lines.map((line, i) => (
                  <tr key={`${line.productId}_${line.batchNumber}_${i}`}>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">
                      {line.productNameSnapshot}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700">
                      <div>{line.batchNumber}</div>
                      <div className="text-[11px] text-slate-500">
                        Exp {formatExpiryDisplay(line.expiryDate)}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      <span className="font-semibold text-slate-900">{line.quantity}</span>
                      {(line.freeQuantity ?? 0) > 0 && (
                        <span className="text-emerald-700 font-semibold"> +{line.freeQuantity} free</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      <div>{formatPaise(line.purchasePricePaise)}</div>
                      {line.effectiveUnitCostPaise && (
                        <div className="text-[11px] text-slate-500">
                          Eff: {formatPaise(line.effectiveUnitCostPaise)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-slate-700">
                      {formatPaise(line.taxablePaise ?? line.lineTotalPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-slate-700">
                      <div>{formatPaise(line.gstPaise ?? 0)}</div>
                      <div className="text-[11px] text-slate-400">{line.gstPercent ?? 0}%</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold tabular-nums text-slate-900">
                      {formatPaise(line.lineTotalPaise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 bg-slate-900 text-white rounded-xl">
            <div>
              <div className="text-[11px] text-slate-400">Taxable Value</div>
              <div className="font-bold tabular-nums text-sm">
                {formatPaise(purchase.taxablePaise ?? purchase.totalPaise)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">Discounts</div>
              <div className="font-bold tabular-nums text-sm">
                {formatPaise(purchase.discountPaise ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">
                {purchase.supplyType === 'inter_state' ? 'IGST' : 'CGST + SGST'}
              </div>
              <div className="font-bold tabular-nums text-sm">
                {formatPaise(purchase.gstPaise ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">Eligible ITC</div>
              <div className="font-bold tabular-nums text-sm text-emerald-300">
                {formatPaise(purchase.itcEligiblePaise ?? 0)}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[11px] text-slate-400">Invoice Total</div>
              <div className="font-bold tabular-nums text-lg text-teal-300">
                {formatPaise(purchase.totalPaise)}
              </div>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 min-h-[40px]"
            >
              Close
            </button>
            {!isPosted && canManage && onEditDraft && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEditDraft(purchase);
                }}
                className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-800 hover:bg-slate-50 font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Draft PO</span>
              </button>
            )}
            {!isPosted && canManage && onConvertDraftToGrn && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onConvertDraftToGrn(purchase);
                }}
                className="px-4 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
              >
                <ArrowRightCircle className="w-4 h-4" />
                <span>Convert PO to GRN</span>
              </button>
            )}
            {isPosted && canManage && onCreateReturn && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onCreateReturn(purchase);
                }}
                className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Create Return / Debit Note</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
