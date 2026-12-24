import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Lock, Package, ShoppingBag } from 'lucide-react';
import { AccessibleDialog } from '../common/AccessibleDialog.tsx';
import type {
  GeneralItem,
  GeneralItemCategory,
  GeneralItemPricingStatus,
  TaxCategory,
  UserRole,
} from '../../types/pharmacy.ts';
import {
  GENERAL_ITEM_UNIT_OPTIONS,
  canSetGeneralItemPrice,
  detectRegulatedPharmaRisk,
  getCategoryDisplayName,
  validateGeneralItemDraft,
} from '../../domain/generalItems.ts';
import { parseRupeesToPaise } from '../../domain/rules.ts';

export interface GeneralItemSubmitPayload {
  mode: 'create' | 'edit';
  itemId?: string;
  idempotencyKey: string;
  name: string;
  brand: string | null;
  categoryId: string;
  categoryName: string;
  sku: string | null;
  skuLower: string | null;
  barcode: string | null;
  unit: string;
  packSize: string;
  purchaseCostPaise: number;
  sellingPricePaise: number | null;
  mrpPaise: number | null;
  pricingStatus: GeneralItemPricingStatus;
  initialQuantity: number;
  reorderLevel: number;
  hsnCode: string | null;
  taxCategory: TaxCategory;
  gstPercent: 0 | 5 | 12 | 18;
  trackBatchExpiry: boolean;
  batchNumber: string | null;
  expiryDate: string | null;
  supplierName: string | null;
  notes: string | null;
}

