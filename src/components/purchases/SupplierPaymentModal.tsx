import React, { useEffect, useState } from 'react';
import { LedgerPaymentMode, Purchase, Supplier } from '../../types/pharmacy.ts';
import { formatPaise, getKolkataDateString, parseRupeesToPaise } from '../../domain/rules.ts';
import { AlertTriangle, X } from 'lucide-react';

interface SupplierPaymentModalProps {
  supplier: Supplier | null;
  postedPurchases: Purchase[];
  onClose: () => void;
  onSubmit: (payload: {
    supplierId: string;
    purchaseId?: string | null;
    paymentDate: string;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
    notes?: string | null;
  }) => Promise<void>;
}

export const SupplierPaymentModal: React.FC<SupplierPaymentModalProps> = ({
  supplier,
  postedPurchases,
  onClose,
  onSubmit,
}) => {
  const [amountRupees, setAmountRupees] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => getKolkataDateString());
  const [paymentMode, setPaymentMode] = useState<LedgerPaymentMode>('bank_transfer');
  const [purchaseId, setPurchaseId] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!supplier) return;
    setAmountRupees((supplier.payableBalancePaise / 100).toFixed(2));
    setPaymentDate(getKolkataDateString());
    setPaymentMode('bank_transfer');
    setPurchaseId('');
    setReferenceNo('');
    setNotes('');
    setError(null);
  }, [supplier]);

  if (!supplier) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    let amountPaise = 0;
    try {
      amountPaise = parseRupeesToPaise(amountRupees);
    } catch {
      setError('Enter a valid amount in rupees.');
      return;
    }

    if (amountPaise <= 0) {
      setError('Payment amount must be greater than zero.');
      return;
    }

    if (amountPaise > supplier.payableBalancePaise) {
      setError(
        `Payment exceeds outstanding payable balance (${formatPaise(supplier.payableBalancePaise)}).`
      );
      return;
    }

    setIsSaving(true);
    try {
      await onSubmit({
        supplierId: supplier.supplierId,
        purchaseId: purchaseId || null,
        paymentDate: paymentDate || getKolkataDateString(),
        amountPaise,
        paymentMode,
        referenceNo: referenceNo.trim() || null,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Failed to record supplier payment.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="sup-pay-modal-title"
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
      >
        <div className="flex items-center justify-between px-6 py-4 bg-slate-900 text-white">
          <div>
            <h3 id="sup-pay-modal-title" className="text-sm font-semibold">
              Record Supplier Payment
            </h3>
            <p className="text-[11px] text-slate-300 mt-0.5">
              {supplier.name} · Payable {formatPaise(supplier.payableBalancePaise)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close supplier payment modal"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-3.5 text-xs">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="pay-sup-amount" className="block font-semibold text-slate-700">
                Settlement Amount (₹) *
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setAmountRupees((Math.round(supplier.payableBalancePaise / 2) / 100).toFixed(2))
                  }
                  className="text-[11px] font-semibold text-teal-700 hover:underline"
                >
                  50%
                </button>
                <button
                  type="button"
                  onClick={() => setAmountRupees((supplier.payableBalancePaise / 100).toFixed(2))}
                  className="text-[11px] font-semibold text-teal-700 hover:underline"
                >
                  Full Balance
                </button>
              </div>
            </div>
            <input
              id="pay-sup-amount"
              type="text"
              required
              value={amountRupees}
              onChange={(e) => setAmountRupees(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-bold tabular-nums text-right"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="pay-sup-date" className="block font-semibold text-slate-700 mb-1">
                Payment Date *
              </label>
              <input
                id="pay-sup-date"
                type="date"
                required
                max={getKolkataDateString()}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>
            <div>
              <label htmlFor="pay-sup-mode" className="block font-semibold text-slate-700 mb-1">
                Payment Mode *
              </label>
              <select
                id="pay-sup-mode"
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as LedgerPaymentMode)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              >
                <option value="bank_transfer">Bank Transfer / NEFT</option>
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
              </select>
            </div>
          </div>

          {postedPurchases.length > 0 && (
            <div>
              <label htmlFor="pay-sup-invoice" className="block font-semibold text-slate-700 mb-1">
                Against Purchase Invoice (Optional)
              </label>
              <select
                id="pay-sup-invoice"
                value={purchaseId}
                onChange={(e) => setPurchaseId(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
              >
                <option value="">On-account / FIFO settlement</option>
                {postedPurchases.map((pur) => (
                  <option key={pur.purchaseId} value={pur.purchaseId}>
                    {pur.supplierInvoiceNo} ({pur.purchaseDate}) · {formatPaise(pur.totalPaise)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="pay-sup-ref" className="block font-semibold text-slate-700 mb-1">
              Reference / UTR / Cheque #
            </label>
            <input
              id="pay-sup-ref"
              type="text"
              value={referenceNo}
              onChange={(e) => setReferenceNo(e.target.value)}
              placeholder="e.g. NEFT-993012"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
            />
          </div>

          <div>
            <label htmlFor="pay-sup-notes" className="block font-semibold text-slate-700 mb-1">
              Notes
            </label>
            <input
              id="pay-sup-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional settlement remark"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
            />
          </div>

          <div className="flex gap-2 pt-2">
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
              disabled={isSaving}
              className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
            >
              {isSaving ? 'Recording...' : 'Record Payment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
