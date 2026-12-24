import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ItcEligibility,
  Product,
  Purchase,
  PurchaseLine,
  PurchaseSupplyType,
  PurchaseTaxMode,
  Supplier,
} from '../../types/pharmacy.ts';
import {
  computeKolkataDueDate,
  computePurchaseSummary,
  formatExpiryDisplay,
  formatPaise,
  getDefaultFutureExpiryInput,
  getKolkataDateString,
  isBatchExpired,
  parseExpiryMonthYear,
  parseRupeesToPaise,
} from '../../domain/rules.ts';
import {
  getConfirmedPackagingOptions,
  getProductBaseUnitLabel,
} from '../../domain/inventoryErp.ts';
import { AlertTriangle, Plus, ScanBarcode, Trash2, Truck, X } from 'lucide-react';

export interface DraftLineForm {
  productId: string;
  batchNumber: string;
  mfgDate: string;
  expiryInput: string;
  quantity: number;
  packUnit?: string;
  packQty?: number;
  freeQuantity: number;
  purchasePriceRupees: string;
  sellingPriceRupees: string;
  discountRupees: string;
  gstPercent: 0 | 5 | 12 | 18;
}

interface PurchaseOrderModalProps {
  open: boolean;
  editingPurchase: Purchase | null;
  initialMode: 'draft' | 'grn';
  prefillLine: DraftLineForm | null;
  suppliers: Supplier[];
  products: Product[];
  existingPurchases: Purchase[];
  activeBranchLabel?: string | null;
  isOnline: boolean;
  onClose: () => void;
  onClearPrefill: () => void;
  onOpenScanner: () => void;
  onOpenNewSupplier: () => void;
  newlyCreatedSupplierId?: string | null;
  onConsumeNewlyCreatedSupplier?: () => void;
  onSaveDraft: (payload: Partial<Purchase>) => Promise<string>;
  onPostGrn: (
    payload: Partial<Purchase>,
    options: {
      mergeLines: boolean;
      allowExpiredException: boolean;
      expiredExceptionReason?: string;
      receivedDate: string;
    }
  ) => Promise<{ purchaseId: string; grnNumber?: string }>;
}

function buildDefaultLine(prod: Product): DraftLineForm {
  const options = getConfirmedPackagingOptions(prod);
  const defOpt =
    prod.packConfigConfirmed === true
      ? options.find((o) => o.isDefaultPurchaseUnit) || options[0]
      : options[0];
  const defaultPackQty = defOpt.unitsPerPackaging > 1 ? 1 : 10;
  return {
    productId: prod.productId,
    batchNumber: '',
    mfgDate: '',
    expiryInput: getDefaultFutureExpiryInput(24),
    quantity: defaultPackQty * defOpt.unitsPerPackaging,
    packUnit: defOpt.unitName,
    packQty: defaultPackQty,
    freeQuantity: 0,
    purchasePriceRupees: ((prod.mrpPaise * 0.75) / 100).toFixed(2),
    sellingPriceRupees: (prod.mrpPaise / 100).toFixed(2),
    discountRupees: '0.00',
    gstPercent: ([0, 5, 12, 18].includes(prod.gstPercent) ? prod.gstPercent : 12) as
      | 0
      | 5
      | 12
      | 18,
  };
}

