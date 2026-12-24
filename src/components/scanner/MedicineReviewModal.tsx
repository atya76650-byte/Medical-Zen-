import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  LogIn,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
  Database,
  Globe,
  FileEdit,
  Search,
  PackageCheck,
  ExternalLink,
  Link2,
  FilePlus2,
  QrCode,
  Ban,
} from 'lucide-react';
import {
  DosageForm,
  MedicineMatchSource,
  ScanAuditEventPayload,
  ScanStaffDecision,
} from '../../types/pharmacy.ts';
import {
  getExpiryAlertStatus,
  normalizeDosageForm,
  parseGs1Barcode,
} from '../../domain/gs1Parser.ts';
import {
  type ParsedScanPayload,
  type ScanCaptureMethod,
  parseScanPayload,
} from '../../domain/scanPayloadParser.ts';
import {
  type CatalogueComparisonResult,
  type VerificationEvidence,
  buildSafePayloadPreview,
  compareScannedWithCatalogue,
  verifyMedicinePayload,
} from '../../domain/verificationService.ts';
import {
  detectDuplicateBarcode,
  type MatchConfidence,
  normalizeText,
  parsePackUnits,
} from '../../domain/medicineMatcher.ts';
import {
  IndexedMedicineHit,
  LookupResult,
  runMedicineIdentificationPipeline,
  saveUserMedicine,
  searchReferenceCatalog250k,
} from '../../services/medicineCatalogService.ts';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';
import { usePharmacy } from '../../services/store.tsx';
import {
  getKolkataDateString,
  isBatchExpired,
  kolkataEndOfMonthUtcMs,
  parseRupeesToPaise,
} from '../../domain/rules.ts';

export interface MedicineReviewRequest {
  rawBarcode?: string;
  symbology?: string | null;
  captureMethod?: ScanCaptureMethod;
  imageBase64?: string;
  mimeType?: string;
  selectedRecord?: IndexedMedicineHit;
}

export interface MedicineReviewSavedOutcome {
  savedTarget: 'pharmacy' | 'cabinet' | 'batch_linked' | 'purchase_draft';
  productId?: string;
  batchId?: string;
  purchaseId?: string;
  addedStockQuantity?: number;
}

export interface PurchaseLineSelectionPayload {
  productId: string;
  batchNumber: string;
  mfgDate?: string;
  expiryDate?: string;
  mrpRupees?: string;
}

interface MedicineReviewModalProps {
  open: boolean;
  request: MedicineReviewRequest | null;
  onClose: () => void;
  onSaved?: (outcome?: MedicineReviewSavedOutcome) => void;
  onSelectForPurchase?: (selection: PurchaseLineSelectionPayload) => void;
}

async function compressFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        const maxEdge = 1600;
        if (width > maxEdge || height > maxEdge) {
          if (width > height) {
            height = Math.round((height * maxEdge) / width);
            width = maxEdge;
          } else {
            width = Math.round((width * maxEdge) / height);
            height = maxEdge;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas context failed'));
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = String(e.target?.result || '');
    };
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

function isoDateToMonthYear(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})/);
  if (!m) return '';
  return `${m[2]}/${m[1]}`;
}

function monthEndIsoFromDate(dateStr: string): string {
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})/);
  if (!m) return dateStr;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  return new Date(kolkataEndOfMonthUtcMs(year, month)).toISOString();
}