interface GeneralItemModalProps {
  open: boolean;
  pharmacyId: string;
  currentRole: UserRole | null;
  categories: GeneralItemCategory[];
  existingItems: GeneralItem[];
  editingItem?: GeneralItem | null;
  allowedGstRates?: number[];
  onClose: () => void;
  onSubmit: (payload: GeneralItemSubmitPayload) => Promise<void>;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export const GeneralItemModal: React.FC<GeneralItemModalProps> = ({
  open,
  pharmacyId,
  currentRole,
  categories,
  existingItems,
  editingItem,
  allowedGstRates = [0, 5, 12, 18],
  onClose,
  onSubmit,
}) => {
  const isEdit = Boolean(editingItem);
  const canPrice = canSetGeneralItemPrice(currentRole);

  const activeCategories = useMemo(() => {
    const active = categories.filter((c) => c.status === 'active');
    if (
      editingItem &&
      editingItem.categoryId &&
      !active.some((c) => c.categoryId === editingItem.categoryId)
    ) {
      const prev = categories.find((c) => c.categoryId === editingItem.categoryId);
      if (prev) return [...active, prev];
    }
    return active.length > 0 ? active : categories;
  }, [categories, editingItem]);

  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [categoryId, setCategoryId] = useState('personal_care');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [unit, setUnit] = useState('piece');
  const [packSize, setPackSize] = useState('');
  const [purchaseCostInput, setPurchaseCostInput] = useState('0');
  const [sellingPriceInput, setSellingPriceInput] = useState('');
  const [mrpInput, setMrpInput] = useState('');
  const [initialQuantity, setInitialQuantity] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('5');
  const [taxCategory, setTaxCategory] = useState<TaxCategory>('taxable');
  const [gstPercent, setGstPercent] = useState<0 | 5 | 12 | 18>(18);
  const [hsnCode, setHsnCode] = useState('');
  const [trackBatchExpiry, setTrackBatchExpiry] = useState(false);
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [notes, setNotes] = useState('');
  const [confirmNotMedicine, setConfirmNotMedicine] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const initialSnapshotRef = useRef<string>('');

  const errorBox = useRef<HTMLDivElement>(null);
  const reportError = (message: string) => {
    setError(message);
    requestAnimationFrame(() => errorBox.current?.focus());
  };
  const submittingRef = useRef(false);

  const buildSnapshot = useCallback(
    (fields: {
      name: string;
      brand: string;
      categoryId: string;
      sku: string;
      barcode: string;
      unit: string;
      packSize: string;
      purchaseCostInput: string;
      sellingPriceInput: string;
      mrpInput: string;
      initialQuantity: string;
      reorderLevel: string;
      taxCategory: TaxCategory;
      gstPercent: number;
      hsnCode: string;
      trackBatchExpiry: boolean;
      batchNumber: string;
      expiryDate: string;
      supplierName: string;
      notes: string;
    }) => JSON.stringify(fields),
    []
  );

  useEffect(() => {
    if (!open) return;
    submittingRef.current = false;
    setError(null);
    setSaving(false);
    setConfirmNotMedicine(false);
    setConfirmDiscard(false);
    setIdempotencyKey(generateIdempotencyKey());

    if (editingItem) {
      const next = {
        name: editingItem.name,
        brand: editingItem.brand || '',
        categoryId: editingItem.categoryId || activeCategories[0]?.categoryId || 'other',
        sku: editingItem.sku || '',
        barcode: editingItem.barcode || '',
        unit: editingItem.unit || 'piece',
        packSize: editingItem.packSize || '',
        purchaseCostInput: ((editingItem.purchaseCostPaise ?? 0) / 100).toFixed(2),
        sellingPriceInput:
          editingItem.sellingPricePaise != null ? (editingItem.sellingPricePaise / 100).toFixed(2) : '',
        mrpInput: editingItem.mrpPaise != null ? (editingItem.mrpPaise / 100).toFixed(2) : '',
        initialQuantity: String(editingItem.currentStockQty ?? 0),
        reorderLevel: String(editingItem.reorderLevel ?? 5),
        taxCategory: editingItem.taxCategory || 'taxable',
        gstPercent: (editingItem.gstPercent ?? 18) as 0 | 5 | 12 | 18,
        hsnCode: editingItem.hsnCode || '',
        trackBatchExpiry: Boolean(editingItem.trackBatchExpiry),
        batchNumber: editingItem.batchNumber || '',
        expiryDate: editingItem.expiryDate ? editingItem.expiryDate.slice(0, 10) : '',
        supplierName: editingItem.supplierName || '',
        notes: editingItem.notes || '',
      };
      setName(next.name);
      setBrand(next.brand);
      setCategoryId(next.categoryId);
      setSku(next.sku);
      setBarcode(next.barcode);
      setUnit(next.unit);
      setPackSize(next.packSize);
      setPurchaseCostInput(next.purchaseCostInput);
      setSellingPriceInput(next.sellingPriceInput);
      setMrpInput(next.mrpInput);
      setInitialQuantity(next.initialQuantity);
      setReorderLevel(next.reorderLevel);
      setTaxCategory(next.taxCategory);
      setGstPercent(next.gstPercent);
      setHsnCode(next.hsnCode);
      setTrackBatchExpiry(next.trackBatchExpiry);
      setBatchNumber(next.batchNumber);
      setExpiryDate(next.expiryDate);
      setSupplierName(next.supplierName);
      setNotes(next.notes);
      initialSnapshotRef.current = buildSnapshot(next);
    } else {
      const defaultGst = allowedGstRates.includes(18)
        ? 18
        : ((allowedGstRates[0] as 0 | 5 | 12 | 18) ?? 0);
      const next = {
        name: '',
        brand: '',
        categoryId: activeCategories[0]?.categoryId || 'personal_care',
        sku: '',
        barcode: '',
        unit: 'piece',
        packSize: '',
        purchaseCostInput: '0',
        sellingPriceInput: '',
        mrpInput: '',
        initialQuantity: '0',
        reorderLevel: '5',
        taxCategory: 'taxable' as TaxCategory,
        gstPercent: defaultGst,
        hsnCode: '',
        trackBatchExpiry: false,
        batchNumber: '',
        expiryDate: '',
        supplierName: '',
        notes: '',
      };
      setName(next.name);
      setBrand(next.brand);
      setCategoryId(next.categoryId);
      setSku(next.sku);
      setBarcode(next.barcode);
      setUnit(next.unit);
      setPackSize(next.packSize);
      setPurchaseCostInput(next.purchaseCostInput);
      setSellingPriceInput(next.sellingPriceInput);
      setMrpInput(next.mrpInput);
      setInitialQuantity(next.initialQuantity);
      setReorderLevel(next.reorderLevel);
      setTaxCategory(next.taxCategory);
      setGstPercent(next.gstPercent);
      setHsnCode(next.hsnCode);
      setTrackBatchExpiry(next.trackBatchExpiry);
      setBatchNumber(next.batchNumber);
      setExpiryDate(next.expiryDate);
      setSupplierName(next.supplierName);
      setNotes(next.notes);
      initialSnapshotRef.current = buildSnapshot(next);
    }
  }, [open, editingItem]);

  const isDirty = useMemo(() => {
    if (!open || !initialSnapshotRef.current) return false;
    return (
      buildSnapshot({
        name,
        brand,
        categoryId,
        sku,
        barcode,
        unit,
        packSize,
        purchaseCostInput,
        sellingPriceInput,
        mrpInput,
        initialQuantity,
        reorderLevel,
        taxCategory,
        gstPercent,
        hsnCode,
        trackBatchExpiry,
        batchNumber,
        expiryDate,
        supplierName,
        notes,
      }) !== initialSnapshotRef.current
    );
  }, [
    open,
    buildSnapshot,
    name,
    brand,
    categoryId,
    sku,
    barcode,
    unit,
    packSize,
    purchaseCostInput,
    sellingPriceInput,
    mrpInput,
    initialQuantity,
    reorderLevel,
    taxCategory,
    gstPercent,
    hsnCode,
    trackBatchExpiry,
    batchNumber,
    expiryDate,
    supplierName,
    notes,
  ]);

  const requestClose = useCallback(() => {
    if (saving || submittingRef.current) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onClose();
  }, [saving, isDirty, onClose]);

  const pharmaWarning = useMemo(() => detectRegulatedPharmaRisk(name, brand), [name, brand]);

  if (!open) return null;

  const parseOptionalRupees = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const paise = parseRupeesToPaise(trimmed);
    return Number.isSafeInteger(paise) ? paise : NaN;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || saving) return;
    setError(null);

