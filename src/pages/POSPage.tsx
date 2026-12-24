import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { usePharmacy } from '../services/store.tsx';
import { useI18n } from '../i18n/index.tsx';
import { ScannerModal } from '../components/scanner/ScannerModal.tsx';
import { PhotoCaptureModal } from '../components/scanner/PhotoCaptureModal.tsx';
import {
  MedicineReviewModal,
  MedicineReviewRequest,
} from '../components/scanner/MedicineReviewModal.tsx';
import { AccessibleDialog } from '../components/common/AccessibleDialog.tsx';
import { VoiceSearchControl } from '../components/ai/VoiceSearchControl.tsx';
import { PrintPreviewModal } from '../components/printing/PrintPreviewModal.tsx';
import { buildPrintDocumentFromSale } from '../lib/printDocuments.ts';
import { dispatchPrintDocument, loadPrinterConfig } from '../lib/printerService.ts';
import {
  formatPaise,
  parseRupeesToPaise,
  formatExpiryDisplay,
  getDaysUntilExpiry,
  allocateDiscount,
  computeRoundOff,
  normaliseIndianPhone,
  normaliseBarcode,
  computeKolkataDueDate,
  getKolkataDateString,
  resolveCashTenderAmount,
  validateCartBatchAllocation,
  reconcileSplitTenders,
  stepBarcodeWedgeBuffer,
  WedgeScannerState,
  SplitPaymentComponentMode,
  isValidGstin,
} from '../domain/rules.ts';
import {
  getConfirmedPackagingOptions,
  getProductBaseUnitLabel,
  selectFefoBatches,
  doesRecordMatchBranch,
} from '../domain/inventoryErp.ts';
import {
  clampCartPackQuantity,
  filterAndRankCustomers,
  getDiscountPermissionState,
  isPhoneLikeQuery,
  nextSearchHighlightIndex,
  stepCartPackQuantity,
} from '../domain/posHelpers.ts';
import { resolvePharmacySellingPricePaise } from '../domain/cataloguePricing.ts';
import {
  canSellGeneralItemInPos,
  formatBatchCodeLabel,
  formatBatchExpiryLabel,
  generalItemToBatchView,
  generalItemToProductView,
  getCategoryDisplayName,
  isGeneralItem,
  isNonExpiringBatch,
} from '../domain/generalItems.ts';
import {
  Product,
  Batch,
  PackagingUnitName,
  PaymentMode,
  PaymentComponent,
  PaymentStatus,
  ScheduleHPrescription,
  HeldBill,
  Sale,
  PurchaseSupplyType,
} from '../types/pharmacy.ts';
import { buildSaleInvoicePdfContent, downloadPdfFile } from '../lib/pdfExport.ts';
import {
  ScanBarcode,
  Search,
  Plus,
  Minus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Printer,
  Share2,
  FileText,
  User,
  Phone,
  Clock,
  Sparkles,
  PauseCircle,
  PlayCircle,
  Download,
  UserPlus,
  X,
  Lock,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';

interface CartLine {
  productId: string;
  product: Product;
  batchId: string;
  selectedBatch: Batch;
  quantity: number;
  packUnit: PackagingUnitName | string;
  packQty: number;
  unitsPerPackSnapshot: number;
  unitPriceOverride?: number;
  overrideReason?: string;
}

interface SplitRow {
  id: string;
  mode: SplitPaymentComponentMode;
  amountRupees: string;
  reference: string;
}

interface CompletedSaleSummary {
  saleId: string;
  invoiceNumber: string;
  totalPaise: number;
  shareToken: string;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode;
  paymentComponents: PaymentComponent[];
  collectedPaise: number;
  creditDuePaise: number;
  changePaise: number;
  customerName: string | null;
  customerPhone: string | null;
  snapshotLines: Array<{
    productId: string;
    productNameSnapshot: string;
    strengthSnapshot: string;
    batchId: string;
    batchNumberSnapshot: string;
    expiryDateSnapshot: string;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
    gstPercent: number;
    gstPaise: number;
    costPricePaiseSnapshot: number;
  }>;
  subtotalPaise: number;
  discountPaise: number;
  gstPaise: number;
  roundOffPaise: number;
  scheduleH: ScheduleHPrescription | null;
}

function makeRowId(): string {
  return `sr_${Math.random().toString(36).slice(2, 9)}`;
}

export const POSPage: React.FC = () => {
  const {
    currentPharmacy,
    pharmacySettings,
    branches,
    selectedBranchId,
    currentUser,
    products,
    productBarcodes,
    batches,
    generalItems,
    customers,
    sales,
    heldBills,
    currentRole,
    generalCategories,
    postSale,
    upsertCustomer,
    lookupBarcode,
    parkHeldBill,
    deleteHeldBill,
    isOnline,
  } = usePharmacy();

  const generalItemsById = useMemo(
    () => new Map(generalItems.map((gi) => [gi.itemId, gi])),
    [generalItems]
  );

  const allProducts = useMemo(
    () => [...products, ...generalItems.map(generalItemToProductView)],
    [products, generalItems]
  );

  const allBatches = useMemo(
    () => [...batches, ...generalItems.map(generalItemToBatchView)],
    [batches, generalItems]
  );

  const { t, formatMoney } = useI18n();

  const defaultBranchId = pharmacySettings?.defaultBranchId ?? null;
  const activeBranch = useMemo(
    () => branches.find((b) => b.branchId === selectedBranchId) || null,
    [branches, selectedBranchId]
  );

  const navigate = useNavigate();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Search & Scanner state
  const [searchQuery, setSearchQuery] = useState('');
  const [productTypeFilter, setProductTypeFilter] = useState<'all' | 'medicine' | 'general'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [highlightedIdx, setHighlightedIdx] = useState<number>(-1);
  const [mobilePane, setMobilePane] = useState<'catalogue' | 'bill'>('catalogue');
  const [showGstB2bSection, setShowGstB2bSection] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [isPhotoModalOpen, setIsPhotoModalOpen] = useState(false);
  const [reviewRequest, setReviewRequest] = useState<MedicineReviewRequest | null>(null);
  const [lookupFeedback, setLookupFeedback] = useState<{
    type: 'found' | 'suggested' | 'not_found' | 'error';
    data?: any;
    barcode?: string;
  } | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);

  // Cart & Held Bills state
  const [cartLines, setCartLines] = useState<CartLine[]>([]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [activeHeldBillId, setActiveHeldBillId] = useState<string | null>(null);
  const [isParkModalOpen, setIsParkModalOpen] = useState(false);
  const [parkLabel, setParkLabel] = useState('');
  const [parkNotes, setParkNotes] = useState('');
  const [isParking, setIsParking] = useState(false);
  const [isHeldDrawerOpen, setIsHeldDrawerOpen] = useState(false);

  // Customer info & Quick Add
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [customerHighlightIdx, setCustomerHighlightIdx] = useState(-1);
  const customerPickerRef = useRef<HTMLDivElement | null>(null);
  const customerSearchInputRef = useRef<HTMLInputElement | null>(null);
  const startNewBillBtnRef = useRef<HTMLButtonElement | null>(null);
  const [saveNewCustomer, setSaveNewCustomer] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [supplyType, setSupplyType] = useState<PurchaseSupplyType>('intra_state');
  const [placeOfSupplyState, setPlaceOfSupplyState] = useState(
    () => pharmacySettings?.defaultSupplyState || currentPharmacy?.state || 'Maharashtra'
  );
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickName, setQuickName] = useState('');
  const [quickPhone, setQuickPhone] = useState('');
  const [quickAddress, setQuickAddress] = useState('');
  const [quickNotes, setQuickNotes] = useState('');
  const [quickError, setQuickError] = useState<string | null>(null);
  const [isQuickSaving, setIsQuickSaving] = useState(false);
  const [customerLinkNotice, setCustomerLinkNotice] = useState<string | null>(null);

  // Discount (Owner only)
  const [discountRupees, setDiscountRupees] = useState('');

  // Schedule H Prescription details
  const [scheduleHDetails, setScheduleHDetails] = useState<ScheduleHPrescription>(() => ({
    prescriberName: '',
    prescriberRegNo: '',
    prescriptionDate: getKolkataDateString(),
  }));

  // Payment Mode & Split-Tender state
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('cash');
  const [amountPaidRupees, setAmountPaidRupees] = useState('0.00');
  const [isAmountPaidManual, setIsAmountPaidManual] = useState(false);
  const [singleReference, setSingleReference] = useState('');
  const [splitRows, setSplitRows] = useState<SplitRow[]>([
    { id: makeRowId(), mode: 'cash', amountRupees: '0.00', reference: '' },
    { id: makeRowId(), mode: 'upi', amountRupees: '0.00', reference: '' },
  ]);

  // UI state
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completedSale, setCompletedSale] = useState<CompletedSaleSummary | null>(null);
  const [isPrintPreviewOpen, setIsPrintPreviewOpen] = useState(false);
  const [thermalPrintStatus, setThermalPrintStatus] = useState<string | null>(null);
  const [isLinkCopied, setIsLinkCopied] = useState(false);

  // Keyboard-wedge state ref
  const wedgeStateRef = useRef<WedgeScannerState>({ buffer: '', lastKeyAtMs: 0 });

  const prevBranchRef = useRef<string | null | undefined>(selectedBranchId);
  useEffect(() => {
    if (prevBranchRef.current && selectedBranchId && prevBranchRef.current !== selectedBranchId) {
      setCartLines([]);
      setActiveHeldBillId(null);
      setErrorMessage(null);
    }
    prevBranchRef.current = selectedBranchId;
  }, [selectedBranchId]);

  const branchHeldBills = useMemo(
    () =>
      heldBills.filter((hb) =>
        doesRecordMatchBranch(hb.branchId, selectedBranchId, defaultBranchId)
      ),
    [heldBills, selectedBranchId, defaultBranchId]
  );

  // Eligible active batches per product sorted by earliest expiry (FEFO) in active branch
  const productBatchesMap = useMemo(() => {
    const map = new Map<string, Batch[]>();
    for (const p of allProducts) {
      const eligible = selectFefoBatches(allBatches, p.productId, {
        branchId: selectedBranchId,
        defaultBranchId,
      });
      if (eligible.length > 0) {
        map.set(p.productId, eligible);
      }
    }
    return map;
  }, [allBatches, allProducts, selectedBranchId, defaultBranchId]);

  // Filtered catalogue products (capped cleanly for fast counter rendering)
  const displayedCatalogueProducts = useMemo(() => {
    const active = allProducts.filter((p) => {
      if (p.status !== 'active') return false;
      const pIsGen = isGeneralItem(p);
      if (productTypeFilter === 'medicine' && pIsGen) return false;
      if (productTypeFilter === 'general' && !pIsGen) return false;
      if (productTypeFilter === 'general' && categoryFilter !== 'all' && p.categoryId !== categoryFilter) {
        return false;
      }
      return true;
    });
    if (!searchQuery.trim()) return active.slice(0, 60);
    const q = searchQuery.toLowerCase().trim();
    const normBc = normaliseBarcode(q);
    return active
      .filter((p) => {
        const bcMatch =
          (normBc.length >= 4 &&
            ((p.barcodes || []).some((bc) => normaliseBarcode(bc).includes(normBc)) ||
              productBarcodes.some(
                (pb) => pb.productId === p.productId && normaliseBarcode(pb.barcode).includes(normBc)
              )));
        return (
          p.name.toLowerCase().includes(q) ||
          p.genericName?.toLowerCase().includes(q) ||
          p.brand?.toLowerCase().includes(q) ||
          p.sku?.toLowerCase().includes(q) ||
          p.categoryName?.toLowerCase().includes(q) ||
          p.strength.toLowerCase().includes(q) ||
          p.manufacturer?.toLowerCase().includes(q) ||
          bcMatch
        );
      })
      .slice(0, 60);
  }, [allProducts, productBarcodes, searchQuery, productTypeFilter, categoryFilter]);

  const searchResults = useMemo(() => {
    if (!searchQuery.trim()) return [];
    return displayedCatalogueProducts;
  }, [displayedCatalogueProducts, searchQuery]);

  useEffect(() => {
    setHighlightedIdx(-1);
  }, [searchQuery, productTypeFilter, categoryFilter]);

  // Selected customer object & active customer filter
  const selectedCustomer = useMemo(
    () => customers.find((c) => c.customerId === selectedCustomerId) || null,
    [customers, selectedCustomerId]
  );

  const customerSearchResult = useMemo(
    () => filterAndRankCustomers(customers, customerSearch, 25),
    [customers, customerSearch]
  );
  const filteredCustomerOptions = customerSearchResult.matches;

  useEffect(() => {
    if (!isCustomerDropdownOpen) {
      setCustomerHighlightIdx(-1);
      return;
    }
    setCustomerHighlightIdx(
      customerSearch.trim() && filteredCustomerOptions.length > 0 ? 0 : -1
    );
  }, [customerSearch, isCustomerDropdownOpen, filteredCustomerOptions.length]);

  useEffect(() => {
    if (!isCustomerDropdownOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        customerPickerRef.current &&
        !customerPickerRef.current.contains(event.target as Node)
      ) {
        setIsCustomerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isCustomerDropdownOpen]);

  const handleSelectSavedCustomer = useCallback(
    (customer: { customerId: string; name: string; phone: string; gstin?: string | null }) => {
      setSelectedCustomerId(customer.customerId);
      setCustomerName(customer.name);
      setCustomerPhone(customer.phone);
      setCustomerGstin(customer.gstin || '');
      setSaveNewCustomer(false);
      setCustomerSearch('');
      setIsCustomerDropdownOpen(false);
      setCustomerHighlightIdx(-1);
      setCustomerLinkNotice(null);
    },
    []
  );

  const handleClearSelectedCustomer = useCallback(() => {
    setSelectedCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setCustomerGstin('');
    setSaveNewCustomer(false);
    setCustomerSearch('');
    setCustomerLinkNotice(null);
    setIsCustomerDropdownOpen(false);
    setCustomerHighlightIdx(-1);
  }, []);

  const handleQuickAddFromQuery = useCallback(
    (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      setIsCustomerDropdownOpen(false);
      setQuickError(null);
      if (trimmed && isPhoneLikeQuery(trimmed)) {
        setQuickName(customerName);
        setQuickPhone(trimmed);
      } else if (trimmed) {
        setQuickName(trimmed);
        setQuickPhone(customerPhone);
      } else {
        setQuickName(customerName);
        setQuickPhone(customerPhone);
      }
      setIsQuickAddOpen(true);
    },
    [customerName, customerPhone]
  );

  // Add product to cart with earliest FEFO batch and confirmed default packaging unit
  const addProductToCart = useCallback(
    (product: Product, specificBatchId?: string) => {
      const gi = generalItemsById.get(product.productId);
      if (gi) {
        const sellCheck = canSellGeneralItemInPos(gi);
        if (!sellCheck.allowed) {
          setErrorMessage(sellCheck.reason || `${product.name} cannot be sold yet.`);
          return;
        }
      }

      const availableBatches = productBatchesMap.get(product.productId) || [];
      if (availableBatches.length === 0) {
        setErrorMessage(`No active, unexpired batches available for ${product.name} in this branch`);
        return;
      }

      const targetBatch = specificBatchId
        ? availableBatches.find((b) => b.batchId === specificBatchId) || availableBatches[0]
        : availableBatches[0];

      const packOptions = getConfirmedPackagingOptions(product);
      const preferredOpt =
        product.packConfigConfirmed === true
          ? packOptions.find((o) => o.isDefaultSaleUnit) || packOptions[0]
          : packOptions[0];
      const chosenOpt =
        preferredOpt.unitsPerPackaging <= targetBatch.quantityOnHand
          ? preferredOpt
          : packOptions[0];

      setCartLines((prev) => {
        const existingIdx = prev.findIndex(
          (l) => l.productId === product.productId && l.batchId === targetBatch.batchId
        );
        if (existingIdx !== -1) {
          const existing = prev[existingIdx];
          const stepUnits = existing.unitsPerPackSnapshot || 1;
          if (existing.quantity + stepUnits > targetBatch.quantityOnHand) {
            if (existing.quantity + 1 <= targetBatch.quantityOnHand && stepUnits > 1) {
              const baseLabel = getProductBaseUnitLabel(product);
              const updated = [...prev];
              updated[existingIdx] = {
                ...existing,
                packUnit: baseLabel,
                unitsPerPackSnapshot: 1,
                packQty: existing.quantity + 1,
                quantity: existing.quantity + 1,
              };
              return updated;
            }
            setErrorMessage(
              `Cannot exceed available batch stock of ${targetBatch.quantityOnHand} units`
            );
            return prev;
          }
          const updated = [...prev];
          updated[existingIdx] = {
            ...existing,
            packQty: existing.packQty + 1,
            quantity: existing.quantity + stepUnits,
          };
          return updated;
        }
        return [
          ...prev,
          {
            productId: product.productId,
            product,
            batchId: targetBatch.batchId,
            selectedBatch: targetBatch,
            quantity: chosenOpt.unitsPerPackaging,
            packUnit: chosenOpt.unitName,
            packQty: 1,
            unitsPerPackSnapshot: chosenOpt.unitsPerPackaging,
          },
        ];
      });
      setErrorMessage(null);
    },
    [productBatchesMap, generalItemsById]
  );

  // Handle scanned barcode (camera, wedge, or search bar Enter)
  const handleBarcodeScanned = useCallback(
    async (rawBarcode: string) => {
      setIsScannerOpen(false);
      setLookupFeedback(null);
      setErrorMessage(null);

      const norm = normaliseBarcode(rawBarcode);
      // Fast synchronous check against rebuilt General Items barcodes
      const giMatch = generalItems.find(
        (gi) => gi.status === 'active' && gi.barcode && normaliseBarcode(gi.barcode) === norm
      );
      if (giMatch) {
        const sellCheck = canSellGeneralItemInPos(giMatch);
        if (!sellCheck.allowed) {
          setErrorMessage(sellCheck.reason || `${giMatch.name} cannot be sold yet.`);
          return;
        }
        addProductToCart(generalItemToProductView(giMatch));
        setScanNotice(`Added ${giMatch.name} via barcode ${norm}`);
        setTimeout(() => setScanNotice(null), 2500);
        return;
      }

      // Fast synchronous check against subscribed pharmacy productBarcodes
      const localMatch = productBarcodes.find(
        (pb) => normaliseBarcode(pb.barcode) === norm
      );
      if (localMatch) {
        const prod = allProducts.find(
          (p) => p.productId === localMatch.productId && p.status === 'active'
        );
        if (prod) {
          addProductToCart(prod);
          setScanNotice(`Added ${prod.name} via barcode ${norm}`);
          setTimeout(() => setScanNotice(null), 2500);
          return;
        }
      }

      const res = await lookupBarcode(rawBarcode);
      if (res.found && res.source === 'pharmacy_catalogue' && res.productId) {
        const prod = allProducts.find((p) => p.productId === res.productId);
        if (prod) {
          addProductToCart(prod);
          setScanNotice(`Added ${prod.name} via barcode ${norm}`);
          setTimeout(() => setScanNotice(null), 2500);
          return;
        }
      }

      if (res.found) {
        setReviewRequest({ rawBarcode });
        return;
      }

      setLookupFeedback({ type: 'not_found', barcode: rawBarcode });
    },
    [generalItems, productBarcodes, allProducts, lookupBarcode, addProductToCart]
  );

  // Global keyboard-wedge & counter shortcut listener (/, F2, F9, Ctrl+Enter)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        completedSale ||
        isPrintPreviewOpen ||
        isScannerOpen ||
        isPhotoModalOpen ||
        Boolean(reviewRequest) ||
        isParkModalOpen ||
        isQuickAddOpen ||
        isHeldDrawerOpen
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT') &&
        target.id !== 'pos-search-input';

      // Counter shortcuts: '/' or 'F2' focuses medicine search
      if ((e.key === 'F2' || (e.key === '/' && !isTextInput && target?.id !== 'pos-search-input'))) {
        e.preventDefault();
        setMobilePane('catalogue');
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      // 'F9' or Ctrl/Cmd+Enter completes bill if ready (ignore key repeat to prevent double-billing)
      if ((e.key === 'F9' || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) && !e.repeat) {
        e.preventDefault();
        const completeBtn = document.getElementById('pos-complete-sale-btn') as HTMLButtonElement | null;
        if (completeBtn && !completeBtn.disabled) {
          completeBtn.click();
        }
        return;
      }

      if (isTextInput) return;

      const { nextState, scannedBarcode } = stepBarcodeWedgeBuffer(
        wedgeStateRef.current,
        e.key,
        Date.now(),
        80
      );
      wedgeStateRef.current = nextState;

      if (scannedBarcode) {
        e.preventDefault();
        if (target?.id === 'pos-search-input') {
          setSearchQuery('');
        }
        void handleBarcodeScanned(scannedBarcode);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    completedSale,
    isPrintPreviewOpen,
    isScannerOpen,
    isPhotoModalOpen,
    reviewRequest,
    isParkModalOpen,
    isQuickAddOpen,
    isHeldDrawerOpen,
    handleBarcodeScanned,
  ]);

  // Check if any cart item is Schedule H
  const requiresScheduleH = useMemo(() => {
    return cartLines.some((l) => l.product.isScheduleH) && currentPharmacy?.requireScheduleHDetails;
  }, [cartLines, currentPharmacy]);

  // Calculations for display (recalculated server-side on submit)
  const cartTotals = useMemo(() => {
    let subtotalPaise = 0;
    const linesForAllocation = cartLines.map((l, idx) => {
      const unitPrice =
        l.unitPriceOverride !== undefined && currentRole === 'owner'
          ? l.unitPriceOverride
          : l.selectedBatch.sellingPricePaise;
      const lineSubtotal = unitPrice * l.quantity;
      subtotalPaise += lineSubtotal;
      return {
        id: `${idx}`,
        subtotalPaise: lineSubtotal,
        gstPercent: l.product.gstPercent,
      };
    });

    let discountPaise = 0;
    if (discountRupees && currentRole === 'owner') {
      try {
        discountPaise = Math.min(parseRupeesToPaise(discountRupees), subtotalPaise);
      } catch {
        discountPaise = 0;
      }
    }

    const allocations = allocateDiscount(linesForAllocation, discountPaise);
    const totalGstPaise = allocations.reduce((sum, a) => sum + a.gstPaise, 0);

    const rawTotal = subtotalPaise - discountPaise;
    const { finalTotalPaise, roundOffPaise } = computeRoundOff(
      rawTotal,
      currentPharmacy?.roundOffBill ?? false
    );

    return {
      subtotalPaise,
      discountPaise,
      totalGstPaise,
      roundOffPaise,
      finalTotalPaise,
      allocations,
    };
  }, [cartLines, discountRupees, currentRole, currentPharmacy]);

  // Sync amount paid default with grand total unless manually overridden
  useEffect(() => {
    if (paymentMode === 'split') return;
    setAmountPaidRupees((prev) => {
      const next = resolveCashTenderAmount({
        paymentMode,
        finalTotalPaise: cartTotals.finalTotalPaise,
        currentAmountPaidRupees: prev,
        isManualOverride: isAmountPaidManual,
      });
      return next.amountPaidRupees;
    });
  }, [cartTotals.finalTotalPaise, paymentMode, isAmountPaidManual]);

  // Live payment reconciliation preview
  const paymentPreview = useMemo(() => {
    if (cartTotals.finalTotalPaise === 0 && cartLines.length === 0) {
      return {
        valid: true,
        error: null as string | null,
        paymentMode: paymentMode as PaymentMode,
        paymentComponents: [] as PaymentComponent[],
        collectedPaise: 0,
        creditDuePaise: 0,
        amountPaidPaise: 0,
        changePaise: 0,
        paymentStatus: 'paid' as PaymentStatus,
      };
    }

    try {
      let rawComponents: Array<{
        mode: SplitPaymentComponentMode;
        amountPaise: number;
        reference?: string | null;
      }> = [];

      if (paymentMode === 'credit') {
        rawComponents = [{ mode: 'credit', amountPaise: cartTotals.finalTotalPaise, reference: null }];
      } else if (paymentMode === 'cash' || paymentMode === 'upi' || paymentMode === 'card') {
        const tendered = parseRupeesToPaise(amountPaidRupees || '0');
        rawComponents = [
          {
            mode: paymentMode,
            amountPaise: tendered,
            reference: paymentMode === 'upi' || paymentMode === 'card' ? singleReference.trim() || null : null,
          },
        ];
      } else {
        rawComponents = splitRows.map((row) => ({
          mode: row.mode,
          amountPaise: row.amountRupees.trim() ? parseRupeesToPaise(row.amountRupees) : 0,
          reference: row.reference.trim() || null,
        }));
      }

      const reconciled = reconcileSplitTenders(cartTotals.finalTotalPaise, rawComponents);
      return {
        valid: true,
        error: null as string | null,
        ...reconciled,
      };
    } catch (err: any) {
      return {
        valid: false,
        error: err?.message || 'Invalid payment amounts',
        paymentMode: paymentMode as PaymentMode,
        paymentComponents: [] as PaymentComponent[],
        collectedPaise: 0,
        creditDuePaise: 0,
        amountPaidPaise: 0,
        changePaise: 0,
        paymentStatus: 'paid' as PaymentStatus,
      };
    }
  }, [
    cartTotals.finalTotalPaise,
    cartLines.length,
    paymentMode,
    amountPaidRupees,
    singleReference,
    splitRows,
  ]);

  const effectiveCreditLimitPaise = useMemo(() => {
    if (selectedCustomer && typeof selectedCustomer.creditLimitPaise === 'number') {
      return selectedCustomer.creditLimitPaise;
    }
    if (typeof pharmacySettings?.defaultCreditLimitPaise === 'number') {
      return pharmacySettings.defaultCreditLimitPaise;
    }
    return null;
  }, [selectedCustomer, pharmacySettings?.defaultCreditLimitPaise]);

  const effectiveCreditPeriodDays = useMemo(() => {
    return (
      selectedCustomer?.creditPeriodDays ??
      pharmacySettings?.defaultCreditPeriodDays ??
      30
    );
  }, [selectedCustomer?.creditPeriodDays, pharmacySettings?.defaultCreditPeriodDays]);

  const projectedCreditDueDate = useMemo(() => {
    if (paymentPreview.creditDuePaise <= 0) return null;
    return computeKolkataDueDate(getKolkataDateString(new Date()), effectiveCreditPeriodDays);
  }, [paymentPreview.creditDuePaise, effectiveCreditPeriodDays]);

  // Warn before closing/reloading tab when an unbilled cart is active (M03)
  useEffect(() => {
    if (cartLines.length === 0 || completedSale) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [cartLines.length, completedSale]);

  // Credit / Udhaar policy & limit validation
  const creditLimitError = useMemo(() => {
    if (paymentPreview.creditDuePaise <= 0) return null;
    if (pharmacySettings?.udhaarEnabled === false) {
      return 'Udhaar (credit sales) is disabled in Pharmacy Settings.';
    }
    if (pharmacySettings?.allowNewCreditSales === false) {
      return 'New credit sales are currently paused in Pharmacy Settings.';
    }
    if (selectedCustomer?.status === 'archived') {
      return 'Archived customers cannot receive new Udhar credit.';
    }
    if (selectedCustomer?.udhaarEnabled === false) {
      return `Udhaar is disabled for ${selectedCustomer.name}. Enable it in Customers to sell on credit.`;
    }
    if (selectedCustomer && effectiveCreditLimitPaise !== null && effectiveCreditLimitPaise >= 0) {
      const projected = selectedCustomer.creditBalancePaise + paymentPreview.creditDuePaise;
      if (projected > effectiveCreditLimitPaise) {
        return `Udhar limit exceeded for ${selectedCustomer.name}: projected balance ${formatPaise(
          projected
        )} exceeds limit ${formatPaise(effectiveCreditLimitPaise)}.`;
      }
    }
    return null;
  }, [
    paymentPreview.creditDuePaise,
    pharmacySettings?.udhaarEnabled,
    pharmacySettings?.allowNewCreditSales,
    selectedCustomer,
    effectiveCreditLimitPaise,
  ]);

  // Apply split-tender preset
  const applySplitPreset = (preset: 'cash_upi' | 'cash_card' | 'cash_credit') => {
    setPaymentMode('split');
    const total = cartTotals.finalTotalPaise;
    const halfA = Math.floor(total / 2);
    const halfB = total - halfA;
    const secondMode: SplitPaymentComponentMode =
      preset === 'cash_upi' ? 'upi' : preset === 'cash_card' ? 'card' : 'credit';
    setSplitRows([
      { id: makeRowId(), mode: 'cash', amountRupees: (halfA / 100).toFixed(2), reference: '' },
      { id: makeRowId(), mode: secondMode, amountRupees: (halfB / 100).toFixed(2), reference: '' },
    ]);
  };

  // Reset for new sale
  const handleNewSale = () => {
    setCartLines([]);
    setIdempotencyKey(crypto.randomUUID());
    setActiveHeldBillId(null);
    setSelectedCustomerId('');
    setCustomerSearch('');
    setIsCustomerDropdownOpen(false);
    setCustomerHighlightIdx(-1);
    setSaveNewCustomer(false);
    setCustomerName('');
    setCustomerPhone('');
    setCustomerGstin('');
    setSupplyType('intra_state');
    setPlaceOfSupplyState(pharmacySettings?.defaultSupplyState || currentPharmacy?.state || 'Maharashtra');
    setCustomerLinkNotice(null);
    setDiscountRupees('');
    setScheduleHDetails({
      prescriberName: '',
      prescriberRegNo: '',
      prescriptionDate: getKolkataDateString(),
    });
    setPaymentMode('cash');
    setIsAmountPaidManual(false);
    setAmountPaidRupees('0.00');
    setSingleReference('');
    setSplitRows([
      { id: makeRowId(), mode: 'cash', amountRupees: '0.00', reference: '' },
      { id: makeRowId(), mode: 'upi', amountRupees: '0.00', reference: '' },
    ]);
    setErrorMessage(null);
    setCompletedSale(null);
    setLookupFeedback(null);
    setThermalPrintStatus(null);
    setIsPrintPreviewOpen(false);
  };

  // Quick Add / Deduplicate Customer Modal handler
  const handleQuickAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickError(null);
    const normalised = normaliseIndianPhone(quickPhone);
    if (quickName.trim().length < 2 || !normalised) {
      setQuickError('Enter customer name (min 2 chars) and valid 10-digit Indian mobile.');
      return;
    }
    setIsQuickSaving(true);
    try {
      const res = await upsertCustomer({
        name: quickName.trim(),
        phone: normalised,
        address: quickAddress.trim() || null,
        notes: quickNotes.trim() || null,
        status: 'active',
      });
      setSelectedCustomerId(res.customerId);
      setCustomerName(quickName.trim());
      setCustomerPhone(normalised);
      setSaveNewCustomer(false);
      setCustomerLinkNotice(
        res.deduplicated
          ? `Matched existing customer for ${normalised} — linked without duplicate.`
          : `Saved ${quickName.trim()} to customer directory.`
      );
      setIsQuickAddOpen(false);
      setQuickName('');
      setQuickPhone('');
      setQuickAddress('');
      setQuickNotes('');
    } catch (err: any) {
      setQuickError(err?.message || 'Failed to save customer');
    } finally {
      setIsQuickSaving(false);
    }
  };

  // Park current bill handler
  const handleParkBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cartLines.length === 0) return;
    if (!isOnline) {
      setErrorMessage('You need internet to park bills. Please reconnect.');
      return;
    }
    const label =
      parkLabel.trim() ||
      `${customerName.trim() || 'Counter Bill'} (${cartLines.length} item${
        cartLines.length > 1 ? 's' : ''
      })`;

    setIsParking(true);
    try {
      await parkHeldBill({
        heldBillId: activeHeldBillId || undefined,
        label,
        customerId: selectedCustomerId || null,
        customerName: customerName.trim() || null,
        customerPhone: normaliseIndianPhone(customerPhone) || customerPhone.trim() || null,
        discountPaise: cartTotals.discountPaise,
        notes: parkNotes.trim() || null,
        lines: cartLines.map((l) => ({
          productId: l.productId,
          batchId: l.batchId,
          quantity: l.quantity,
          packUnit: l.packUnit,
          packQty: l.packQty,
        })),
      });
      setIsParkModalOpen(false);
      setParkLabel('');
      setParkNotes('');
      handleNewSale();
      setScanNotice(`Parked bill "${label}"`);
      setTimeout(() => setScanNotice(null), 3000);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to park bill');
    } finally {
      setIsParking(false);
    }
  };

  // Reopen held bill handler
  const handleReopenHeldBill = (hb: HeldBill) => {
    const nextLines: CartLine[] = [];
    const warnings: string[] = [];

    for (const line of hb.lines) {
      const prod = products.find((p) => p.productId === line.productId && p.status === 'active');
      if (!prod) {
        warnings.push(`Skipped inactive product (${line.productId})`);
        continue;
      }
      const available = productBatchesMap.get(line.productId) || [];
      const exactBatch = available.find((b) => b.batchId === line.batchId) || available[0];
      if (!exactBatch) {
        warnings.push(`No active stock left for ${prod.name}`);
        continue;
      }
      const qty = Math.min(line.quantity, exactBatch.quantityOnHand);
      if (qty < line.quantity) {
        warnings.push(`Adjusted ${prod.name} quantity to available ${qty} units`);
      }
      const packOptions = getConfirmedPackagingOptions(prod);
      const matchedOpt =
        prod.packConfigConfirmed === true
          ? packOptions.find((o) => o.unitName === line.packUnit)
          : undefined;
      const unitsPerPack =
        matchedOpt && qty % matchedOpt.unitsPerPackaging === 0
          ? matchedOpt.unitsPerPackaging
          : 1;
      nextLines.push({
        productId: prod.productId,
        product: prod,
        batchId: exactBatch.batchId,
        selectedBatch: exactBatch,
        quantity: qty,
        packUnit:
          unitsPerPack > 1 && matchedOpt
            ? matchedOpt.unitName
            : getProductBaseUnitLabel(prod),
        packQty: Math.max(1, Math.round(qty / unitsPerPack)),
        unitsPerPackSnapshot: unitsPerPack,
      });
    }

    setCartLines(nextLines);
    setIdempotencyKey(crypto.randomUUID());
    setActiveHeldBillId(hb.heldBillId);
    setSelectedCustomerId(hb.customerId || '');
    setCustomerName(hb.customerName || '');
    setCustomerPhone(hb.customerPhone || '');
    setDiscountRupees(
      hb.discountPaise > 0 && currentRole === 'owner'
        ? (hb.discountPaise / 100).toFixed(2)
        : ''
    );
    setIsHeldDrawerOpen(false);
    setErrorMessage(warnings.length > 0 ? warnings.join(' · ') : null);
    setScanNotice(`Reopened "${hb.label}"`);
    setTimeout(() => setScanNotice(null), 3000);
  };

  // Complete sale handler
  const handleCompleteSale = async () => {
    if (!isOnline) {
      setErrorMessage('You need internet to save bills. Please reconnect.');
      return;
    }
    if (cartLines.length === 0) {
      setErrorMessage('Cart is empty');
      return;
    }

    const batchValidation = validateCartBatchAllocation(
      cartLines.map((l) => ({
        productId: l.productId,
        productName: l.product.name,
        batchId: l.batchId,
        batchNumber: l.selectedBatch.batchNumber,
        quantity: l.quantity,
        quantityOnHand: l.selectedBatch.quantityOnHand,
      }))
    );
    if (!batchValidation.valid) {
      setErrorMessage(batchValidation.error || 'Invalid batch quantity in cart');
      return;
    }

    // Schedule H validation
    if (requiresScheduleH) {
      if (
        !scheduleHDetails.prescriberName.trim() ||
        !scheduleHDetails.prescriberRegNo.trim() ||
        !scheduleHDetails.prescriptionDate.trim()
      ) {
        setErrorMessage(
          'Prescriber name, registration number, and prescription date are required for Schedule H medicines'
        );
        return;
      }
    }

    if (!paymentPreview.valid) {
      setErrorMessage(paymentPreview.error || 'Invalid payment breakdown');
      return;
    }

    if (creditLimitError) {
      setErrorMessage(creditLimitError);
      return;
    }

    let normalisedPhone: string | null = null;
    if (customerPhone.trim()) {
      normalisedPhone = normaliseIndianPhone(customerPhone);
      if (!normalisedPhone) {
        setErrorMessage('Please enter a valid 10-digit Indian phone number (+91)');
        return;
      }
    }

    const cleanGstin = customerGstin.trim().toUpperCase();
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      setErrorMessage('Customer GSTIN must be a valid 15-character GSTIN (e.g. 27AABCU9603R1ZM)');
      return;
    }

    // Credit / partial Udhar sale requires a linked or named customer + valid phone
    if (paymentPreview.creditDuePaise > 0) {
      if (!selectedCustomerId && (!customerName.trim() || !normalisedPhone)) {
        setErrorMessage(
          'Select a saved customer or enter full name and valid 10-digit mobile for Udhar / credit'
        );
        return;
      }
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      let resolvedCustomerId: string | null = selectedCustomerId || null;
      if (
        !resolvedCustomerId &&
        (saveNewCustomer || paymentPreview.creditDuePaise > 0) &&
        customerName.trim() &&
        normalisedPhone
      ) {
        const custRes = await upsertCustomer({
          name: customerName.trim(),
          phone: normalisedPhone,
          status: 'active',
        });
        resolvedCustomerId = custRes.customerId;
      }

      const response = await postSale({
        idempotencyKey,
        lines: cartLines.map((l) => ({
          productId: l.productId,
          batchId: l.batchId,
          quantity: l.quantity,
          packUnit: l.packUnit,
          packQty: l.packQty,
          unitsPerPackSnapshot: l.unitsPerPackSnapshot,
          unitPriceOverride: l.unitPriceOverride,
          overrideReason: l.overrideReason,
        })),
        customerId: resolvedCustomerId,
        customerName: customerName.trim() || null,
        customerPhone: normalisedPhone,
        customerGstin: cleanGstin || null,
        supplyType,
        placeOfSupplyState: placeOfSupplyState.trim() || null,
        paymentMode: paymentPreview.paymentMode ?? paymentMode,
        paymentComponents: paymentPreview.paymentComponents,
        amountPaidPaise: paymentPreview.amountPaidPaise,
        discountPaise: cartTotals.discountPaise,
        scheduleH: requiresScheduleH ? scheduleHDetails : null,
      });

      if (activeHeldBillId) {
        await deleteHeldBill(activeHeldBillId).catch(() => undefined);
      }

      const snapshotLines = cartLines.map((l, idx) => {
        const alloc = cartTotals.allocations[idx];
        const unitPrice =
          l.unitPriceOverride !== undefined && currentRole === 'owner'
            ? l.unitPriceOverride
            : l.selectedBatch.sellingPricePaise;
        return {
          productId: l.productId,
          productNameSnapshot: l.product.name,
          strengthSnapshot: l.product.strength,
          batchId: l.batchId,
          batchNumberSnapshot: l.selectedBatch.batchNumber,
          expiryDateSnapshot: l.selectedBatch.expiryDate,
          quantity: l.quantity,
          unitPricePaise: unitPrice,
          lineTotalPaise: alloc?.discountedTotalPaise ?? unitPrice * l.quantity,
          gstPercent: l.product.gstPercent,
          gstPaise: alloc?.gstPaise ?? 0,
          costPricePaiseSnapshot: l.selectedBatch.purchasePricePaise,
        };
      });

      setCompletedSale({
        ...response,
        paymentStatus: paymentPreview.paymentStatus,
        paymentMode: paymentPreview.paymentMode ?? paymentMode,
        paymentComponents: paymentPreview.paymentComponents,
        collectedPaise: paymentPreview.collectedPaise,
        creditDuePaise: paymentPreview.creditDuePaise,
        changePaise: paymentPreview.changePaise,
        customerName: customerName.trim() || null,
        customerPhone: normalisedPhone,
        snapshotLines,
        subtotalPaise: cartTotals.subtotalPaise,
        discountPaise: cartTotals.discountPaise,
        gstPaise: cartTotals.totalGstPaise,
        roundOffPaise: cartTotals.roundOffPaise,
        scheduleH: requiresScheduleH ? scheduleHDetails : null,
      });
    } catch (err: any) {
      setErrorMessage(
        err.message || 'Failed to complete sale. Check sales history before retrying.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const activeCompletedSaleRecord: Sale | null = useMemo(() => {
    if (!completedSale) return null;
    const liveSale = sales.find((s) => s.saleId === completedSale.saleId);
    if (liveSale) return liveSale;
    return {
      saleId: completedSale.saleId,
      pharmacyId: currentPharmacy?.pharmacyId || '',
      invoiceNumber: completedSale.invoiceNumber,
      financialYear: '',
      customerName: completedSale.customerName,
      customerPhone: completedSale.customerPhone,
      subtotalPaise: completedSale.subtotalPaise,
      discountPaise: completedSale.discountPaise,
      gstPaise: completedSale.gstPaise,
      roundOffPaise: completedSale.roundOffPaise,
      totalPaise: completedSale.totalPaise,
      paymentMode: completedSale.paymentMode,
      paymentComponents: completedSale.paymentComponents,
      paymentStatus: completedSale.paymentStatus,
      collectedPaise: completedSale.collectedPaise,
      creditDuePaise: completedSale.creditDuePaise,
      amountPaidPaise: completedSale.collectedPaise + completedSale.changePaise,
      changePaise: completedSale.changePaise,
      status: 'completed',
      shareToken: completedSale.shareToken,
      shareRevoked: false,
      scheduleH: completedSale.scheduleH,
      lines: completedSale.snapshotLines,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      createdByUid: currentUser?.uid || '',
    };
  }, [completedSale, sales, currentPharmacy, currentUser]);

  const completedPrintDoc = useMemo(() => {
    if (!activeCompletedSaleRecord) return null;
    return buildPrintDocumentFromSale(
      activeCompletedSaleRecord,
      currentPharmacy,
      typeof window !== 'undefined' ? window.location.origin : undefined
    );
  }, [activeCompletedSaleRecord, currentPharmacy]);

  const handleDownloadCompletedPdf = () => {
    if (!activeCompletedSaleRecord || !completedSale) return;
    const { title, lines } = buildSaleInvoicePdfContent(activeCompletedSaleRecord, currentPharmacy);
    downloadPdfFile(`${completedSale.invoiceNumber.replace(/\//g, '-')}.pdf`, title, lines);
  };

  const handleDirectThermalReceiptPrint = async () => {
    if (!completedPrintDoc) return;
    setThermalPrintStatus(null);
    const cfg = loadPrinterConfig();
    if (cfg.connectionMode === 'browser') {
      setIsPrintPreviewOpen(true);
      return;
    }
    try {
      const res = await dispatchPrintDocument(completedPrintDoc, cfg);
      if (res.byteCount) {
        setThermalPrintStatus(`Sent ${res.byteCount} bytes via ${res.transport.toUpperCase()}.`);
      }
    } catch (err: any) {
      setThermalPrintStatus(err?.message || 'Direct print failed — opening Print Preview.');
      setIsPrintPreviewOpen(true);
    }
  };

  const printerConfigSnapshot = useMemo(() => loadPrinterConfig(), [completedSale, isPrintPreviewOpen]);
  const discountPermission = useMemo(() => getDiscountPermissionState(currentRole), [currentRole]);

  return (
    <div
      className={`max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 ${
        mobilePane === 'catalogue' && cartLines.length > 0 ? 'pb-20 md:pb-8' : 'pb-6 md:pb-8'
      }`}
    >
      <h1 className="sr-only">Counter POS &amp; Billing</h1>
      {/* Scanner, Review & Photo Modals */}
      <ScannerModal
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScan={handleBarcodeScanned}
        onCaptureStripPhoto={(imageBase64, pendingBarcode) => {
          setIsScannerOpen(false);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            imageBase64,
            mimeType: 'image/jpeg',
          });
        }}
        onSelectMedicine={(selectedRecord, pendingBarcode) => {
          setIsScannerOpen(false);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            selectedRecord,
          });
        }}
      />

      <MedicineReviewModal
        open={Boolean(reviewRequest)}
        request={reviewRequest}
        onClose={() => setReviewRequest(null)}
      />

      <PhotoCaptureModal
        open={isPhotoModalOpen}
        onClose={() => setIsPhotoModalOpen(false)}
        pendingBarcode={lookupFeedback?.barcode}
        onProductConfirmed={(prod) => {
          addProductToCart(prod);
          setLookupFeedback(null);
        }}
      />

      {/* Print Preview Modal (80mm Thermal + A4 + ESC/POS Direct + Test Print) */}
      <PrintPreviewModal
        open={isPrintPreviewOpen}
        onClose={() => setIsPrintPreviewOpen(false)}
        document={completedPrintDoc}
        pharmacy={currentPharmacy}
        onExportPdf={handleDownloadCompletedPdf}
      />

      {/* Quick Add Customer Modal */}
      <AccessibleDialog
        open={isQuickAddOpen}
        onClose={() => setIsQuickAddOpen(false)}
        title={t('pos.quickAddCustomer')}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-xs">
          <p className="text-slate-500">
            If this mobile number already exists, Medical Zen links the existing customer instead of creating a duplicate.
          </p>
          {quickError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium">
              {quickError}
            </div>
          )}
          <form onSubmit={handleQuickAddCustomer} className="space-y-3">
            <div>
              <label htmlFor="pos-quick-name" className="block font-semibold text-slate-700 mb-1">
                {t('pos.customerNamePlaceholder')} *
              </label>
              <input
                id="pos-quick-name"
                type="text"
                required
                autoFocus
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
              />
            </div>
            <div>
              <label htmlFor="pos-quick-phone" className="block font-semibold text-slate-700 mb-1">
                {t('pos.customerPhonePlaceholder')} *
              </label>
              <input
                id="pos-quick-phone"
                type="tel"
                inputMode="tel"
                required
                value={quickPhone}
                onChange={(e) => setQuickPhone(e.target.value)}
                placeholder="10-digit Indian mobile"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
              />
            </div>
            <div>
              <label htmlFor="pos-quick-address" className="block font-semibold text-slate-700 mb-1">
                Address ({t('common.optional')})
              </label>
              <input
                id="pos-quick-address"
                type="text"
                value={quickAddress}
                onChange={(e) => setQuickAddress(e.target.value)}
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
              />
            </div>
            <div>
              <label htmlFor="pos-quick-notes" className="block font-semibold text-slate-700 mb-1">
                Notes ({t('common.optional')})
              </label>
              <input
                id="pos-quick-notes"
                type="text"
                value={quickNotes}
                onChange={(e) => setQuickNotes(e.target.value)}
                placeholder="e.g. Monthly chronic refill"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
              />
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsQuickAddOpen(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold min-h-[44px]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={isQuickSaving}
                className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
              >
                {isQuickSaving ? t('common.saving') : t('common.save')}
              </button>
            </div>
          </form>
        </div>
      </AccessibleDialog>

      {/* Park Bill Modal */}
      <AccessibleDialog
        open={isParkModalOpen}
        onClose={() => setIsParkModalOpen(false)}
        title={t('pos.parkBill')}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-xs">
          <p className="text-slate-500">
            Save this basket so you can serve the next patient and reopen it anytime without reserving or deducting batch stock prematurely.
          </p>
          <form onSubmit={handleParkBill} className="space-y-3">
            <div>
              <label htmlFor="pos-park-label" className="block font-semibold text-slate-700 mb-1">
                Bill Label *
              </label>
              <input
                id="pos-park-label"
                type="text"
                required
                value={parkLabel}
                onChange={(e) => setParkLabel(e.target.value)}
                placeholder="e.g. Counter 1 - Waiting for UPI"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
              />
            </div>
            <div>
              <label htmlFor="pos-park-notes" className="block font-semibold text-slate-700 mb-1">
                Notes ({t('common.optional')})
              </label>
              <input
                id="pos-park-notes"
                type="text"
                value={parkNotes}
                onChange={(e) => setParkNotes(e.target.value)}
                placeholder="Optional counter note"
                className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
              />
            </div>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsParkModalOpen(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold min-h-[44px]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={isParking}
                className="flex-1 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
              >
                {isParking ? t('common.saving') : t('pos.parkBill')}
              </button>
            </div>
          </form>
        </div>
      </AccessibleDialog>

      {/* Held Bills Drawer Modal */}
      <AccessibleDialog
        open={isHeldDrawerOpen}
        onClose={() => setIsHeldDrawerOpen(false)}
        title={t('pos.heldBillsTitle', { count: branchHeldBills.length })}
        subtitle={t('pos.heldBillsDesc')}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3 text-xs">
          {branchHeldBills.length === 0 ? (
            <div className="py-10 text-center text-slate-400 space-y-2">
              <PauseCircle className="w-9 h-9 mx-auto text-slate-300" />
              <p className="font-semibold text-slate-600">{t('pos.noHeldBills')}</p>
              <p>{t('pos.noHeldBillsHint')}</p>
            </div>
          ) : (
            branchHeldBills.map((hb) => (
              <div
                key={hb.heldBillId}
                className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-900 text-sm">{hb.label}</div>
                    <div className="text-slate-500 mt-0.5">
                      {hb.customerName ? `${hb.customerName}${hb.customerPhone ? ` (${hb.customerPhone})` : ''}` : t('common.walkIn')}
                      {' · '}
                      {hb.lines.length} line{hb.lines.length !== 1 ? 's' : ''}
                    </div>
                    {hb.notes && <div className="text-slate-500 italic mt-0.5">{hb.notes}</div>}
                  </div>
                  <span className="text-[10px] text-slate-400 whitespace-nowrap">
                    {new Date(hb.updatedAt).toLocaleTimeString('en-IN', {
                      timeZone: 'Asia/Kolkata',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleReopenHeldBill(hb)}
                    className="flex-1 py-2.5 px-3 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold flex items-center justify-center gap-1.5 min-h-[44px]"
                  >
                    <PlayCircle className="w-4 h-4" />
                    <span>{t('pos.reopenBill')}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete held bill ${hb.label}`}
                    onClick={async () => {
                      try {
                        await deleteHeldBill(hb.heldBillId);
                      } catch (err: any) {
                        setErrorMessage(err?.message || 'Failed to delete held bill');
                      }
                    }}
                    className="p-2.5 text-red-600 hover:bg-red-50 border border-red-200 rounded-xl min-h-[44px] min-w-[44px] flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </AccessibleDialog>

      {/* Sale Completed Confirmation Modal */}
      <AccessibleDialog
        open={Boolean(completedSale && !isPrintPreviewOpen)}
        onClose={handleNewSale}
        initialFocusRef={startNewBillBtnRef}
        title={
          completedSale?.paymentStatus === 'credit'
            ? t('pos.saleCompletedCredit')
            : completedSale?.paymentStatus === 'partial'
              ? t('pos.saleCompletedPartial')
              : t('pos.saleCompleted')
        }
        subtitle={completedSale ? t('pos.invoiceTitle', { number: completedSale.invoiceNumber }) : undefined}
        maxWidthClass="max-w-md"
      >
        {completedSale && (
          <div className="space-y-4 text-center">
            <div className="w-12 h-12 bg-teal-50 text-teal-700 rounded-full flex items-center justify-center mx-auto border border-teal-100">
              <CheckCircle2 className="w-7 h-7" />
            </div>
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-teal-700">
                {completedSale.paymentStatus}
              </div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">
                {t('pos.invoiceTitle', { number: completedSale.invoiceNumber })}
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums mt-1">
                {formatMoney(completedSale.totalPaise)}
              </p>
            </div>

            <div className="bg-slate-50 rounded-xl p-3 border border-slate-200 text-xs space-y-1.5 text-left">
              <div className="flex justify-between">
                <span className="text-slate-500">{t('pos.collectedNow')}:</span>
                <span className="font-bold text-emerald-700 tabular-nums">
                  {formatMoney(completedSale.collectedPaise)}
                </span>
              </div>
              {completedSale.creditDuePaise > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">{t('pos.addedToUdhar')}:</span>
                  <span className="font-bold text-amber-700 tabular-nums">
                    {formatMoney(completedSale.creditDuePaise)}
                  </span>
                </div>
              )}
              {completedSale.changePaise > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">{t('pos.cashChangeReturned')}:</span>
                  <span className="font-bold text-teal-700 tabular-nums">
                    {formatMoney(completedSale.changePaise)}
                  </span>
                </div>
              )}
              {completedSale.paymentComponents.length > 0 && (
                <div className="pt-1 border-t border-slate-200 flex flex-wrap gap-1.5">
                  {completedSale.paymentComponents.map((c, idx) => (
                    <span
                      key={`${c.mode}_${idx}`}
                      className="px-2 py-0.5 bg-white border border-slate-200 rounded text-[11px] font-semibold uppercase text-slate-700"
                    >
                      {c.mode}: {formatMoney(c.amountPaise)}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {thermalPrintStatus && (
              <div className="p-2.5 bg-teal-50 border border-teal-200 rounded-xl text-xs text-teal-900 font-medium">
                {thermalPrintStatus}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setIsPrintPreviewOpen(true)}
                className="py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <Printer className="w-4 h-4" />
                <span>{t('pos.printReceipt80')}</span>
              </button>

              {printerConfigSnapshot.connectionMode !== 'browser' ? (
                <button
                  type="button"
                  onClick={() => void handleDirectThermalReceiptPrint()}
                  className="py-2.5 px-3 rounded-xl border border-teal-600 bg-teal-50 hover:bg-teal-100 text-teal-900 text-xs font-semibold flex items-center justify-center gap-1.5 min-h-[44px]"
                >
                  <Printer className="w-4 h-4 text-teal-700" />
                  <span>{t('pos.directThermalPrint')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDownloadCompletedPdf}
                  className="py-2.5 px-3 rounded-xl border border-slate-300 text-slate-800 text-xs font-semibold hover:bg-slate-50 flex items-center justify-center gap-1.5 min-h-[44px]"
                >
                  <Download className="w-4 h-4 text-slate-600" />
                  <span>{t('common.exportPdf')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const shareUrl = `${window.location.origin}/i/${completedSale.shareToken}`;
                  navigator.clipboard.writeText(shareUrl);
                  setIsLinkCopied(true);
                  setTimeout(() => setIsLinkCopied(false), 2000);
                }}
                className="py-2.5 px-3 rounded-xl border border-slate-300 text-slate-800 text-xs font-semibold hover:bg-slate-50 flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <Share2 className="w-4 h-4 text-slate-600" />
                <span>{isLinkCopied ? t('pos.linkCopied') : t('pos.copyShareLink')}</span>
              </button>

              {completedSale.customerPhone ? (
                <a
                  href={`https://wa.me/${completedSale.customerPhone.replace(/\D/g, '')}?text=${encodeURIComponent(
                    `Your bill from ${currentPharmacy?.name}, invoice ${completedSale.invoiceNumber} (${formatMoney(
                      completedSale.totalPaise
                    )}): ${window.location.origin}/i/${completedSale.shareToken}`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 min-h-[44px]"
                >
                  <span>{t('common.whatsapp')}</span>
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate(`/sales/${completedSale.saleId}`)}
                  className="py-2.5 px-3 rounded-xl border border-slate-300 text-slate-800 text-xs font-semibold hover:bg-slate-50 flex items-center justify-center gap-1.5 min-h-[44px]"
                >
                  <FileText className="w-4 h-4 text-slate-600" />
                  <span>{t('pos.viewInvoice')}</span>
                </button>
              )}
            </div>

            <button
              ref={startNewBillBtnRef}
              type="button"
              onClick={handleNewSale}
              className="w-full py-3 rounded-xl bg-teal-700 hover:bg-teal-800 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 text-white text-sm font-semibold transition min-h-[48px]"
            >
              {t('pos.startNewBill')}
            </button>
          </div>
        )}
      </AccessibleDialog>

      {/* Mobile Search / Bill Pane Switcher (< md; tablets 768px+ get side-by-side split view) */}
      <div className="md:hidden mb-4 flex items-center gap-1.5 p-1 bg-slate-200/80 rounded-xl">
        <button
          type="button"
          onClick={() => setMobilePane('catalogue')}
          className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold min-h-[44px] transition ${
            mobilePane === 'catalogue'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600'
          }`}
        >
          {t('pos.mobileTabCatalogue')}
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('bill')}
          className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold min-h-[44px] transition tabular-nums ${
            mobilePane === 'bill'
              ? 'bg-white text-teal-800 shadow-xs'
              : 'text-slate-700'
          }`}
        >
          {t('pos.mobileTabBill', { count: cartLines.length })}
          {cartLines.length > 0 ? ` · ${formatMoney(cartTotals.finalTotalPaise)}` : ''}
        </button>
      </div>

      {/* Main Split Layout: Left Catalogue/Search, Right Cart */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 lg:gap-6 items-start">
        {/* Left Section: Search & Catalogue Selection */}
        <div className={`md:col-span-7 space-y-4 ${mobilePane === 'catalogue' ? 'block' : 'hidden md:block'}`}>
          {/* Top Search & Barcode Bar */}
          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-2.5">
            <div className="flex flex-wrap gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  ref={searchInputRef}
                  id="pos-search-input"
                  aria-label={t('pos.searchAria')}
                  type="text"
                  inputMode="search"
                  enterKeyHint="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setHighlightedIdx((prev) =>
                        nextSearchHighlightIndex(prev, 'down', displayedCatalogueProducts.length)
                      );
                      return;
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setHighlightedIdx((prev) =>
                        nextSearchHighlightIndex(prev, 'up', displayedCatalogueProducts.length)
                      );
                      return;
                    }
                    if (e.key === 'Escape') {
                      if (highlightedIdx >= 0) {
                        setHighlightedIdx(-1);
                      } else if (searchQuery) {
                        setSearchQuery('');
                      }
                      return;
                    }
                    if (e.key === 'Enter') {
                      const q = searchQuery.trim();
                      if (q) {
                        const norm = normaliseBarcode(q);
                        const barcodeMatch = productBarcodes.find(
                          (pb) => normaliseBarcode(pb.barcode) === norm
                        );
                        if (barcodeMatch || /^\d{6,}$/.test(norm)) {
                          e.preventDefault();
                          setSearchQuery('');
                          void handleBarcodeScanned(q);
                          return;
                        }
                      }
                      const chosen =
                        highlightedIdx >= 0 && displayedCatalogueProducts[highlightedIdx]
                          ? displayedCatalogueProducts[highlightedIdx]
                          : searchResults.length === 1
                            ? searchResults[0]
                            : null;
                      if (chosen) {
                        e.preventDefault();
                        addProductToCart(chosen);
                      }
                    }
                  }}
                  placeholder={t('pos.searchPlaceholder')}
                  className="w-full pl-10 pr-10 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white min-h-[48px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label={t('pos.clearSearch')}
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-1.5 top-1 min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 hover:text-slate-700 rounded-lg"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <VoiceSearchControl
                compact
                pharmacyId={currentPharmacy?.pharmacyId}
                onConfirmQuery={(confirmed) => {
                  setSearchQuery(confirmed);
                  setHighlightedIdx(-1);
                  searchInputRef.current?.focus();
                }}
              />
              <button
                type="button"
                onClick={() => setIsScannerOpen(true)}
                className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold flex items-center gap-2 min-h-[48px] shrink-0 shadow-xs"
                aria-label={t('nav.scanMedicine')}
              >
                <ScanBarcode className="w-4 h-4" />
                <span>{t('pos.scanBtn')}</span>
              </button>
              <button
                type="button"
                data-testid="pos-held-bills-btn"
                onClick={() => setIsHeldDrawerOpen(true)}
                className="px-3.5 py-2.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[48px] shrink-0"
              >
                <PauseCircle className="w-4 h-4 text-amber-700" />
                <span>{t('pos.heldBtn', { count: branchHeldBills.length })}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 px-1">
              {activeBranch ? (
                <span>
                  {t('pos.billingBranch')}{' '}
                  <strong className="text-teal-800">{activeBranch.code} — {activeBranch.name}</strong>
                </span>
              ) : (
                <span>{t('pos.fefoHint')}</span>
              )}
              <span className="hidden md:inline text-slate-400">{t('pos.keyboardHint')}</span>
            </div>

            {scanNotice && (
              <div role="status" className="px-3 py-2 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 text-xs font-semibold">
                {scanNotice}
              </div>
            )}

            {/* Barcode Lookup Feedback */}
            {lookupFeedback && (
              <div className="p-4 rounded-xl border text-xs space-y-3">
                {lookupFeedback.type === 'suggested' && (
                  <div className="bg-teal-50 border-teal-200 text-teal-900 p-3 rounded-xl space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <Sparkles className="w-4 h-4 text-teal-600" />
                      <span>Suggested from {lookupFeedback.data.source}. Please confirm:</span>
                    </div>
                    <div className="flex items-center gap-3 bg-white p-2.5 rounded-lg border border-teal-100">
                      {lookupFeedback.data.imageUrl && (
                        <img
                          src={lookupFeedback.data.imageUrl}
                          alt="Medicine"
                          className="w-12 h-12 object-contain rounded"
                          referrerPolicy="no-referrer"
                        />
                      )}
                      <div>
                        <div className="font-bold text-slate-900">
                          {lookupFeedback.data.name || 'Unnamed Product'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {lookupFeedback.data.brand} · {lookupFeedback.data.quantity || 'Pack'}
                        </div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          {lookupFeedback.data.attribution}
                        </div>
                      </div>
                    </div>
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setIsPhotoModalOpen(true)}
                        className="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold hover:bg-teal-800 min-h-[44px]"
                      >
                        Use this and enter medicine details
                      </button>
                      <button
                        type="button"
                        onClick={() => setLookupFeedback(null)}
                        className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-100 min-h-[44px]"
                      >
                        Not this product
                      </button>
                    </div>
                  </div>
                )}

                {lookupFeedback.type === 'not_found' && (
                  <div className="bg-amber-50 border-amber-200 text-amber-900 p-3 rounded-xl space-y-2">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600" />
                      <span>Product not found in your catalogue or public sources</span>
                    </div>
                    <p className="text-slate-600">
                      Barcode <code>{lookupFeedback.barcode}</code> is new. Take a photo of the medicine packaging or enter manually.
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setReviewRequest({ rawBarcode: lookupFeedback.barcode })}
                        className="px-3 py-1.5 bg-teal-700 text-white rounded-lg font-semibold hover:bg-teal-800 min-h-[44px]"
                      >
                        Run 3-Step Lookup / Review
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsPhotoModalOpen(true)}
                        className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-100 min-h-[44px]"
                      >
                        Take photo of pack
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate('/inventory?new=true')}
                        className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-100 min-h-[44px]"
                      >
                        Enter manually
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Product Type & Category Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center p-1 bg-white border border-slate-200 rounded-xl text-xs font-semibold shadow-xs">
              {(
                [
                  { id: 'all', label: 'All Items' },
                  { id: 'medicine', label: 'Medicines' },
                  { id: 'general', label: 'General Items' },
                ] as Array<{ id: 'all' | 'medicine' | 'general'; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setProductTypeFilter(opt.id);
                    if (opt.id !== 'general') setCategoryFilter('all');
                  }}
                  className={`px-3 py-1.5 rounded-lg transition min-h-[34px] ${
                    productTypeFilter === opt.id
                      ? 'bg-slate-900 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {productTypeFilter === 'general' && (
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="Filter general items by category"
                className="px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 min-h-[38px]"
              >
                <option value="all">All Categories</option>
                {generalCategories
                  .filter((c) => c.status === 'active')
                  .map((c) => (
                    <option key={c.categoryId} value={c.categoryId}>
                      {c.name}
                    </option>
                  ))}
              </select>
            )}
          </div>

          {/* Product Search Results / Quick Catalogue Grid */}
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-slate-500 font-semibold px-1">
              <span>
                {searchQuery
                  ? t('pos.searchResultsCount', { count: searchResults.length })
                  : productTypeFilter === 'general'
                    ? 'General Retail Items'
                    : t('pos.popularMedicines')}
              </span>
              <span>{t('pos.availableUnits')}</span>
            </div>

            {displayedCatalogueProducts.length === 0 ? (
              <div className="p-8 bg-white rounded-2xl border border-slate-200 text-center space-y-3">
                <p className="text-sm font-semibold text-slate-700">
                  {searchQuery
                    ? productTypeFilter === 'general'
                      ? t('pos.noMatchingGeneral', { query: searchQuery })
                      : productTypeFilter === 'all'
                        ? t('pos.noMatchingAll', { query: searchQuery })
                        : t('pos.noMatchingMedicines', { query: searchQuery })
                    : productTypeFilter === 'general'
                      ? t('pos.noGeneralStock')
                      : productTypeFilter === 'all'
                        ? t('pos.noAllStock')
                        : t('pos.noCatalogStock')}
                </p>
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-semibold min-h-[44px]"
                  >
                    {t('pos.clearSearch')}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {displayedCatalogueProducts.map((product, index) => {
                  const availableBatches = productBatchesMap.get(product.productId) || [];
                  const totalUnits = availableBatches.reduce((acc, b) => acc + b.quantityOnHand, 0);
                  const earliestBatch = availableBatches[0];
                  const giRecord = generalItemsById.get(product.productId);
                  const isPendingPrice = Boolean(
                    giRecord && (giRecord.pricingStatus !== 'configured' || !giRecord.sellingPricePaise)
                  );
                  const isOutOfStock = totalUnits === 0;
                  const isBlockedFromSale = isOutOfStock || isPendingPrice;
                  const isHighlighted = index === highlightedIdx;
                  const inCartQty = cartLines
                    .filter((l) => l.productId === product.productId)
                    .reduce((sum, l) => sum + l.quantity, 0);

                  return (
                    <div
                      key={product.productId}
                      className={`p-3.5 bg-white rounded-xl border transition flex items-center justify-between gap-3 ${
                        isOutOfStock
                          ? 'opacity-60 border-slate-200'
                          : isPendingPrice
                            ? 'border-amber-200 bg-amber-50/30'
                            : isHighlighted
                              ? 'border-teal-700 ring-2 ring-teal-600/20 bg-teal-50/30 shadow-xs'
                              : 'border-slate-200 hover:border-teal-500 shadow-xs'
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm text-slate-900 truncate">
                            {product.name}
                          </span>
                          {isGeneralItem(product) ? (
                            <span className="text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded">
                              General Item
                            </span>
                          ) : (
                            <>
                              <span className="text-xs font-semibold text-teal-800">
                                {product.strength}
                              </span>
                              <span className="text-[10px] font-semibold text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded">
                                Medicine
                              </span>
                            </>
                          )}
                          {isPendingPrice && (
                            <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded">
                              Pending Price
                            </span>
                          )}
                          {!isGeneralItem(product) && product.isScheduleH && (
                            <span className="text-[10px] font-bold text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded">
                              Sch-H
                            </span>
                          )}
                          {inCartQty > 0 && (
                            <span className="text-[11px] font-semibold text-teal-700">
                              · {t('pos.inCartBadge', { qty: inCartQty })}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 truncate mt-0.5">
                          {isGeneralItem(product)
                            ? `${getCategoryDisplayName(generalCategories, product.categoryId, product.categoryName)}${product.brand ? ` · ${product.brand}` : ''} · ${product.packSize || product.baseUnit || 'unit'}`
                            : `${product.genericName || product.dosageForm} · ${product.packSize}`}
                        </div>
                        {isPendingPrice ? (
                          <div className="text-[11px] text-amber-800 font-medium mt-1">
                            Owner must set selling price before billing
                          </div>
                        ) : earliestBatch ? (
                          <div className="text-[11px] text-teal-700 flex items-center gap-1.5 mt-1">
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>
                              {isNonExpiringBatch(earliestBatch)
                                ? `${formatBatchCodeLabel(earliestBatch)} · No expiry`
                                : t('pos.earliestExp', {
                                    date: formatExpiryDisplay(earliestBatch.expiryDate),
                                    batch: earliestBatch.batchNumber,
                                  })}
                            </span>
                          </div>
                        ) : (
                          <div className="text-[11px] text-rose-600 font-medium mt-1">
                            {t('pos.outOfStock')}
                          </div>
                        )}
                      </div>

                      <div className="text-right shrink-0 flex flex-col items-end">
                        {isPendingPrice ? (
                          <div className="text-xs font-bold text-amber-700">Price Pending</div>
                        ) : (
                          (() => {
                            const sellingPaise = resolvePharmacySellingPricePaise(product, earliestBatch);
                            const displayMrpPaise = earliestBatch?.mrpPaise ?? product.mrpPaise;
                            return (
                              <>
                                <div className="font-bold text-sm text-slate-900 tabular-nums">
                                  {formatMoney(sellingPaise)}
                                </div>
                                {displayMrpPaise > sellingPaise && (
                                  <div className="text-[10px] text-slate-400 tabular-nums line-through">
                                    MRP {formatMoney(displayMrpPaise)}
                                  </div>
                                )}
                              </>
                            );
                          })()
                        )}
                        <div
                          className={`text-xs tabular-nums font-semibold mt-0.5 ${
                            totalUnits < product.lowStockThreshold
                              ? 'text-amber-600'
                              : 'text-slate-500'
                          }`}
                        >
                          {totalUnits} {t('common.units')}
                        </div>
                        <button
                          type="button"
                          disabled={isBlockedFromSale}
                          onClick={() => addProductToCart(product)}
                          aria-label={`${t('common.add')} ${product.name}`}
                          title={
                            isPendingPrice
                              ? 'Selling price is pending owner configuration'
                              : undefined
                          }
                          className="mt-1.5 px-3.5 py-2 bg-teal-50 hover:bg-teal-100 text-teal-800 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 text-xs font-semibold rounded-xl border border-teal-200 transition flex items-center justify-center gap-1 min-h-[44px] min-w-[76px]"
                        >
                          {isPendingPrice ? (
                            <Lock className="w-3.5 h-3.5" />
                          ) : (
                            <Plus className="w-4 h-4" />
                          )}
                          <span>{isPendingPrice ? 'Locked' : t('common.add')}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Section: Interactive POS Cart & Billing Sheet */}
        <div
          className={`md:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-md p-4 sm:p-5 space-y-4 ${
            mobilePane === 'bill' ? 'block' : 'hidden md:block'
          }`}
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 gap-2">
            <div>
              <h2 className="font-bold text-base text-slate-900">
                {t('pos.currentBill')} {activeHeldBillId ? `· ${t('pos.reopenedSuffix')}` : ''}
              </h2>
              <span className="text-xs text-slate-500">ID: {idempotencyKey.slice(0, 8)}...</span>
            </div>
            {cartLines.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setParkLabel(customerName.trim() ? `${customerName.trim()} Counter` : '');
                    setParkNotes('');
                    setIsParkModalOpen(true);
                  }}
                  className="px-2.5 py-1.5 text-xs font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl flex items-center gap-1 min-h-[40px]"
                >
                  <PauseCircle className="w-3.5 h-3.5" />
                  <span>{t('pos.parkBill')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleNewSale}
                  className="text-xs text-red-600 hover:text-red-700 font-semibold px-2.5 py-1.5 min-h-[40px]"
                >
                  {t('pos.clearCart')}
                </button>
              </div>
            )}
          </div>

          {/* Cart Line Items */}
          {cartLines.length === 0 ? (
            <div className="py-10 text-center text-slate-400 space-y-2">
              <FileText className="w-10 h-10 mx-auto text-slate-300" />
              <p className="text-sm font-medium text-slate-600">{t('pos.emptyCartTitle')}</p>
              <p className="text-xs">{t('pos.emptyCartHint')}</p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
              {cartLines.map((line, idx) => {
                const availableBatches = productBatchesMap.get(line.productId) || [];
                const lineIsGeneral = isGeneralItem(line.product);
                const daysLeft = getDaysUntilExpiry(line.selectedBatch.expiryDate);
                const isExpiringSoon = !isNonExpiringBatch(line.selectedBatch) && daysLeft <= 60;
                const remainingStock = line.selectedBatch.quantityOnHand - line.quantity;
                const isStockCritical = remainingStock < 5;

                return (
                  <div
                    key={`${line.productId}_${line.batchId}_${idx}`}
                    className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-900 truncate">{line.product.name}</span>
                          <span
                            className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${
                              lineIsGeneral
                                ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                : 'bg-teal-50 text-teal-700 border border-teal-200'
                            }`}
                          >
                            {lineIsGeneral ? 'General Item' : 'Medicine'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {lineIsGeneral
                            ? getCategoryDisplayName(
                                generalCategories,
                                line.product.categoryId,
                                line.product.categoryName
                              )
                            : line.product.strength}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCartLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-red-600 p-1 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg"
                        aria-label={`Remove ${line.product.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <div className="sm:col-span-5">
                        <label
                          htmlFor={`pos-batch-${idx}`}
                          className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5"
                        >
                          Batch (FEFO)
                        </label>
                        <select
                          id={`pos-batch-${idx}`}
                          value={line.batchId}
                          onChange={(e) => {
                            const newB = availableBatches.find((b) => b.batchId === e.target.value);
                            if (!newB) return;

                            const existingOtherIdx = cartLines.findIndex(
                              (other, otherIdx) => otherIdx !== idx && other.batchId === newB.batchId
                            );
                            if (existingOtherIdx !== -1) {
                              const combinedQty =
                                cartLines[existingOtherIdx].quantity + line.quantity;
                              if (combinedQty > newB.quantityOnHand) {
                                setErrorMessage(
                                  `Cannot merge into Batch ${newB.batchNumber}: combined quantity (${combinedQty}) exceeds available stock (${newB.quantityOnHand}).`
                                );
                                return;
                              }
                              setCartLines((prev) =>
                                prev
                                  .map((item, i) =>
                                    i === existingOtherIdx
                                      ? {
                                          ...item,
                                          quantity: combinedQty,
                                          packUnit: getProductBaseUnitLabel(item.product),
                                          packQty: combinedQty,
                                          unitsPerPackSnapshot: 1,
                                        }
                                      : item
                                  )
                                  .filter((_, i) => i !== idx)
                              );
                              setErrorMessage(null);
                              return;
                            }

                            if (line.quantity > newB.quantityOnHand) {
                              setErrorMessage(
                                `Cannot switch to Batch ${newB.batchNumber}: requested ${line.quantity} units exceeds available stock (${newB.quantityOnHand}).`
                              );
                              return;
                            }

                            setCartLines((prev) => {
                              const u = [...prev];
                              u[idx] = { ...line, batchId: newB.batchId, selectedBatch: newB };
                              return u;
                            });
                            setErrorMessage(null);
                          }}
                          className="w-full text-xs font-medium p-1.5 bg-white border border-slate-300 rounded-lg"
                        >
                          {availableBatches.map((b) => (
                            <option key={b.batchId} value={b.batchId}>
                              {formatBatchCodeLabel(b)} (
                              {isNonExpiringBatch(b)
                                ? 'No expiry'
                                : `Exp: ${formatBatchExpiryLabel(b)}`}
                              , {b.quantityOnHand}u)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-4">
                        <label
                          htmlFor={`pos-pack-${idx}`}
                          className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5"
                        >
                          Sell Unit
                        </label>
                        {(() => {
                          const packOpts = getConfirmedPackagingOptions(line.product);
                          const unconfirmed = line.product.packConfigConfirmed !== true;
                          return (
                            <select
                              id={`pos-pack-${idx}`}
                              value={line.packUnit}
                              disabled={unconfirmed}
                              onChange={(e) => {
                                const opt =
                                  packOpts.find((o) => o.unitName === e.target.value) || packOpts[0];
                                const nextBaseQty = line.packQty * opt.unitsPerPackaging;
                                const clampedPackQty =
                                  nextBaseQty <= line.selectedBatch.quantityOnHand
                                    ? line.packQty
                                    : Math.max(
                                        1,
                                        Math.floor(
                                          line.selectedBatch.quantityOnHand / opt.unitsPerPackaging
                                        )
                                      );
                                const nextQty = clampedPackQty * opt.unitsPerPackaging;
                                if (nextQty > line.selectedBatch.quantityOnHand) {
                                  setErrorMessage(
                                    `Batch ${line.selectedBatch.batchNumber} only has ${line.selectedBatch.quantityOnHand} base units (1 ${opt.unitName} = ${opt.unitsPerPackaging} base units).`
                                  );
                                  return;
                                }
                                setCartLines((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          packUnit: opt.unitName,
                                          packQty: clampedPackQty,
                                          unitsPerPackSnapshot: opt.unitsPerPackaging,
                                          quantity: nextQty,
                                        }
                                      : item
                                  )
                                );
                                setErrorMessage(null);
                              }}
                              className="w-full text-xs font-medium p-1.5 bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
                            >
                              {packOpts.map((opt) => (
                                <option key={opt.unitName} value={opt.unitName}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          );
                        })()}
                      </div>

                      <div className="sm:col-span-4">
                        <label
                          htmlFor={`pos-qty-${idx}`}
                          className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5"
                        >
                          {t('pos.qtyAvailLabel', { avail: line.selectedBatch.quantityOnHand })}
                        </label>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={t('pos.decreaseQty', { name: line.product.name })}
                            disabled={line.packQty <= 1}
                            onClick={() => {
                              const stepped = stepCartPackQuantity(
                                line.packQty,
                                -1,
                                line.unitsPerPackSnapshot || 1,
                                line.selectedBatch.quantityOnHand
                              );
                              setCartLines((prev) =>
                                prev.map((item, i) =>
                                  i === idx
                                    ? { ...item, packQty: stepped.packQty, quantity: stepped.baseUnits }
                                    : item
                                )
                              );
                              setErrorMessage(null);
                            }}
                            className="min-w-[44px] min-h-[44px] rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center text-slate-700"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                          <input
                            id={`pos-qty-${idx}`}
                            type="number"
                            inputMode="numeric"
                            min="1"
                            max={Math.max(
                              1,
                              Math.floor(
                                line.selectedBatch.quantityOnHand / (line.unitsPerPackSnapshot || 1)
                              )
                            )}
                            value={line.packQty}
                            onChange={(e) => {
                              const raw = parseInt(e.target.value, 10);
                              const clamped = clampCartPackQuantity(
                                Number.isFinite(raw) ? raw : 1,
                                line.unitsPerPackSnapshot || 1,
                                line.selectedBatch.quantityOnHand
                              );
                              const nextLines = cartLines.map((item, i) =>
                                i === idx
                                  ? { ...item, packQty: clamped.packQty, quantity: clamped.baseUnits }
                                  : item
                              );
                              const check = validateCartBatchAllocation(
                                nextLines.map((l) => ({
                                  productId: l.productId,
                                  productName: l.product.name,
                                  batchId: l.batchId,
                                  batchNumber: l.selectedBatch.batchNumber,
                                  quantity: l.quantity,
                                  quantityOnHand: l.selectedBatch.quantityOnHand,
                                }))
                              );
                              if (!check.valid) {
                                setErrorMessage(check.error);
                                return;
                              }
                              setCartLines(nextLines);
                              setErrorMessage(null);
                            }}
                            className="w-12 text-center text-xs font-bold py-2 bg-white border border-slate-300 rounded-lg tabular-nums min-h-[44px]"
                          />
                          <button
                            type="button"
                            aria-label={t('pos.increaseQty', { name: line.product.name })}
                            disabled={
                              (line.packQty + 1) * (line.unitsPerPackSnapshot || 1) >
                              line.selectedBatch.quantityOnHand
                            }
                            onClick={() => {
                              const stepped = stepCartPackQuantity(
                                line.packQty,
                                1,
                                line.unitsPerPackSnapshot || 1,
                                line.selectedBatch.quantityOnHand
                              );
                              const nextLines = cartLines.map((item, i) =>
                                i === idx
                                  ? { ...item, packQty: stepped.packQty, quantity: stepped.baseUnits }
                                  : item
                              );
                              const check = validateCartBatchAllocation(
                                nextLines.map((l) => ({
                                  productId: l.productId,
                                  productName: l.product.name,
                                  batchId: l.batchId,
                                  batchNumber: l.selectedBatch.batchNumber,
                                  quantity: l.quantity,
                                  quantityOnHand: l.selectedBatch.quantityOnHand,
                                }))
                              );
                              if (!check.valid) {
                                setErrorMessage(check.error);
                                return;
                              }
                              setCartLines(nextLines);
                              setErrorMessage(null);
                            }}
                            className="min-w-[44px] min-h-[44px] rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center justify-center text-slate-700"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {line.product.packConfigConfirmed !== true && (
                      <div className="text-[10px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
                        Pack unconfirmed — selling in base unit ({getProductBaseUnitLabel(line.product)}) only
                      </div>
                    )}

                    {(isExpiringSoon || isStockCritical) && (
                      <div className="flex flex-wrap gap-2 text-[10px] font-semibold pt-1">
                        {isExpiringSoon && (
                          <span className="text-amber-700 bg-amber-100/70 px-2 py-0.5 rounded flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            Expires in {daysLeft} days
                          </span>
                        )}
                        {isStockCritical && (
                          <span className="text-amber-700 bg-amber-100/70 px-2 py-0.5 rounded">
                            {remainingStock} units left after sale
                          </span>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-1 border-t border-slate-200/60 font-semibold">
                      <span className="text-slate-500">
                        {line.packQty} {line.packUnit} ({line.quantity} {getProductBaseUnitLabel(line.product)}) × {formatPaise(line.selectedBatch.sellingPricePaise)} (incl.{' '}
                        {line.product.gstPercent}% GST)
                      </span>
                      <span className="text-slate-900 tabular-nums">
                        {formatPaise(line.selectedBatch.sellingPricePaise * line.quantity)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Schedule H Prescription Warning & Verification Form */}
          {requiresScheduleH && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl space-y-2 text-xs text-red-900">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="w-4 h-4 text-red-600" />
                <span>Schedule H Prescriber Verification Required</span>
              </div>
              <p className="text-[11px] text-red-700">
                Verify the doctor&apos;s prescription before completing this sale. Patient health details are not recorded.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                <div>
                  <label htmlFor="pos-sch-doctor" className="block text-[10px] font-semibold uppercase text-red-800">
                    Doctor Name *
                  </label>
                  <input
                    id="pos-sch-doctor"
                    type="text"
                    required
                    value={scheduleHDetails.prescriberName}
                    onChange={(e) =>
                      setScheduleHDetails({ ...scheduleHDetails, prescriberName: e.target.value })
                    }
                    placeholder="e.g. Dr. A. Sharma"
                    className="w-full p-2 bg-white border border-red-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="pos-sch-reg" className="block text-[10px] font-semibold uppercase text-red-800">
                    Doctor Reg No *
                  </label>
                  <input
                    id="pos-sch-reg"
                    type="text"
                    required
                    value={scheduleHDetails.prescriberRegNo}
                    onChange={(e) =>
                      setScheduleHDetails({ ...scheduleHDetails, prescriberRegNo: e.target.value })
                    }
                    placeholder="e.g. MCI-29482"
                    className="w-full p-2 bg-white border border-red-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="pos-sch-date" className="block text-[10px] font-semibold uppercase text-red-800">
                    Prescription Date (IST) *
                  </label>
                  <input
                    id="pos-sch-date"
                    type="date"
                    required
                    max={getKolkataDateString()}
                    value={scheduleHDetails.prescriptionDate}
                    onChange={(e) =>
                      setScheduleHDetails({ ...scheduleHDetails, prescriptionDate: e.target.value })
                    }
                    className="w-full p-2 bg-white border border-red-300 rounded-lg text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Customer Selector + Quick Add + Discount */}
          <div className="pt-2 border-t border-slate-200 space-y-3 text-xs">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="pos-customer-filter"
                  className="block text-[10px] font-bold uppercase text-slate-500"
                >
                  Customer (Optional / Udhar Ledger)
                </label>
                <button
                  type="button"
                  onClick={() => handleQuickAddFromQuery(customerSearch)}
                  className="text-[11px] font-semibold text-teal-700 hover:bg-teal-50 px-2 py-1 rounded-lg inline-flex items-center gap-1 min-h-[36px]"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Quick Add</span>
                </button>
              </div>

              {/* Unified Searchable Customer Combobox */}
              <div ref={customerPickerRef} className="relative">
                <div
                  className={`flex items-center gap-1 border rounded-xl min-h-[40px] pl-2.5 pr-1 transition focus-within:ring-2 focus-within:ring-teal-500/30 focus-within:border-teal-500 ${
                    isCustomerDropdownOpen
                      ? 'bg-white border-teal-500'
                      : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0 pointer-events-none" />
                  <input
                    ref={customerSearchInputRef}
                    id="pos-customer-filter"
                    role="combobox"
                    aria-label="Search saved customers by name or phone"
                    aria-autocomplete="list"
                    aria-expanded={isCustomerDropdownOpen}
                    aria-controls="pos-customer-listbox"
                    aria-activedescendant={
                      isCustomerDropdownOpen &&
                      customerHighlightIdx >= 0 &&
                      filteredCustomerOptions[customerHighlightIdx]
                        ? `pos-customer-option-${filteredCustomerOptions[customerHighlightIdx].customerId}`
                        : undefined
                    }
                    autoComplete="off"
                    type="text"
                    value={customerSearch}
                    onFocus={() => setIsCustomerDropdownOpen(true)}
                    onChange={(e) => {
                      setCustomerSearch(e.target.value);
                      if (!isCustomerDropdownOpen) setIsCustomerDropdownOpen(true);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        if (!isCustomerDropdownOpen) {
                          setIsCustomerDropdownOpen(true);
                        } else {
                          setCustomerHighlightIdx((prev) =>
                            nextSearchHighlightIndex(prev, 'down', filteredCustomerOptions.length)
                          );
                        }
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        if (!isCustomerDropdownOpen) {
                          setIsCustomerDropdownOpen(true);
                        } else {
                          setCustomerHighlightIdx((prev) =>
                            nextSearchHighlightIndex(prev, 'up', filteredCustomerOptions.length)
                          );
                        }
                      } else if (e.key === 'Enter' && isCustomerDropdownOpen) {
                        e.preventDefault();
                        const target =
                          customerHighlightIdx >= 0
                            ? filteredCustomerOptions[customerHighlightIdx]
                            : filteredCustomerOptions.length === 1
                              ? filteredCustomerOptions[0]
                              : null;
                        if (target) {
                          handleSelectSavedCustomer(target);
                        } else if (customerSearch.trim() && filteredCustomerOptions.length === 0) {
                          handleQuickAddFromQuery(customerSearch);
                        }
                      } else if (e.key === 'Escape' && isCustomerDropdownOpen) {
                        e.preventDefault();
                        setIsCustomerDropdownOpen(false);
                      }
                    }}
                    placeholder={
                      selectedCustomer
                        ? `Selected: ${selectedCustomer.name} — search to switch...`
                        : 'Search saved customer by name or phone...'
                    }
                    className="flex-1 min-w-0 py-2 bg-transparent text-xs focus:outline-none"
                  />
                  <div className="flex items-center gap-0.5 shrink-0">
                    {customerSearch && (
                      <button
                        type="button"
                        aria-label="Clear customer search"
                        onClick={() => {
                          setCustomerSearch('');
                          customerSearchInputRef.current?.focus();
                        }}
                        className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center p-1 text-slate-400 hover:text-slate-700 rounded-md"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isCustomerDropdownOpen ? 'Close customer list' : 'Show saved customers'}
                      onClick={() => {
                        setIsCustomerDropdownOpen((prev) => !prev);
                        if (!isCustomerDropdownOpen) {
                          customerSearchInputRef.current?.focus();
                        }
                      }}
                      className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center p-1 text-slate-500 hover:text-slate-800 rounded-md"
                    >
                      {isCustomerDropdownOpen ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {isCustomerDropdownOpen && (
                  <div
                    id="pos-customer-listbox"
                    role="listbox"
                    aria-label="Saved customers"
                    className="absolute left-0 right-0 mt-1.5 z-40 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden"
                  >
                    <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                      <button
                        type="button"
                        role="option"
                        aria-selected={!selectedCustomerId && !customerSearch.trim()}
                        onClick={() => {
                          handleClearSelectedCustomer();
                        }}
                        className="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-slate-50 text-slate-600 transition"
                      >
                        <span className="font-medium flex items-center gap-1.5">
                          <User className="w-3.5 h-3.5 text-slate-400" />
                          <span>Walk-in / Enter Manually</span>
                        </span>
                        {!selectedCustomerId && (
                          <span className="text-[10px] font-semibold uppercase text-teal-700">
                            Active
                          </span>
                        )}
                      </button>

                      {filteredCustomerOptions.map((c, idx) => {
                        const isHighlighted = idx === customerHighlightIdx;
                        const isSelected = c.customerId === selectedCustomerId;
                        return (
                          <button
                            key={c.customerId}
                            id={`pos-customer-option-${c.customerId}`}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onMouseEnter={() => setCustomerHighlightIdx(idx)}
                            onClick={() => handleSelectSavedCustomer(c)}
                            className={`w-full px-3 py-2.5 text-left flex items-center justify-between gap-2 transition ${
                              isHighlighted
                                ? 'bg-teal-50 text-slate-900'
                                : isSelected
                                  ? 'bg-teal-50/50 text-slate-900'
                                  : 'hover:bg-slate-50 text-slate-800'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-xs text-slate-900 truncate">
                                {c.name}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500">
                                {c.phone}
                              </div>
                            </div>
                            {isSelected && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                            )}
                          </button>
                        );
                      })}

                      {filteredCustomerOptions.length === 0 && (
                        <div className="p-3 text-center space-y-2">
                          <p className="text-[11px] text-slate-500">
                            {customerSearch.trim()
                              ? `No saved customer matches "${customerSearch.trim()}".`
                              : 'No saved customers yet.'}
                          </p>
                          <button
                            type="button"
                            onClick={() => handleQuickAddFromQuery(customerSearch)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold transition"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>
                              {customerSearch.trim()
                                ? `Quick Add "${customerSearch.trim()}"`
                                : 'Add First Customer'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    {customerSearchResult.totalMatches > filteredCustomerOptions.length && (
                      <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-100 text-[10px] text-slate-500 text-center">
                        Showing top {filteredCustomerOptions.length} of{' '}
                        {customerSearchResult.totalMatches} saved customers — keep typing to narrow results.
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {selectedCustomer && (
              <div className="p-2.5 rounded-xl bg-teal-50/70 border border-teal-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="min-w-0">
                  <span className="font-bold text-slate-900">{selectedCustomer.name}</span>{' '}
                  <span className="text-slate-600 font-mono">{selectedCustomer.phone}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 tabular-nums">
                  <span>
                    Udhar Due:{' '}
                    <strong
                      className={
                        selectedCustomer.creditBalancePaise > 0 ? 'text-amber-700' : 'text-emerald-700'
                      }
                    >
                      {formatPaise(selectedCustomer.creditBalancePaise)}
                    </strong>
                  </span>
                  {effectiveCreditLimitPaise !== null && (
                    <span className="text-slate-600">
                      Limit: <strong>{formatPaise(effectiveCreditLimitPaise)}</strong>
                      {' · '}Avail:{' '}
                      <strong className={effectiveCreditLimitPaise - selectedCustomer.creditBalancePaise < 0 ? 'text-rose-700' : 'text-emerald-700'}>
                        {formatPaise(Math.max(0, effectiveCreditLimitPaise - selectedCustomer.creditBalancePaise))}
                      </strong>
                    </span>
                  )}
                  {selectedCustomer.udhaarEnabled === false && (
                    <span className="font-semibold text-rose-700">Udhaar Off</span>
                  )}
                </div>
              </div>
            )}

            {customerLinkNotice && (
              <div className="px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold">
                {customerLinkNotice}
              </div>
            )}

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-2">
              <div className="relative">
                <User className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-3" />
                <input
                  id="pos-customer-name"
                  aria-label="Customer Name"
                  type="text"
                  value={customerName}
                  onChange={(e) => {
                    setCustomerName(e.target.value);
                    if (selectedCustomerId) setSelectedCustomerId('');
                  }}
                  placeholder="Customer Name"
                  className="w-full pl-8 pr-2 py-2 border border-slate-200 rounded-xl bg-slate-50 text-xs min-h-[40px]"
                />
              </div>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-3" />
                <input
                  id="pos-customer-phone"
                  aria-label="Customer Phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => {
                    setCustomerPhone(e.target.value);
                    if (selectedCustomerId) setSelectedCustomerId('');
                  }}
                  placeholder="10-digit Phone (+91)"
                  className="w-full pl-8 pr-2 py-2 border border-slate-200 rounded-xl bg-slate-50 text-xs min-h-[40px]"
                />
              </div>
            </div>

            {!selectedCustomerId &&
              customerName.trim().length >= 2 &&
              customerPhone.trim().length >= 7 && (
                <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveNewCustomer}
                    onChange={(e) => setSaveNewCustomer(e.target.checked)}
                    className="w-4 h-4 rounded text-teal-700"
                  />
                  <span>Save customer profile for Udhar &amp; purchase history</span>
                </label>
              )}

            {/* Collapsible Optional B2B / Interstate GST Supply Controls */}
            <div className="bg-slate-50 rounded-xl border border-slate-200 overflow-hidden">
              <button
                type="button"
                aria-expanded={showGstB2bSection || Boolean(customerGstin.trim()) || supplyType !== 'intra_state'}
                onClick={() => setShowGstB2bSection((prev) => !prev)}
                className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-semibold text-slate-600 hover:bg-slate-100 min-h-[38px]"
              >
                <span>{t('pos.gstSupplyDetails')}</span>
                {showGstB2bSection ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
              {(showGstB2bSection || Boolean(customerGstin.trim()) || supplyType !== 'intra_state') && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 border-t border-slate-200">
                  <div>
                    <label htmlFor="pos-customer-gstin" className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">
                      {t('pos.buyerGstin')}
                    </label>
                    <input
                      id="pos-customer-gstin"
                      type="text"
                      maxLength={15}
                      value={customerGstin}
                      onChange={(e) => setCustomerGstin(e.target.value.toUpperCase())}
                      placeholder="27AABCU9603R1ZM"
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-lg text-[11px] font-mono uppercase min-h-[38px]"
                    />
                  </div>
                  <div>
                    <label htmlFor="pos-supply-type" className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">
                      {t('pos.supplyType')}
                    </label>
                    <select
                      id="pos-supply-type"
                      value={supplyType}
                      onChange={(e) => setSupplyType(e.target.value as PurchaseSupplyType)}
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-lg text-[11px] font-medium min-h-[38px]"
                    >
                      <option value="intra_state">{t('pos.intraState')}</option>
                      <option value="inter_state">{t('pos.interState')}</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="pos-pos-state" className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">
                      {t('pos.placeOfSupply')}
                    </label>
                    <input
                      id="pos-pos-state"
                      type="text"
                      value={placeOfSupplyState}
                      onChange={(e) => setPlaceOfSupplyState(e.target.value)}
                      placeholder="Maharashtra"
                      className="w-full px-2 py-1.5 bg-white border border-slate-300 rounded-lg text-[11px] min-h-[38px]"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Role-Aware Bill Discount Control */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-slate-50 rounded-xl border border-slate-200">
              <div className="flex items-center gap-2">
                <label htmlFor="pos-discount" className="font-semibold text-slate-700 whitespace-nowrap">
                  {t('pos.discountLabel')}
                </label>
                <input
                  id="pos-discount"
                  type="text"
                  inputMode="decimal"
                  disabled={!discountPermission.allowed}
                  value={discountPermission.allowed ? discountRupees : ''}
                  onChange={(e) => setDiscountRupees(e.target.value)}
                  placeholder="0.00"
                  className="w-24 px-2 py-1.5 bg-white disabled:bg-slate-100 disabled:text-slate-400 border border-slate-300 rounded-lg text-xs font-semibold tabular-nums text-right min-h-[38px]"
                />
              </div>
              <span
                className={`text-[11px] flex items-center gap-1 ${
                  discountPermission.allowed ? 'text-slate-500' : 'text-amber-700 font-medium'
                }`}
              >
                {!discountPermission.allowed && <Lock className="w-3 h-3 shrink-0" />}
                <span>{t(discountPermission.reasonKey)}</span>
              </span>
            </div>

            {/* Payment Method & Split-Tender Builder */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase text-slate-500">{t('pos.paymentMode')}</span>
                <div className="flex flex-wrap items-center gap-1 text-[10px]">
                  <button
                    type="button"
                    onClick={() => applySplitPreset('cash_upi')}
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold min-h-[36px]"
                  >
                    Cash+UPI
                  </button>
                  <button
                    type="button"
                    onClick={() => applySplitPreset('cash_card')}
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold min-h-[36px]"
                  >
                    Cash+Card
                  </button>
                  <button
                    type="button"
                    onClick={() => applySplitPreset('cash_credit')}
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold min-h-[36px]"
                  >
                    Cash+Udhar
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-3 xl:grid-cols-5 gap-1 p-1 bg-slate-100 rounded-xl">
                {(['cash', 'upi', 'card', 'credit', 'split'] as PaymentMode[]).map((mode) => {
                  const labelKey =
                    mode === 'cash'
                      ? 'pos.modeCash'
                      : mode === 'upi'
                        ? 'pos.modeUpi'
                        : mode === 'card'
                          ? 'pos.modeCard'
                          : mode === 'credit'
                            ? 'pos.modeCredit'
                            : 'pos.modeSplit';
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setPaymentMode(mode);
                        setIsAmountPaidManual(false);
                      }}
                      className={`py-2 px-1 text-[11px] font-semibold uppercase rounded-lg transition min-h-[40px] ${
                        paymentMode === mode
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {t(labelKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Cash Paid / Change Due */}
            {paymentMode === 'cash' && (
              <div className="grid grid-cols-2 gap-2 p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <div className="flex items-center justify-between gap-1 mb-0.5">
                    <label
                      htmlFor="pos-amount-paid"
                      className="block text-[10px] font-semibold text-slate-500 uppercase"
                    >
                      {t('pos.tenderedAmount')}
                    </label>
                    {isAmountPaidManual ? (
                      <button
                        type="button"
                        onClick={() => {
                          setIsAmountPaidManual(false);
                          setAmountPaidRupees((cartTotals.finalTotalPaise / 100).toFixed(2));
                        }}
                        className="text-[10px] font-semibold text-teal-700 hover:underline"
                      >
                        {t('pos.exactTenderBtn')}
                      </button>
                    ) : (
                      <span className="text-[9px] font-semibold text-slate-400 uppercase">
                        {t('pos.autoSyncTenderTag')}
                      </span>
                    )}
                  </div>
                  <input
                    id="pos-amount-paid"
                    type="text"
                    inputMode="decimal"
                    value={amountPaidRupees}
                    onChange={(e) => {
                      setIsAmountPaidManual(true);
                      setAmountPaidRupees(e.target.value);
                    }}
                    className={`w-full p-2 bg-white border rounded-lg text-xs font-bold tabular-nums text-right min-h-[42px] ${
                      isAmountPaidManual ? 'border-amber-400 ring-1 ring-amber-200' : 'border-slate-300'
                    }`}
                  />
                </div>
                <div>
                  <span className="block text-[10px] font-semibold text-slate-500 uppercase mb-0.5">
                    {t('pos.changeDue')}
                  </span>
                  <div className="p-2 bg-white border border-slate-200 rounded-lg text-xs font-bold text-teal-700 tabular-nums text-right min-h-[42px] flex items-center justify-end">
                    {formatMoney(paymentPreview.changePaise)}
                  </div>
                </div>
              </div>
            )}

            {/* UPI / Card Reference */}
            {(paymentMode === 'upi' || paymentMode === 'card') && (
              <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                <label
                  htmlFor="pos-single-ref"
                  className="block text-[10px] font-semibold text-slate-500 uppercase mb-1"
                >
                  {paymentMode === 'upi' ? t('pos.upiRefLabel') : t('pos.cardRefLabel')}
                </label>
                <input
                  id="pos-single-ref"
                  type="text"
                  value={singleReference}
                  onChange={(e) => setSingleReference(e.target.value)}
                  placeholder={paymentMode === 'upi' ? 'e.g. UTR402918...' : 'e.g. AUTH9821'}
                  className="w-full p-2 bg-white border border-slate-300 rounded-lg font-mono text-xs min-h-[40px]"
                />
              </div>
            )}

            {/* Credit Udhar Info */}
            {paymentMode === 'credit' && (
              <div className="p-2.5 bg-amber-50 rounded-xl border border-amber-200 text-[11px] text-amber-900 space-y-1">
                <div className="font-bold">{t('pos.fullCreditTitle')}</div>
                <p>
                  {t('pos.fullCreditDesc', { amount: formatMoney(cartTotals.finalTotalPaise) })}
                </p>
                {projectedCreditDueDate && (
                  <p className="text-[10px] font-semibold text-amber-800">
                    Due Date: <span className="font-mono">{projectedCreditDueDate}</span> ({effectiveCreditPeriodDays} days)
                  </p>
                )}
              </div>
            )}

            {/* Multi-Row Split Builder */}
            {paymentMode === 'split' && (
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase text-slate-600">
                    {t('pos.splitBreakdown')}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSplitRows((prev) => [
                        ...prev,
                        { id: makeRowId(), mode: 'upi', amountRupees: '0.00', reference: '' },
                      ])
                    }
                    className="text-[11px] font-semibold text-teal-700 hover:underline flex items-center gap-0.5 min-h-[32px]"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{t('pos.addTender')}</span>
                  </button>
                </div>

                {splitRows.map((row, idx) => (
                  <div key={row.id} className="grid grid-cols-12 gap-1.5 items-center">
                    <div className="col-span-6 xl:col-span-4">
                      <select
                        aria-label={`Split tender mode ${idx + 1}`}
                        value={row.mode}
                        onChange={(e) => {
                          const mode = e.target.value as SplitPaymentComponentMode;
                          setSplitRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, mode } : r))
                          );
                        }}
                        className="w-full p-1.5 bg-white border border-slate-300 rounded-lg text-xs font-semibold uppercase min-h-[38px]"
                      >
                        <option value="cash">{t('pos.modeCash')}</option>
                        <option value="upi">{t('pos.modeUpi')}</option>
                        <option value="card">{t('pos.modeCard')}</option>
                        <option value="credit">{t('pos.modeCredit')}</option>
                      </select>
                    </div>
                    <div className="col-span-6 xl:col-span-4">
                      <input
                        aria-label={`Split tender rupees ${idx + 1}`}
                        type="text"
                        inputMode="decimal"
                        value={row.amountRupees}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSplitRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, amountRupees: val } : r))
                          );
                        }}
                        placeholder="0.00"
                        className="w-full p-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold tabular-nums text-right min-h-[38px]"
                      />
                    </div>
                    <div className="col-span-10 xl:col-span-3">
                      <input
                        aria-label={`Split tender reference ${idx + 1}`}
                        type="text"
                        value={row.reference}
                        disabled={row.mode === 'cash' || row.mode === 'credit'}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSplitRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, reference: val } : r))
                          );
                        }}
                        placeholder="Ref"
                        className="w-full p-1.5 bg-white border border-slate-300 disabled:bg-slate-100 rounded-lg text-[11px] font-mono min-h-[38px]"
                      />
                    </div>
                    <div className="col-span-2 xl:col-span-1 flex justify-end">
                      {splitRows.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Remove split row ${idx + 1}`}
                          onClick={() =>
                            setSplitRows((prev) => prev.filter((r) => r.id !== row.id))
                          }
                          className="min-w-[34px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                {cartLines.length > 0 && (
                  <div className="pt-2 border-t border-slate-200 text-[11px] space-y-1">
                    {paymentPreview.valid ? (
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="bg-white p-1.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-400 uppercase">{t('pos.collected')}</div>
                          <div className="font-bold text-emerald-700 tabular-nums">
                            {formatMoney(paymentPreview.collectedPaise)}
                          </div>
                        </div>
                        <div className="bg-white p-1.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-400 uppercase">{t('pos.udhar')}</div>
                          <div className="font-bold text-amber-700 tabular-nums">
                            {formatMoney(paymentPreview.creditDuePaise)}
                          </div>
                        </div>
                        <div className="bg-white p-1.5 rounded-lg border border-slate-200">
                          <div className="text-[10px] text-slate-400 uppercase">{t('pos.change')}</div>
                          <div className="font-bold text-teal-700 tabular-nums">
                            {formatMoney(paymentPreview.changePaise)}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="text-red-600 font-semibold">{paymentPreview.error}</div>
                    )}
                  </div>
                )}
              </div>
            )}

            {creditLimitError && (
              <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-[11px] font-semibold">
                {creditLimitError}
              </div>
            )}
          </div>

          {/* Grand Totals Summary */}
          <div className="p-3.5 bg-slate-900 text-white rounded-xl space-y-1.5 text-xs">
            <div className="flex justify-between text-slate-300">
              <span>{t('pos.subtotal')}:</span>
              <span className="tabular-nums font-medium">{formatMoney(cartTotals.subtotalPaise)}</span>
            </div>
            {cartTotals.discountPaise > 0 && (
              <div className="flex justify-between text-emerald-400">
                <span>{t('pos.discountRow')}:</span>
                <span className="tabular-nums font-medium">-{formatMoney(cartTotals.discountPaise)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-400 text-[11px]">
              <span>{t('pos.inclGst')}:</span>
              <span className="tabular-nums font-medium">{formatMoney(cartTotals.totalGstPaise)}</span>
            </div>
            {cartTotals.roundOffPaise !== 0 && (
              <div className="flex justify-between text-slate-300 text-[11px]">
                <span>{t('pos.roundOff')}:</span>
                <span className="tabular-nums font-medium">
                  {cartTotals.roundOffPaise > 0 ? '+' : ''}
                  {formatMoney(cartTotals.roundOffPaise)}
                </span>
              </div>
            )}
            <div className="flex justify-between items-baseline pt-2 border-t border-slate-800 text-sm font-bold">
              <span>{t('pos.grandTotal')}:</span>
              <span className="text-lg text-teal-300 tabular-nums font-bold">
                {formatMoney(cartTotals.finalTotalPaise)}
              </span>
            </div>
          </div>

          {/* Error Message */}
          {errorMessage && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Complete Bill CTA */}
          <button
            id="pos-complete-sale-btn"
            type="button"
            disabled={
              cartLines.length === 0 ||
              isSubmitting ||
              !isOnline ||
              !paymentPreview.valid ||
              Boolean(creditLimitError)
            }
            onClick={handleCompleteSale}
            className="w-full py-3.5 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white text-sm font-bold rounded-xl shadow-md transition flex items-center justify-center gap-2 min-h-[48px]"
          >
            {isSubmitting ? (
              <span>{t('pos.recordingSale')}</span>
            ) : (
              <span>
                {t('pos.completeSale', { amount: formatMoney(cartTotals.finalTotalPaise) })}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Mobile Sticky Cart Summary Pill when browsing items (< md) */}
      {mobilePane === 'catalogue' && cartLines.length > 0 && (
        <div className="fixed bottom-[calc(64px+env(safe-area-inset-bottom,0px))] left-3 right-3 z-30 md:hidden">
          <button
            type="button"
            onClick={() => setMobilePane('bill')}
            className="w-full bg-slate-900 hover:bg-slate-800 text-white rounded-2xl px-4 py-3 shadow-lg flex items-center justify-between gap-3 min-h-[52px]"
          >
            <div className="flex items-center gap-2.5 text-left">
              <span className="px-2 py-0.5 rounded-lg bg-teal-600 text-white text-xs font-bold tabular-nums">
                {cartLines.length}
              </span>
              <div>
                <div className="text-xs font-bold leading-tight tabular-nums">
                  {formatMoney(cartTotals.finalTotalPaise)}
                </div>
                <div className="text-[11px] text-slate-300 leading-tight">
                  {t('pos.mobileTabBill', { count: cartLines.length })}
                </div>
              </div>
            </div>
            <span className="text-xs font-bold text-teal-300 shrink-0">
              {t('pos.currentBill')} &rarr;
            </span>
          </button>
        </div>
      )}
    </div>
  );
};