export const PurchaseOrderModal: React.FC<PurchaseOrderModalProps> = ({
  open,
  editingPurchase,
  initialMode,
  prefillLine,
  suppliers,
  products,
  existingPurchases,
  activeBranchLabel,
  isOnline,
  onClose,
  onClearPrefill,
  onOpenScanner,
  onOpenNewSupplier,
  newlyCreatedSupplierId,
  onConsumeNewlyCreatedSupplier,
  onSaveDraft,
  onPostGrn,
}) => {
  const lastConsumedPrefillRef = useRef<DraftLineForm | null>(null);
  const activeSuppliers = useMemo(
    () => suppliers.filter((s) => s.status === 'active'),
    [suppliers]
  );

  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => getKolkataDateString());
  const [receivedDate, setReceivedDate] = useState(() => getKolkataDateString());
  const [paymentTermsDays, setPaymentTermsDays] = useState('30');
  const [dueDate, setDueDate] = useState(() => computeKolkataDueDate(getKolkataDateString(), 30));
  const [supplyType, setSupplyType] = useState<PurchaseSupplyType>('intra_state');
  const [taxMode, setTaxMode] = useState<PurchaseTaxMode>('exclusive');
  const [itcEligibility, setItcEligibility] = useState<ItcEligibility>('eligible');
  const [invoiceDiscountRupees, setInvoiceDiscountRupees] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLineForm[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [allowExpiredException, setAllowExpiredException] = useState(false);
  const [expiredExceptionReason, setExpiredExceptionReason] = useState('');
  const [batchConflict, setBatchConflict] = useState<{ batchNumber: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isPosting, setIsPosting] = useState(false);

  // Initialize form whenever modal opens or editingPurchase changes
  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setBatchConflict(null);
    setAllowExpiredException(false);
    setExpiredExceptionReason('');

    if (editingPurchase) {
      const sup = suppliers.find((s) => s.supplierId === editingPurchase.supplierId);
      const terms = editingPurchase.paymentTermsDays ?? sup?.paymentTermsDays ?? 30;
      const invDate = editingPurchase.purchaseDate || getKolkataDateString();
      setSelectedSupplierId(editingPurchase.supplierId || '');
      setSupplierInvoiceNo(
        editingPurchase.supplierInvoiceNo === 'PO-PENDING-INV' ? '' : editingPurchase.supplierInvoiceNo || ''
      );
      setPurchaseDate(invDate);
      setReceivedDate(editingPurchase.receivedDate || getKolkataDateString());
      setPaymentTermsDays(String(terms));
      setDueDate(editingPurchase.dueDate || computeKolkataDueDate(invDate, terms));
      setSupplyType(editingPurchase.supplyType || 'intra_state');
      setTaxMode(editingPurchase.taxMode || 'exclusive');
      setItcEligibility(
        sup?.gstin ? editingPurchase.itcEligibility || 'eligible' : 'ineligible'
      );
      setInvoiceDiscountRupees(((editingPurchase.invoiceDiscountPaise ?? 0) / 100).toFixed(2));
      setNotes(editingPurchase.notes || '');
      setIdempotencyKey(editingPurchase.idempotencyKey || crypto.randomUUID());
      setLines(
        editingPurchase.lines.map((l) => {
          const prod = products.find((p) => p.productId === l.productId);
          const baseLabel = prod ? getProductBaseUnitLabel(prod) : 'unit';
          const options = prod ? getConfirmedPackagingOptions(prod) : [];
          const matchedOpt = options.find((o) => o.unitName === l.packUnit);
          const effectiveUnits =
            prod?.packConfigConfirmed && matchedOpt ? matchedOpt.unitsPerPackaging : 1;
          const packQty =
            effectiveUnits > 1 && l.quantity % effectiveUnits === 0
              ? Math.max(1, l.quantity / effectiveUnits)
              : l.quantity;
          return {
            productId: l.productId,
            batchNumber: l.batchNumber === 'PENDING' ? '' : l.batchNumber,
            mfgDate: l.mfgDate || '',
            expiryInput: formatExpiryDisplay(l.expiryDate),
            quantity: l.quantity,
            packUnit: effectiveUnits > 1 && matchedOpt ? matchedOpt.unitName : baseLabel,
            packQty,
            freeQuantity: l.freeQuantity ?? 0,
            purchasePriceRupees: (l.purchasePricePaise / 100).toFixed(2),
            sellingPriceRupees: (l.sellingPricePaise / 100).toFixed(2),
            discountRupees: ((l.discountPaise ?? 0) / 100).toFixed(2),
            gstPercent: ([0, 5, 12, 18].includes(Number(l.gstPercent))
              ? Number(l.gstPercent)
              : 12) as 0 | 5 | 12 | 18,
          };
        })
      );
    } else {
      const firstSup = activeSuppliers[0] || null;
      const today = getKolkataDateString();
      const terms = firstSup?.paymentTermsDays ?? 30;
      setSelectedSupplierId(firstSup?.supplierId || '');
      setSupplierInvoiceNo('');
      setPurchaseDate(today);
      setReceivedDate(today);
      setPaymentTermsDays(String(terms));
      setDueDate(computeKolkataDueDate(today, terms));
      setSupplyType('intra_state');
      setTaxMode('exclusive');
      setItcEligibility(firstSup?.gstin ? 'eligible' : 'ineligible');
      setInvoiceDiscountRupees('0.00');
      setNotes('');
      setIdempotencyKey(crypto.randomUUID());

      if (prefillLine) {
        lastConsumedPrefillRef.current = prefillLine;
        setLines([prefillLine]);
        onClearPrefill();
      } else {
        const defaultProd = products.find((p) => p.status === 'active') || products[0];
        setLines(defaultProd ? [buildDefaultLine(defaultProd)] : []);
      }
    }
  }, [open, editingPurchase?.purchaseId]);

  // Append prefillLine if scanned while modal is already open
  useEffect(() => {
    if (!open || !prefillLine || lastConsumedPrefillRef.current === prefillLine) return;
    lastConsumedPrefillRef.current = prefillLine;
    setLines((prev) => {
      if (
        prev.some(
          (l) =>
            l.productId === prefillLine.productId &&
            l.batchNumber === prefillLine.batchNumber &&
            prefillLine.batchNumber !== ''
        )
      ) {
        return prev;
      }
      return [...prev, prefillLine];
    });
    onClearPrefill();
  }, [open, prefillLine, onClearPrefill]);

  // Auto-select newly created supplier from quick-add modal
  useEffect(() => {
    if (!open || !newlyCreatedSupplierId) return;
    const sup = activeSuppliers.find((s) => s.supplierId === newlyCreatedSupplierId);
    if (!sup) return;
    setSelectedSupplierId(sup.supplierId);
    const terms = sup.paymentTermsDays ?? 30;
    setPaymentTermsDays(String(terms));
    setDueDate(computeKolkataDueDate(purchaseDate, terms));
    setItcEligibility(sup.gstin ? 'eligible' : 'ineligible');
    onConsumeNewlyCreatedSupplier?.();
  }, [open, newlyCreatedSupplierId, activeSuppliers, purchaseDate, onConsumeNewlyCreatedSupplier]);

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.supplierId === selectedSupplierId) || null,
    [suppliers, selectedSupplierId]
  );

  const handleSelectSupplier = (id: string) => {
    setSelectedSupplierId(id);
    const sup = suppliers.find((s) => s.supplierId === id);
    if (!sup) return;
    const terms = sup.paymentTermsDays ?? 30;
    setPaymentTermsDays(String(terms));
    setDueDate(computeKolkataDueDate(purchaseDate, terms));
    setItcEligibility(sup.gstin ? 'eligible' : 'ineligible');
  };

  const handleInvoiceDateChange = (nextDate: string) => {
    setPurchaseDate(nextDate);
    const days = Math.max(0, parseInt(paymentTermsDays, 10) || 0);
    setDueDate(computeKolkataDueDate(nextDate, days));
  };

  const handleTermsChange = (nextTermsRaw: string) => {
    setPaymentTermsDays(nextTermsRaw);
    const days = Math.max(0, parseInt(nextTermsRaw, 10) || 0);
    setDueDate(computeKolkataDueDate(purchaseDate, days));
  };

  const isDuplicateInvoice = useMemo(() => {
    if (!selectedSupplier || !supplierInvoiceNo.trim()) return false;
    const normInv = supplierInvoiceNo.trim().toLowerCase();
    return existingPurchases.some(
      (p) =>
        p.purchaseId !== editingPurchase?.purchaseId &&
        p.status === 'posted' &&
        (p.supplierId === selectedSupplier.supplierId ||
          p.supplierName.toLowerCase() === selectedSupplier.name.toLowerCase()) &&
        p.supplierInvoiceNo.toLowerCase() === normInv
    );
  }, [existingPurchases, selectedSupplier, supplierInvoiceNo, editingPurchase?.purchaseId]);

  const expiredLineFlags = useMemo(() => {
    return lines.map((line) => {
      try {
        const parsed = parseExpiryMonthYear(line.expiryInput);
        return isBatchExpired(parsed.expiryDate);
      } catch {
        return false;
      }
    });
  }, [lines]);

  const hasExpiredLines = expiredLineFlags.some(Boolean);

  const liveSummary = useMemo(() => {
    try {
      const invDisc = Math.max(0, parseRupeesToPaise(invoiceDiscountRupees || '0'));
      return {
        error: null as string | null,
        summary: computePurchaseSummary({
          lines: lines.map((l) => {
            let rate = 0;
            let disc = 0;
            try {
              rate = Math.max(0, parseRupeesToPaise(l.purchasePriceRupees || '0'));
            } catch {}
            try {
              disc = Math.max(0, parseRupeesToPaise(l.discountRupees || '0'));
            } catch {}
            return {
              quantity: Math.max(1, Number(l.quantity) || 1),
              freeQuantity: Math.max(0, Number(l.freeQuantity) || 0),
              purchasePricePaise: rate,
              discountPaise: disc,
              gstPercent: l.gstPercent,
              taxMode,
            };
          }),
          invoiceDiscountPaise: invDisc,
          supplyType,
          itcEligibility,
          hasSupplierGstin: Boolean(selectedSupplier?.gstin),
        }),
      };
    } catch (err: any) {
      return { error: err?.message || 'Check line values', summary: null };
    }
  }, [lines, invoiceDiscountRupees, taxMode, supplyType, itcEligibility, selectedSupplier?.gstin]);

  if (!open) return null;

  const addLine = () => {
    const defaultProd = products.find((p) => p.status === 'active') || products[0];
    if (!defaultProd) {
      setFormError('Add a medicine to your pharmacy catalogue before creating purchases.');
      return;
    }
    setLines((prev) => [...prev, buildDefaultLine(defaultProd)]);
  };

  const buildPayload = (isDraft: boolean): Partial<Purchase> | null => {
    if (!selectedSupplier) {
      setFormError('Select an active supplier from the Supplier Directory.');
      return null;
    }
    if (selectedSupplier.status !== 'active') {
      setFormError(`Supplier ${selectedSupplier.name} is archived and cannot receive orders.`);
      return null;
    }
    if (!isDraft && !supplierInvoiceNo.trim()) {
      setFormError('Supplier invoice number is required to post a GRN.');
      return null;
    }
    if (lines.length === 0) {
      setFormError('Add at least one medicine line.');
      return null;
    }

    let invDiscountPaise = 0;
    try {
      invDiscountPaise = parseRupeesToPaise(invoiceDiscountRupees || '0');
    } catch {
      setFormError('Invalid invoice discount amount.');
      return null;
    }
    if (invDiscountPaise < 0) {
      setFormError('Invoice discount cannot be negative.');
      return null;
    }

    const processedLines: PurchaseLine[] = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const prod = products.find((p) => p.productId === l.productId);
      if (!prod) {
        setFormError(`Product not found for line ${i + 1}.`);
        return null;
      }

      if (!isDraft && !l.batchNumber.trim()) {
        setFormError(`Batch number is required for ${prod.name}.`);
        return null;
      }

      let expiryIso: string;
      let expiryDisplay = '';
      if (isDraft) {
        try {
          const parsed = parseExpiryMonthYear(l.expiryInput);
          expiryIso = parsed.expiryDate.toISOString();
        } catch {
          expiryIso = new Date(Date.now() + 365 * 86400000).toISOString();
        }
      } else {
        let parsedExp: { expiryDate: Date; display: string };
        try {
          parsedExp = parseExpiryMonthYear(l.expiryInput);
        } catch (e: any) {
          setFormError(`Invalid expiry for ${prod.name}: ${e.message}`);
          return null;
        }
        expiryIso = parsedExp.expiryDate.toISOString();
        expiryDisplay = parsedExp.display;

        if (isBatchExpired(parsedExp.expiryDate)) {
          if (!allowExpiredException) {
            setFormError(
              `Batch expiry for ${prod.name} (${expiryDisplay}) has already expired. Authorize the exception and provide a reason to proceed.`
            );
            return null;
          }
          if (expiredExceptionReason.trim().length < 5) {
            setFormError('Provide an authorization reason of at least 5 characters for expired batches.');
            return null;
          }
        }

        if (l.mfgDate && l.mfgDate > getKolkataDateString(parsedExp.expiryDate)) {
          setFormError(`Manufacturing date for ${prod.name} cannot be after expiry date.`);
          return null;
        }
      }

      let pPrice = 0;
      let sPrice = 0;
      let lineDisc = 0;
      try {
        pPrice = parseRupeesToPaise(l.purchasePriceRupees || '0');
        sPrice = parseRupeesToPaise(l.sellingPriceRupees || '0');
        lineDisc = parseRupeesToPaise(l.discountRupees || '0');
      } catch {
        setFormError(`Invalid price or discount value on line ${i + 1} (${prod.name}).`);
        return null;
      }

      if (!isDraft) {
        if (pPrice <= 0) {
          setFormError(`Purchase rate for ${prod.name} must be positive.`);
          return null;
        }
        if (pPrice > prod.mrpPaise) {
          setFormError(`Purchase rate for ${prod.name} cannot exceed MRP (${formatPaise(prod.mrpPaise)}).`);
          return null;
        }
        if (sPrice < pPrice) {
          setFormError(`Selling price for ${prod.name} cannot be less than purchase rate.`);
          return null;
        }
        if (sPrice > prod.mrpPaise) {
          setFormError(`Selling price for ${prod.name} cannot exceed MRP (${formatPaise(prod.mrpPaise)}).`);
          return null;
        }
      }

      const qty = Math.max(1, Math.round(Number(l.quantity) || 1));
      const freeQty = Math.max(0, Math.round(Number(l.freeQuantity) || 0));
      if (lineDisc > qty * pPrice) {
        setFormError(`Line discount for ${prod.name} exceeds line gross amount.`);
        return null;
      }

      const options = getConfirmedPackagingOptions(prod);
      const selectedOpt =
        prod.packConfigConfirmed === true
          ? options.find((o) => o.unitName === l.packUnit) || options[0]
          : options[0];
      const packQty =
        selectedOpt.unitsPerPackaging > 1 && qty % selectedOpt.unitsPerPackaging === 0
          ? qty / selectedOpt.unitsPerPackaging
          : qty;

      processedLines.push({
        productId: prod.productId,
        productNameSnapshot: prod.name,
        batchNumber: (l.batchNumber.trim() || 'PENDING').toUpperCase(),
        mfgDate: l.mfgDate || null,
        expiryDate: expiryIso,
        quantity: qty,
        packUnit: selectedOpt.unitName,
        packQty,
        unitsPerPackSnapshot: selectedOpt.unitsPerPackaging,
        freeQuantity: freeQty,
        purchasePricePaise: pPrice,
        sellingPricePaise: sPrice,
        discountPaise: lineDisc,
        gstPercent: l.gstPercent,
        taxMode,
        lineTotalPaise: Math.max(0, qty * pPrice - lineDisc),
      });
    }

    if (liveSummary.error) {
      setFormError(liveSummary.error);
      return null;
    }

    const terms = Math.max(0, parseInt(paymentTermsDays, 10) || 0);
    return {
      purchaseId: editingPurchase?.purchaseId,
      poNumber: editingPurchase?.poNumber,
      supplierId: selectedSupplier.supplierId,
      supplierName: selectedSupplier.name,
      supplierGstin: selectedSupplier.gstin || null,
      supplierInvoiceNo: supplierInvoiceNo.trim() || (isDraft ? 'PO-PENDING-INV' : ''),
      purchaseDate,
      receivedDate: isDraft ? null : receivedDate || getKolkataDateString(),
      dueDate: dueDate || computeKolkataDueDate(purchaseDate, terms),
      paymentTermsDays: terms,
      supplyType,
      taxMode,
      itcEligibility: selectedSupplier.gstin ? itcEligibility : 'ineligible',
      invoiceDiscountPaise: invDiscountPaise,
      notes: notes.trim() || null,
      idempotencyKey,
      lines: processedLines,
    };
  };

  const handleSaveDraftClick = async () => {
    if (!isOnline) {
      setFormError('You need internet connectivity to save purchase orders.');
      return;
    }
    setFormError(null);
    const payload = buildPayload(true);
    if (!payload) return;

    setIsSavingDraft(true);
    try {
      await onSaveDraft(payload);
    } catch (err: any) {
      setFormError(err?.message || 'Failed to save draft purchase order.');
    } finally {
      setIsSavingDraft(false);
    }
  };

  const handlePostGrnClick = async (mergeLines: boolean) => {
    if (!isOnline) {
      setFormError('You need internet connectivity to post GRN & update stock.');
      return;
    }
    setFormError(null);
    const payload = buildPayload(false);
    if (!payload) return;

    setIsPosting(true);
    try {
      await onPostGrn(payload, {
        mergeLines,
        allowExpiredException: hasExpiredLines && allowExpiredException,
        expiredExceptionReason:
          hasExpiredLines && allowExpiredException ? expiredExceptionReason.trim() : undefined,
        receivedDate: receivedDate || getKolkataDateString(),
      });
      setBatchConflict(null);
    } catch (err: any) {
      const msg = err?.message || '';
      if (msg.startsWith('batch_exists:')) {
        setBatchConflict({ batchNumber: msg.replace('batch_exists:', '') });
      } else {
        setFormError(msg || 'Failed to post GRN.');
      }
    } finally {
      setIsPosting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto">
      {/* Batch conflict overlay */}
      {batchConflict && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-6 border border-slate-200 space-y-4 text-center">
            <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-700 flex items-center justify-center mx-auto border border-amber-200">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div>
              <h4 className="text-base font-bold text-slate-900">Batch Already Exists</h4>
              <p className="text-xs text-slate-600 mt-1">
                Batch <strong>{batchConflict.batchNumber}</strong> is already present in stock. Add these units (weighted cost) or change the batch number?
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => handlePostGrnClick(true)}
                className="w-full py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold min-h-[44px]"
              >
                Add Units to Existing Batch {batchConflict.batchNumber}
              </button>
              <button
                type="button"
                onClick={() => setBatchConflict(null)}
                className="w-full py-2.5 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-semibold min-h-[44px]"
              >
                Edit Batch Number Instead
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="po-modal-title"
        className="w-full max-w-5xl bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200 my-auto"
      >
        <div className="flex items-center justify-between px-6 py-4 bg-slate-900 text-white">
          <div className="flex items-center gap-2">
            <Truck className="w-5 h-5 text-teal-400" />
            <div>
              <h3 id="po-modal-title" className="font-semibold text-sm flex items-center gap-2 flex-wrap">
                <span>
                  {editingPurchase
                    ? `Draft PO ${editingPurchase.poNumber || ''} · Convert or Update`
                    : initialMode === 'draft'
                      ? 'New Purchase Order (Draft)'
                      : 'New Purchase Entry / Stock Inward (GRN)'}
                </span>
                {activeBranchLabel && (
                  <span className="px-2 py-0.5 rounded-md bg-teal-500/20 text-teal-200 text-[10px] font-semibold border border-teal-400/30">
                    Branch: {activeBranchLabel}
                  </span>
                )}
              </h3>
              <p className="text-[11px] text-slate-300">
                Save as Draft PO without altering stock, or Post GRN to inward batches and update supplier payable.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close purchase entry modal"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-white p-1 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto text-xs">

          {isDuplicateInvoice && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Invoice #{supplierInvoiceNo} for {selectedSupplier?.name} is already posted. Verify before posting to prevent duplicate stock inward.
              </span>
            </div>
          )}

          {/* Supplier & Document Header */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5">
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="purchase-supplier-select" className="block font-semibold text-slate-700">
                  Supplier (Directory) *
                </label>
                <button
                  type="button"
                  onClick={onOpenNewSupplier}
                  className="text-[11px] font-semibold text-teal-700 hover:underline"
                >
                  + New Supplier
                </button>
              </div>
              <select
                id="purchase-supplier-select"
                value={selectedSupplierId}
                onChange={(e) => handleSelectSupplier(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-semibold"
              >
                <option value="">Select active supplier...</option>
                {activeSuppliers.map((s) => (
                  <option key={s.supplierId} value={s.supplierId}>
                    {s.name}
                    {s.supplierCode ? ` (${s.supplierCode})` : ''}
                  </option>
                ))}
              </select>
              {selectedSupplier && (
                <div className="mt-1 text-[11px] text-slate-500">
                  {[
                    selectedSupplier.gstin ? `GSTIN ${selectedSupplier.gstin}` : 'Unregistered (No GSTIN)',
                    selectedSupplier.drugLicenceNo && `DL ${selectedSupplier.drugLicenceNo}`,
                    `Payable ${formatPaise(selectedSupplier.payableBalancePaise)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
            </div>

            <div className="sm:col-span-3">
              <label htmlFor="purchase-invoice-no" className="block font-semibold text-slate-700 mb-1">
                Supplier Invoice # {initialMode === 'grn' ? '*' : '(Req. on GRN)'}
              </label>
              <input
                id="purchase-invoice-no"
                type="text"
                value={supplierInvoiceNo}
                onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                placeholder="e.g. APX-26-1099"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="purchase-date-input" className="block font-semibold text-slate-700 mb-1">
                PO / Invoice Date *
              </label>
              <input
                id="purchase-date-input"
                type="date"
                max={getKolkataDateString()}
                value={purchaseDate}
                onChange={(e) => handleInvoiceDateChange(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="purchase-received-date" className="block font-semibold text-slate-700 mb-1">
                GRN Received Date
              </label>
              <input
                id="purchase-received-date"
                type="date"
                max={getKolkataDateString()}
                value={receivedDate}
                onChange={(e) => setReceivedDate(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
              />
            </div>
          </div>

          {/* Terms, Tax Mode, Supply Type, ITC Eligibility, Invoice Discount */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-200">
            <div>
              <label htmlFor="purchase-terms-days" className="block font-semibold text-slate-700 mb-1">
                Terms (Days)
              </label>
              <input
                id="purchase-terms-days"
                type="number"
                min={0}
                max={365}
                value={paymentTermsDays}
                onChange={(e) => handleTermsChange(e.target.value)}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="purchase-due-date" className="block font-semibold text-slate-700 mb-1">
                Due Date
              </label>
              <input
                id="purchase-due-date"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg font-mono"
              />
            </div>

            <div>
              <label htmlFor="purchase-supply-type" className="block font-semibold text-slate-700 mb-1">
                Supply Type
              </label>
              <select
                id="purchase-supply-type"
                value={supplyType}
                onChange={(e) => setSupplyType(e.target.value as PurchaseSupplyType)}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg"
              >
                <option value="intra_state">Intra-State (CGST+SGST)</option>
                <option value="inter_state">Inter-State (IGST)</option>
              </select>
            </div>

            <div>
              <label htmlFor="purchase-tax-mode" className="block font-semibold text-slate-700 mb-1">
                Rate GST Basis
              </label>
              <select
                id="purchase-tax-mode"
                value={taxMode}
                onChange={(e) => setTaxMode(e.target.value as PurchaseTaxMode)}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg"
              >
                <option value="exclusive">Exclusive (+GST)</option>
                <option value="inclusive">Inclusive of GST</option>
              </select>
            </div>

            <div>
              <label htmlFor="purchase-itc-eligibility" className="block font-semibold text-slate-700 mb-1">
                ITC Eligibility
              </label>
              <select
                id="purchase-itc-eligibility"
                disabled={!selectedSupplier?.gstin}
                value={selectedSupplier?.gstin ? itcEligibility : 'ineligible'}
                onChange={(e) => setItcEligibility(e.target.value as ItcEligibility)}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              >
                <option value="eligible">Eligible</option>
                <option value="pending_gstr2b">Pending GSTR-2B</option>
                <option value="blocked_17_5">Blocked u/s 17(5)</option>
                <option value="ineligible">Ineligible</option>
              </select>
            </div>

            <div>
              <label htmlFor="purchase-inv-discount" className="block font-semibold text-slate-700 mb-1">
                Invoice Disc (₹)
              </label>
              <input
                id="purchase-inv-discount"
                type="text"
                value={invoiceDiscountRupees}
                onChange={(e) => setInvoiceDiscountRupees(e.target.value)}
                className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums text-right"
              />
            </div>
          </div>

          {/* Line Items */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-slate-200">
              <span className="font-bold text-slate-900 text-sm">Medicine Lines ({lines.length})</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold inline-flex items-center gap-1.5"
                >
                  <ScanBarcode className="w-3.5 h-3.5 text-teal-400" />
                  <span>Scan Barcode / Strip</span>
                </button>
                <button
                  type="button"
                  onClick={addLine}
                  className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg font-semibold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Item</span>
                </button>
              </div>
            </div>

            {lines.map((line, idx) => {
              const prod = products.find((p) => p.productId === line.productId);
              const calc = liveSummary.summary?.lines[idx];
              const isExpired = expiredLineFlags[idx];
              return (
                <div
                  key={idx}
                  className={`p-3.5 rounded-xl border space-y-3 ${
                    isExpired ? 'bg-red-50/50 border-red-300' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                    <div className="sm:col-span-5">
                      <label
                        htmlFor={`purchase-line-${idx}-product`}
                        className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                      >
                        Medicine
                      </label>
                      <select
                        id={`purchase-line-${idx}-product`}
                        value={line.productId}
                        onChange={(e) => {
                          const newP = products.find((p) => p.productId === e.target.value);
                          setLines((prev) => {
                            const u = [...prev];
                            if (newP) {
                              const defOpt = getConfirmedPackagingOptions(newP);
                              const chosenOpt =
                                newP.packConfigConfirmed === true
                                  ? defOpt.find((o) => o.isDefaultPurchaseUnit) || defOpt[0]
                                  : defOpt[0];
                              const nextPackQty = chosenOpt.unitsPerPackaging > 1 ? 1 : 10;
                              u[idx] = {
                                ...u[idx],
                                productId: e.target.value,
                                packUnit: chosenOpt.unitName,
                                packQty: nextPackQty,
                                quantity: nextPackQty * chosenOpt.unitsPerPackaging,
                                purchasePriceRupees: ((newP.mrpPaise * 0.75) / 100).toFixed(2),
                                sellingPriceRupees: (newP.mrpPaise / 100).toFixed(2),
                                gstPercent: ([0, 5, 12, 18].includes(newP.gstPercent)
                                  ? newP.gstPercent
                                  : 12) as 0 | 5 | 12 | 18,
                              };
                            } else {
                              u[idx] = { ...u[idx], productId: e.target.value };
                            }
                            return u;
                          });
                        }}
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg font-semibold"
                      >
                        {products.map((p) => (
                          <option key={p.productId} value={p.productId}>
                            {p.name} ({p.strength}){p.status !== 'active' ? ' [Archived]' : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-3">
                      <label
                        htmlFor={`purchase-line-${idx}-batch`}
                        className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                      >
                        Batch # (Req. on GRN)
                      </label>
                      <input
                        id={`purchase-line-${idx}-batch`}
                        type="text"
                        value={line.batchNumber}
                        onChange={(e) =>
                          setLines((prev) => {
                            const u = [...prev];
                            u[idx] = { ...u[idx], batchNumber: e.target.value };
                            return u;
                          })
                        }
                        placeholder="e.g. DL26B01"
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg font-mono uppercase"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`purchase-line-${idx}-mfg`}
                        className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                      >
                        Mfg (Opt)
                      </label>
                      <input
                        id={`purchase-line-${idx}-mfg`}
                        type="date"
                        value={line.mfgDate}
                        onChange={(e) =>
                          setLines((prev) => {
                            const u = [...prev];
                            u[idx] = { ...u[idx], mfgDate: e.target.value };
                            return u;
                          })
                        }
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg font-mono"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`purchase-line-${idx}-exp`}
                        className={`block text-[11px] font-semibold mb-0.5 ${
                          isExpired ? 'text-red-700' : 'text-slate-600'
                        }`}
                      >
                        Exp (MM/YYYY){isExpired ? ' · EXPIRED' : ''}
                      </label>
                      <input
                        id={`purchase-line-${idx}-exp`}
                        type="text"
                        value={line.expiryInput}
                        onChange={(e) =>
                          setLines((prev) => {
                            const u = [...prev];
                            u[idx] = { ...u[idx], expiryInput: e.target.value };
                            return u;
                          })
                        }
                        placeholder="MM/YYYY"
                        className={`w-full p-2 bg-white border rounded-lg font-mono ${
                          isExpired ? 'border-red-500 text-red-800 font-bold' : 'border-slate-300'
                        }`}
                      />
                    </div>
                  </div>

                  {(() => {
                    const baseLabel = prod ? getProductBaseUnitLabel(prod) : 'unit';
                    const packOptions = prod ? getConfirmedPackagingOptions(prod) : [];
                    const selectedPackOpt =
                      prod?.packConfigConfirmed === true
                        ? packOptions.find((o) => o.unitName === line.packUnit) || packOptions[0]
                        : packOptions[0];
                    const unitsPerPack = selectedPackOpt?.unitsPerPackaging || 1;
                    const displayPackQty =
                      unitsPerPack > 1 && line.packQty
                        ? line.packQty
                        : Math.max(1, Math.round(line.quantity / unitsPerPack));

                    return (
                      <>
                        {prod && prod.packConfigConfirmed !== true && (
                          <div className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-medium">
                            Pack config unconfirmed — inwarding in base units ({baseLabel}) only. Confirm packs in Inventory before buying by strip/box.
                          </div>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5 items-end">
                          <div className="sm:col-span-2">
                            <label
                              htmlFor={`purchase-line-${idx}-unit`}
                              className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                            >
                              Pack Unit
                            </label>
                            <select
                              id={`purchase-line-${idx}-unit`}
                              value={selectedPackOpt?.unitName || baseLabel}
                              disabled={!prod || prod.packConfigConfirmed !== true}
                              onChange={(e) => {
                                const opt =
                                  packOptions.find((o) => o.unitName === e.target.value) ||
                                  packOptions[0];
                                const curPackQty = Math.max(1, line.packQty || 1);
                                setLines((prev) => {
                                  const u = [...prev];
                                  u[idx] = {
                                    ...u[idx],
                                    packUnit: opt.unitName,
                                    packQty: curPackQty,
                                    quantity: curPackQty * opt.unitsPerPackaging,
                                  };
                                  return u;
                                });
                              }}
                              className="w-full p-2 bg-white border border-slate-300 rounded-lg font-medium disabled:bg-slate-100"
                            >
                              {packOptions.map((opt) => (
                                <option key={opt.unitName} value={opt.unitName}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-1">
                            <label
                              htmlFor={`purchase-line-${idx}-qty`}
                              className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                            >
                              {unitsPerPack > 1 ? 'Packs *' : 'Paid *'}
                            </label>
                            <input
                              id={`purchase-line-${idx}-qty`}
                              type="number"
                              min={1}
                              value={displayPackQty}
                              onChange={(e) => {
                                const nextPack = Math.max(1, parseInt(e.target.value, 10) || 1);
                                setLines((prev) => {
                                  const u = [...prev];
                                  u[idx] = {
                                    ...u[idx],
                                    packUnit: selectedPackOpt?.unitName || baseLabel,
                                    packQty: nextPack,
                                    quantity: nextPack * unitsPerPack,
                                  };
                                  return u;
                                });
                              }}
                              className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-1">
                            <label
                              htmlFor={`purchase-line-${idx}-free`}
                              className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                            >
                              Free ({baseLabel})
                            </label>
                            <input
                              id={`purchase-line-${idx}-free`}
                              type="number"
                              min={0}
                              value={line.freeQuantity}
                              onChange={(e) =>
                                setLines((prev) => {
                                  const u = [...prev];
                                  u[idx] = {
                                    ...u[idx],
                                    freeQuantity: Math.max(0, parseInt(e.target.value, 10) || 0),
                                  };
                                  return u;
                                })
                              }
                              className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <label
                              htmlFor={`purchase-line-${idx}-cost`}
                              className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                            >
                              Rate (₹ / {baseLabel})
                            </label>
                            <input
                              id={`purchase-line-${idx}-cost`}
                              type="text"
                              value={line.purchasePriceRupees}
                              onChange={(e) =>
                                setLines((prev) => {
                                  const u = [...prev];
                                  u[idx] = { ...u[idx], purchasePriceRupees: e.target.value };
                                  return u;
                                })
                              }
                              className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums text-right"
                            />
                          </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`purchase-line-${idx}-mrp`}
                        className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                      >
                        MRP (₹)
                      </label>
                      <input
                        id={`purchase-line-${idx}-mrp`}
                        type="text"
                        value={line.sellingPriceRupees}
                        onChange={(e) =>
                          setLines((prev) => {
                            const u = [...prev];
                            u[idx] = { ...u[idx], sellingPriceRupees: e.target.value };
                            return u;
                          })
                        }
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums text-right"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`purchase-line-${idx}-disc`}
                        className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                      >
                        Line Disc (₹)
                      </label>
                      <input
                        id={`purchase-line-${idx}-disc`}
                        type="text"
                        value={line.discountRupees}
                        onChange={(e) =>
                          setLines((prev) => {
                            const u = [...prev];
                            u[idx] = { ...u[idx], discountRupees: e.target.value };
                            return u;
                          })
                        }
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums text-right"
                      />
                    </div>

                    <div className="sm:col-span-1">
                      <label
                        htmlFor={`purchase-line-${idx}-gst`}
                        className="block text-[11px] font-semibold text-slate-600 mb-0.5"
                      >
                        GST%
                      </label>
                      <select
                        id={`purchase-line-${idx}-gst`}
                        value={line.gstPercent}
                        onChange={(e) =>
                          setLines((prev) => {
                            const u = [...prev];
                            u[idx] = {
                              ...u[idx],
                              gstPercent: Number(e.target.value) as 0 | 5 | 12 | 18,
                            };
                            return u;
                          })
                        }
                        className="w-full p-2 bg-white border border-slate-300 rounded-lg tabular-nums"
                      >
                        <option value={0}>0%</option>
                        <option value={5}>5%</option>
                        <option value={12}>12%</option>
                        <option value={18}>18%</option>
                      </select>
                    </div>

                    <div className="sm:col-span-1 flex justify-end">
                      <button
                        type="button"
                        aria-label={`Remove line ${idx + 1}`}
                        onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-2 text-slate-400 hover:text-red-600 rounded-lg"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                      </>
                    );
                  })()}

                  <div className="flex flex-wrap justify-between items-center gap-2 text-[11px] text-slate-600 pt-1.5 border-t border-slate-200">
                    <span>
                      Base Qty: <strong>{line.quantity}</strong> {prod ? getProductBaseUnitLabel(prod) : 'units'}
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      MRP Cap: {prod ? formatPaise(prod.mrpPaise) : '—'}
                      {calc && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span>Physical Inward: {calc.physicalUnits} base units</span>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span>Eff. Unit Cost: {formatPaise(calc.effectiveUnitCostPaise)}</span>
                        </>
                      )}
                    </span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {calc
                        ? `Taxable ${formatPaise(calc.taxablePaise)} + GST ${formatPaise(calc.gstPaise)} = ${formatPaise(calc.lineTotalPaise)}`
                        : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Expired batch authorization workflow */}
          {hasExpiredLines && (
            <div className="p-4 bg-red-50 border border-red-300 rounded-xl space-y-3 text-red-900">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-red-800">Expired Batch Detected — Authorization Required</div>
                  <p className="text-[11px] text-red-800 mt-0.5">
                    Posting expired stock requires explicit pharmacy owner authorization and an audit reason.
                  </p>
                </div>
              </div>
              <label htmlFor="purchase-allow-expired-exception" className="flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  id="purchase-allow-expired-exception"
                  type="checkbox"
                  checked={allowExpiredException}
                  onChange={(e) => setAllowExpiredException(e.target.checked)}
                  className="w-4 h-4 rounded text-red-700"
                />
                <span>Authorize expired batch inward exception</span>
              </label>
              {allowExpiredException && (
                <div>
                  <label htmlFor="purchase-expired-exception-reason" className="block font-semibold text-red-900 mb-1">
                    Exception Reason (min 5 characters) *
                  </label>
                  <input
                    id="purchase-expired-exception-reason"
                    type="text"
                    value={expiredExceptionReason}
                    onChange={(e) => setExpiredExceptionReason(e.target.value)}
                    placeholder="e.g. Logging historical expired stock for vendor credit return"
                    className="w-full p-2.5 bg-white border border-red-300 rounded-xl text-slate-900"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="purchase-notes-input" className="block font-semibold text-slate-700 mb-1">
              PO / GRN Notes (Optional)
            </label>
            <input
              id="purchase-notes-input"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Delivery challan reference, cold chain verification, or reorder notes"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
            />
          </div>

          {/* Invoice Tax & ITC Summary Banner */}
          {liveSummary.summary && (
            <div className="p-4 bg-slate-900 text-white rounded-xl grid grid-cols-2 sm:grid-cols-6 gap-3 items-center">
              <div>
                <div className="text-[11px] text-slate-400">Taxable Value</div>
                <div className="font-bold tabular-nums">{formatPaise(liveSummary.summary.taxablePaise)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Total Discount</div>
                <div className="font-bold tabular-nums">{formatPaise(liveSummary.summary.totalDiscountPaise)}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">
                  {supplyType === 'inter_state' ? 'IGST' : 'CGST + SGST'}
                </div>
                <div className="font-bold tabular-nums">
                  {supplyType === 'inter_state'
                    ? formatPaise(liveSummary.summary.igstPaise)
                    : `${formatPaise(liveSummary.summary.cgstPaise)} + ${formatPaise(liveSummary.summary.sgstPaise)}`}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Eligible ITC</div>
                <div className="font-bold tabular-nums text-emerald-300">
                  {formatPaise(liveSummary.summary.itcEligiblePaise)}
                </div>
              </div>
              <div className="sm:col-span-2 text-right">
                <div className="text-[11px] text-slate-400">Payable Invoice Total</div>
                <div className="text-xl font-bold tabular-nums text-teal-300">
                  {formatPaise(liveSummary.summary.totalPaise)}
                </div>
              </div>
            </div>
          )}

          {formError && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 min-h-[44px]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSavingDraft || isPosting || lines.length === 0}
              onClick={handleSaveDraftClick}
              className="px-5 py-2.5 rounded-xl border border-teal-700 text-teal-800 font-semibold hover:bg-teal-50 disabled:opacity-50 min-h-[44px]"
            >
              {isSavingDraft ? 'Saving PO...' : editingPurchase ? 'Update Draft PO' : 'Save as Draft PO'}
            </button>
            <button
              type="button"
              disabled={isPosting || isSavingDraft || lines.length === 0}
              onClick={() => handlePostGrnClick(false)}
              className="flex-1 py-2.5 px-5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
            >
              {isPosting
                ? 'Posting GRN & Stock...'
                : editingPurchase
                  ? 'Convert PO to GRN & Post Stock'
                  : 'Post GRN & Update Stock'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
