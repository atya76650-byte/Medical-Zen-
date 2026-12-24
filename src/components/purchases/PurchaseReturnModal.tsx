import React, { useEffect, useMemo, useState } from 'react';
import {
  Batch,
  Purchase,
  ReturnRecord,
  ReturnRefundMode,
  Supplier,
} from '../../types/pharmacy.ts';
import { formatPaise, proratePurchaseReturnLines } from '../../domain/rules.ts';
import { AlertTriangle, X } from 'lucide-react';

interface PurchaseReturnModalProps {
  purchase: Purchase | null;
  supplier: Supplier | null;
  batches: Batch[];
  returns: ReturnRecord[];
  onClose: () => void;
  onSubmit: (payload: {
    type: 'purchase_return';
    referenceId: string;
    reason: string;
    refundMode: ReturnRefundMode;
    lines: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      unitPricePaise?: number;
    }>;
  }) => Promise<void>;
}

export const PurchaseReturnModal: React.FC<PurchaseReturnModalProps> = ({
  purchase,
  supplier,
  batches,
  returns,
  onClose,
  onSubmit,
}) => {
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [refundMode, setRefundMode] = useState<ReturnRefundMode>('credit_adjustment');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const priorReturnLines = useMemo(() => {
    if (!purchase) return [];
    return returns
      .filter((r) => r.type === 'purchase_return' && r.referenceId === purchase.purchaseId)
      .flatMap((r) => r.lines);
  }, [returns, purchase]);

  const lineRows = useMemo(() => {
    if (!purchase) return [];
    const priorQtyByKey = new Map<string, number>();
    for (const r of priorReturnLines) {
      const k = `${r.productId}::${(r.batchNumberSnapshot || r.batchId).trim().toUpperCase()}`;
      priorQtyByKey.set(k, (priorQtyByKey.get(k) || 0) + r.quantity);
    }

    const seen = new Set<string>();
    const rows: Array<{
      key: string;
      productId: string;
      productName: string;
      batchNumber: string;
      batchId: string | null;
      batchStatus: string;
      paidQty: number;
      freeQty: number;
      physicalQty: number;
      priorReturnedQty: number;
      remainingAllowance: number;
      onHandQty: number;
      maxReturnable: number;
      lineTotalPaise: number;
      gstPercent: number;
    }> = [];

    for (const pl of purchase.lines) {
      const normBatch = pl.batchNumber.trim().toUpperCase();
      const key = `${pl.productId}::${normBatch}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const matchingPurchaseLines = purchase.lines.filter(
        (x) => x.productId === pl.productId && x.batchNumber.trim().toUpperCase() === normBatch
      );
      const paidQty = matchingPurchaseLines.reduce((s, x) => s + x.quantity, 0);
      const freeQty = matchingPurchaseLines.reduce((s, x) => s + (x.freeQuantity ?? 0), 0);
      const physicalQty = paidQty + freeQty;
      const lineTotalPaise = matchingPurchaseLines.reduce((s, x) => s + x.lineTotalPaise, 0);
      const priorReturnedQty = priorQtyByKey.get(key) || 0;
      const remainingAllowance = Math.max(0, physicalQty - priorReturnedQty);

      const batch = batches.find(
        (b) =>
          b.productId === pl.productId && b.batchNumber.trim().toUpperCase() === normBatch
      );
      const onHandQty = batch ? batch.quantityOnHand : 0;
      const maxReturnable =
        batch && batch.status === 'active' ? Math.min(remainingAllowance, onHandQty) : 0;

      rows.push({
        key,
        productId: pl.productId,
        productName: pl.productNameSnapshot,
        batchNumber: pl.batchNumber,
        batchId: batch?.batchId || null,
        batchStatus: batch?.status || 'missing',
        paidQty,
        freeQty,
        physicalQty,
        priorReturnedQty,
        remainingAllowance,
        onHandQty,
        maxReturnable,
        lineTotalPaise,
        gstPercent: pl.gstPercent ?? 0,
      });
    }
    return rows;
  }, [purchase, batches, priorReturnLines]);

  useEffect(() => {
    if (!purchase) return;
    const init: Record<string, number> = {};
    for (const row of lineRows) {
      init[row.key] = 0;
    }
    setReturnQuantities(init);
    setRefundMode('credit_adjustment');
    setReason('');
    setError(null);
  }, [purchase?.purchaseId]);

  const preview = useMemo(() => {
    if (!purchase) return null;
    const requested = lineRows
      .filter((r) => (returnQuantities[r.key] || 0) > 0 && r.batchId)
      .map((r) => ({
        productId: r.productId,
        batchId: r.batchId!,
        batchNumber: r.batchNumber,
        quantity: returnQuantities[r.key] || 0,
      }));
    if (requested.length === 0) return null;

    const batchOnHandById: Record<string, number> = {};
    for (const r of lineRows) {
      if (r.batchId) batchOnHandById[r.batchId] = r.onHandQty;
    }

    try {
      return {
        ok: true as const,
        data: proratePurchaseReturnLines({
          purchaseLines: purchase.lines,
          requestedLines: requested,
          priorReturnLines,
          batchOnHandById,
          itcEligibleOnPurchase: purchase.itcEligibility === 'eligible',
        }),
      };
    } catch (err: any) {
      return { ok: false as const, error: err?.message || 'Invalid return quantity' };
    }
  }, [purchase, lineRows, returnQuantities, priorReturnLines]);

  if (!purchase) return null;

  const creditExceedsPayable =
    refundMode === 'credit_adjustment' &&
    Boolean(supplier) &&
    preview?.ok &&
    preview.data.totalPaise > (supplier?.payableBalancePaise ?? 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!preview || !preview.ok) {
      setError(preview && !preview.ok ? preview.error : 'Select at least 1 unit to return.');
      return;
    }
    if (reason.trim().length < 3) {
      setError('Return reason must be at least 3 characters.');
      return;
    }
    if (creditExceedsPayable && supplier) {
      setError(
        `Debit note (${formatPaise(preview.data.totalPaise)}) exceeds supplier payable (${formatPaise(
          supplier.payableBalancePaise
        )}). Choose Cash/UPI/Card refund or adjust return quantity.`
      );
      return;
    }

    const lines = lineRows
      .filter((r) => (returnQuantities[r.key] || 0) > 0 && r.batchId)
      .map((r) => ({
        productId: r.productId,
        batchId: r.batchId!,
        quantity: returnQuantities[r.key] || 0,
      }));

    setIsSaving(true);
    try {
      await onSubmit({
        type: 'purchase_return',
        referenceId: purchase.purchaseId,
        reason: reason.trim(),
        refundMode,
        lines,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to create purchase return.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="purchase-return-modal-title"
        className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 my-auto overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 bg-slate-900 text-white">
          <div>
            <h3 id="purchase-return-modal-title" className="text-sm font-semibold">
              Purchase Return &amp; Debit Note · {purchase.grnNumber || purchase.supplierInvoiceNo}
            </h3>
            <p className="text-[11px] text-slate-300 mt-0.5">
              {purchase.supplierName} · Inv {purchase.supplierInvoiceNo}
              {supplier ? ` · Payable ${formatPaise(supplier.payableBalancePaise)}` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close purchase return modal"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-white p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4 text-xs max-h-[82vh] overflow-y-auto">

          <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
            {lineRows.map((row) => {
              const qty = returnQuantities[row.key] || 0;
              return (
                <div
                  key={row.key}
                  className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-slate-900 truncate">{row.productName}</div>
                    <div className="text-[11px] text-slate-600">
                      <span className="font-mono">Batch {row.batchNumber}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>
                        Received {row.paidQty}
                        {row.freeQty > 0 ? ` + ${row.freeQty} free` : ''} ({row.physicalQty} units)
                      </span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>On hand: {row.onHandQty}</span>
                      {row.priorReturnedQty > 0 && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="text-amber-700">Returned: {row.priorReturnedQty}</span>
                        </>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums">
                      Invoice Line: {formatPaise(row.lineTotalPaise)} · GST {row.gstPercent}% · Max returnable:{' '}
                      <strong>{row.maxReturnable}</strong>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <label
                      htmlFor={`ret-qty-${row.key}`}
                      className="text-[11px] font-semibold text-slate-600"
                    >
                      Return Qty
                    </label>
                    <input
                      id={`ret-qty-${row.key}`}
                      type="number"
                      min={0}
                      max={row.maxReturnable}
                      disabled={row.maxReturnable <= 0}
                      value={qty}
                      onChange={(e) => {
                        const nextVal = Math.max(
                          0,
                          Math.min(row.maxReturnable, parseInt(e.target.value, 10) || 0)
                        );
                        setReturnQuantities((prev) => ({ ...prev, [row.key]: nextVal }));
                      }}
                      className="w-20 p-2 bg-white border border-slate-300 rounded-lg text-center font-bold tabular-nums disabled:bg-slate-100"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {preview?.ok && (
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 grid grid-cols-3 gap-3">
              <div>
                <div className="text-[11px] text-slate-500">Debit Note Value</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">
                  {formatPaise(preview.data.totalPaise)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Tax Adjustment</div>
                <div className="text-sm font-bold text-slate-900 tabular-nums">
                  {formatPaise(preview.data.taxAdjustedPaise)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">ITC Reversal</div>
                <div className="text-sm font-bold text-amber-700 tabular-nums">
                  {formatPaise(preview.data.itcReversalPaise)}
                </div>
              </div>
            </div>
          )}

          {creditExceedsPayable && supplier && preview?.ok && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Debit note total ({formatPaise(preview.data.totalPaise)}) exceeds remaining payable (
                {formatPaise(supplier.payableBalancePaise)}). Switch settlement mode to Cash, UPI, or Card refund.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="return-settlement-mode" className="block font-semibold text-slate-700 mb-1">
                Settlement Mode *
              </label>
              <select
                id="return-settlement-mode"
                value={refundMode}
                onChange={(e) => setRefundMode(e.target.value as ReturnRefundMode)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              >
                <option value="credit_adjustment">Debit Note / Adjust Payable</option>
                <option value="cash">Cash Refund from Supplier</option>
                <option value="upi">UPI Refund</option>
                <option value="card">Card / Bank Refund</option>
              </select>
            </div>
            <div>
              <label htmlFor="return-reason-input" className="block font-semibold text-slate-700 mb-1">
                Return Reason *
              </label>
              <input
                id="return-reason-input"
                type="text"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Damaged strips / near-expiry return"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
          </div>

          {error && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || !preview?.ok}
              className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
            >
              {isSaving ? 'Issuing Debit Note...' : 'Confirm Return & Issue Debit Note'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