    let purchaseCostPaise = 0;
    let sellingPricePaise: number | null = null;
    let mrpPaise: number | null = null;

    try {
      purchaseCostPaise = purchaseCostInput.trim() ? parseRupeesToPaise(purchaseCostInput) : 0;
      if (canPrice) {
        sellingPricePaise = parseOptionalRupees(sellingPriceInput);
        mrpPaise = parseOptionalRupees(mrpInput);
      }
    } catch {
      reportError('Enter valid numeric amounts in rupees (up to 2 decimal places).');
      return;
    }

    const qtyNum = Number(initialQuantity.trim() || '0');
    const reorderNum = Number(reorderLevel.trim() || '5');
    if (!isEdit && (!Number.isInteger(qtyNum) || qtyNum < 0)) {
      reportError('Initial quantity must be a whole number (0 or greater).');
      return;
    }

    const validation = validateGeneralItemDraft({
      draft: {
        name,
        brand,
        categoryId,
        sku,
        barcode,
        unit,
        packSize,
        purchaseCostPaise,
        sellingPricePaise,
        mrpPaise,
        initialQuantity: isEdit ? 0 : qtyNum,
        reorderLevel: Number.isFinite(reorderNum) ? reorderNum : 5,
        hsnCode,
        taxCategory,
        gstPercent: taxCategory === 'taxable' ? gstPercent : 0,
        trackBatchExpiry,
        batchNumber,
        expiryDate,
        supplierName,
        notes,
        confirmNotRegulatedMedicine: confirmNotMedicine,
      },
      pharmacyId,
      role: currentRole,
      existingItems,
      excludeItemId: editingItem?.itemId ?? null,
      isCreate: !isEdit,
      allowedGstRates,
    });

    if (!validation.valid || !validation.normalized) {
      reportError(validation.error || 'Please review the item details and try again.');
      return;
    }

    const n = validation.normalized;
    const categoryName = getCategoryDisplayName(categories, categoryId);

    submittingRef.current = true;
    setSaving(true);
    try {
      await onSubmit({
        mode: isEdit ? 'edit' : 'create',
        itemId: editingItem?.itemId,
        idempotencyKey: idempotencyKey || generateIdempotencyKey(),
        name: n.name,
        brand: n.brand,
        categoryId: categoryId.trim(),
        categoryName,
        sku: n.sku,
        skuLower: n.skuLower,
        barcode: n.barcode,
        unit: n.unit,
        packSize: n.packSize,
        purchaseCostPaise: n.purchaseCostPaise,
        sellingPricePaise: n.sellingPricePaise,
        mrpPaise: n.mrpPaise,
        pricingStatus: n.pricingStatus,
        initialQuantity: n.initialQuantity,
        reorderLevel: n.reorderLevel,
        hsnCode: n.hsnCode,
        taxCategory: n.taxCategory,
        gstPercent: n.gstPercent,
        trackBatchExpiry: n.trackBatchExpiry,
        batchNumber: n.batchNumber,
        expiryDate: n.expiryDate,
        supplierName: n.supplierName,
        notes: n.notes,
      });
      onClose();
    } catch (err: any) {
      reportError(err?.message || 'Unable to save general item. Your entries have been kept.');
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  };

