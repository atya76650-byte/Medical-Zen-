import React, { useEffect, useMemo, useState } from 'react';
import { CatalogueMedicine } from '../lib/catalogueApi.ts';
import { usePharmacy } from '../services/store.tsx';
import type { Product } from '../types/pharmacy.ts';
import { formatPaise, parseRupeesToPaise } from '../domain/rules.ts';
import {
  buildCatalogueIdentityDraft,
  resolvePharmacySellingPricePaise,
  validatePharmacyInventoryIntake,
} from '../domain/cataloguePricing.ts';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Lock,
  PackagePlus,
  ShieldCheck,
  X,
} from 'lucide-react';

interface AddFromCatalogueDialogProps {
  isOpen: boolean;
  medicine: CatalogueMedicine | null;
  pharmacyId: string;
  existingProduct?: Product | null;
  onClose: () => void;
  onSuccess: (productId: string, productName: string, reusedProduct: boolean) => void;
  onAddStockNow: (productId: string) => void;
}

export const AddFromCatalogueDialog: React.FC<AddFromCatalogueDialogProps> = ({
  isOpen,
  medicine,
  pharmacyId,
  existingProduct = null,
  onClose,
  onSuccess,
  onAddStockNow,
}) => {
  const { currentRole, addCatalogueInventoryBatch } = usePharmacy();
  const isOwner = currentRole === 'owner';

  const [quantityInput, setQuantityInput] = useState<string>('');
  const [batchNumber, setBatchNumber] = useState<string>('');
  const [expiryDate, setExpiryDate] = useState<string>('');
  const [purchaseCostInput, setPurchaseCostInput] = useState<string>('');
  const [sellingPriceInput, setSellingPriceInput] = useState<string>('');
  const [mrpInput, setMrpInput] = useState<string>('');
  const [supplierName, setSupplierName] = useState<string>('');
  const [gstPercent, setGstPercent] = useState<0 | 5 | 12 | 18>(12);
  const [lowStockThreshold, setLowStockThreshold] = useState<number>(10);
  const [isScheduleH, setIsScheduleH] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successResult, setSuccessResult] = useState<{
    productId: string;
    reusedProduct: boolean;
    quantity: number;
    batchNumber: string;
  } | null>(null);

  const identity = useMemo(() => {
    if (!medicine) return null;
    return buildCatalogueIdentityDraft({
      catalogueId: medicine.catalogueId,
      name: medicine.name,
      genericName: medicine.genericName || '',
      composition: medicine.composition || medicine.genericName || '',
      strength: medicine.strength || '',
      dosageForm: medicine.dosageForm as any,
      manufacturer: medicine.manufacturer || '',
      packSize: medicine.packSize || '1 strip',
      unitsPerPack: medicine.unitsPerPack || 1,
      barcodes: medicine.barcodes || [],
      origin: medicine.origin === 'firestore_catalogue' ? 'firestore_catalogue' : 'reference_index',
      verified: Boolean(medicine.verified),
      source: medicine.source || 'indian_medicine_index_250k',
    });
  }, [medicine]);

  // Reset all pharmacy-entered stock & price fields to EMPTY every time the dialog opens.
  // Prices are NEVER imported or defaulted from the master medicine catalogue.
  useEffect(() => {
    if (isOpen && medicine) {
      setQuantityInput('');
      setBatchNumber('');
      setExpiryDate('');
      setPurchaseCostInput('');
      setSellingPriceInput('');
      setMrpInput('');
      setSupplierName('');
      setGstPercent((existingProduct?.gstPercent as 0 | 5 | 12 | 18) ?? 12);
      setLowStockThreshold(existingProduct?.lowStockThreshold ?? 10);
      setIsScheduleH(Boolean(existingProduct?.isScheduleH));
      setError(null);
      setSuccessResult(null);
    }
  }, [medicine, existingProduct, isOpen]);

  if (!isOpen || !medicine || !identity) return null;

  const parseOptionalPaise = (raw: string, label: string): { ok: true; value: number | null } | { ok: false; error: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    try {
      return { ok: true, value: parseRupeesToPaise(trimmed) };
    } catch (err: any) {
      return { ok: false, error: err?.message || `Please enter a valid ${label} in rupees.` };
    }
  };

  const handleConfirmAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!pharmacyId) {
      setError('No active pharmacy selected.');
      return;
    }

    if (!isOwner) {
      setError('Only the pharmacy owner can configure selling price and MRP when adding catalogue stock.');
      return;
    }

    const parsedCost = parseOptionalPaise(purchaseCostInput, 'purchase cost');
    if (!parsedCost.ok) {
      setError(parsedCost.error);
      return;
    }
    const parsedSell = parseOptionalPaise(sellingPriceInput, 'selling price');
    if (!parsedSell.ok) {
      setError(parsedSell.error);
      return;
    }
    const parsedMrp = parseOptionalPaise(mrpInput, 'MRP');
    if (!parsedMrp.ok) {
      setError(parsedMrp.error);
      return;
    }

    const validated = validatePharmacyInventoryIntake({
      quantity: quantityInput,
      batchNumber,
      expiryDate,
      purchasePricePaise: parsedCost.value,
      sellingPricePaise: parsedSell.value,
      mrpPaise: parsedMrp.value,
    });

    if (!validated.ok) {
      setError(validated.error);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await addCatalogueInventoryBatch({
        identity,
        intake: validated.value,
        existingProductId: existingProduct?.productId ?? null,
        gstPercent,
        lowStockThreshold,
        isScheduleH,
        supplierName,
      });
      setSuccessResult({
        productId: res.productId,
        reusedProduct: res.reusedProduct,
        quantity: validated.value.quantity,
        batchNumber: validated.value.batchNumber,
      });
      onSuccess(res.productId, identity.name, res.reusedProduct);
    } catch (err: any) {
      setError(err?.message || 'Failed to save medicine batch to pharmacy inventory.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !isSubmitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={existingProduct ? 'Add Batch to Existing Medicine' : 'Add to Pharmacy Inventory'}
        className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-100 overflow-hidden my-auto"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-100 text-teal-800 flex items-center justify-center shrink-0">
              <PackagePlus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {existingProduct ? 'Add New Batch' : 'Add to Pharmacy Inventory'}
              </h3>
              <p className="text-xs text-slate-500">
                Catalogue provides identity only — enter your pharmacy&apos;s own batch &amp; prices
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close add to inventory dialog"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Success View */}
        {successResult ? (
          <div className="p-6 text-center space-y-4">
            <div className="w-14 h-14 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <div>
              <h4 className="text-lg font-bold text-slate-900">
                {successResult.reusedProduct
                  ? 'New Batch Added to Existing Product!'
                  : 'Added to Pharmacy Inventory!'}
              </h4>
              <p className="text-sm text-slate-600 mt-1">
                Added <span className="font-semibold text-slate-900">{successResult.quantity} units</span> of{' '}
                <span className="font-semibold text-slate-900">{identity.name}</span> (Batch{' '}
                <span className="font-mono font-semibold">{successResult.batchNumber}</span>).
              </p>
            </div>

            {successResult.reusedProduct && (
              <div className="bg-teal-50 border border-teal-200 rounded-xl p-3 text-left text-xs text-teal-900">
                Duplicate product prevented. Existing pharmacy product prices were preserved unchanged, and the new batch is now tracked separately with its own cost, selling price, MRP, and expiry.
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors"
              >
                Done
              </button>
              <button
                type="button"
                onClick={() => {
                  const pid = successResult.productId;
                  onClose();
                  onAddStockNow(pid);
                }}
                className="flex-1 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-xl text-sm flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>Open Inventory</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleConfirmAdd} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
            {/* Read-only Catalogue Identification Card (NO PRICE DATA) */}
            <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-xl space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Read-Only Catalogue Identity
                  </div>
                  <h4 className="font-bold text-slate-900 text-sm leading-tight mt-0.5">
                    {identity.name}
                  </h4>
                  <p className="text-xs text-slate-600 font-mono mt-0.5">
                    {identity.composition || identity.genericName || 'Salt unspecified'}
                    {identity.strength ? ` • ${identity.strength}` : ''}
                  </p>
                </div>
                {identity.verified ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 shrink-0">
                    <ShieldCheck className="w-3 h-3" />
                    Verified
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200 text-slate-700 shrink-0">
                    Reference
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-1 pt-2 text-xs text-slate-600 border-t border-slate-200/60">
                <div>
                  <span className="text-slate-400">Form:</span>{' '}
                  <span className="font-medium capitalize text-slate-800">{identity.dosageForm}</span>
                </div>
                <div>
                  <span className="text-slate-400">Pack:</span>{' '}
                  <span className="font-medium text-slate-800">{identity.packSize}</span>
                </div>
                {identity.manufacturer && (
                  <div className="col-span-2 truncate">
                    <span className="text-slate-400">Manufacturer:</span>{' '}
                    <span className="font-medium text-slate-800">{identity.manufacturer}</span>
                  </div>
                )}
                {identity.barcodes.length > 0 && (
                  <div className="col-span-2 font-mono text-[11px]">
                    <span className="text-slate-400 font-sans">Barcode:</span>{' '}
                    <span className="text-slate-800">{identity.barcodes.join(', ')}</span>
                  </div>
                )}
              </div>
            </div>

            {existingProduct && (
              <div className="p-3 bg-teal-50 border border-teal-200 rounded-xl text-xs text-teal-900 space-y-1">
                <p className="font-bold">Already in your pharmacy inventory</p>
                <p className="text-[11px] text-teal-800">
                  Adding this stock will attach a <strong>new batch</strong> to the existing product without creating a duplicate or overwriting its current pricing (Sell{' '}
                  {formatPaise(resolvePharmacySellingPricePaise(existingProduct))} · MRP{' '}
                  {formatPaise(existingProduct.mrpPaise)}).
                </p>
              </div>
            )}

            {!isOwner && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2 text-xs text-amber-900">
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <span>
                  Owner permission required: only the pharmacy owner can configure selling price and MRP when adding medicines from the catalogue.
                </span>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2 text-xs text-red-700">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            {/* Batch & Quantity */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="cat-intake-qty" className="text-xs font-bold text-slate-700 block mb-1">
                  Quantity (units) <span className="text-red-500">*</span>
                </label>
                <input
                  id="cat-intake-qty"
                  type="number"
                  min="1"
                  step="1"
                  required
                  placeholder="e.g. 50"
                  value={quantityInput}
                  onChange={(e) => setQuantityInput(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="cat-intake-batch" className="text-xs font-bold text-slate-700 block mb-1">
                  Batch Number <span className="text-red-500">*</span>
                </label>
                <input
                  id="cat-intake-batch"
                  type="text"
                  required
                  maxLength={64}
                  placeholder="e.g. B2604"
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-mono font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                />
              </div>
              <div>
                <label htmlFor="cat-intake-expiry" className="text-xs font-bold text-slate-700 block mb-1">
                  Expiry Date <span className="text-red-500">*</span>
                </label>
                <input
                  id="cat-intake-expiry"
                  type="month"
                  required
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                />
              </div>
            </div>

            {/* Pharmacy-Entered Pricing (Always Blank by Default) */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900">
                  Your Pharmacy Pricing (Required)
                </span>
                <span className="text-[10px] font-semibold text-slate-500">
                  Not imported from catalogue
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="cat-intake-cost" className="text-[11px] font-bold text-slate-700 block mb-1">
                    Purchase Cost (₹) <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs">₹</span>
                    <input
                      id="cat-intake-cost"
                      type="text"
                      inputMode="decimal"
                      required
                      placeholder="Enter cost"
                      value={purchaseCostInput}
                      onChange={(e) => setPurchaseCostInput(e.target.value)}
                      className="w-full pl-6 pr-2 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="cat-intake-sell" className="text-[11px] font-bold text-slate-700 block mb-1">
                    Selling Price (₹) <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs">₹</span>
                    <input
                      id="cat-intake-sell"
                      type="text"
                      inputMode="decimal"
                      required
                      disabled={!isOwner}
                      placeholder="Enter price"
                      value={sellingPriceInput}
                      onChange={(e) => setSellingPriceInput(e.target.value)}
                      className="w-full pl-6 pr-2 py-2 bg-white disabled:bg-slate-100 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="cat-intake-mrp" className="text-[11px] font-bold text-slate-700 block mb-1">
                    MRP (₹) <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-semibold text-xs">₹</span>
                    <input
                      id="cat-intake-mrp"
                      type="text"
                      inputMode="decimal"
                      required
                      disabled={!isOwner}
                      placeholder="Enter MRP"
                      value={mrpInput}
                      onChange={(e) => setMrpInput(e.target.value)}
                      className="w-full pl-6 pr-2 py-2 bg-white disabled:bg-slate-100 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 tabular-nums"
                    />
                  </div>
                </div>
              </div>
              <p className="text-[10px] text-slate-500">
                Selling price must be less than or equal to MRP. All prices are saved per batch and scoped only to your pharmacy.
              </p>
            </div>

            {/* Optional Supplier */}
            <div>
              <label htmlFor="cat-intake-supplier" className="text-xs font-bold text-slate-700 block mb-1">
                Supplier Name <span className="text-slate-400 font-normal">(Optional)</span>
              </label>
              <input
                id="cat-intake-supplier"
                type="text"
                maxLength={160}
                placeholder="e.g. MedLine Distributors"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
              />
            </div>

            {/* Product-level fields only when creating a brand-new pharmacy product */}
            {!existingProduct && (
              <>
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    Applicable GST Rate
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {[0, 5, 12, 18].map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => setGstPercent(rate as 0 | 5 | 12 | 18)}
                        className={`py-1.5 px-2 rounded-xl text-xs font-bold border transition-all ${
                          gstPercent === rate
                            ? 'bg-teal-700 text-white border-teal-700 shadow-sm'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {rate}%
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label htmlFor="cat-intake-lowstock" className="text-xs font-bold text-slate-700 block mb-1">
                      Low Stock Alert
                    </label>
                    <input
                      id="cat-intake-lowstock"
                      type="number"
                      min="0"
                      value={lowStockThreshold}
                      onChange={(e) => setLowStockThreshold(Math.max(0, parseInt(e.target.value, 10) || 0))}
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                    />
                  </div>
                  <div className="flex items-center pt-5">
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isScheduleH}
                        onChange={(e) => setIsScheduleH(e.target.checked)}
                        className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500 border-slate-300"
                      />
                      <span className="text-xs font-bold text-slate-700">Schedule H</span>
                    </label>
                  </div>
                </div>
              </>
            )}

            {/* Actions */}
            <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !isOwner}
                className="flex-1 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-bold rounded-xl text-xs transition-all flex items-center justify-center gap-1.5"
              >
                {isSubmitting
                  ? 'Saving Batch...'
                  : existingProduct
                    ? 'Save New Batch to Inventory'
                    : 'Add Medicine & Batch'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
