import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ClipboardEdit, Plus, RotateCcw, X } from 'lucide-react';
import type { GeneralItem, ReturnRefundMode } from '../../types/pharmacy.ts';
import { validateGeneralStockAdjustment } from '../../domain/generalItems.ts';

export type GeneralStockModalMode = 'restock' | 'adjustment' | 'return';

interface GeneralStockModalProps {
  open: boolean;
  mode: GeneralStockModalMode;
  item: GeneralItem | null;
  onClose: () => void;
  onRestock: (params: {
    itemId: string;
    quantity: number;
    reason: string;
    batchNumber?: string | null;
    expiryDate?: string | null;
  }) => Promise<void>;
  onAdjust: (params: {
    itemId: string;
    adjustedQuantity: number;
    reason: string;
  }) => Promise<void>;
  onReturn: (params: {
    itemId: string;
    quantity: number;
    saleId: string | null;
    refundMode: ReturnRefundMode;
    reason: string;
    idempotencyKey: string;
  }) => Promise<void>;
}

function makeKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export const GeneralStockModal: React.FC<GeneralStockModalProps> = ({
  open,
  mode,
  item,
  onClose,
  onRestock,
  onAdjust,
  onReturn,
}) => {
  const [quantityInput, setQuantityInput] = useState('');
  const [reason, setReason] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [saleId, setSaleId] = useState('');
  const [refundMode, setRefundMode] = useState<ReturnRefundMode>('cash');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submittingRef = useRef(false);

  useEffect(() => {
    if (!open || !item) return;
    submittingRef.current = false;
    setError(null);
    setSaving(false);
    setIdempotencyKey(makeKey());
    setReason('');
    setSaleId('');
    setRefundMode('cash');
    setBatchNumber(item.batchNumber || '');
    setExpiryDate(item.expiryDate ? item.expiryDate.slice(0, 10) : '');
    setQuantityInput(mode === 'adjustment' ? String(item.currentStockQty ?? 0) : '');
  }, [open, mode, item]);

  if (!open || !item) return null;

  const currentQty = Math.max(0, Number(item.currentStockQty) || 0);
  const parsedQty = Number(quantityInput.trim());
  const adjustDelta =
    mode === 'adjustment' && quantityInput.trim() && Number.isInteger(parsedQty)
      ? parsedQty - currentQty
      : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setError(null);

    if (!quantityInput.trim() || !Number.isInteger(parsedQty)) {
      setError('Enter a valid whole number quantity.');
      return;
    }

    if (mode === 'restock' && parsedQty <= 0) {
      setError('Restock quantity must be at least 1.');
      return;
    }
    if (mode === 'return' && (parsedQty <= 0 || reason.trim().length < 3)) {
      setError('Enter a positive return quantity and a clear reason (at least 3 characters).');
      return;
    }
    if (mode === 'adjustment') {
      const check = validateGeneralStockAdjustment({
        currentQuantity: currentQty,
        adjustedQuantity: parsedQty,
        reason,
      });
      if (!check.valid) {
        setError(check.error || 'Invalid stock adjustment.');
        return;
      }
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      if (mode === 'restock') {
        await onRestock({
          itemId: item.itemId,
          quantity: parsedQty,
          reason: reason.trim() || 'Stock replenished',
          batchNumber: item.trackBatchExpiry ? batchNumber.trim() || null : undefined,
          expiryDate: item.trackBatchExpiry ? expiryDate.trim() || null : undefined,
        });
      } else if (mode === 'adjustment') {
        await onAdjust({
          itemId: item.itemId,
          adjustedQuantity: parsedQty,
          reason: reason.trim(),
        });
      } else {
        await onReturn({
          itemId: item.itemId,
          quantity: parsedQty,
          saleId: saleId.trim() || null,
          refundMode,
          reason: reason.trim(),
          idempotencyKey: idempotencyKey || makeKey(),
        });
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Unable to update stock. Please try again.');
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const title =
    mode === 'restock'
      ? 'Restock General Item'
      : mode === 'adjustment'
        ? 'Adjust Stock Count'
        : 'Record Customer Return';

  const Icon = mode === 'restock' ? Plus : mode === 'adjustment' ? ClipboardEdit : RotateCcw;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="bg-white rounded-t-3xl sm:rounded-2xl border border-slate-200 shadow-xl w-full max-w-md max-h-[92dvh] flex flex-col overflow-hidden pb-safe sm:pb-0">
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <span className="w-10 h-1 rounded-full bg-slate-300" aria-hidden="true" />
        </div>

        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center">
              <Icon className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">{title}</h2>
              <p className="text-[11px] text-slate-500 truncate max-w-[230px]">
                {item.name} · Current: {currentQty} {item.unit}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-xl"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-5 space-y-4 text-xs overflow-y-auto">

          <div>
            <label className="block font-semibold text-slate-700 mb-1" htmlFor="gs-qty">
              {mode === 'restock'
                ? `Quantity to Add (${item.unit})`
                : mode === 'adjustment'
                  ? `New Physical Count (${item.unit})`
                  : `Quantity Returned (${item.unit})`}
            </label>
            <input
              id="gs-qty"
              type="number"
              min={mode === 'adjustment' ? 0 : 1}
              step={1}
              inputMode="numeric"
              required
              autoFocus
              value={quantityInput}
              onChange={(e) => setQuantityInput(e.target.value)}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
            {mode === 'adjustment' && adjustDelta !== null && (
              <p
                className={`text-[11px] font-semibold mt-1 tabular-nums ${
                  adjustDelta > 0
                    ? 'text-emerald-700'
                    : adjustDelta < 0
                      ? 'text-red-700'
                      : 'text-slate-500'
                }`}
              >
                Change: {adjustDelta > 0 ? `+${adjustDelta}` : adjustDelta} {item.unit}
              </p>
            )}
          </div>

          {mode === 'restock' && item.trackBatchExpiry && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gs-batch">
                  Batch # (optional)
                </label>
                <input
                  id="gs-batch"
                  type="text"
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gs-exp">
                  Expiry (optional)
                </label>
                <input
                  id="gs-exp"
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
            </div>
          )}

          {mode === 'return' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gs-refund">
                  Refund Mode
                </label>
                <select
                  id="gs-refund"
                  value={refundMode}
                  onChange={(e) => setRefundMode(e.target.value as ReturnRefundMode)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                  <option value="credit_adjustment">Credit Adjustment</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gs-sale">
                  Invoice / Sale ID (optional)
                </label>
                <input
                  id="gs-sale"
                  type="text"
                  value={saleId}
                  onChange={(e) => setSaleId(e.target.value)}
                  placeholder="Reference ID"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block font-semibold text-slate-700 mb-1" htmlFor="gs-reason">
              {mode === 'restock' ? 'Notes / Reference (optional)' : 'Reason (required)'}
            </label>
            <textarea
              id="gs-reason"
              rows={2}
              required={mode !== 'restock'}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                mode === 'restock'
                  ? 'e.g. Supplier delivery invoice #45'
                  : mode === 'adjustment'
                    ? 'e.g. Physical count variance / damaged pack'
                    : 'e.g. Unopened item returned by customer'
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 font-medium flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
            >
              {saving
                ? 'Saving...'
                : mode === 'restock'
                  ? 'Add Stock'
                  : mode === 'adjustment'
                    ? 'Save Adjustment'
                    : 'Record Return'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