export const MedicineReviewModal: React.FC<MedicineReviewModalProps> = ({
  open,
  request,
  onClose,
  onSaved,
  onSelectForPurchase,
}) => {
  const { firebaseUser, signIn, authBusy } = useFirebaseAuth();
  const {
    currentPharmacy,
    currentRole,
    products,
    productBarcodes,
    batches,
    isDemoMode,
    upsertProduct,
    linkBarcode,
    postPurchase,
    savePurchaseDraft,
    logScanAudit,
  } = usePharmacy();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canManagePharmacyInventory = Boolean(currentPharmacy && currentRole === 'owner');

  const [isLookingUp, setIsLookingUp] = useState(false);
  const [stepLabel, setStepLabel] = useState('Starting lookup...');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [matchSource, setMatchSource] = useState<MedicineMatchSource>('Manual Entry');
  const [catalogId, setCatalogId] = useState<string | null>(null);
  const [matchedProductId, setMatchedProductId] = useState<string | null>(null);
  const [confidence, setConfidence] = useState<MatchConfidence>('none');
  const [requiresConfirmation, setRequiresConfirmation] = useState(false);
  const [lookupWarnings, setLookupWarnings] = useState<string[]>([]);
  const [candidates, setCandidates] = useState<IndexedMedicineHit[]>([]);
  const [unreadableFields, setUnreadableFields] = useState<string[]>([]);
  const [uncertainFields, setUncertainFields] = useState<string[]>([]);
  const [safetyNotice, setSafetyNotice] = useState<string | null>(null);
  const [lookupNotes, setLookupNotes] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [parsedPayload, setParsedPayload] = useState<ParsedScanPayload | null>(null);
  const [verification, setVerification] = useState<VerificationEvidence | null>(null);
  const [comparison, setComparison] = useState<CatalogueComparisonResult | null>(null);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [blockAutoSave, setBlockAutoSave] = useState(false);
  const [isNonMedicinalExternalItem, setIsNonMedicinalExternalItem] = useState(false);

  // Target workflow: Pharmacy Inventory vs Personal Shelf
  const [saveTarget, setSaveTarget] = useState<'pharmacy' | 'cabinet'>(
    canManagePharmacyInventory ? 'pharmacy' : 'cabinet'
  );
  const [addStockNow, setAddStockNow] = useState<boolean>(false);

  // Editable Confirmation & Safety Review fields
  const [medicineName, setMedicineName] = useState('');
  const [genericSalt, setGenericSalt] = useState('');
  const [strength, setStrength] = useState('');
  const [dosageForm, setDosageForm] = useState<DosageForm>('tablet');
  const [manufacturer, setManufacturer] = useState('');
  const [packSize, setPackSize] = useState('10 units per strip');
  const [unitsPerPack, setUnitsPerPack] = useState(10);
  const [category, setCategory] = useState('');
  const [barcode, setBarcode] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [mfgDate, setMfgDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [quantity, setQuantity] = useState(10);
  const [mrpInput, setMrpInput] = useState('');
  const [purchasePriceInput, setPurchasePriceInput] = useState('');
  const [supplierName, setSupplierName] = useState('Opening / Direct Supplier');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState(() => `SCAN-${Date.now().toString().slice(-6)}`);
  const [dosageInstructions, setDosageInstructions] = useState('');
  const [allowExpiredException, setAllowExpiredException] = useState(false);
  const [expiredExceptionReason, setExpiredExceptionReason] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [quickQuery, setQuickQuery] = useState('');
  const [quickResults, setQuickResults] = useState<IndexedMedicineHit[]>([]);
  const [isQuickSearching, setIsQuickSearching] = useState(false);

  const emitScanAudit = async (
    decision: ScanStaffDecision,
    extra: {
      productId?: string | null;
      batchId?: string | null;
      purchaseId?: string | null;
      notes?: string | null;
    } = {}
  ) => {
    const rawStr = parsedPayload?.raw || request?.rawBarcode || barcode || '';
    if (!rawStr.trim() || !currentPharmacy) return;
    const activeParsed = parsedPayload || parseScanPayload(rawStr, { symbology: request?.symbology });
    const safe = buildSafePayloadPreview(activeParsed.raw || rawStr);
    const matchOutcome: ScanAuditEventPayload['catalogueMatchOutcome'] =
      activeParsed.classification === 'qr_url' || activeParsed.classification === 'qr_text'
        ? 'url_or_text'
        : matchedProductId || extra.productId
        ? 'pharmacy_product'
        : matchSource === 'Verified Catalog Match'
        ? catalogId?.startsWith('ref_')
          ? 'reference_250k'
          : 'starter_catalogue'
        : matchSource === 'External DB Match'
        ? 'external_db'
        : matchSource === 'AI Strip Scan — Please Verify'
        ? 'ocr_strip'
        : 'unmatched';

    await logScanAudit({
      captureMethod: request?.captureMethod || (request?.imageBase64 ? 'image_upload' : 'manual'),
      symbology: activeParsed.symbology || request?.symbology || null,
      classification: activeParsed.classification,
      parserVersion: activeParsed.parserVersion,
      payloadHashSha256: safe.payloadHashSha256,
      sanitizedPreview: safe.sanitizedPreview,
      gtin: activeParsed.gtin || barcode || null,
      batchNumber: batchNumber.trim() || activeParsed.batchNumber || null,
      verificationStatus: verification?.status || 'verification_unavailable',
      verificationProvider: verification?.providerId || 'none_configured',
      catalogueMatchOutcome: matchOutcome,
      staffDecision: decision,
      productId: extra.productId ?? matchedProductId ?? null,
      batchId: extra.batchId ?? selectedBatchId ?? null,
      purchaseId: extra.purchaseId ?? null,
      notes: extra.notes ?? null,
    });
  };

  const applyCandidate = (hit: IndexedMedicineHit) => {
    setMatchSource('Verified Catalog Match');
    setCatalogId(`ref_${hit.id}`);
    setConfidence(hit.matchConfidence || 'high');
    setRequiresConfirmation(false);
    setBlockAutoSave(false);
    setIsNonMedicinalExternalItem(false);
    setSafetyNotice(null);
    setLookupNotes(
      barcode
        ? `Selected candidate from 2.5L+ India DB · Barcode ${barcode} will link on save`
        : 'Selected candidate from 2,53,973+ Indian Medicine Index'
    );
    setMedicineName(hit.brandName);
    setGenericSalt(hit.genericSalt || '');
    setStrength(hit.strength || '');
    setDosageForm(normalizeDosageForm(String(hit.dosageForm || 'tablet')));
    setManufacturer(hit.manufacturer || '');
    setPackSize(hit.packSize || '10 units per strip');
    setUnitsPerPack(hit.unitsPerPack || parsePackUnits(hit.packSize) || 1);
    setCategory(hit.category || 'Allopathy');
    if (hit.mrp > 0) {
      setMrpInput(String(hit.mrp));
      if (!purchasePriceInput) {
        setPurchasePriceInput((hit.mrp * 0.75).toFixed(2));
      }
    }
    if (hit.isDiscontinued) {
      setLookupWarnings((prev) =>
        Array.from(new Set([...prev, `${hit.brandName} is marked discontinued in reference data.`]))
      );
    }
  };

  const applyLookupResult = (res: LookupResult) => {
    setMatchSource(res.matchSource);
    setCatalogId(res.catalogId);
    setMatchedProductId(res.productId || null);
    setConfidence(res.confidence);
    setRequiresConfirmation(res.requiresConfirmation);
    setLookupWarnings(res.warnings || []);
    setCandidates(res.candidates || []);
    setUnreadableFields(res.unreadableFields || []);
    setUncertainFields(res.uncertainFields || []);
    setSafetyNotice(res.safetyNotice || null);
    setLookupNotes(res.notes || null);
    setParsedPayload(res.parsedPayload);
    setVerification(res.verification);
    setComparison(res.comparison);
    setSelectedBatchId(res.comparison.matchedBatch?.batchId || null);
    setBlockAutoSave(Boolean(res.blockAutoSave));
    setIsNonMedicinalExternalItem(Boolean(res.isNonMedicinalExternalItem));
    setBarcode(res.barcode || '');
    setMedicineName(res.brandName || '');
    setGenericSalt(res.genericSalt || '');
    setStrength(res.strength || '');
    setDosageForm(res.dosageForm || 'tablet');
    setManufacturer(res.manufacturer || '');
    setPackSize(res.packSize || '10 units per strip');
    setUnitsPerPack(res.unitsPerPack || 10);
    setCategory(res.category || '');
    setBatchNumber(res.batchNumber || '');
    setMfgDate(res.mfgDate || '');
    setExpiryDate(res.expiryDate || '');
    const mrpStr = res.mrp !== null && res.mrp !== undefined ? String(res.mrp) : '';
    setMrpInput(mrpStr);
    if (res.mrp && res.mrp > 0) {
      setPurchasePriceInput((res.mrp * 0.75).toFixed(2));
    }
    // Only pre-enable stock inward when no existing active batch matched and GS1 lot/expiry were read
    if (
      (res.batchNumber || res.expiryDate) &&
      canManagePharmacyInventory &&
      !res.comparison.matchedBatch
    ) {
      setAddStockNow(true);
    }
  };

  useEffect(() => {
    if (!open || !request) return;

    let cancelled = false;
    setSaveSuccessMsg(null);
    setSaveError(null);
    setLookupError(null);
    setPreviewImage(request.imageBase64 || null);
    setSaveTarget(canManagePharmacyInventory ? 'pharmacy' : 'cabinet');
    setAddStockNow(Boolean(onSelectForPurchase));
    setSelectedBatchId(null);
    setBlockAutoSave(false);
    setIsNonMedicinalExternalItem(false);
    setQuantity(10);
    setDosageInstructions('');
    setAllowExpiredException(false);
    setExpiredExceptionReason('');
    setSupplierInvoiceNo(`SCAN-${Date.now().toString().slice(-6)}`);

    const run = async () => {
      setIsLookingUp(true);
      try {
        const res = await runMedicineIdentificationPipeline({
          rawBarcode: request.rawBarcode,
          symbology: request.symbology,
          imageBase64: request.imageBase64,
          mimeType: request.mimeType || 'image/jpeg',
          selectedRecord: request.selectedRecord,
          existingProducts: products,
          existingBarcodes: productBarcodes,
          existingBatches: batches,
          pharmacyId: currentPharmacy?.pharmacyId,
          onStepChange: (label) => {
            if (!cancelled) setStepLabel(label);
          },
        });
        if (!cancelled) {
          applyLookupResult(res);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          const fallbackParsed = parseScanPayload(request.rawBarcode || '', {
            symbology: request.symbology,
          });
          const gs1Fallback = parseGs1Barcode(request.rawBarcode || '');
          setLookupError(
            err instanceof Error
              ? err.message
              : 'Lookup failed. Capture a strip photo or fill details manually.'
          );
          setMatchSource('Manual Entry');
          setConfidence('none');
          setRequiresConfirmation(true);
          setCandidates([]);
          setParsedPayload(fallbackParsed);
          setVerification(await verifyMedicinePayload({ parsed: fallbackParsed }));
          setComparison(compareScannedWithCatalogue({ parsed: fallbackParsed }));
          setBarcode(gs1Fallback.gtin13 || gs1Fallback.gtin || '');
          setBatchNumber(gs1Fallback.batchNumber || '');
          setMfgDate(gs1Fallback.mfgDate || '');
          setExpiryDate(gs1Fallback.expiryDate || '');
        }
      } finally {
        if (!cancelled) setIsLookingUp(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [open, request, currentPharmacy?.pharmacyId, canManagePharmacyInventory, onSelectForPurchase]);

  const expiryAlert = useMemo(() => getExpiryAlertStatus(expiryDate), [expiryDate]);
  const isInwardDateExpired = useMemo(() => {
    if (!expiryDate.trim()) return false;
    return isBatchExpired(monthEndIsoFromDate(expiryDate));
  }, [expiryDate]);

  const combinedFlaggedFields = useMemo(() => {
    return new Set([...unreadableFields, ...uncertainFields]);
  }, [unreadableFields, uncertainFields]);

  const missingFieldLabels = useMemo(() => {
    const missing: string[] = [];
    if (!medicineName.trim()) missing.push('Brand Name');
    if (!genericSalt.trim()) missing.push('Generic Salt');
    if (!strength.trim() || strength.trim().toLowerCase() === 'standard') missing.push('Strength');
    if (!manufacturer.trim()) missing.push('Manufacturer');
    if (!packSize.trim()) missing.push('Pack Size');
    if (!mrpInput.trim() || Number(mrpInput) <= 0) missing.push('MRP');
    if (!barcode.trim()) missing.push('Barcode');
    return missing;
  }, [medicineName, genericSalt, strength, manufacturer, packSize, mrpInput, barcode]);

  // Duplicate barcode check across pharmacy productBarcodes
  const duplicateBarcodeCheck = useMemo(() => {
    if (!barcode.trim() || saveTarget !== 'pharmacy') {
      return { hasConflict: false, warning: null as string | null };
    }
    const existingLinks = productBarcodes.map((b) => ({
      productId: b.productId,
      productName: products.find((p) => p.productId === b.productId)?.name,
      barcode: b.barcode,
    }));
    const normalizedName = normalizeText(medicineName);
    const matchingExistingByName = products.find(
      (p) => p.status === 'active' && normalizeText(p.name) === normalizedName
    );
    const targetProductId = matchedProductId || matchingExistingByName?.productId;
    return detectDuplicateBarcode(barcode, existingLinks, targetProductId);
  }, [barcode, saveTarget, productBarcodes, products, medicineName, matchedProductId]);

  useEffect(() => {
    if (!open) {
      setQuickQuery('');
      setQuickResults([]);
      return;
    }
    const clean = quickQuery.trim();
    if (clean.length < 2) {
      setQuickResults([]);
      setIsQuickSearching(false);
      return;
    }
    let cancelled = false;
    setIsQuickSearching(true);
    const t = setTimeout(async () => {
      try {
        const res = await searchReferenceCatalog250k(clean, 10);
        if (!cancelled) setQuickResults(res.results || []);
      } catch {
        if (!cancelled) setQuickResults([]);
      } finally {
        if (!cancelled) setIsQuickSearching(false);
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, quickQuery]);

  const handleTriggerStripPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsLookingUp(true);
    setLookupError(null);
    setStepLabel('Step 3/3: Reading strip photo with Gemini Vision OCR...');
    try {
      const dataUrl = await compressFile(file);
      setPreviewImage(dataUrl);
      const res = await runMedicineIdentificationPipeline({
        rawBarcode: barcode || request?.rawBarcode,
        imageBase64: dataUrl,
        mimeType: 'image/jpeg',
        existingProducts: products,
        existingBarcodes: productBarcodes,
        pharmacyId: currentPharmacy?.pharmacyId,
        onStepChange: setStepLabel,
      });
      applyLookupResult(res);
    } catch (err: any) {
      setLookupError(err?.message || 'Could not extract strip details. Please enter manually.');
    } finally {
      setIsLookingUp(false);
    }
  };

  const handleConfirmAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);

    if (blockAutoSave) {
      setSaveError(
        'Saving is blocked for this non-medicinal external barcode. Select a verified medicine from the 2,53,973+ catalogue below before saving.'
      );
      return;
    }

    if (!medicineName.trim()) {
      setSaveError('Medicine name is required.');
      return;
    }
    if (mfgDate && expiryDate && mfgDate > expiryDate) {
      setSaveError('Manufacturing date cannot be later than expiry date.');
      return;
    }

    const mrpParsed = mrpInput.trim() ? parseFloat(mrpInput) : null;

    // Path A: Save into Pharmacy Inventory (Products + Barcode + optional Purchase Inward)
    if (saveTarget === 'pharmacy') {
      if (!canManagePharmacyInventory || !currentPharmacy) {
        setSaveError('Pharmacy owner access is required to add inventory products.');
        return;
      }
      if (!isDemoMode && !firebaseUser?.emailVerified) {
        setSaveError('Sign in with a verified Google account before updating pharmacy inventory.');
        return;
      }

      let mrpPaise = 0;
      try {
        mrpPaise = parseRupeesToPaise(mrpInput);
      } catch {
        setSaveError('Enter a valid positive MRP (₹) for pharmacy catalogue pricing.');
        return;
      }
      if (mrpPaise <= 0) {
        setSaveError('MRP must be positive.');
        return;
      }

      if (addStockNow && !onSelectForPurchase) {
        if (!batchNumber.trim()) {
          setSaveError('Batch number is required to post inward stock.');
          return;
        }
        if (!expiryDate.trim()) {
          setSaveError('Expiry date is required to post inward stock.');
          return;
        }
        if (quantity <= 0) {
          setSaveError('Inward quantity must be at least 1 unit.');
          return;
        }
        if (isInwardDateExpired) {
          if (!allowExpiredException) {
            setSaveError(
              'Expiry month has already passed. Check "Authorize expired batch inward exception" and provide a reason to proceed.'
            );
            return;
          }
          if (expiredExceptionReason.trim().length < 5) {
            setSaveError(
              'Provide an authorization reason of at least 5 characters to inward an expired batch.'
            );
            return;
          }
        }
      }

      setIsSaving(true);
      try {
        // Check if we can reuse an existing product instead of creating a duplicate
        const existingMatch =
          (matchedProductId && products.find((p) => p.productId === matchedProductId)) ||
          products.find(
            (p) =>
              p.status === 'active' &&
              normalizeText(p.name) === normalizeText(medicineName) &&
              normalizeText(p.strength) === normalizeText(strength || 'Standard')
          );

        const resolvedProduct =
          existingMatch ||
          (await upsertProduct({
            catalogueId: catalogId || undefined,
            name: medicineName.trim(),
            genericName: genericSalt.trim() || undefined,
            strength: strength.trim() || 'Standard',
            dosageForm,
            manufacturer: manufacturer.trim() || undefined,
            packSize: packSize.trim() || '10 units per strip',
            unitsPerPack: Math.max(1, Number(unitsPerPack) || 1),
            mrpPaise,
            gstPercent: 12,
            isScheduleH: false,
            source:
              matchSource === 'AI Strip Scan — Please Verify'
                ? 'pharmacist_confirmed_photo'
                : 'catalogue',
            verified: true,
          }));

        const cleanBarcode = barcode.replace(/[\s-]/g, '').trim();
        if (cleanBarcode && !duplicateBarcodeCheck.hasConflict) {
          const alreadyLinked = productBarcodes.some(
            (b) => b.productId === resolvedProduct.productId && b.barcode === cleanBarcode
          );
          if (!alreadyLinked && /^\d{8,14}$/.test(cleanBarcode)) {
            await linkBarcode(
              resolvedProduct.productId,
              cleanBarcode,
              cleanBarcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13'
            );
          }
        }

        // If invoked from PurchasesPage, hand back product + batch + mfgDate + expiryDate directly
        if (onSelectForPurchase) {
          onSelectForPurchase({
            productId: resolvedProduct.productId,
            batchNumber: batchNumber.trim().toUpperCase(),
            mfgDate: mfgDate || undefined,
            expiryDate: expiryDate ? isoDateToMonthYear(expiryDate) : undefined,
            mrpRupees: (mrpPaise / 100).toFixed(2),
          });
          setSaveSuccessMsg(`Added ${resolvedProduct.name} to purchase draft.`);
          setTimeout(() => onClose(), 500);
          return;
        }

        let postedQty = 0;
        if (addStockNow && batchNumber.trim() && expiryDate.trim() && quantity > 0) {
          let purchasePricePaise = Math.round(mrpPaise * 0.75);
          if (purchasePriceInput.trim()) {
            try {
              purchasePricePaise = parseRupeesToPaise(purchasePriceInput);
            } catch {
              purchasePricePaise = Math.round(mrpPaise * 0.75);
            }
          }
          if (purchasePricePaise <= 0 || purchasePricePaise > mrpPaise) {
            throw new Error('Purchase cost must be positive and cannot exceed MRP.');
          }

          await postPurchase(
            {
              supplierName: supplierName.trim() || 'Direct Supplier',
              supplierInvoiceNo: supplierInvoiceNo.trim() || `SCAN-${Date.now().toString().slice(-6)}`,
              purchaseDate: getKolkataDateString(),
              idempotencyKey: crypto.randomUUID(),
              lines: [
                {
                  productId: resolvedProduct.productId,
                  productNameSnapshot: resolvedProduct.name,
                  batchNumber: batchNumber.trim().toUpperCase(),
                  mfgDate: mfgDate || null,
                  expiryDate: monthEndIsoFromDate(expiryDate),
                  quantity,
                  purchasePricePaise,
                  sellingPricePaise: mrpPaise,
                  lineTotalPaise: purchasePricePaise * quantity,
                },
              ],
            },
            {
              allowExpiredException: isInwardDateExpired && allowExpiredException,
              expiredExceptionReason:
                isInwardDateExpired && allowExpiredException
                  ? expiredExceptionReason.trim()
                  : undefined,
            }
          );
          postedQty = quantity;
        }

        await emitScanAudit(
          cleanBarcode && /^\d{8,14}$/.test(cleanBarcode) ? 'linked_product' : 'confirmed',
          {
            productId: resolvedProduct.productId,
            notes: postedQty > 0 ? `Posted ${postedQty} units inward` : 'Saved product mapping',
          }
        );

        setSaveSuccessMsg(
          postedQty > 0
            ? `Saved ${resolvedProduct.name} and added ${postedQty} units into stock!`
            : `Saved ${resolvedProduct.name} to pharmacy inventory!`
        );
        onSaved?.({
          savedTarget: 'pharmacy',
          productId: resolvedProduct.productId,
          addedStockQuantity: postedQty || undefined,
        });
        setTimeout(() => onClose(), 900);
      } catch (err: any) {
        setSaveError(err?.message || 'Failed to save medicine into pharmacy inventory.');
      } finally {
        setIsSaving(false);
      }
      return;
    }

    // Path B: Personal Cabinet (`user_medicines`) — never mixed with pharmacy stock
    if (!firebaseUser) {
      setSaveError('Sign in with Google below to save medicines to your personal cabinet.');
      return;
    }
    if (!firebaseUser.emailVerified) {
      setSaveError('A verified Google email is required to save medicines.');
      return;
    }

    setIsSaving(true);
    try {
      await saveUserMedicine({
        userId: firebaseUser.uid,
        pharmacyId: currentPharmacy?.pharmacyId,
        medicineName: medicineName.trim(),
        genericSalt: genericSalt.trim(),
        strength: strength.trim() || 'Standard',
        dosageForm,
        manufacturer: manufacturer.trim(),
        barcode: barcode.trim(),
        batchNumber: batchNumber.trim(),
        expiryDate: expiryDate.trim(),
        quantity: Math.max(0, Math.round(Number(quantity) || 0)),
        dosageInstructions: dosageInstructions.trim(),
        mrp: mrpParsed !== null && Number.isFinite(mrpParsed) ? mrpParsed : null,
        matchSource,
        catalogId,
      });

      setSaveSuccessMsg('Saved to your Personal Medicine Cabinet!');
      onSaved?.({ savedTarget: 'cabinet' });
      setTimeout(() => onClose(), 900);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save medicine. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const activeMatchedProduct = useMemo(() => {
    if (matchedProductId) {
      return products.find((p) => p.productId === matchedProductId) || null;
    }
    const norm = normalizeText(medicineName);
    if (!norm) return null;
    return (
      products.find(
        (p) =>
          p.status === 'active' &&
          normalizeText(p.name) === norm &&
          normalizeText(p.strength || 'Standard') === normalizeText(strength || 'Standard')
      ) || null
    );
  }, [matchedProductId, products, medicineName, strength]);

  const activeBatchesForMatchedProduct = useMemo(() => {
    if (!activeMatchedProduct) return [];
    return batches.filter(
      (b) => b.productId === activeMatchedProduct.productId && b.status === 'active'
    );
  }, [activeMatchedProduct, batches]);

  const handleAttachExistingBatch = async () => {
    if (!selectedBatchId || !activeMatchedProduct || !canManagePharmacyInventory) return;
    const chosenBatch = activeBatchesForMatchedProduct.find((b) => b.batchId === selectedBatchId);
    if (!chosenBatch) return;

    setSaveError(null);
    setIsSaving(true);
    try {
      const cleanBarcode = barcode.replace(/[\s-]/g, '').trim();
      if (cleanBarcode && !duplicateBarcodeCheck.hasConflict && /^\d{8,14}$/.test(cleanBarcode)) {
        const alreadyLinked = productBarcodes.some(
          (b) => b.productId === activeMatchedProduct.productId && b.barcode === cleanBarcode
        );
        if (!alreadyLinked) {
          await linkBarcode(
            activeMatchedProduct.productId,
            cleanBarcode,
            parsedPayload?.symbology || (cleanBarcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13')
          );
        }
      }

      await emitScanAudit('linked_batch', {
        productId: activeMatchedProduct.productId,
        batchId: chosenBatch.batchId,
        notes: `Verified against existing batch ${chosenBatch.batchNumber}`,
      });

      setSaveSuccessMsg(
        `Linked scan to existing batch ${chosenBatch.batchNumber} (${chosenBatch.quantityOnHand} units on hand). Stock quantity unchanged.`
      );
      onSaved?.({
        savedTarget: 'batch_linked',
        productId: activeMatchedProduct.productId,
        batchId: chosenBatch.batchId,
      });
      setTimeout(() => onClose(), 850);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to attach existing batch.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveAsPurchaseDraft = async () => {
    setSaveError(null);
    if (blockAutoSave) {
      setSaveError(
        'Saving a purchase draft is blocked for this non-medicinal external barcode. Match a verified medicine from the catalogue first.'
      );
      return;
    }
    if (!canManagePharmacyInventory || !currentPharmacy) {
      setSaveError('Pharmacy owner access is required to create a purchase draft.');
      return;
    }
    if (!isDemoMode && !firebaseUser?.emailVerified) {
      setSaveError('Sign in with a verified Google account before creating a purchase draft.');
      return;
    }
    if (!medicineName.trim()) {
      setSaveError('Medicine name is required before saving a purchase draft.');
      return;
    }
    if (!batchNumber.trim()) {
      setSaveError('Batch number is required for a purchase draft.');
      return;
    }
    if (!expiryDate.trim()) {
      setSaveError('Expiry date is required for a purchase draft.');
      return;
    }

    let mrpPaise = 0;
    try {
      mrpPaise = parseRupeesToPaise(mrpInput);
    } catch {
      setSaveError('Enter a valid positive MRP (₹) for the purchase draft.');
      return;
    }
    if (mrpPaise <= 0) {
      setSaveError('MRP must be positive.');
      return;
    }

    setIsSaving(true);
    try {
      const resolvedProduct =
        activeMatchedProduct ||
        (await upsertProduct({
          catalogueId: catalogId || undefined,
          name: medicineName.trim(),
          genericName: genericSalt.trim() || undefined,
          strength: strength.trim() || 'Standard',
          dosageForm,
          manufacturer: manufacturer.trim() || undefined,
          packSize: packSize.trim() || '10 units per strip',
          unitsPerPack: Math.max(1, Number(unitsPerPack) || 1),
          mrpPaise,
          gstPercent: 12,
          isScheduleH: false,
          source:
            matchSource === 'AI Strip Scan — Please Verify'
              ? 'pharmacist_confirmed_photo'
              : 'catalogue',
          verified: true,
        }));

      const cleanBarcode = barcode.replace(/[\s-]/g, '').trim();
      if (cleanBarcode && !duplicateBarcodeCheck.hasConflict && /^\d{8,14}$/.test(cleanBarcode)) {
        const alreadyLinked = productBarcodes.some(
          (b) => b.productId === resolvedProduct.productId && b.barcode === cleanBarcode
        );
        if (!alreadyLinked) {
          await linkBarcode(
            resolvedProduct.productId,
            cleanBarcode,
            parsedPayload?.symbology || (cleanBarcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13')
          );
        }
      }

      let purchasePricePaise = Math.round(mrpPaise * 0.75);
      if (purchasePriceInput.trim()) {
        try {
          purchasePricePaise = parseRupeesToPaise(purchasePriceInput);
        } catch {
          purchasePricePaise = Math.round(mrpPaise * 0.75);
        }
      }

      const draftQty = Math.max(1, quantity || 10);
      const purchaseId = await savePurchaseDraft({
        supplierName: supplierName.trim() || 'Opening / Direct Supplier',
        supplierInvoiceNo: supplierInvoiceNo.trim() || `DRAFT-${Date.now().toString().slice(-6)}`,
        purchaseDate: getKolkataDateString(),
        idempotencyKey: crypto.randomUUID(),
        lines: [
          {
            productId: resolvedProduct.productId,
            productNameSnapshot: resolvedProduct.name,
            batchNumber: batchNumber.trim().toUpperCase(),
            mfgDate: mfgDate || null,
            expiryDate: monthEndIsoFromDate(expiryDate),
            quantity: draftQty,
            purchasePricePaise,
            sellingPricePaise: mrpPaise,
            lineTotalPaise: purchasePricePaise * draftQty,
          },
        ],
      });

      await emitScanAudit('created_draft_purchase', {
        productId: resolvedProduct.productId,
        purchaseId,
        notes: `Draft PO created for ${draftQty} units`,
      });

      setSaveSuccessMsg(`Saved ${resolvedProduct.name} to a Purchase Draft (no stock posted yet).`);
      onSaved?.({
        savedTarget: 'purchase_draft',
        productId: resolvedProduct.productId,
        purchaseId,
      });
      setTimeout(() => onClose(), 850);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save purchase draft.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancelWithAudit = () => {
    void emitScanAudit('cancelled', { notes: 'Staff cancelled scan review' });
    onClose();
  };

  if (!open) return null;

  const badgeIcon =
    matchSource === 'Verified Catalog Match' ? (
      <Database className="w-3.5 h-3.5 text-emerald-700" />
    ) : matchSource === 'External DB Match' ? (
      <Globe className="w-3.5 h-3.5 text-sky-700" />
    ) : matchSource === 'AI Strip Scan — Please Verify' ? (
      <Sparkles className="w-3.5 h-3.5 text-amber-700" />
    ) : (
      <FileEdit className="w-3.5 h-3.5 text-slate-700" />
    );

  const badgeTone =
    matchSource === 'Verified Catalog Match'
      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
      : matchSource === 'External DB Match'
      ? 'bg-sky-50 border-sky-200 text-sky-900'
      : matchSource === 'AI Strip Scan — Please Verify'
      ? 'bg-amber-50 border-amber-200 text-amber-900'
      : 'bg-slate-100 border-slate-200 text-slate-800';

  const requiresGoogleSignIn =
    saveTarget === 'cabinet' ? !firebaseUser : !isDemoMode && !firebaseUser;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 overflow-y-auto">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleTriggerStripPhoto}
        className="hidden"
      />

      <div className="w-full max-w-xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 bg-slate-900 text-white">
          <div>
            <h3 className="font-semibold text-sm">Confirm &amp; Review Scanned Medicine</h3>
            <p className="text-[11px] text-slate-400">
              Verify parsed payload, official verification state, catalogue discrepancies &amp; batch details
            </p>
          </div>
          <button
            type="button"
            onClick={handleCancelWithAudit}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Close review modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 max-h-[82vh] overflow-y-auto space-y-4 text-xs">
          {isLookingUp ? (
            <div className="py-12 text-center space-y-3">
              <Loader2 className="w-8 h-8 text-teal-700 animate-spin mx-auto" />
              <p className="text-sm font-semibold text-slate-900">{stepLabel}</p>
              <p className="text-xs text-slate-500">
                Checking pharmacy barcodes, registries, and ranked reference candidates
              </p>
            </div>
          ) : (
            <form onSubmit={handleConfirmAndSave} className="space-y-4">
              {/* Match Source Banner */}
              <div className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${badgeTone}`}>
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 font-semibold flex-wrap">
                    {badgeIcon}
                    <span>{matchSource}</span>
                    <span className="text-[11px] opacity-80 font-medium">
                      · Confidence: {confidence}
                    </span>
                  </div>
                  {lookupNotes && (
                    <p className="text-[11px] opacity-80">{lookupNotes}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg font-semibold flex items-center gap-1.5 min-h-[36px]"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{previewImage ? 'Retake Strip Photo' : 'Scan Strip Photo (AI)'}</span>
                </button>
              </div>

              {/* 1. Decoded Payload vs Verification Status & Safe URL Panel */}
              {parsedPayload && parsedPayload.raw && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 divide-y divide-slate-200 overflow-hidden">
                  {/* Decoded Payload Summary */}
                  <div className="p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                        <QrCode className="w-4 h-4 text-teal-700 shrink-0" />
                        <span>Decoded Payload · {parsedPayload.classificationLabel}</span>
                      </div>
                      <span className="text-[11px] text-slate-500 font-mono">
                        {[
                          parsedPayload.symbology,
                          request?.captureMethod ? `via ${request.captureMethod}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Local parser'}
                      </span>
                    </div>

                    <div className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono text-[11px] text-slate-700 break-all">
                      {parsedPayload.raw}
                    </div>

                    {parsedPayload.aiEntries.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                        {parsedPayload.aiEntries.map((entry, idx) => (
                          <div
                            key={`${entry.ai}-${idx}`}
                            className="flex items-center justify-between gap-2 px-2.5 py-1 bg-white border border-slate-200 rounded-lg"
                          >
                            <span className="text-slate-500 truncate">
                              ({entry.ai}) {entry.label}
                            </span>
                            <span className="font-mono font-semibold text-slate-900 truncate tabular-nums">
                              {entry.formattedValue || entry.rawValue}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {parsedPayload.qrText && (
                      <div className="p-2.5 bg-white border border-slate-200 rounded-lg text-slate-800 text-[11px]">
                        <span className="font-semibold text-slate-900">QR Text Content: </span>
                        <span className="break-words">{parsedPayload.qrText}</span>
                      </div>
                    )}

                    {parsedPayload.parseErrors.length > 0 && !parsedPayload.urlSafety?.isBlocked && (
                      <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-red-900 space-y-1">
                        {parsedPayload.parseErrors.map((errMsg, idx) => (
                          <div key={idx} className="flex items-start gap-1.5 text-[11px] font-semibold">
                            <Ban className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                            <span>{errMsg}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Safe URL Inspection Panel */}
                  {parsedPayload.urlSafety?.isUrl && (
                    <div
                      className={`p-3 space-y-2 ${
                        parsedPayload.urlSafety.isBlocked ? 'bg-red-50/70' : 'bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <Globe
                            className={`w-4 h-4 shrink-0 ${
                              parsedPayload.urlSafety.isBlocked ? 'text-red-600' : 'text-sky-700'
                            }`}
                          />
                          <span>
                            {parsedPayload.urlSafety.isBlocked
                              ? 'Unsafe QR Link Blocked'
                              : parsedPayload.classification === 'gs1_digital_link'
                              ? 'GS1 Digital Link Domain'
                              : 'Scanned Web URL (Manual Inspection Only)'}
                          </span>
                        </div>
                        {parsedPayload.urlSafety.hostname && (
                          <span className="font-mono text-[11px] text-slate-600">
                            Host: {parsedPayload.urlSafety.hostname}
                          </span>
                        )}
                      </div>

                      {parsedPayload.urlSafety.isBlocked ? (
                        <p className="text-[11px] text-red-800 font-medium">
                          {parsedPayload.urlSafety.blockReason}
                        </p>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-[11px] text-slate-600">
                            {parsedPayload.classification === 'gs1_digital_link'
                              ? 'Structured GS1 product path extracted locally. No automatic page fetch occurred.'
                              : 'Ordinary QR URL — link query parameters are NOT used as medicine data.'}
                          </p>
                          {parsedPayload.urlSafety.isSafeHttps && parsedPayload.urlSafety.normalizedUrl && (
                            <a
                              href={parsedPayload.urlSafety.normalizedUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => {
                                void emitScanAudit('opened_url_external', {
                                  notes: `Opened ${parsedPayload.urlSafety?.hostname || 'https url'}`,
                                });
                              }}
                              className="px-2.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg font-semibold flex items-center gap-1.5 min-h-[34px] shrink-0 whitespace-nowrap"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-sky-700" />
                              <span>Open HTTPS Link Externally</span>
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Honest Verification Status & Source Panel */}
                  {verification && (
                    <div
                      className={`p-3 flex items-start gap-2.5 ${
                        verification.isOfficiallyVerified
                          ? 'bg-emerald-50/60 text-emerald-950'
                          : verification.status === 'mismatch' ||
                            verification.status === 'invalid_or_unsupported'
                          ? 'bg-red-50/60 text-red-950'
                          : 'bg-amber-50/70 text-amber-950'
                      }`}
                    >
                      {verification.isOfficiallyVerified ? (
                        <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                      ) : verification.status === 'mismatch' ||
                        verification.status === 'invalid_or_unsupported' ? (
                        <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-semibold text-[11px] flex flex-wrap items-center gap-1.5">
                          <span>Verification Status: {verification.statusLabel}</span>
                          <span className="text-slate-500 font-normal">
                            · Source: {verification.providerName}
                          </span>
                        </div>
                        <p className="text-[11px] opacity-90 leading-relaxed">
                          {verification.summary}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Side-by-Side Scanned vs Catalogue Comparison & Discrepancy Flags */}
              {comparison &&
                comparison.discrepancies.filter(
                  (d) => !(parsedPayload?.urlSafety?.isBlocked && d.field === 'Payload Syntax')
                ).length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 font-semibold text-slate-900">
                    Scanned vs Catalogue Comparison (
                    {
                      comparison.discrepancies.filter(
                        (d) => !(parsedPayload?.urlSafety?.isBlocked && d.field === 'Payload Syntax')
                      ).length
                    }{' '}
                    check
                    {comparison.discrepancies.filter(
                      (d) => !(parsedPayload?.urlSafety?.isBlocked && d.field === 'Payload Syntax')
                    ).length === 1
                      ? ''
                      : 's'}
                    )
                  </div>
                  <div className="divide-y divide-slate-100">
                    {comparison.discrepancies
                      .filter(
                        (d) => !(parsedPayload?.urlSafety?.isBlocked && d.field === 'Payload Syntax')
                      )
                      .map((disc, idx) => (
                      <div key={idx} className="p-2.5 grid grid-cols-1 sm:grid-cols-3 gap-1.5 text-[11px]">
                        <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                          <span
                            className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                              disc.severity === 'error'
                                ? 'bg-red-600'
                                : disc.severity === 'warning'
                                ? 'bg-amber-500'
                                : 'bg-sky-500'
                            }`}
                          />
                          <span>{disc.field}</span>
                        </div>
                        <div className="font-mono text-slate-700 truncate">
                          Scanned: {disc.scannedValue}
                        </div>
                        <div className="text-slate-600 truncate">
                          Catalogue: {disc.catalogueValue}
                        </div>
                        <div className="sm:col-span-3 text-slate-700 pl-3.5">{disc.message}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Existing Batch Match / Manual Attach Without Mutating Stock */}
              {canManagePharmacyInventory &&
                !onSelectForPurchase &&
                saveTarget === 'pharmacy' &&
                activeMatchedProduct &&
                activeBatchesForMatchedProduct.length > 0 && (
                  <div className="p-3 rounded-xl border border-teal-200 bg-teal-50/40 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                          <Link2 className="w-3.5 h-3.5 text-teal-700" />
                          <span>
                            Attach to Existing Active Batch ({activeBatchesForMatchedProduct.length})
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600">
                          Verify this scan against an existing batch record without changing stock counts
                        </p>
                      </div>
                      {selectedBatchId && (
                        <button
                          type="button"
                          onClick={handleAttachExistingBatch}
                          disabled={isSaving}
                          className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg font-semibold flex items-center gap-1.5 min-h-[36px] whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Confirm Existing Batch</span>
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-28 overflow-y-auto">
                      {activeBatchesForMatchedProduct.map((b) => {
                        const isBatchCodeMatch =
                          Boolean(batchNumber.trim()) &&
                          b.batchNumber.trim().toUpperCase() === batchNumber.trim().toUpperCase();
                        const isChosen = selectedBatchId === b.batchId;
                        return (
                          <button
                            key={b.batchId}
                            type="button"
                            onClick={() => setSelectedBatchId(isChosen ? null : b.batchId)}
                            className={`text-left px-2.5 py-1.5 rounded-lg border text-[11px] transition flex items-center justify-between gap-2 ${
                              isChosen
                                ? 'bg-teal-700 text-white border-teal-700'
                                : isBatchCodeMatch
                                ? 'bg-white border-teal-500 text-slate-900 ring-1 ring-teal-500'
                                : 'bg-white border-slate-200 text-slate-700 hover:border-teal-400'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-mono font-semibold truncate">
                                {b.batchNumber}
                                {isBatchCodeMatch ? ' · Lot Match' : ''}
                              </div>
                              <div className={isChosen ? 'text-teal-100' : 'text-slate-500'}>
                                Exp {b.expiryDate.slice(0, 10)}
                              </div>
                            </div>
                            <span className="font-semibold tabular-nums shrink-0">
                              Qty {b.quantityOnHand}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

              {/* Save Destination Selector (Pharmacy Inventory vs Personal Shelf) */}
              {canManagePharmacyInventory && !onSelectForPurchase && (
                <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setSaveTarget('pharmacy')}
                    className={`py-2 px-3 rounded-lg font-semibold flex items-center justify-center gap-1.5 transition ${
                      saveTarget === 'pharmacy'
                        ? 'bg-white text-teal-800 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <PackageCheck className="w-4 h-4" />
                    <span>Pharmacy Inventory &amp; Stock</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSaveTarget('cabinet')}
                    className={`py-2 px-3 rounded-lg font-semibold transition ${
                      saveTarget === 'cabinet'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Personal Cabinet Only
                  </button>
                </div>
              )}

              {blockAutoSave && (
                <div className="p-3.5 bg-red-50 border-2 border-red-400 rounded-xl text-red-950 space-y-1.5">
                  <div className="font-bold flex items-center gap-2 text-red-800">
                    <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                    <span>
                      {isNonMedicinalExternalItem
                        ? 'Non-Medicinal Barcode — Saving Blocked'
                        : 'Manual Catalogue Verification Required'}
                    </span>
                  </div>
                  <p className="text-[11px] text-red-900 leading-relaxed">
                    {safetyNotice ||
                      'This external barcode is registered as a non-medicinal / food item. Cross-source medicine saving is blocked. Select a verified medicine from the catalogue below (or capture a strip photo) to proceed.'}
                  </p>
                </div>
              )}

              {/* Ambiguity / Safety / Validation Warnings */}
              {!parsedPayload?.urlSafety?.isBlocked &&
                !blockAutoSave &&
                (requiresConfirmation || lookupWarnings.length > 0 || combinedFlaggedFields.size > 0 || safetyNotice) && (
                <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-amber-950 space-y-1.5">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Pharmacist Confirmation Required</span>
                  </div>
                  <p className="text-[11px] text-amber-900 font-medium">
                    {safetyNotice ||
                      'Advisory extraction only. Confirm every printed field before saving — Medical Zen never substitutes medicines or makes clinical/dispensing decisions.'}
                  </p>
                  {combinedFlaggedFields.size > 0 && (
                    <p className="text-[11px] text-amber-900">
                      • <strong>Uncertain / Unreadable OCR fields:</strong>{' '}
                      {Array.from(combinedFlaggedFields).join(', ')}
                    </p>
                  )}
                  {lookupWarnings
                    .filter((w) => !parsedPayload?.parseErrors.includes(w))
                    .map((w, i) => (
                      <p key={i} className="text-[11px] text-amber-900">
                        • {w}
                      </p>
                    ))}
                </div>
              )}

              {missingFieldLabels.length > 0 && (
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-700 flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-slate-800">Missing fields:</span>
                  <span>{missingFieldLabels.join(' · ')}</span>
                </div>
              )}

              {/* Duplicate Barcode Conflict Warning */}
              {duplicateBarcodeCheck.hasConflict && duplicateBarcodeCheck.warning && (
                <div className="p-3 bg-red-50 border border-red-300 rounded-xl text-red-900 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Duplicate Barcode Detected</div>
                    <p className="text-[11px] mt-0.5">{duplicateBarcodeCheck.warning}</p>
                  </div>
                </div>
              )}

              {/* Ranked Candidate Selector (when multiple formulations or OCR ambiguity exist) */}
              {candidates.length > 1 && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <div className="font-bold text-slate-800">
                    Ranked Candidates ({candidates.length}) — Confirm Exact Formulation
                  </div>
                  <div className="max-h-36 overflow-y-auto divide-y divide-slate-200 bg-white border border-slate-200 rounded-lg">
                    {candidates.map((cand) => {
                      const isSelected =
                        normalizeText(cand.brandName) === normalizeText(medicineName);
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => applyCandidate(cand)}
                          className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition ${
                            isSelected ? 'bg-teal-50' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate flex items-center gap-1.5">
                              <span>{cand.brandName}</span>
                              {cand.isDiscontinued && (
                                <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[9px] font-bold">
                                  Discontinued
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {cand.genericSalt || cand.manufacturer}
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            {cand.mrp > 0 && (
                              <div className="font-bold text-teal-800 tabular-nums">
                                ₹{cand.mrp.toFixed(2)}
                              </div>
                            )}
                            {typeof cand.score === 'number' && (
                              <div className="text-[10px] text-slate-400">
                                {Math.round(cand.score * 100)}% match
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {lookupError && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>{lookupError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1 bg-white border border-amber-300 rounded-lg font-semibold text-amber-900 shrink-0 flex items-center gap-1"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload Photo</span>
                  </button>
                </div>
              )}

              {/* Quick-fill from 253k Indian Medicine Index */}
              {(matchSource === 'Manual Entry' || !medicineName || blockAutoSave) && (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-700 space-y-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span>
                      {barcode ? (
                        <>
                          Barcode <code className="font-mono font-bold text-slate-900">{barcode}</code> wasn&apos;t matched yet. Capture a strip photo or select from 2,53,973+ Indian medicines:
                        </>
                      ) : (
                        'Capture a strip photo or search 2,53,973+ Indian medicines:'
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold shrink-0 flex items-center gap-1.5 min-h-[36px]"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Capture Strip</span>
                    </button>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={quickQuery}
                      onChange={(e) => setQuickQuery(e.target.value)}
                      placeholder="Quick-fill from 2,53,973+ medicines (e.g. Dolo 650, Telma, Azithral)..."
                      className="w-full pl-8 pr-8 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[38px]"
                    />
                    {isQuickSearching && (
                      <Loader2 className="w-3.5 h-3.5 text-teal-600 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                    )}
                  </div>

                  {quickResults.length > 0 && (
                    <div className="max-h-36 overflow-y-auto bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                      {quickResults.map((hit) => (
                        <button
                          key={hit.id}
                          type="button"
                          onClick={() => {
                            applyCandidate(hit);
                            setQuickQuery('');
                            setQuickResults([]);
                          }}
                          className="w-full text-left px-3 py-2 hover:bg-teal-50/70 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate">{hit.brandName}</div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {hit.genericSalt || hit.manufacturer}
                            </div>
                          </div>
                          {hit.mrp > 0 && (
                            <span className="font-bold text-teal-800 tabular-nums shrink-0">
                              ₹{hit.mrp.toFixed(2)}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* RED EXPIRY SAFETY ALERT */}
              {expiryAlert.isAlert && (
                <div className="p-3.5 bg-red-50 border-2 border-red-400 rounded-xl text-red-900 flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-xs uppercase tracking-wide text-red-800">
                      Expiry Safety Warning
                    </div>
                    <p className="text-xs font-semibold text-red-700 mt-0.5">{expiryAlert.label}</p>
                  </div>
                </div>
              )}

              {saveError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{saveError}</span>
                </div>
              )}

              {saveSuccessMsg && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{saveSuccessMsg}</span>
                </div>
              )}

              {/* Editable Medicine Identity Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="review-medicine-name" className="block font-semibold text-slate-700 mb-1">
                    Medicine / Brand Name *
                  </label>
                  <input
                    id="review-medicine-name"
                    type="text"
                    required
                    value={medicineName}
                    onChange={(e) => setMedicineName(e.target.value)}
                    placeholder="e.g. Dolo 650 Tablet"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      combinedFlaggedFields.has('brandName')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="review-generic-salt" className="block font-semibold text-slate-700 mb-1">
                    Generic Salt Composition
                    {combinedFlaggedFields.has('genericSalt') && (
                      <span className="ml-1.5 text-[10px] text-amber-700 font-bold">(Uncertain OCR)</span>
                    )}
                  </label>
                  <input
                    id="review-generic-salt"
                    type="text"
                    value={genericSalt}
                    onChange={(e) => setGenericSalt(e.target.value)}
                    placeholder="e.g. Paracetamol (650mg)"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      combinedFlaggedFields.has('genericSalt')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label htmlFor="review-strength" className="block font-semibold text-slate-700 mb-1">
                    Strength
                    {combinedFlaggedFields.has('strength') && (
                      <span className="ml-1.5 text-[10px] text-amber-700 font-bold">(Uncertain OCR)</span>
                    )}
                  </label>
                  <input
                    id="review-strength"
                    type="text"
                    value={strength}
                    onChange={(e) => setStrength(e.target.value)}
                    placeholder="e.g. 650 mg"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      combinedFlaggedFields.has('strength')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label htmlFor="review-dosage-form" className="block font-semibold text-slate-700 mb-1">
                    Dosage Form
                  </label>
                  <select
                    id="review-dosage-form"
                    value={dosageForm}
                    onChange={(e) => setDosageForm(e.target.value as DosageForm)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  >
                    <option value="tablet">Tablet</option>
                    <option value="capsule">Capsule</option>
                    <option value="syrup">Syrup</option>
                    <option value="injection">Injection</option>
                    <option value="cream">Cream / Gel</option>
                    <option value="drops">Drops</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="review-manufacturer" className="block font-semibold text-slate-700 mb-1">
                    Manufacturer
                    {combinedFlaggedFields.has('manufacturer') && (
                      <span className="ml-1.5 text-[10px] text-amber-700 font-bold">(Uncertain OCR)</span>
                    )}
                  </label>
                  <input
                    id="review-manufacturer"
                    type="text"
                    value={manufacturer}
                    onChange={(e) => setManufacturer(e.target.value)}
                    placeholder="e.g. Micro Labs Ltd"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      combinedFlaggedFields.has('manufacturer')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label htmlFor="review-barcode" className="block font-semibold text-slate-700 mb-1">
                    Barcode (EAN-13 / GTIN)
                  </label>
                  <input
                    id="review-barcode"
                    type="text"
                    value={barcode}
                    onChange={(e) => setBarcode(e.target.value)}
                    placeholder="e.g. 8901030386763"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white font-mono min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="review-pack-size" className="block font-semibold text-slate-700 mb-1">
                    Pack Size
                    {combinedFlaggedFields.has('packSize') && (
                      <span className="ml-1.5 text-[10px] text-amber-700 font-bold">(Uncertain OCR)</span>
                    )}
                  </label>
                  <input
                    id="review-pack-size"
                    type="text"
                    value={packSize}
                    onChange={(e) => {
                      setPackSize(e.target.value);
                      setUnitsPerPack(parsePackUnits(e.target.value) || 1);
                    }}
                    placeholder="e.g. 15 tablets per strip"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      combinedFlaggedFields.has('packSize')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label htmlFor="review-mrp" className="block font-semibold text-slate-700 mb-1">
                    MRP (₹) {saveTarget === 'pharmacy' ? '*' : ''}
                    {(combinedFlaggedFields.has('mrp') || combinedFlaggedFields.has('mrpText')) && (
                      <span className="ml-1.5 text-[10px] text-amber-700 font-bold">(Uncertain OCR)</span>
                    )}
                  </label>
                  <input
                    id="review-mrp"
                    type="text"
                    required={saveTarget === 'pharmacy'}
                    value={mrpInput}
                    onChange={(e) => setMrpInput(e.target.value)}
                    placeholder="e.g. 34.00"
                    className={`w-full px-3 py-2 border rounded-xl tabular-nums min-h-[44px] ${
                      combinedFlaggedFields.has('mrp') || combinedFlaggedFields.has('mrpText')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                {/* Batch / Dates */}
                <div>
                  <label htmlFor="review-batch-number" className="block font-semibold text-slate-700 mb-1">
                    Batch Number
                    {combinedFlaggedFields.has('batchNumber') && (
                      <span className="ml-1.5 text-[10px] text-amber-700 font-bold">(Uncertain OCR)</span>
                    )}
                  </label>
                  <input
                    id="review-batch-number"
                    type="text"
                    value={batchNumber}
                    onChange={(e) => setBatchNumber(e.target.value.toUpperCase())}
                    placeholder="e.g. DL26B01"
                    className={`w-full px-3 py-2 border rounded-xl font-mono min-h-[44px] ${
                      combinedFlaggedFields.has('batchNumber')
                        ? 'border-amber-400 bg-amber-50/40'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                <div>
                  <label htmlFor="review-mfg-date" className="block font-semibold text-slate-700 mb-1">
                    Mfg Date (Optional)
                  </label>
                  <input
                    id="review-mfg-date"
                    type="date"
                    value={mfgDate}
                    onChange={(e) => setMfgDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white font-mono min-h-[44px]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="review-expiry-date"
                    className={`block font-semibold mb-1 ${
                      expiryAlert.isAlert ? 'text-red-700' : 'text-slate-700'
                    }`}
                  >
                    Expiry Date {expiryAlert.isAlert ? '(!)' : ''}
                  </label>
                  <input
                    id="review-expiry-date"
                    type="date"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] font-mono ${
                      expiryAlert.isAlert
                        ? 'border-red-500 bg-red-50 text-red-900 font-bold ring-1 ring-red-400'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                </div>

                {saveTarget === 'cabinet' ? (
                  <>
                    <div>
                      <label htmlFor="review-cabinet-qty" className="block font-semibold text-slate-700 mb-1">
                        Quantity (Units)
                      </label>
                      <input
                        id="review-cabinet-qty"
                        type="number"
                        min="0"
                        value={quantity}
                        onChange={(e) => setQuantity(Math.max(0, parseInt(e.target.value, 10) || 0))}
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white tabular-nums min-h-[44px]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="review-dosage-instructions" className="block font-semibold text-slate-700 mb-1">
                        Dosage Instructions
                      </label>
                      <input
                        id="review-dosage-instructions"
                        type="text"
                        value={dosageInstructions}
                        onChange={(e) => setDosageInstructions(e.target.value)}
                        placeholder="e.g. 1 tablet after meals when feverish"
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                      />
                    </div>
                  </>
                ) : (
                  !onSelectForPurchase && (
                    <div className="sm:col-span-2 space-y-3 pt-1">
                      <label
                        htmlFor="review-add-stock-now"
                        className="flex items-center gap-2.5 p-3 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
                      >
                        <input
                          id="review-add-stock-now"
                          type="checkbox"
                          checked={addStockNow}
                          onChange={(e) => setAddStockNow(e.target.checked)}
                          className="w-4 h-4 rounded text-teal-700 focus:ring-teal-600"
                        />
                        <div>
                          <span className="text-slate-900 font-semibold block">
                            Post inward stock batch immediately
                          </span>
                          <span className="text-[11px] text-slate-500">
                            Creates an active pharmacy batch with supplier purchase ledger entry
                          </span>
                        </div>
                      </label>

                      {addStockNow && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-teal-50/40 border border-teal-200 rounded-xl">
                          <div>
                            <label htmlFor="review-inward-qty" className="block font-semibold text-slate-700 mb-1">
                              Inward Quantity (Units) *
                            </label>
                            <input
                              id="review-inward-qty"
                              type="number"
                              min="1"
                              required
                              value={quantity}
                              onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))}
                              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white tabular-nums min-h-[40px]"
                            />
                          </div>
                          <div>
                            <label htmlFor="review-purchase-cost" className="block font-semibold text-slate-700 mb-1">
                              Purchase Cost (₹ / unit)
                            </label>
                            <input
                              id="review-purchase-cost"
                              type="text"
                              value={purchasePriceInput}
                              onChange={(e) => setPurchasePriceInput(e.target.value)}
                              placeholder="e.g. 25.00"
                              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white tabular-nums min-h-[40px]"
                            />
                          </div>
                          <div>
                            <label htmlFor="review-supplier-name" className="block font-semibold text-slate-700 mb-1">
                              Supplier Name
                            </label>
                            <input
                              id="review-supplier-name"
                              type="text"
                              value={supplierName}
                              onChange={(e) => setSupplierName(e.target.value)}
                              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[40px]"
                            />
                          </div>
                          <div>
                            <label htmlFor="review-supplier-invoice" className="block font-semibold text-slate-700 mb-1">
                              Supplier Invoice #
                            </label>
                            <input
                              id="review-supplier-invoice"
                              type="text"
                              value={supplierInvoiceNo}
                              onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white font-mono min-h-[40px]"
                            />
                          </div>
                          {isInwardDateExpired && (
                            <div className="sm:col-span-2 p-3 bg-red-50 border border-red-300 rounded-xl space-y-2 text-red-900">
                              <label
                                htmlFor="review-allow-expired-exception"
                                className="flex items-center gap-2 font-semibold text-xs cursor-pointer"
                              >
                                <input
                                  id="review-allow-expired-exception"
                                  type="checkbox"
                                  checked={allowExpiredException}
                                  onChange={(e) => setAllowExpiredException(e.target.checked)}
                                  className="w-4 h-4 rounded text-red-700 focus:ring-red-600"
                                />
                                <span>Authorize expired batch inward exception</span>
                              </label>
                              {allowExpiredException && (
                                <div>
                                  <label
                                    htmlFor="review-expired-exception-reason"
                                    className="block font-semibold text-red-900 mb-1"
                                  >
                                    Exception Reason (min 5 chars) *
                                  </label>
                                  <input
                                    id="review-expired-exception-reason"
                                    type="text"
                                    required
                                    value={expiredExceptionReason}
                                    onChange={(e) => setExpiredExceptionReason(e.target.value)}
                                    placeholder="e.g. Logging historical expired stock for vendor return"
                                    className="w-full px-3 py-2 bg-white border border-red-300 rounded-xl text-xs text-slate-900"
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                )}
              </div>

              {/* Footer Actions */}
              {requiresGoogleSignIn ? (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3">
                  <span className="text-slate-700 font-medium">
                    Sign in with Google to save medicines to your account.
                  </span>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={() => void signIn()}
                    className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold flex items-center gap-2 min-h-[44px] shrink-0 whitespace-nowrap"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>{authBusy ? 'Signing in...' : 'Sign in with Google'}</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handleCancelWithAudit}
                    className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 min-h-[44px]"
                  >
                    Cancel
                  </button>
                  {canManagePharmacyInventory &&
                    !onSelectForPurchase &&
                    saveTarget === 'pharmacy' &&
                    batchNumber.trim() &&
                    expiryDate.trim() && (
                      <button
                        type="button"
                        disabled={isSaving || blockAutoSave}
                        onClick={handleSaveAsPurchaseDraft}
                        className="px-4 py-2.5 rounded-xl border border-teal-700 text-teal-800 bg-teal-50/70 hover:bg-teal-100 disabled:opacity-50 font-semibold flex items-center justify-center gap-1.5 min-h-[44px] whitespace-nowrap"
                      >
                        <FilePlus2 className="w-4 h-4" />
                        <span>Save Purchase Draft</span>
                      </button>
                    )}
                  <button
                    type="submit"
                    disabled={isSaving || blockAutoSave}
                    className="flex-1 py-2.5 px-5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-600 text-white font-semibold flex items-center justify-center gap-2 min-h-[44px] whitespace-nowrap"
                  >
                    {isSaving ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : blockAutoSave ? (
                      <>
                        <Ban className="w-4 h-4" />
                        <span>Select Verified Medicine to Save</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>
                          {onSelectForPurchase
                            ? 'Confirm & Fill Purchase Line'
                            : saveTarget === 'pharmacy'
                            ? addStockNow
                              ? 'Confirm & Post Pharmacy Stock'
                              : 'Confirm & Save to Pharmacy'
                            : 'Confirm & Save to Cabinet'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