  const footer = (
    <div className="flex flex-col gap-3">
      {error && (
        <div
          ref={errorBox}
          tabIndex={-1}
          role="alert"
          className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-800 text-xs font-medium flex items-start gap-2 focus:outline-none focus:ring-2 focus:ring-red-400"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {confirmDiscard ? (
        <div
          role="alert"
          className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-amber-950"
        >
          <span className="font-semibold">
            You have unsaved changes. Discard them and close?
          </span>
          <div className="flex items-center justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDiscard(false)}
              className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 min-h-[40px]"
            >
              Keep Editing
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmDiscard(false);
                onClose();
              }}
              className="px-3.5 py-2 rounded-xl bg-rose-700 hover:bg-rose-800 text-white font-semibold min-h-[40px]"
            >
              Discard Changes
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={requestClose}
            disabled={saving}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 min-h-[44px]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="general-item-form"
            disabled={saving}
            className="px-5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white text-xs font-semibold min-h-[44px]"
          >
            {saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Create General Item'}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <AccessibleDialog
      open={open}
      onClose={requestClose}
      closeDisabled={saving}
      maxWidthClass="max-w-2xl"
      title={isEdit ? 'Edit General Item' : 'Add General Item'}
      subtitle="Non-medicine retail product stored independently from the medicine catalogue."
      headerIcon={
        <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center">
          <ShoppingBag className="w-4 h-4" />
        </div>
      }
      footer={footer}
    >
      <form id="general-item-form" onSubmit={handleSubmit} noValidate className="space-y-4 text-xs">

            {pharmaWarning && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <p className="leading-relaxed">{pharmaWarning}</p>
                </div>
                <label className="flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmNotMedicine}
                    onChange={(e) => setConfirmNotMedicine(e.target.checked)}
                    className="rounded border-amber-400 text-teal-700 focus:ring-teal-600"
                  />
                  <span>I confirm this is a non-regulated retail accessory.</span>
                </label>
              </div>
            )}

            {/* Basic Identity */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-name">
                  Product Name <span className="text-red-500">*</span>
                </label>
                <input
                  id="gi-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Colgate Total Toothpaste 150g"
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-brand">
                  Brand (optional)
                </label>
                <input
                  id="gi-brand"
                  type="text"
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  placeholder="e.g. Colgate, Dettol, Himalaya"
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-cat">
                  Category <span className="text-red-500">*</span>
                </label>
                <select
                  id="gi-cat"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  {activeCategories.map((c) => (
                    <option key={c.categoryId} value={c.categoryId}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-sku">
                  SKU (optional)
                </label>
                <input
                  id="gi-sku"
                  type="text"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder="e.g. ORAL-150"
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-barcode">
                  Barcode (optional, 8–14 digits)
                </label>
                <input
                  id="gi-barcode"
                  type="text"
                  inputMode="numeric"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  placeholder="e.g. 8901314010513"
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-unit">
                  Unit <span className="text-red-500">*</span>
                </label>
                <select
                  id="gi-unit"
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-teal-600 capitalize"
                >
                  {GENERAL_ITEM_UNIT_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-pack">
                  Pack Size (optional)
                </label>
                <input
                  id="gi-pack"
                  type="text"
                  value={packSize}
                  onChange={(e) => setPackSize(e.target.value)}
                  placeholder={`Default: 1 ${unit}`}
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            {/* Pricing Section (Role-aware) */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  Pricing
                </span>
                {!canPrice && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md">
                    <Lock className="w-3 h-3" />
                    Owner Protected
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-cost">
                    Purchase Cost (₹)
                  </label>
                  <input
                    id="gi-cost"
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={purchaseCostInput}
                    onChange={(e) => setPurchaseCostInput(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>

                {canPrice ? (
                  <>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-sell">
                        Selling Price (₹)
                      </label>
                      <input
                        id="gi-sell"
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={sellingPriceInput}
                        onChange={(e) => setSellingPriceInput(e.target.value)}
                        placeholder={isEdit ? 'Required' : 'Optional (or set later)'}
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-mrp">
                        MRP (₹)
                      </label>
                      <input
                        id="gi-mrp"
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={mrpInput}
                        onChange={(e) => setMrpInput(e.target.value)}
                        placeholder={isEdit ? 'Required' : 'Optional (or set later)'}
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600"
                      />
                    </div>
                  </>
                ) : (
                  <div className="sm:col-span-2 flex items-center p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] leading-snug">
                    Selling price and MRP can only be configured by the pharmacy owner. This item
                    will be saved as <strong className="mx-1">Pending Price</strong> and blocked
                    from POS sales until priced.
                  </div>
                )}
              </div>

              {canPrice && !isEdit && !sellingPriceInput.trim() && !mrpInput.trim() && (
                <p className="text-[11px] text-slate-500">
                  Leave Selling Price and MRP blank to save as Pending Price and configure later.
                </p>
              )}
            </div>

            {/* Stock & Tax */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {!isEdit && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-qty">
                    Opening Stock
                  </label>
                  <input
                    id="gi-qty"
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    value={initialQuantity}
                    onChange={(e) => setInitialQuantity(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-reorder">
                  Reorder Level
                </label>
                <input
                  id="gi-reorder"
                  type="number"
                  min="0"
                  step="1"
                  inputMode="numeric"
                  value={reorderLevel}
                  onChange={(e) => setReorderLevel(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-tax">
                  Tax Category
                </label>
                <select
                  id="gi-tax"
                  value={taxCategory}
                  onChange={(e) => {
                    const next = e.target.value as TaxCategory;
                    setTaxCategory(next);
                    if (next !== 'taxable') setGstPercent(0);
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  <option value="taxable">Taxable</option>
                  <option value="exempt">Exempt</option>
                  <option value="nil_rated">Nil Rated</option>
                  <option value="non_gst">Non-GST</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-gst">
                  GST %
                </label>
                <select
                  id="gi-gst"
                  disabled={taxCategory !== 'taxable'}
                  value={taxCategory === 'taxable' ? gstPercent : 0}
                  onChange={(e) => setGstPercent(Number(e.target.value) as 0 | 5 | 12 | 18)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white disabled:bg-slate-100 focus:outline-none focus:ring-2 focus:ring-teal-600"
                >
                  {allowedGstRates.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}%
                    </option>
                  ))}
                </select>
              </div>

              <div className={isEdit ? 'sm:col-span-2' : ''}>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-hsn">
                  HSN Code (optional)
                </label>
                <input
                  id="gi-hsn"
                  type="text"
                  inputMode="numeric"
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
                  placeholder="4–8 digits"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>

            {/* Optional Batch & Expiry */}
            <div className="p-3.5 rounded-xl border border-slate-200 space-y-3">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-center gap-2">
                  <Package className="w-4 h-4 text-slate-500" />
                  <div>
                    <span className="font-semibold text-slate-900 block">
                      Track batch &amp; expiry (optional)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Leave off for non-expiring retail goods like cotton, bandages, or accessories.
                    </span>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={trackBatchExpiry}
                  onChange={(e) => setTrackBatchExpiry(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                />
              </label>

              {trackBatchExpiry && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-batch">
                      Batch Number
                    </label>
                    <input
                      id="gi-batch"
                      type="text"
                      value={batchNumber}
                      onChange={(e) => setBatchNumber(e.target.value)}
                      placeholder="e.g. LOT-2026-A"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-exp">
                      Expiry Date
                    </label>
                    <input
                      id="gi-exp"
                      type="date"
                      value={expiryDate}
                      onChange={(e) => setExpiryDate(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Supplier & Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-supplier">
                  Supplier Name (optional)
                </label>
                <input
                  id="gi-supplier"
                  type="text"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  placeholder="Preferred distributor"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1" htmlFor="gi-notes">
                  Notes (optional)
                </label>
                <input
                  id="gi-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Shelf location or remarks"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600"
                />
              </div>
            </div>
      </form>
    </AccessibleDialog>
  );
};
