import React, { useState, useMemo, useEffect } from 'react';
import { usePharmacy } from '../services/store.tsx';
import { useFirebaseAuth } from '../services/firebaseAuth.tsx';
import { Product, DosageForm, UserMedicine, Batch, BatchStatus, StockAdjustmentRequest, StockTransfer, TaxCategory, GeneralItem } from '../types/pharmacy.ts';
import { formatPaise, isBatchExpired, parseRupeesToPaise } from '../domain/rules.ts';
import {
  resolvePharmacySellingPricePaise,
  validateProtectedPriceUpdate,
} from '../domain/cataloguePricing.ts';
import { normalizeHsnCode } from '../domain/taxRules.ts';
import { getExpiryAlertStatus } from '../domain/gs1Parser.ts';

const formatDateTimeIST = (val?: string | null): string =>
  val ? new Date(val).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—';
import {
  INVENTORY_ADJUSTMENT_REASON_META,
  doesRecordMatchBranch,
  formatBaseUnitsWithPackSummary,
} from '../domain/inventoryErp.ts';
import {
  deleteUserMedicine,
  subscribeUserMedicines,
} from '../services/medicineCatalogService.ts';
import { ScannerModal } from '../components/scanner/ScannerModal.tsx';
import {
  MedicineReviewModal,
  MedicineReviewRequest,
} from '../components/scanner/MedicineReviewModal.tsx';
import {
  ConfirmPackagingModal,
  DispatchTransferModal,
  MovementTimelineModal,
  StockAdjustmentAuthorizationModal,
  StockAdjustmentModal,
  TransferActionModal,
} from '../components/inventory/InventoryErpModals.tsx';
import {
  Package,
  Search,
  Plus,
  Archive,
  ScanBarcode,
  Edit2,
  CheckCircle,
  AlertTriangle,
  X,
  Database,
  Trash2,
  LogIn,
  ShieldAlert,
  Layers,
  History,
  ClipboardCheck,
  ArrowRightLeft,
  Sparkles,
  Lock,
  IndianRupee,
} from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useI18n } from '../i18n/index.tsx';
import { evaluateProductCompleteness } from '../domain/inventoryIntelligence.ts';
import { CatalogueAssistModal } from '../components/ai/CatalogueAssistModal.tsx';
import {
  GeneralItemModal,
  type GeneralItemSubmitPayload,
} from '../components/inventory/GeneralItemModal.tsx';
import { GeneralCategoriesModal } from '../components/inventory/GeneralCategoriesModal.tsx';
import {
  GeneralStockModal,
  type GeneralStockModalMode,
} from '../components/inventory/GeneralStockModal.tsx';
import { GeneralItemsTab } from '../components/inventory/GeneralItemsTab.tsx';
import {
  canPerformGeneralItemAction,
  generalItemMovementToStockMovementView,
  generalItemToProductView,
  isMedicineProduct,
} from '../domain/generalItems.ts';
import { ShoppingBag } from 'lucide-react';

export const InventoryPage: React.FC = () => {
  const { t } = useI18n();
  const {
    currentPharmacy,
    products,
    productBarcodes,
    batches,
    branches,
    selectedBranchId,
    pharmacySettings,
    stockMovements,
    inventoryAdjustments,
    stockAdjustmentRequests,
    stockTransfers,
    currentRole,
    generalCategories,
    generalItems,
    generalItemMovements,
    legacyGeneralProducts,
    upsertProduct,
    updateProductPrices,
    updateBatchPrices,
    confirmProductPackaging,
    archiveProduct,
    createGeneralItem,
    updateGeneralItem,
    setGeneralItemPricing,
    setGeneralItemStatus,
    updateGeneralItemStock,
    createGeneralItemReturn,
    migrateLegacyGeneralItems,
    saveGeneralCategories,
    linkBarcode,
    createStockAdjustmentRequest,
    approveStockAdjustmentRequest,
    rejectStockAdjustmentRequest,
    dispatchStockTransfer,
    receiveStockTransfer,
    cancelStockTransfer,
  } = usePharmacy();

  const { firebaseUser, authReady, signIn, authBusy } = useFirebaseAuth();

  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<
    'pharmacy' | 'general' | 'batches' | 'transfers' | 'cabinet'
  >(
    initialTab === 'general' ||
      initialTab === 'batches' ||
      initialTab === 'transfers' ||
      initialTab === 'cabinet'
      ? initialTab
      : 'pharmacy'
  );
  const [searchQuery, setSearchQuery] = useState(searchParams.get('search') || '');
  const [generalSearchQuery, setGeneralSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('active');
  const [verifiedFilter, setVerifiedFilter] = useState<'all' | 'verified' | 'unverified'>('all');
  const [batchSearchQuery, setBatchSearchQuery] = useState('');
  const [batchStatusFilter, setBatchStatusFilter] = useState<'all' | BatchStatus>('all');

  // Saved Cabinet (Firestore user_medicines)
  const [savedMedicines, setSavedMedicines] = useState<UserMedicine[]>([]);
  const [cabinetError, setCabinetError] = useState<string | null>(null);

  // Modal states
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isGeneralModalOpen, setIsGeneralModalOpen] = useState(false);
  const [generalListVersion, setGeneralListVersion] = useState(0);
  const switchTab = (tab: typeof activeTab) => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  useEffect(() => {
    const newParam = searchParams.get('new');
    if (!newParam) return;
    if (newParam === 'general' || (newParam === 'true' && initialTab === 'general')) {
      setActiveTab('general');
      setIsGeneralModalOpen(true);
    } else if (newParam === 'medicine' || newParam === 'true') {
      setActiveTab('pharmacy');
      setIsFormOpen(true);
    } else {
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    setSearchParams(next, { replace: true });
  }, [initialTab, searchParams, setSearchParams]);
  const [editingGeneralItem, setEditingGeneralItem] = useState<GeneralItem | null>(null);
  const [isCategoriesModalOpen, setIsCategoriesModalOpen] = useState(false);
  const [generalStockModal, setGeneralStockModal] = useState<{
    mode: GeneralStockModalMode;
    item: GeneralItem;
  } | null>(null);
  const [generalPriceTarget, setGeneralPriceTarget] = useState<GeneralItem | null>(null);
  const [giPriceSell, setGiPriceSell] = useState('');
  const [giPriceMrp, setGiPriceMrp] = useState('');
  const [giPriceGst, setGiPriceGst] = useState<0 | 5 | 12 | 18>(0);
  const [giPriceError, setGiPriceError] = useState<string | null>(null);
  const [savingGiPrice, setSavingGiPrice] = useState(false);
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [reviewRequest, setReviewRequest] = useState<MedicineReviewRequest | null>(null);
  const [barcodeLinkingProduct, setBarcodeLinkingProduct] = useState<Product | null>(null);
  const [archiveConfirmProduct, setArchiveConfirmProduct] = useState<Product | null>(null);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);

  // Inventory ERP modal states
  const [packModalProduct, setPackModalProduct] = useState<Product | null>(null);
  const [adjustBatchTarget, setAdjustBatchTarget] = useState<Batch | null>(null);
  const [reviewAdjustmentTarget, setReviewAdjustmentTarget] =
    useState<StockAdjustmentRequest | null>(null);
  const [adjustmentQueueFilter, setAdjustmentQueueFilter] = useState<'pending' | 'reviewed'>(
    'pending'
  );
  const [timelineTarget, setTimelineTarget] = useState<{
    productId: string;
    batchId?: string;
    title: string;
  } | null>(null);
  const [isDispatchModalOpen, setIsDispatchModalOpen] = useState(false);
  const [transferAction, setTransferAction] = useState<{
    transfer: StockTransfer;
    mode: 'receive' | 'cancel';
  } | null>(null);
  const [assistProduct, setAssistProduct] = useState<Product | null>(null);
  const [priceModalTarget, setPriceModalTarget] = useState<
    | { kind: 'product'; product: Product }
    | { kind: 'batch'; batch: Batch; productName: string }
    | null
  >(null);
  const [editSellInput, setEditSellInput] = useState('');
  const [editMrpInput, setEditMrpInput] = useState('');
  const [editGstInput, setEditGstInput] = useState<0 | 5 | 12 | 18>(12);
  const [priceModalError, setPriceModalError] = useState<string | null>(null);
  const [isSavingPrice, setIsSavingPrice] = useState(false);

  const openPriceModalForProduct = (prod: Product) => {
    setPriceModalTarget({ kind: 'product', product: prod });
    setEditSellInput(((prod.sellingPricePaise ?? prod.mrpPaise) / 100).toFixed(2));
    setEditMrpInput((prod.mrpPaise / 100).toFixed(2));
    setEditGstInput((prod.gstPercent as 0 | 5 | 12 | 18) ?? 12);
    setPriceModalError(null);
  };

  const openPriceModalForBatch = (batch: Batch, productName: string, fallbackMrpPaise?: number) => {
    setPriceModalTarget({ kind: 'batch', batch, productName });
    setEditSellInput((batch.sellingPricePaise / 100).toFixed(2));
    setEditMrpInput((((batch.mrpPaise ?? fallbackMrpPaise ?? batch.sellingPricePaise) / 100)).toFixed(2));
    setPriceModalError(null);
  };

  const handleSavePriceModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!priceModalTarget) return;
    setPriceModalError(null);
    let sellPaise: number;
    let mrpPaise: number;
    try {
      sellPaise = parseRupeesToPaise(editSellInput);
      mrpPaise = parseRupeesToPaise(editMrpInput);
    } catch (err: any) {
      setPriceModalError(err?.message || 'Enter valid positive prices in rupees.');
      return;
    }
    const check = validateProtectedPriceUpdate({
      role: currentRole,
      sellingPricePaise: sellPaise,
      mrpPaise,
    });
    if (!check.ok) {
      setPriceModalError(check.error);
      return;
    }
    setIsSavingPrice(true);
    try {
      if (priceModalTarget.kind === 'product') {
        await updateProductPrices({
          productId: priceModalTarget.product.productId,
          sellingPricePaise: sellPaise,
          mrpPaise,
          gstPercent: editGstInput,
        });
        setNotification(`Updated selling price & MRP for ${priceModalTarget.product.name}. Past invoices unchanged.`);
      } else {
        await updateBatchPrices({
          batchId: priceModalTarget.batch.batchId,
          sellingPricePaise: sellPaise,
          mrpPaise,
        });
        setNotification(
          `Updated prices for batch ${priceModalTarget.batch.batchNumber} (${priceModalTarget.productName}). Past invoices unchanged.`
        );
      }
      setPriceModalTarget(null);
    } catch (err: any) {
      setPriceModalError(err?.message || 'Failed to update prices.');
    } finally {
      setIsSavingPrice(false);
    }
  };

  useEffect(() => {
    if (!authReady || !firebaseUser?.uid) {
      setSavedMedicines([]);
      return;
    }
    setCabinetError(null);
    const unsubscribe = subscribeUserMedicines(
      firebaseUser.uid,
      (list) => setSavedMedicines(list),
      (err) => setCabinetError(err.message)
    );
    return unsubscribe;
  }, [authReady, firebaseUser?.uid]);

  // Form Fields
  const [name, setName] = useState('');
  const [genericName, setGenericName] = useState('');
  const [strength, setStrength] = useState('');
  const [dosageForm, setDosageForm] = useState<DosageForm>('tablet');
  const [manufacturer, setManufacturer] = useState('');
  const [packSize, setPackSize] = useState('10 units per strip');
  const [unitsPerPack, setUnitsPerPack] = useState(10);
  const [sellingPriceInput, setSellingPriceInput] = useState('');
  const [mrpInput, setMrpInput] = useState('');
  const [gstPercent, setGstPercent] = useState<0 | 5 | 12 | 18>(12);
  const [hsnCode, setHsnCode] = useState('30049099');
  const [taxCategory, setTaxCategory] = useState<TaxCategory>('taxable');
  const [isScheduleH, setIsScheduleH] = useState(false);
  const [lowStockThreshold, setLowStockThreshold] = useState(10);
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const openAddForm = () => {
    setEditingProduct(null);
    setName('');
    setGenericName('');
    setStrength('');
    setDosageForm('tablet');
    setManufacturer('');
    setPackSize('10 units per strip');
    setUnitsPerPack(10);
    setSellingPriceInput('');
    setMrpInput('');
    setGstPercent(12);
    setHsnCode('30049099');
    setTaxCategory('taxable');
    setIsScheduleH(false);
    setLowStockThreshold(10);
    setNotes('');
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditForm = (prod: Product) => {
    setEditingProduct(prod);
    setName(prod.name);
    setGenericName(prod.genericName || '');
    setStrength(prod.strength);
    setDosageForm(prod.dosageForm);
    setManufacturer(prod.manufacturer || '');
    setPackSize(prod.packSize);
    setUnitsPerPack(prod.unitsPerPack);
    setSellingPriceInput(((prod.sellingPricePaise ?? prod.mrpPaise) / 100).toFixed(2));
    setMrpInput((prod.mrpPaise / 100).toFixed(2));
    setGstPercent(prod.gstPercent as any);
    setHsnCode(prod.hsnCode || '30049099');
    setTaxCategory(prod.taxCategory || (prod.gstPercent === 0 ? 'exempt' : 'taxable'));
    setIsScheduleH(prod.isScheduleH);
    setLowStockThreshold(prod.lowStockThreshold);
    setNotes(prod.notes || '');
    setFormError(null);
    setIsFormOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !strength.trim() || !mrpInput.trim()) {
      setFormError('Product name, strength, and MRP are required');
      return;
    }

    setIsSavingProduct(true);
    setFormError(null);
    try {
      const mrpPaise = parseRupeesToPaise(mrpInput);
      if (mrpPaise <= 0) {
        setFormError('MRP must be positive');
        return;
      }
      const sellingPricePaise = sellingPriceInput.trim()
        ? parseRupeesToPaise(sellingPriceInput)
        : mrpPaise;
      if (sellingPricePaise <= 0 || sellingPricePaise > mrpPaise) {
        setFormError('Selling price must be positive and cannot exceed MRP.');
        return;
      }

      await upsertProduct({
        productId: editingProduct?.productId,
        name: name.trim(),
        genericName: genericName.trim() || undefined,
        strength: strength.trim(),
        dosageForm,
        manufacturer: manufacturer.trim() || undefined,
        packSize: packSize.trim(),
        unitsPerPack: Number(unitsPerPack),
        sellingPricePaise,
        mrpPaise,
        gstPercent: taxCategory === 'taxable' ? gstPercent : 0,
        hsnCode: normalizeHsnCode(hsnCode) || '30049099',
        taxCategory,
        isScheduleH,
        lowStockThreshold: Number(lowStockThreshold),
        notes: notes.trim() || undefined,
      });

      setIsFormOpen(false);
      setNotification(editingProduct ? `Updated ${name.trim()}.` : `Added ${name.trim()} to pharmacy catalogue.`);
    } catch (err: any) {
      setFormError(err.message || 'Failed to save product');
    } finally {
      setIsSavingProduct(false);
    }
  };

  const defaultBranchId = useMemo(
    () => pharmacySettings?.defaultBranchId || branches.find((b) => b.isDefault)?.branchId || null,
    [pharmacySettings?.defaultBranchId, branches]
  );

  const activeBranchName = useMemo(
    () => branches.find((b) => b.branchId === selectedBranchId)?.name || 'All Branches',
    [branches, selectedBranchId]
  );

  const productById = useMemo(
    () => new Map(products.map((p) => [p.productId, p])),
    [products]
  );

  const batchesById = useMemo(
    () => new Map(batches.map((b) => [b.batchId, b])),
    [batches]
  );

  // Sync URL query params for Alerts -> Inventory deep links (?tab=, ?productId=, ?batchId=, ?itemId=, ?action=)
  useEffect(() => {
    const tabParam = searchParams.get('tab');
    const productIdParam = searchParams.get('productId');
    const batchIdParam = searchParams.get('batchId');
    const itemIdParam = searchParams.get('itemId');
    const searchParam = searchParams.get('search');
    const actionParam = searchParams.get('action');

    if (
      tabParam === 'pharmacy' ||
      tabParam === 'general' ||
      tabParam === 'batches' ||
      tabParam === 'transfers' ||
      tabParam === 'cabinet'
    ) {
      setActiveTab(tabParam);
    }

    if (searchParam) {
      if (tabParam === 'batches') setBatchSearchQuery(searchParam);
      else if (tabParam === 'general') setGeneralSearchQuery(searchParam);
      else setSearchQuery(searchParam);
    }

    if (batchIdParam) {
      const targetBatch = batchesById.get(batchIdParam);
      if (targetBatch) {
        setActiveTab('batches');
        setBatchStatusFilter('all');
        setBatchSearchQuery(targetBatch.batchNumber);
        if (actionParam === 'adjust' && currentRole === 'owner') {
          setAdjustBatchTarget(targetBatch);
          setSearchParams(
            (prev) => {
              const next = new URLSearchParams(prev);
              next.delete('action');
              return next;
            },
            { replace: true }
          );
        }
      }
      return;
    }

    if (itemIdParam) {
      const targetItem = generalItems.find((g) => g.itemId === itemIdParam);
      if (targetItem) {
        setActiveTab('general');
        setGeneralSearchQuery(targetItem.name);
        if (actionParam === 'restock') {
          setGeneralStockModal({ mode: 'restock', item: targetItem });
        } else if (actionParam === 'adjust') {
          setGeneralStockModal({ mode: 'adjustment', item: targetItem });
        }
        if (actionParam) {
          setSearchParams(
            (prev) => {
              const next = new URLSearchParams(prev);
              next.delete('action');
              return next;
            },
            { replace: true }
          );
        }
      }
      return;
    }

    if (productIdParam) {
      const targetProduct = productById.get(productIdParam);
      if (targetProduct) {
        if (tabParam === 'batches') {
          setActiveTab('batches');
          setBatchStatusFilter('all');
          setBatchSearchQuery(targetProduct.name);
        } else {
          setActiveTab('pharmacy');
          setStatusFilter(targetProduct.status === 'archived' ? 'archived' : 'active');
          setSearchQuery(targetProduct.name);
        }
      }
    }
  }, [searchParams, batchesById, generalItems, productById, currentRole, setSearchParams]);

  const branchBatches = useMemo(
    () =>
      batches.filter((b) =>
        doesRecordMatchBranch(b.branchId, selectedBranchId, defaultBranchId)
      ),
    [batches, selectedBranchId, defaultBranchId]
  );

  const branchMovements = useMemo(
    () =>
      stockMovements.filter((m) =>
        doesRecordMatchBranch(m.branchId, selectedBranchId, defaultBranchId)
      ),
    [stockMovements, selectedBranchId, defaultBranchId]
  );

  const branchAdjustments = useMemo(
    () =>
      inventoryAdjustments
        .filter((a) => doesRecordMatchBranch(a.branchId, selectedBranchId, defaultBranchId))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    [inventoryAdjustments, selectedBranchId, defaultBranchId]
  );

  const branchAdjustmentRequests = useMemo(
    () =>
      stockAdjustmentRequests
        .filter((r) => doesRecordMatchBranch(r.branchId, selectedBranchId, defaultBranchId))
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    [stockAdjustmentRequests, selectedBranchId, defaultBranchId]
  );

  const pendingAdjustmentRequests = useMemo(
    () => branchAdjustmentRequests.filter((r) => r.status === 'pending'),
    [branchAdjustmentRequests]
  );

  const reviewedAdjustmentRequests = useMemo(
    () => branchAdjustmentRequests.filter((r) => r.status !== 'pending'),
    [branchAdjustmentRequests]
  );

  const visibleAdjustmentRequests =
    adjustmentQueueFilter === 'pending' ? pendingAdjustmentRequests : reviewedAdjustmentRequests;

  const filteredBatches = useMemo(() => {
    const q = batchSearchQuery.toLowerCase().trim();
    return [...branchBatches]
      .filter((b) => {
        if (batchStatusFilter !== 'all' && b.status !== batchStatusFilter) return false;
        if (!q) return true;
        const prod = productById.get(b.productId);
        return (
          b.batchNumber.toLowerCase().includes(q) ||
          (b.supplierName || '').toLowerCase().includes(q) ||
          (prod?.name || '').toLowerCase().includes(q) ||
          (prod?.genericName || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  }, [branchBatches, batchStatusFilter, batchSearchQuery, productById]);

  const sortedTransfers = useMemo(
    () => [...stockTransfers].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
    [stockTransfers]
  );

  const timelineMovements = useMemo(() => {
    if (!timelineTarget) return [];
    const generalMatches = generalItemMovements
      .filter((m) => m.itemId === timelineTarget.productId)
      .map(generalItemMovementToStockMovementView);
    const legacyMatches = branchMovements.filter((m) => {
      if (m.productId !== timelineTarget.productId) return false;
      if (timelineTarget.batchId && m.batchId !== timelineTarget.batchId) return false;
      return true;
    });
    return [...generalMatches, ...legacyMatches].sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || '')
    );
  }, [branchMovements, generalItemMovements, timelineTarget]);

  const generalItemById = useMemo(
    () => new Map(generalItems.map((gi) => [gi.itemId, gi])),
    [generalItems]
  );

  const medicineProducts = useMemo(() => products.filter((p) => isMedicineProduct(p)), [products]);

  const handleGeneralItemSubmit = async (payload: GeneralItemSubmitPayload) => {
    if (payload.mode === 'create') {
      const res = await createGeneralItem({
        idempotencyKey: payload.idempotencyKey,
        name: payload.name,
        brand: payload.brand,
        categoryId: payload.categoryId,
        categoryName: payload.categoryName,
        sku: payload.sku,
        skuLower: payload.skuLower,
        barcode: payload.barcode,
        unit: payload.unit,
        packSize: payload.packSize,
        purchaseCostPaise: payload.purchaseCostPaise,
        sellingPricePaise: payload.sellingPricePaise,
        mrpPaise: payload.mrpPaise,
        pricingStatus: payload.pricingStatus,
        initialQuantity: payload.initialQuantity,
        reorderLevel: payload.reorderLevel,
        hsnCode: payload.hsnCode,
        taxCategory: payload.taxCategory,
        gstPercent: payload.gstPercent,
        trackBatchExpiry: payload.trackBatchExpiry,
        batchNumber: payload.batchNumber,
        expiryDate: payload.expiryDate,
        supplierName: payload.supplierName,
        notes: payload.notes,
      });
      // Reveal the saved item even if another tab or a previous filter was active.
      setGeneralSearchQuery('');
      setGeneralListVersion((n) => n + 1);
      switchTab('general');
      setNotification(
        res.idempotentReplay
          ? `"${payload.name}" was already saved (duplicate prevented).`
          : payload.pricingStatus === 'pending_price'
            ? `Added "${payload.name}" to General Items. Selling price is pending owner configuration.`
            : `Added "${payload.name}" to General Items.`
      );
    } else if (payload.itemId) {
      await updateGeneralItem({
        itemId: payload.itemId,
        patch: {
          name: payload.name,
          brand: payload.brand,
          categoryId: payload.categoryId,
          categoryName: payload.categoryName,
          sku: payload.sku,
          skuLower: payload.skuLower,
          barcode: payload.barcode,
          unit: payload.unit,
          packSize: payload.packSize,
          purchaseCostPaise: payload.purchaseCostPaise,
          sellingPricePaise: payload.sellingPricePaise,
          mrpPaise: payload.mrpPaise,
          pricingStatus: payload.pricingStatus,
          reorderLevel: payload.reorderLevel,
          hsnCode: payload.hsnCode,
          taxCategory: payload.taxCategory,
          gstPercent: payload.gstPercent,
          trackBatchExpiry: payload.trackBatchExpiry,
          batchNumber: payload.batchNumber,
          expiryDate: payload.expiryDate,
          supplierName: payload.supplierName,
          notes: payload.notes,
        },
      });
      setNotification(`Updated "${payload.name}". Historical invoices unchanged.`);
    }
  };

  const openGeneralPriceModal = (item: GeneralItem) => {
    setGeneralPriceTarget(item);
    setGiPriceSell(item.sellingPricePaise != null ? (item.sellingPricePaise / 100).toFixed(2) : '');
    setGiPriceMrp(item.mrpPaise != null ? (item.mrpPaise / 100).toFixed(2) : '');
    setGiPriceGst(item.gstPercent);
    setGiPriceError(null);
  };

  const handleSaveGeneralPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!generalPriceTarget || savingGiPrice) return;
    const sellPaise = parseRupeesToPaise(giPriceSell);
    const mrpPaise = parseRupeesToPaise(giPriceMrp);
    if (!sellPaise || sellPaise <= 0) {
      setGiPriceError('Enter a valid selling price greater than 0.');
      return;
    }
    if (!mrpPaise || mrpPaise <= 0) {
      setGiPriceError('Enter a valid MRP greater than 0.');
      return;
    }
    if (sellPaise > mrpPaise) {
      setGiPriceError('Selling price cannot exceed MRP.');
      return;
    }
    setSavingGiPrice(true);
    setGiPriceError(null);
    try {
      await setGeneralItemPricing({
        itemId: generalPriceTarget.itemId,
        sellingPricePaise: sellPaise,
        mrpPaise,
        gstPercent: giPriceGst,
      });
      setNotification(`Price configured for "${generalPriceTarget.name}". It is now sellable in POS.`);
      setGeneralPriceTarget(null);
    } catch (err: any) {
      setGiPriceError(err?.message || 'Unable to save pricing.');
    } finally {
      setSavingGiPrice(false);
    }
  };

  // Filtered Medicine Products (Pharmacy Catalogue stays strictly medicines)
  const filteredProducts = useMemo(() => {
    return medicineProducts.filter((p) => {
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (verifiedFilter === 'verified' && !p.verified) return false;
      if (verifiedFilter === 'unverified' && p.verified) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const barcodeMatch = productBarcodes.some(
          (b) => b.productId === p.productId && b.barcode.includes(q)
        );
        const nameMatch = p.name.toLowerCase().includes(q);
        const genericMatch = p.genericName?.toLowerCase().includes(q);
        const strengthMatch = p.strength.toLowerCase().includes(q);
        if (!barcodeMatch && !nameMatch && !genericMatch && !strengthMatch) return false;
      }

      return true;
    });
  }, [medicineProducts, productBarcodes, searchQuery, statusFilter, verifiedFilter]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 pb-6 md:pb-8 space-y-5">
      {/* Modals */}
      <ScannerModal
        open={isScannerOpen}
        onClose={() => {
          setIsScannerOpen(false);
          setBarcodeLinkingProduct(null);
        }}
        onScan={async (barcode) => {
          if (barcodeLinkingProduct) {
            try {
              await linkBarcode(barcodeLinkingProduct.productId, barcode);
              setNotification(`Barcode ${barcode} linked to ${barcodeLinkingProduct.name}.`);
            } catch (err: any) {
              setCabinetError(err.message);
            }
            setBarcodeLinkingProduct(null);
          } else {
            setIsScannerOpen(false);
            setReviewRequest({ rawBarcode: barcode });
          }
        }}
        onCaptureStripPhoto={(imageBase64, pendingBarcode) => {
          setIsScannerOpen(false);
          setBarcodeLinkingProduct(null);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            imageBase64,
            mimeType: 'image/jpeg',
          });
        }}
        onSelectMedicine={(selectedRecord, pendingBarcode) => {
          setIsScannerOpen(false);
          setBarcodeLinkingProduct(null);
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
        onSaved={(outcome) => {
          if (outcome?.savedTarget === 'pharmacy') {
            setNotification(
              outcome.addedStockQuantity
                ? `Added medicine and ${outcome.addedStockQuantity} inward units to pharmacy stock.`
                : 'Medicine saved to your Pharmacy Catalogue.'
            );
            setActiveTab('pharmacy');
          } else {
            setNotification('Medicine saved to your Personal Cabinet.');
            setActiveTab('cabinet');
          }
        }}
      />

      {/* Header with Title and Add Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{t('inventory.title')}</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {t('inventory.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/catalogue')}
            className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1.5 transition min-h-[44px]"
          >
            <Search className="w-4 h-4 text-teal-700" />
            <span>Add from Catalogue</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setBarcodeLinkingProduct(null);
              setIsScannerOpen(true);
            }}
            className="px-3.5 py-2 rounded-xl border border-teal-700 bg-teal-50 text-teal-800 hover:bg-teal-100 text-xs font-semibold flex items-center gap-1.5 transition min-h-[44px]"
          >
            <ScanBarcode className="w-4 h-4" />
            <span>Scan Medicine</span>
          </button>

          {canPerformGeneralItemAction(currentRole, 'create') && (
            <button
              type="button"
              onClick={() => {
                setEditingGeneralItem(null);
                setIsGeneralModalOpen(true);
              }}
              className="px-3.5 py-2 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 text-xs font-semibold flex items-center gap-1.5 transition min-h-[44px]"
            >
              <ShoppingBag className="w-4 h-4" />
              <span>Add General Item</span>
            </button>
          )}

          {currentRole === 'owner' && (
            <button
              type="button"
              onClick={openAddForm}
              className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition shadow-xs min-h-[44px]"
            >
              <Plus className="w-4 h-4" />
              <span>Add Medicine</span>
            </button>
          )}
        </div>
      </div>

      {notification && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs font-semibold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{notification}</span>
          </div>
          <button type="button" onClick={() => setNotification(null)} className="text-emerald-700 hover:text-emerald-950 p-1">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Primary View Tabs (horizontally scrollable on phones) */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => switchTab('pharmacy')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition min-h-[44px] whitespace-nowrap shrink-0 ${
            activeTab === 'pharmacy'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
          }`}
        >
          Pharmacy Catalogue ({medicineProducts.length})
        </button>
        <button
          type="button"
          onClick={() => switchTab('general')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition min-h-[44px] whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
            activeTab === 'general'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShoppingBag className="w-3.5 h-3.5" />
          <span>General Items ({generalItems.length})</span>
        </button>
        <button
          type="button"
          onClick={() => switchTab('batches')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition min-h-[44px] whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
            activeTab === 'batches'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
          }`}
        >
          <ClipboardCheck className="w-3.5 h-3.5" />
          <span>Batches &amp; Adjustments ({branchBatches.length})</span>
          {pendingAdjustmentRequests.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-md bg-amber-500 text-white text-[10px] font-bold tabular-nums">
              {pendingAdjustmentRequests.length} pending
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => switchTab('transfers')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition min-h-[44px] whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
            activeTab === 'transfers'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
          }`}
        >
          <ArrowRightLeft className="w-3.5 h-3.5" />
          <span>Inter-Branch Transfers ({stockTransfers.length})</span>
        </button>
        <button
          type="button"
          onClick={() => switchTab('cabinet')}
          className={`px-4 py-2 rounded-xl text-xs font-semibold transition min-h-[44px] whitespace-nowrap shrink-0 ${
            activeTab === 'cabinet'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900'
          }`}
        >
          Saved Cabinet ({savedMedicines.length})
        </button>
      </div>

      {activeTab === 'general' ? (
        <GeneralItemsTab
          key={generalListVersion}
          items={generalItems}
          categories={generalCategories}
          currentRole={currentRole}
          legacyGeneralCount={legacyGeneralProducts.length}
          migratingLegacy={migratingLegacy}
          initialSearch={generalSearchQuery}
          onMigrateLegacy={async () => {
            setMigratingLegacy(true);
            try {
              const res = await migrateLegacyGeneralItems();
              setNotification(
                res.migrated > 0
                  ? `Migrated ${res.migrated} legacy general item${res.migrated === 1 ? '' : 's'} into the new store (${res.skipped} already migrated). Legacy records remain intact.`
                  : `All legacy general items are already migrated (${res.skipped} skipped).`
              );
            } catch (err: any) {
              setCabinetError(err?.message || 'Legacy migration failed.');
            } finally {
              setMigratingLegacy(false);
            }
          }}
          onAddNew={() => {
            setEditingGeneralItem(null);
            setIsGeneralModalOpen(true);
          }}
          onManageCategories={() => setIsCategoriesModalOpen(true)}
          onEdit={(item) => {
            setEditingGeneralItem(item);
            setIsGeneralModalOpen(true);
          }}
          onSetPrice={openGeneralPriceModal}
          onRestock={(item) => setGeneralStockModal({ mode: 'restock', item })}
          onAdjustStock={(item) => setGeneralStockModal({ mode: 'adjustment', item })}
          onReturnItem={(item) => setGeneralStockModal({ mode: 'return', item })}
          onViewHistory={(item) =>
            setTimelineTarget({ productId: item.itemId, title: item.name })
          }
          onToggleStatus={async (item, nextStatus) => {
            try {
              await setGeneralItemStatus(item.itemId, nextStatus);
              setNotification(
                nextStatus === 'archived'
                  ? `Archived "${item.name}". Past invoices and history preserved.`
                  : `Reactivated "${item.name}".`
              );
            } catch (err: any) {
              setCabinetError(err?.message || 'Failed to update status.');
            }
          }}
        />
      ) : activeTab === 'batches' ? (
        <div className="space-y-5">
          <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs flex flex-col lg:flex-row gap-3 items-center justify-between">
            <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  aria-label="Search batches by medicine, batch number, or supplier"
                  value={batchSearchQuery}
                  onChange={(e) => setBatchSearchQuery(e.target.value)}
                  placeholder="Search medicine, batch #, supplier..."
                  className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white min-h-[40px]"
                />
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-teal-50 border border-teal-200 text-teal-800 text-[11px] font-semibold">
                Branch: {activeBranchName}
              </span>
            </div>

            <div className="flex flex-wrap items-center p-1 bg-slate-100 rounded-lg text-xs font-medium">
              {(['all', 'active', 'quarantined', 'written_off', 'returned'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setBatchStatusFilter(st)}
                  className={`px-3 py-1 rounded-md capitalize transition ${
                    batchStatusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {st.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>

          {/* Stock Adjustment Authorization Queue (Auto-ID, Owner Review) */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs" data-testid="stock-adjustment-queue">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-slate-50/70">
              <div className="flex items-center gap-2 flex-wrap">
                <ClipboardCheck className="w-4 h-4 text-teal-700 shrink-0" />
                <h2 className="text-sm font-bold text-slate-900">
                  Stock Adjustment Authorization Queue
                </h2>
                {pendingAdjustmentRequests.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200 tabular-nums">
                    {pendingAdjustmentRequests.length} pending
                  </span>
                )}
              </div>
              <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-lg text-xs font-semibold self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setAdjustmentQueueFilter('pending')}
                  className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${
                    adjustmentQueueFilter === 'pending'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Pending ({pendingAdjustmentRequests.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAdjustmentQueueFilter('reviewed')}
                  className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${
                    adjustmentQueueFilter === 'reviewed'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Reviewed ({reviewedAdjustmentRequests.length})
                </button>
              </div>
            </div>

            {visibleAdjustmentRequests.length === 0 ? (
              <div className="px-4 py-5 text-xs text-slate-500 text-center">
                {adjustmentQueueFilter === 'pending'
                  ? `No pending stock adjustment requests in ${activeBranchName}. Use "Adjust" on any batch below to submit an authorization request.`
                  : `No reviewed stock adjustment requests in ${activeBranchName} yet.`}
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-slate-100">
                  {visibleAdjustmentRequests.map((req) => {
                    const liveBatch = batchesById.get(req.batchId);
                    const currentQty = liveBatch ? liveBatch.quantityOnHand : req.currentQuantitySnapshot;
                    const reasonLabel =
                      INVENTORY_ADJUSTMENT_REASON_META[req.reason]?.label ||
                      req.reason.replace(/_/g, ' ');
                    const branchLabel = req.branchId
                      ? branches.find((b) => b.branchId === req.branchId)?.name || activeBranchName
                      : activeBranchName;
                    return (
                      <div key={req.requestId} className="p-4 space-y-2.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-mono text-[11px] font-semibold text-teal-800">
                              {req.requestNumber}
                            </p>
                            <p className="font-bold text-slate-900 text-sm truncate">
                              {req.productNameSnapshot}
                            </p>
                            <p className="text-slate-500 font-mono">
                              Batch {req.batchNumberSnapshot} · {branchLabel}
                            </p>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border shrink-0 ${
                              req.status === 'pending'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : req.status === 'approved'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                            }`}
                          >
                            {req.status}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 border border-slate-200 p-2.5 text-center tabular-nums">
                          <div>
                            <p className="text-[10px] uppercase text-slate-400">Current</p>
                            <p className="font-bold text-slate-800">{currentQty}</p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase text-slate-400">Delta</p>
                            <p
                              className={`font-bold ${
                                req.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {req.quantityDelta > 0 ? `+${req.quantityDelta}` : req.quantityDelta}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] uppercase text-slate-400">Resulting</p>
                            <p className="font-bold text-slate-900">{req.requestedQuantity}</p>
                          </div>
                        </div>
                        <p className="text-slate-600">
                          <span className="font-semibold text-slate-700">Reason:</span> {reasonLabel}
                          {req.notes ? ` — ${req.notes}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Requested by {req.requestedByName || req.requestedByEmail || 'Owner'}
                        </p>
                        {req.status === 'rejected' && req.rejectionReason && (
                          <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                            Rejected: {req.rejectionReason}
                          </p>
                        )}
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => setReviewAdjustmentTarget(req)}
                            className={`w-full py-2 rounded-xl font-semibold text-xs border transition min-h-[40px] ${
                              req.status === 'pending' && currentRole === 'owner'
                                ? 'bg-teal-700 text-white border-teal-700 hover:bg-teal-800'
                                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {req.status === 'pending' && currentRole === 'owner'
                              ? 'Inspect & Authorize'
                              : 'Inspect Details'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5">Request</th>
                        <th className="px-4 py-2.5">Product & Batch</th>
                        <th className="px-4 py-2.5 text-right">Current</th>
                        <th className="px-4 py-2.5 text-right">Delta</th>
                        <th className="px-4 py-2.5 text-right">Resulting</th>
                        <th className="px-4 py-2.5">Reason & Requester</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleAdjustmentRequests.map((req) => {
                        const liveBatch = batchesById.get(req.batchId);
                        const currentQty = liveBatch
                          ? liveBatch.quantityOnHand
                          : req.currentQuantitySnapshot;
                        const reasonLabel =
                          INVENTORY_ADJUSTMENT_REASON_META[req.reason]?.label ||
                          req.reason.replace(/_/g, ' ');
                        return (
                          <tr key={req.requestId} className="hover:bg-slate-50">
                            <td className="px-4 py-2.5">
                              <p className="font-mono font-semibold text-teal-800">
                                {req.requestNumber}
                              </p>
                              <p className="text-[11px] text-slate-400">
                                {formatDateTimeIST(req.createdAt)}
                              </p>
                            </td>
                            <td className="px-4 py-2.5">
                              <p className="font-bold text-slate-900">{req.productNameSnapshot}</p>
                              <p className="font-mono text-[11px] text-slate-500">
                                Batch {req.batchNumberSnapshot}
                              </p>
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                              {currentQty}
                            </td>
                            <td
                              className={`px-4 py-2.5 text-right font-bold tabular-nums ${
                                req.quantityDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                              }`}
                            >
                              {req.quantityDelta > 0 ? `+${req.quantityDelta}` : req.quantityDelta}
                            </td>
                            <td className="px-4 py-2.5 text-right font-bold text-slate-900 tabular-nums">
                              {req.requestedQuantity}
                            </td>
                            <td className="px-4 py-2.5 max-w-[260px]">
                              <p className="font-medium text-slate-800 truncate">{reasonLabel}</p>
                              <p className="text-[11px] text-slate-500 truncate">
                                By {req.requestedByName || req.requestedByEmail || 'Owner'}
                                {req.notes ? ` · ${req.notes}` : ''}
                              </p>
                            </td>
                            <td className="px-4 py-2.5">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                                  req.status === 'pending'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : req.status === 'approved'
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      : 'bg-rose-50 text-rose-700 border-rose-200'
                                }`}
                              >
                                {req.status}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => setReviewAdjustmentTarget(req)}
                                className={`px-3 py-1.5 rounded-lg font-semibold text-xs border transition ${
                                  req.status === 'pending' && currentRole === 'owner'
                                    ? 'bg-teal-700 text-white border-teal-700 hover:bg-teal-800'
                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                {req.status === 'pending' && currentRole === 'owner'
                                  ? 'Inspect & Authorize'
                                  : 'Inspect'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          {/* Mobile Batches Cards */}
          <div className="md:hidden space-y-3">
            {filteredBatches.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400">
                No batches match your filter in {activeBranchName}.
              </div>
            ) : (
              filteredBatches.map((b) => {
                const prod = productById.get(b.productId);
                const expired = isBatchExpired(b.expiryDate);
                return (
                  <div
                    key={b.batchId}
                    className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 text-xs shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-sm text-slate-900 truncate">
                          {prod?.name || b.productId}
                        </div>
                        <div className="text-slate-500 truncate">{prod?.strength || '—'}</div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold capitalize border shrink-0 ${
                          b.status === 'active'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : b.status === 'quarantined'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-red-50 text-red-700 border-red-200'
                        }`}
                      >
                        {b.status.replace('_', ' ')}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                      <div>
                        <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                          Batch / Expiry
                        </span>
                        <span className="font-mono font-bold text-slate-800 block">{b.batchNumber}</span>
                        <span className={`font-mono text-[11px] ${expired ? 'text-red-700 font-bold' : 'text-slate-500'}`}>
                          Exp {b.expiryDate.slice(0, 7)} {expired ? '(Expired)' : ''}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                          On Hand
                        </span>
                        <span className="font-bold tabular-nums text-slate-900">
                          {prod ? formatBaseUnitsWithPackSummary(prod, b.quantityOnHand) : `${b.quantityOnHand} u`}
                        </span>
                        <span className="block text-[11px] text-slate-500 tabular-nums">
                          Sell {formatPaise(b.sellingPricePaise)} · MRP{' '}
                          {formatPaise(b.mrpPaise ?? prod?.mrpPaise ?? b.sellingPricePaise)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1">
                      {currentRole === 'owner' && (
                        <button
                          type="button"
                          onClick={() =>
                            openPriceModalForBatch(b, prod?.name || b.productId, prod?.mrpPaise)
                          }
                          className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-teal-200 bg-teal-50 text-teal-800 font-semibold inline-flex items-center justify-center gap-1"
                        >
                          <IndianRupee className="w-3.5 h-3.5" />
                          <span>Prices</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setTimelineTarget({
                            productId: b.productId,
                            batchId: b.batchId,
                            title: `Movement Timeline — ${prod?.name || b.productId} (${b.batchNumber})`,
                          })
                        }
                        className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>Timeline</span>
                      </button>
                      {currentRole === 'owner' &&
                        (b.status === 'active' || b.status === 'quarantined') && (
                          <button
                            type="button"
                            onClick={() => setAdjustBatchTarget(b)}
                            className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-slate-900 text-white font-semibold inline-flex items-center justify-center gap-1"
                          >
                            <ClipboardCheck className="w-3.5 h-3.5" />
                            <span>Adjust</span>
                          </button>
                        )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider">
                    <th className="py-3 px-4">Medicine</th>
                    <th className="py-3 px-4">Batch &amp; Expiry</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">On Hand (Base &amp; Pack)</th>
                    <th className="py-3 px-4">Cost / Sell / MRP</th>
                    <th className="py-3 px-4">Supplier</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBatches.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400">
                        No batches match your filter in {activeBranchName}.
                      </td>
                    </tr>
                  ) : (
                    filteredBatches.map((b) => {
                      const prod = productById.get(b.productId);
                      const expired = isBatchExpired(b.expiryDate);
                      return (
                        <tr key={b.batchId} className="hover:bg-slate-50/70 transition">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{prod?.name || b.productId}</div>
                            <div className="text-[11px] text-slate-500">{prod?.strength || '—'}</div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-mono font-semibold text-slate-800">{b.batchNumber}</div>
                            <div className={`text-[11px] font-mono ${expired ? 'text-red-700 font-bold' : 'text-slate-500'}`}>
                              Exp {b.expiryDate.slice(0, 7)} {expired ? '(Expired)' : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[11px] font-semibold capitalize border ${
                                b.status === 'active'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : b.status === 'quarantined'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-red-50 text-red-700 border-red-200'
                              }`}
                            >
                              {b.status.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-semibold tabular-nums text-slate-900">
                            {prod ? formatBaseUnitsWithPackSummary(prod, b.quantityOnHand) : `${b.quantityOnHand} u`}
                            {Boolean(b.quarantinedQuantity) && (
                              <div className="text-[11px] text-amber-700">
                                {b.quarantinedQuantity} quarantined
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 tabular-nums text-slate-700 space-y-0.5">
                            <div className="text-[11px] text-slate-500">Cost {formatPaise(b.purchasePricePaise)}</div>
                            <div className="font-bold text-slate-900">Sell {formatPaise(b.sellingPricePaise)}</div>
                            <div className="text-[11px] text-slate-500">
                              MRP {formatPaise(b.mrpPaise ?? prod?.mrpPaise ?? b.sellingPricePaise)}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-600">{b.supplierName || '—'}</td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {currentRole === 'owner' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openPriceModalForBatch(
                                      b,
                                      prod?.name || b.productId,
                                      prod?.mrpPaise
                                    )
                                  }
                                  className="px-2.5 py-1.5 rounded-lg border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100 text-[11px] font-semibold inline-flex items-center gap-1"
                                  title="Owner-only: Edit batch selling price & MRP"
                                >
                                  <IndianRupee className="w-3.5 h-3.5" />
                                  <span>Prices</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setTimelineTarget({
                                    productId: b.productId,
                                    batchId: b.batchId,
                                    title: `Movement Timeline — ${prod?.name || b.productId} (${b.batchNumber})`,
                                  })
                                }
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 text-[11px] font-semibold inline-flex items-center gap-1"
                              >
                                <History className="w-3.5 h-3.5" />
                                <span>Timeline</span>
                              </button>
                              {currentRole === 'owner' &&
                                (b.status === 'active' || b.status === 'quarantined') && (
                                  <button
                                    type="button"
                                    onClick={() => setAdjustBatchTarget(b)}
                                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    <ClipboardCheck className="w-3.5 h-3.5" />
                                    <span>Adjust Stock</span>
                                  </button>
                                )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Stock Adjustments Audit List */}
          <div className="md:hidden bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Authorized Stock Adjustments ({branchAdjustments.length})
              </h2>
            </div>
            {branchAdjustments.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                No stock adjustments recorded for {activeBranchName}.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {branchAdjustments.map((adj) => (
                  <div key={adj.adjustmentId} className="p-4 space-y-1.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-bold text-slate-900">{adj.productNameSnapshot}</div>
                      <span
                        className={`font-bold tabular-nums shrink-0 ${
                          adj.quantityDelta > 0 ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {adj.quantityDelta > 0 ? `+${adj.quantityDelta}` : adj.quantityDelta}
                      </span>
                    </div>
                    <div className="text-slate-600">
                      {INVENTORY_ADJUSTMENT_REASON_META[adj.reason]?.label || adj.reason} ·{' '}
                      <span className="font-mono">{adj.batchNumberSnapshot}</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>{adj.previousQuantity} &rarr; {adj.adjustedQuantity}</span>
                      <span>{formatDateTimeIST(adj.createdAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Authorized Stock Adjustments Audit Log ({branchAdjustments.length})
                </h2>
                <p className="text-[11px] text-slate-500">
                  Every physical count mismatch, write-off, recall, and inward correction is logged immutably
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider bg-white">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Medicine &amp; Batch</th>
                    <th className="py-2.5 px-4">Reason</th>
                    <th className="py-2.5 px-4">Prev → Adjusted (Delta)</th>
                    <th className="py-2.5 px-4">Reference Doc &amp; Notes</th>
                    <th className="py-2.5 px-4">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {branchAdjustments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        No stock adjustments recorded for {activeBranchName}.
                      </td>
                    </tr>
                  ) : (
                    branchAdjustments.map((adj) => (
                      <tr key={adj.adjustmentId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                          {formatDateTimeIST(adj.createdAt)}
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900">{adj.productNameSnapshot}</div>
                          <div className="font-mono text-[11px] text-slate-500">{adj.batchNumberSnapshot}</div>
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-800">
                          {INVENTORY_ADJUSTMENT_REASON_META[adj.reason]?.label || adj.reason}
                        </td>
                        <td className="py-2.5 px-4 tabular-nums">
                          <span className="text-slate-600">
                            {adj.previousQuantity} → {adj.adjustedQuantity}
                          </span>{' '}
                          <span
                            className={`font-bold ${
                              adj.quantityDelta > 0 ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            ({adj.quantityDelta > 0 ? `+${adj.quantityDelta}` : adj.quantityDelta})
                          </span>
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-mono font-semibold text-slate-800">{adj.referenceDocument}</div>
                          {adj.notes && <div className="text-[11px] text-slate-500">{adj.notes}</div>}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {adj.adjustedByUid}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : activeTab === 'transfers' ? (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Inter-Branch Stock Transfers</h2>
              <p className="text-xs text-slate-500">
                Dispatch active branch stock to another branch in the organization with full dispatch/receipt audit trail
              </p>
            </div>
            {currentRole === 'owner' && (
              <button
                type="button"
                disabled={branches.filter((b) => b.status === 'active').length < 2}
                onClick={() => setIsDispatchModalOpen(true)}
                className="px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 min-h-[42px]"
              >
                <ArrowRightLeft className="w-4 h-4" />
                <span>Dispatch Transfer</span>
              </button>
            )}
          </div>

          {/* Mobile Inter-Branch Transfer Cards */}
          <div className="md:hidden space-y-3">
            {sortedTransfers.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400">
                No inter-branch transfers recorded yet.
              </div>
            ) : (
              sortedTransfers.map((trf) => (
                <div
                  key={trf.transferId}
                  className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono font-bold text-slate-900">{trf.transferNumber}</div>
                      <div className="font-semibold text-slate-700">
                        {trf.sourceBranchName} &rarr; {trf.destBranchName}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold capitalize border shrink-0 ${
                        trf.status === 'received'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : trf.status === 'cancelled'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {trf.status.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="space-y-1 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    {trf.lines.map((l) => (
                      <div key={`${trf.transferId}_${l.sourceBatchId}`} className="flex justify-between gap-2">
                        <span className="truncate font-medium text-slate-800">
                          {l.productNameSnapshot} ({l.batchNumber})
                        </span>
                        <span className="font-bold tabular-nums shrink-0">{l.quantity} u</span>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Dispatched {formatDateTimeIST(trf.dispatchedAt)}
                  </div>
                  {currentRole === 'owner' &&
                    (trf.status === 'dispatched' || trf.status === 'in_transit') && (
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setTransferAction({ transfer: trf, mode: 'receive' })}
                          className="flex-1 min-h-[44px] py-2 rounded-xl bg-teal-700 text-white font-semibold"
                        >
                          Receive
                        </button>
                        <button
                          type="button"
                          onClick={() => setTransferAction({ transfer: trf, mode: 'cancel' })}
                          className="flex-1 min-h-[44px] py-2 rounded-xl border border-red-300 text-red-700 font-semibold"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider">
                    <th className="py-3 px-4">Transfer #</th>
                    <th className="py-3 px-4">Route</th>
                    <th className="py-3 px-4">Items &amp; Batches</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Audit Trail</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedTransfers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-400">
                        No inter-branch transfers recorded yet.
                      </td>
                    </tr>
                  ) : (
                    sortedTransfers.map((trf) => (
                      <tr key={trf.transferId} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-bold text-slate-900">
                          {trf.transferNumber}
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-800">
                          {trf.sourceBranchName} → {trf.destBranchName}
                        </td>
                        <td className="py-3 px-4 space-y-1">
                          {trf.lines.map((l) => (
                            <div key={`${trf.transferId}_${l.sourceBatchId}`}>
                              <span className="font-semibold text-slate-800">{l.productNameSnapshot}</span>{' '}
                              <span className="font-mono text-slate-500">({l.batchNumber})</span> ·{' '}
                              <span className="font-bold tabular-nums">{l.quantity} u</span>
                            </div>
                          ))}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-semibold capitalize border ${
                              trf.status === 'received'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : trf.status === 'cancelled'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {trf.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-[11px] text-slate-600 space-y-0.5">
                          <div>Dispatched: {formatDateTimeIST(trf.dispatchedAt)}</div>
                          {trf.dispatchNotes && (
                            <div className="text-slate-500">Note: {trf.dispatchNotes}</div>
                          )}
                          {trf.receivedAt && (
                            <div className="text-emerald-700 font-medium">
                              Received: {formatDateTimeIST(trf.receivedAt)}
                              {trf.receiveNotes ? ` (${trf.receiveNotes})` : ''}
                            </div>
                          )}
                          {trf.cancelledAt && (
                            <div className="text-red-700 font-medium">
                              Cancelled: {formatDateTimeIST(trf.cancelledAt)}
                              {trf.cancelReason ? ` (${trf.cancelReason})` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {currentRole === 'owner' &&
                            (trf.status === 'dispatched' || trf.status === 'in_transit') && (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setTransferAction({ transfer: trf, mode: 'receive' })}
                                  className="px-2.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-[11px] font-semibold"
                                >
                                  Receive
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setTransferAction({ transfer: trf, mode: 'cancel' })}
                                  className="px-2.5 py-1.5 rounded-lg border border-red-300 text-red-700 hover:bg-red-50 text-[11px] font-semibold"
                                >
                                  Cancel
                                </button>
                              </div>
                            )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : activeTab === 'cabinet' ? (
        <div className="space-y-4">
          {cabinetError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{cabinetError}</span>
            </div>
          )}

          {!firebaseUser ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3">
              <Database className="w-10 h-10 text-teal-700 mx-auto" />
              <h2 className="text-sm font-bold text-slate-900">Sign in to view your Saved Medicine Cabinet</h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Scanned and verified medicines are saved securely under your verified account.
              </p>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void signIn()}
                className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[44px]"
              >
                <LogIn className="w-4 h-4" />
                <span>{authBusy ? 'Signing in...' : 'Sign in with Google'}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200">
                <div>
                  <div className="text-sm font-bold text-slate-900">
                    Personal Saved Medicines ({savedMedicines.length})
                  </div>
                  <div className="text-xs text-slate-500">
                    Personal reference shelf stored under <code className="font-mono">user_medicines</code> (separate from pharmacy stock)
                  </div>
                </div>
              </div>

              {savedMedicines.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2 text-xs text-slate-500">
                  <Package className="w-9 h-9 text-slate-300 mx-auto" />
                  <p className="font-semibold text-slate-700">No medicines saved in your cabinet yet</p>
                  <p>Click &ldquo;Scan Medicine&rdquo; to scan an EAN-13 barcode, GS1 DataMatrix, or medicine strip photo.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {savedMedicines.map((med) => {
                    const expAlert = getExpiryAlertStatus(med.expiryDate);
                    return (
                      <div
                        key={med.id}
                        className={`bg-white rounded-2xl border p-4 space-y-3 shadow-xs ${
                          expAlert.isAlert ? 'border-red-300 bg-red-50/25' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="font-bold text-sm text-slate-900 truncate">{med.medicineName}</h3>
                            <p className="text-xs text-slate-500 truncate">
                              {med.genericSalt || 'Salt unspecified'} · {med.strength}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => med.id && void deleteUserMedicine(med.id)}
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg"
                            aria-label={`Delete ${med.medicineName}`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                          <div>
                            <span className="text-[10px] uppercase font-semibold text-slate-400 block">Batch</span>
                            <span className="font-mono font-semibold text-slate-800">{med.batchNumber || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-semibold text-slate-400 block">Quantity</span>
                            <span className="font-bold tabular-nums text-slate-900">{med.quantity} units</span>
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-semibold text-slate-400 block">Barcode</span>
                            <span className="font-mono text-slate-700 truncate block">{med.barcode || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-semibold text-slate-400 block">Expiry</span>
                            <span
                              className={`font-mono font-bold ${
                                expAlert.isAlert ? 'text-red-700' : 'text-slate-800'
                              }`}
                            >
                              {med.expiryDate || '—'}
                            </span>
                          </div>
                        </div>

                        {expAlert.isAlert && (
                          <div className="p-2 bg-red-100 border border-red-300 rounded-lg text-[11px] font-bold text-red-800 flex items-center gap-1.5">
                            <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                            <span>{expAlert.label}</span>
                          </div>
                        )}

                        {med.dosageInstructions && (
                          <p className="text-xs text-slate-600">
                            <span className="font-semibold text-slate-700">Dosage:</span> {med.dosageInstructions}
                          </p>
                        )}

                        <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-100">
                          <span>{med.manufacturer || 'Manufacturer N/A'}</span>
                          <span className="font-semibold text-slate-600">{med.matchSource || 'Verified'}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>

      {/* Search and Filters Strip */}
      <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row gap-3 items-center justify-between">
        <div className="relative w-full md:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
          <input
            type="text"
            aria-label="Search pharmacy inventory"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name, generic, barcode..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 focus:bg-white min-h-[40px]"
          />
        </div>

        {/* Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
          <div className="flex items-center p-1 bg-slate-100 rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => setStatusFilter('active')}
              className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${statusFilter === 'active' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Active
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('archived')}
              className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${statusFilter === 'archived' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Archived
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${statusFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              All
            </button>
          </div>

          <div className="flex items-center p-1 bg-slate-100 rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => setVerifiedFilter('all')}
              className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${verifiedFilter === 'all' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              All Barcodes
            </button>
            <button
              type="button"
              onClick={() => setVerifiedFilter('verified')}
              className={`px-3 py-1.5 rounded-md transition min-h-[34px] ${verifiedFilter === 'verified' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Verified Only
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Pharmacy Catalogue Cards */}
      <div className="md:hidden space-y-3">
        {filteredProducts.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-2.5">
            <Package className="w-8 h-8 mx-auto text-slate-300" />
            <p className="font-semibold text-slate-700">
              {medicineProducts.length === 0 ? 'No medicines in the pharmacy catalogue yet' : 'No medicines match your filters'}
            </p>
            {products.length === 0 && (
              <button
                type="button"
                onClick={openAddForm}
                className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold min-h-[38px]"
              >
                Add Product
              </button>
            )}
          </div>
        ) : (
          filteredProducts.map((p) => {
            const linkedBarcodes = productBarcodes.filter((b) => b.productId === p.productId);
            const activeBatches = branchBatches.filter(
              (b) => b.productId === p.productId && b.status === 'active'
            );
            const totalUnits = activeBatches.reduce((sum, b) => sum + b.quantityOnHand, 0);
            const minThreshold = p.minStockUnits ?? p.lowStockThreshold;
            const packConfirmed = p.packConfigConfirmed === true;

            return (
              <div
                key={p.productId}
                className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="font-bold text-sm text-slate-900 truncate">{p.name}</h3>
                      {p.isScheduleH && (
                        <span className="text-[10px] font-bold text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded">
                          Sch-H
                        </span>
                      )}
                    </div>
                    <p className="text-slate-500 truncate mt-0.5">
                      {p.strength} · {p.dosageForm}
                      {p.genericName ? ` · ${p.genericName}` : ''}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="font-bold text-sm text-slate-900">
                      {formatPaise(resolvePharmacySellingPricePaise(p, activeBatches[0]))}
                    </div>
                    <div className="text-[11px] text-slate-500">MRP {formatPaise(p.mrpPaise)}</div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                  <div>
                    <span className="text-[10px] uppercase font-semibold text-slate-400 block">Stock</span>
                    <span
                      className={`font-bold tabular-nums ${
                        totalUnits < minThreshold ? 'text-amber-700' : 'text-slate-900'
                      }`}
                    >
                      {formatBaseUnitsWithPackSummary(p, totalUnits)}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] uppercase font-semibold text-slate-400 block">GST / Pack</span>
                    <span className="font-semibold text-slate-800">
                      {p.gstPercent}% · {packConfirmed ? 'Confirmed' : 'Base only'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setTimelineTarget({
                        productId: p.productId,
                        title: `Movement Timeline — ${p.name}`,
                      })
                    }
                    className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold inline-flex items-center justify-center gap-1"
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>Timeline</span>
                  </button>
                  {currentRole === 'owner' && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPackModalProduct(p)}
                        className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <Layers className="w-3.5 h-3.5 text-teal-700" />
                        <span>{packConfirmed ? 'Packs' : 'Confirm'}</span>
                      </button>
                      {currentRole === 'owner' && (
                        <button
                          type="button"
                          onClick={() => openPriceModalForProduct(p)}
                          className="min-h-[44px] px-3 py-2 rounded-xl border border-teal-200 bg-teal-50 text-teal-800 font-semibold inline-flex items-center justify-center gap-1"
                        >
                          <IndianRupee className="w-3.5 h-3.5" />
                          <span>Prices</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditForm(p)}
                        aria-label={`Edit ${p.name}`}
                        className="min-w-[44px] min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold inline-flex items-center justify-center gap-1"
                      >
                        <Edit2 className="w-4 h-4" />
                        <span>Edit</span>
                      </button>
                    </>
                  )}
                </div>
                {linkedBarcodes.length > 0 && (
                  <div className="text-[11px] font-mono text-slate-500 truncate">
                    Barcode: {linkedBarcodes.map((b) => b.barcode).join(', ')}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Catalogue Table */}
      <div className="hidden md:block bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase tracking-wider">
                <th className="py-3 px-4">Medicine & Form</th>
                <th className="py-3 px-4">Generic / Manufacturer</th>
                <th className="py-3 px-4">Sell / MRP (Tax-Incl)</th>
                <th className="py-3 px-4">GST Rate</th>
                <th className="py-3 px-4">Stock In Batches</th>
                <th className="py-3 px-4">Barcodes</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-500">
                    <Package className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                    <p className="font-semibold text-slate-700">
                      {medicineProducts.length === 0 ? 'No medicines in the pharmacy catalogue yet' : 'No medicines match your filters'}
                    </p>
                    {products.length === 0 && (
                      <button
                        type="button"
                        onClick={openAddForm}
                        className="mt-2 px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-semibold min-h-[38px]"
                      >
                        Add Product
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredProducts.map((p) => {
                  const linkedBarcodes = productBarcodes.filter((b) => b.productId === p.productId);
                  const activeBatches = branchBatches.filter(
                    (b) => b.productId === p.productId && b.status === 'active'
                  );
                  const totalUnits = activeBatches.reduce((sum, b) => sum + b.quantityOnHand, 0);
                  const minThreshold = p.minStockUnits ?? p.lowStockThreshold;
                  const packConfirmed = p.packConfigConfirmed === true;
                  const completeness = evaluateProductCompleteness(p, linkedBarcodes);

                  return (
                    <tr key={p.productId} className="hover:bg-slate-50/70 transition">
                      <td className="py-3.5 px-4 font-semibold text-slate-900">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{p.name}</span>
                          {p.isScheduleH && (
                            <span className="text-[10px] font-bold text-red-700 bg-red-50 border border-red-200 px-1 py-0.2 rounded">
                              Sch-H
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                              packConfirmed
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {packConfirmed ? 'Pack Confirmed' : 'Unconfirmed Pack'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 font-normal">
                          {p.strength} · {p.dosageForm} ({p.packSize})
                          {completeness.missingFields.length > 0 && (
                            <span className="ml-2 text-amber-700 font-medium">
                              · {completeness.missingFields.length} missing field(s)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600">
                        <div>{p.genericName || '—'}</div>
                        <div className="text-[11px] text-slate-400">{p.manufacturer || '—'}</div>
                      </td>
                      <td className="py-3.5 px-4 tabular-nums">
                        <div className="font-bold text-slate-900">
                          {formatPaise(resolvePharmacySellingPricePaise(p, activeBatches[0]))}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          MRP {formatPaise(p.mrpPaise)}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 font-medium">
                        {p.gstPercent}%
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`font-semibold tabular-nums ${
                            totalUnits < minThreshold ? 'text-amber-600' : 'text-slate-800'
                          }`}
                        >
                          {formatBaseUnitsWithPackSummary(p, totalUnits)}
                        </span>
                        <div className="text-[10px] text-slate-400">
                          in {activeBatches.length} batch(es) · {activeBranchName}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {linkedBarcodes.length > 0 ? (
                          <div className="space-y-1">
                            {linkedBarcodes.map((b) => (
                              <div key={b.id} className="flex items-center gap-1 font-mono text-[11px] text-slate-700">
                                <code>{b.barcode}</code>
                                {b.verified && <CheckCircle className="w-3 h-3 text-emerald-600" />}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 italic">No barcode</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setTimelineTarget({
                                productId: p.productId,
                                title: `Movement Timeline — ${p.name}`,
                              })
                            }
                            aria-label={`Movement timeline for ${p.name}`}
                            className="min-w-[34px] min-h-[34px] flex items-center justify-center text-slate-500 hover:text-teal-700 rounded-lg hover:bg-slate-100"
                            title="Movement Timeline"
                          >
                            <History className="w-4 h-4" />
                          </button>
                          {currentRole === 'owner' && (
                            <>
                              <button
                                type="button"
                                onClick={() => setPackModalProduct(p)}
                                aria-label={`Confirm packaging for ${p.name}`}
                                className="px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
                                title="Confirm Packaging & Reorder Levels"
                              >
                                <Layers className="w-3.5 h-3.5 text-teal-700" />
                                <span>{packConfirmed ? 'Packs' : 'Confirm Packs'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setAssistProduct(p)}
                                aria-label={`Check missing fields and AI catalogue assist for ${p.name}`}
                                className="px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
                                title="Catalogue Completeness & AI Assist"
                              >
                                <Sparkles className="w-3.5 h-3.5 text-teal-700" />
                                <span>{t('ai.catalogue.assistBtn')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setBarcodeLinkingProduct(p);
                                  setIsScannerOpen(true);
                                }}
                                aria-label={`Link barcode for ${p.name}`}
                                className="min-w-[34px] min-h-[34px] flex items-center justify-center text-slate-500 hover:text-teal-700 rounded-lg hover:bg-slate-100"
                                title="Link Barcode"
                              >
                                <ScanBarcode className="w-4 h-4" />
                              </button>
                              {currentRole === 'owner' && (
                                <button
                                  type="button"
                                  onClick={() => openPriceModalForProduct(p)}
                                  aria-label={`Edit prices for ${p.name}`}
                                  className="px-2.5 py-1.5 min-h-[34px] text-[11px] font-semibold rounded-lg border border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100 inline-flex items-center gap-1"
                                  title="Owner-only: Edit Selling Price & MRP"
                                >
                                  <IndianRupee className="w-3.5 h-3.5" />
                                  <span>Prices</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditForm(p)}
                                aria-label={`Edit ${p.name}`}
                                className="min-w-[34px] min-h-[34px] flex items-center justify-center text-slate-500 hover:text-teal-700 rounded-lg hover:bg-slate-100"
                                title="Edit Medicine"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                              {p.status === 'active' && (
                                <button
                                  type="button"
                                  onClick={() => setArchiveConfirmProduct(p)}
                                  aria-label={`Archive ${p.name}`}
                                  className="min-w-[34px] min-h-[34px] flex items-center justify-center text-slate-400 hover:text-red-600 rounded-lg hover:bg-slate-100"
                                  title="Archive Medicine"
                                >
                                  <Archive className="w-4 h-4" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
        </>
      )}

      {/* Add / Edit Product Modal (Bottom sheet on phones) */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 overflow-y-auto"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsFormOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingProduct ? `Edit ${editingProduct.name}` : 'Add Medicine to Catalogue'}
            className="w-full max-w-lg bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden border border-slate-200 sm:my-auto max-h-[92dvh] flex flex-col pb-safe sm:pb-0"
          >
            <div className="sm:hidden flex justify-center pt-2.5 pb-1 bg-slate-900 shrink-0">
              <span className="w-10 h-1 rounded-full bg-slate-600" aria-hidden="true" />
            </div>
            <div className="flex items-center justify-between px-5 py-3.5 sm:py-4 bg-slate-900 text-white shrink-0">
              <h3 className="font-semibold text-sm">
                {editingProduct ? `Edit ${editingProduct.name}` : 'Add Medicine to Catalogue'}
              </h3>
              <button
                type="button"
                aria-label="Close product dialog"
                onClick={() => setIsFormOpen(false)}
                className="p-2 text-slate-400 hover:text-white rounded-xl min-h-[44px] min-w-[44px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form noValidate onSubmit={handleSaveProduct} className="p-5 space-y-4 overflow-y-auto flex-1 text-xs">

              {editingProduct && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800 font-medium">
                  Note: Editing MRP or GST rate applies to future sales only. Past invoices and posted purchases retain historical rates.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="inv-prod-name" className="block font-semibold text-slate-700 mb-1">
                    Medicine Name *
                  </label>
                  <input
                    id="inv-prod-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Dolo 650 Tablet"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-generic" className="block font-semibold text-slate-700 mb-1">
                    Generic Name
                  </label>
                  <input
                    id="inv-prod-generic"
                    type="text"
                    value={genericName}
                    onChange={(e) => setGenericName(e.target.value)}
                    placeholder="e.g. Paracetamol"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-strength" className="block font-semibold text-slate-700 mb-1">
                    Strength *
                  </label>
                  <input
                    id="inv-prod-strength"
                    type="text"
                    required
                    value={strength}
                    onChange={(e) => setStrength(e.target.value)}
                    placeholder="e.g. 650 mg"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-form" className="block font-semibold text-slate-700 mb-1">
                    Dosage Form
                  </label>
                  <select
                    id="inv-prod-form"
                    value={dosageForm}
                    onChange={(e) => setDosageForm(e.target.value as DosageForm)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  >
                    <option value="tablet">Tablet</option>
                    <option value="capsule">Capsule</option>
                    <option value="syrup">Syrup</option>
                    <option value="injection">Injection</option>
                    <option value="cream">Cream / Ointment</option>
                    <option value="drops">Drops</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="inv-prod-mfr" className="block font-semibold text-slate-700 mb-1">
                    Manufacturer
                  </label>
                  <input
                    id="inv-prod-mfr"
                    type="text"
                    value={manufacturer}
                    onChange={(e) => setManufacturer(e.target.value)}
                    placeholder="e.g. Micro Labs"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-pack" className="block font-semibold text-slate-700 mb-1">
                    Pack Size (text)
                  </label>
                  <input
                    id="inv-prod-pack"
                    type="text"
                    value={packSize}
                    onChange={(e) => setPackSize(e.target.value)}
                    placeholder="e.g. 15 tablets per strip"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-units" className="block font-semibold text-slate-700 mb-1">
                    Units per Pack *
                  </label>
                  <input
                    id="inv-prod-units"
                    type="number"
                    min="1"
                    required
                    value={unitsPerPack}
                    onChange={(e) => setUnitsPerPack(Math.max(1, parseInt(e.target.value) || 1))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-sell" className="block font-semibold text-slate-700 mb-1">
                    Selling Price (₹)
                    {editingProduct && currentRole !== 'owner' && (
                      <span className="ml-1 text-[10px] text-amber-700 font-normal">(Owner only)</span>
                    )}
                  </label>
                  <input
                    id="inv-prod-sell"
                    type="text"
                    inputMode="decimal"
                    disabled={Boolean(editingProduct && currentRole !== 'owner')}
                    value={sellingPriceInput}
                    onChange={(e) => setSellingPriceInput(e.target.value)}
                    placeholder="e.g. 30.00"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white disabled:bg-slate-100 min-h-[44px] tabular-nums"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-mrp" className="block font-semibold text-slate-700 mb-1">
                    MRP (₹, Tax-Inclusive) *
                    {editingProduct && currentRole !== 'owner' && (
                      <span className="ml-1 text-[10px] text-amber-700 font-normal">(Owner only)</span>
                    )}
                  </label>
                  <input
                    id="inv-prod-mrp"
                    type="text"
                    inputMode="decimal"
                    required
                    disabled={Boolean(editingProduct && currentRole !== 'owner')}
                    value={mrpInput}
                    onChange={(e) => setMrpInput(e.target.value)}
                    placeholder="e.g. 34.00"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white disabled:bg-slate-100 min-h-[44px] tabular-nums"
                  />
                </div>

                <div>
                  <label htmlFor="inv-prod-tax-cat" className="block font-semibold text-slate-700 mb-1">
                    Tax Classification *
                  </label>
                  <select
                    id="inv-prod-tax-cat"
                    value={taxCategory}
                    onChange={(e) => {
                      const nextCat = e.target.value as TaxCategory;
                      setTaxCategory(nextCat);
                      if (nextCat !== 'taxable') {
                        setGstPercent(0);
                      } else if (gstPercent === 0) {
                        setGstPercent(12);
                      }
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px]"
                  >
                    <option value="taxable">Taxable</option>
                    <option value="exempt">Exempt (0%)</option>
                    <option value="nil_rated">Nil-Rated (0%)</option>
                    <option value="non_gst">Non-GST (0%)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="inv-prod-gst" className="block font-semibold text-slate-700 mb-1">
                    GST Rate *
                  </label>
                  <select
                    id="inv-prod-gst"
                    value={taxCategory === 'taxable' ? gstPercent : 0}
                    disabled={taxCategory !== 'taxable'}
                    onChange={(e) => setGstPercent(Number(e.target.value) as any)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px] disabled:bg-slate-100"
                  >
                    <option value={0}>0% (Zero-rated)</option>
                    <option value={5}>5%</option>
                    <option value={12}>12% (Standard Medicines)</option>
                    <option value={18}>18%</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="inv-prod-hsn" className="block font-semibold text-slate-700 mb-1">
                    HSN Code (4-8 digits for GSTR-1)
                  </label>
                  <input
                    id="inv-prod-hsn"
                    type="text"
                    maxLength={8}
                    value={hsnCode}
                    onChange={(e) => setHsnCode(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="e.g. 30049099"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white min-h-[44px] font-mono"
                  />
                </div>
              </div>

              {/* Schedule H checkbox */}
              <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
                <input
                  id="schedule-h-check"
                  type="checkbox"
                  checked={isScheduleH}
                  onChange={(e) => setIsScheduleH(e.target.checked)}
                  className="w-5 h-5 rounded text-teal-600 focus:ring-teal-500"
                />
                <label htmlFor="schedule-h-check" className="text-xs text-slate-800 font-medium">
                  <strong>Schedule H Drug:</strong> Requires doctor's prescriber name and registration number at checkout.
                </label>
              </div>

              {formError && (
                <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="flex gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingProduct}
                  className="flex-2 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
                >
                  {isSavingProduct
                    ? 'Saving...'
                    : editingProduct
                    ? 'Save Changes'
                    : 'Add to Catalogue'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Archive Product Confirmation Modal */}
      {archiveConfirmProduct && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !isArchiving) setArchiveConfirmProduct(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Archive ${archiveConfirmProduct.name}`}
            className="w-full max-w-sm bg-white rounded-2xl shadow-2xl p-5 border border-slate-200 space-y-4 text-xs"
          >
            <h3 className="text-sm font-bold text-slate-900">Archive {archiveConfirmProduct.name}?</h3>
            <p className="text-slate-600">
              This medicine will be hidden from new POS sales while keeping past invoices intact.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={isArchiving}
                onClick={() => setArchiveConfirmProduct(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isArchiving}
                onClick={async () => {
                  setIsArchiving(true);
                  try {
                    await archiveProduct(archiveConfirmProduct.productId);
                    setNotification(`Archived ${archiveConfirmProduct.name}.`);
                    setArchiveConfirmProduct(null);
                  } catch (err: any) {
                    setCabinetError(err?.message || 'Failed to archive product.');
                    setArchiveConfirmProduct(null);
                  } finally {
                    setIsArchiving(false);
                  }
                }}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:bg-slate-300 text-white font-semibold min-h-[40px]"
              >
                {isArchiving ? 'Archiving...' : 'Archive'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Inventory ERP Modals */}
      <ConfirmPackagingModal
        product={packModalProduct}
        onClose={() => setPackModalProduct(null)}
        onConfirm={async (params) => {
          await confirmProductPackaging(params);
          const prodName = productById.get(params.productId)?.name || 'Product';
          setNotification(`Confirmed packaging & reorder configuration for ${prodName}.`);
        }}
      />

      <StockAdjustmentModal
        batch={adjustBatchTarget}
        product={adjustBatchTarget ? productById.get(adjustBatchTarget.productId) : undefined}
        onClose={() => setAdjustBatchTarget(null)}
        onSubmit={async (params) => {
          const res = await createStockAdjustmentRequest({
            batchId: params.batchId,
            requestedQuantity: params.adjustedQuantity,
            reason: params.reason,
            notes: params.notes,
            markBatchStatus: params.markBatchStatus,
          });
          setAdjustmentQueueFilter('pending');
          setNotification(
            `Submitted stock adjustment request ${res.requestNumber} (${res.currentQuantitySnapshot} → ${res.requestedQuantity}, delta ${
              res.quantityDelta > 0 ? `+${res.quantityDelta}` : res.quantityDelta
            }) for authorization.`
          );
        }}
      />

      <StockAdjustmentAuthorizationModal
        request={reviewAdjustmentTarget}
        liveBatch={reviewAdjustmentTarget ? batchesById.get(reviewAdjustmentTarget.batchId) : undefined}
        product={reviewAdjustmentTarget ? productById.get(reviewAdjustmentTarget.productId) : undefined}
        branchName={
          reviewAdjustmentTarget?.branchId
            ? branches.find((b) => b.branchId === reviewAdjustmentTarget.branchId)?.name ||
              activeBranchName
            : activeBranchName
        }
        canAuthorize={currentRole === 'owner'}
        onClose={() => setReviewAdjustmentTarget(null)}
        onApprove={async (requestId) => {
          const res = await approveStockAdjustmentRequest({ requestId });
          setNotification(
            `Authorized and applied ${res.requestNumber} (${res.previousQuantity} → ${res.adjustedQuantity}, delta ${
              res.quantityDelta > 0 ? `+${res.quantityDelta}` : res.quantityDelta
            }).`
          );
        }}
        onReject={async (requestId, rejectionReason) => {
          await rejectStockAdjustmentRequest({ requestId, rejectionReason });
          setNotification('Stock adjustment request rejected and preserved in audit history.');
        }}
      />

      <MovementTimelineModal
        open={Boolean(timelineTarget)}
        title={timelineTarget?.title || 'Stock Movement Timeline'}
        movements={timelineMovements}
        batchesById={batchesById}
        product={
          timelineTarget
            ? productById.get(timelineTarget.productId) ||
              (generalItemById.has(timelineTarget.productId)
                ? generalItemToProductView(generalItemById.get(timelineTarget.productId)!)
                : undefined)
            : undefined
        }
        onClose={() => setTimelineTarget(null)}
      />

      <DispatchTransferModal
        open={isDispatchModalOpen}
        branches={branches}
        selectedBranchId={selectedBranchId}
        defaultBranchId={defaultBranchId}
        batches={batches}
        products={products}
        onClose={() => setIsDispatchModalOpen(false)}
        onDispatch={async (params) => {
          const res = await dispatchStockTransfer(params);
          setNotification(`Dispatched inter-branch transfer ${res.transferNumber}.`);
        }}
      />

      <TransferActionModal
        transfer={transferAction?.transfer ?? null}
        mode={transferAction?.mode ?? null}
        onClose={() => setTransferAction(null)}
        onReceive={async (params) => {
          await receiveStockTransfer(params);
          setNotification('Transfer received and added to destination branch stock.');
        }}
        onCancel={async (params) => {
          await cancelStockTransfer(params);
          setNotification('Transfer cancelled and stock restored to source branch.');
        }}
      />

      <CatalogueAssistModal
        open={Boolean(assistProduct)}
        onClose={() => setAssistProduct(null)}
        pharmacyId={products[0]?.pharmacyId || null}
        product={assistProduct}
        linkedBarcodes={productBarcodes}
        onApplyProductUpdates={async (targetProduct, patch) => {
          await upsertProduct({
            productId: targetProduct.productId,
            catalogueId: patch.catalogueId ?? targetProduct.catalogueId ?? undefined,
            name: patch.name ?? targetProduct.name,
            genericName: patch.genericName ?? targetProduct.genericName,
            strength: patch.strength ?? targetProduct.strength,
            dosageForm: patch.dosageForm ?? targetProduct.dosageForm,
            manufacturer: patch.manufacturer ?? targetProduct.manufacturer,
            packSize: patch.packSize ?? targetProduct.packSize,
            unitsPerPack: patch.unitsPerPack ?? targetProduct.unitsPerPack,
            mrpPaise: patch.mrpPaise ?? targetProduct.mrpPaise,
            gstPercent: targetProduct.gstPercent,
            hsnCode: patch.hsnCode ?? targetProduct.hsnCode,
            taxCategory: targetProduct.taxCategory,
            isScheduleH: targetProduct.isScheduleH,
            lowStockThreshold: targetProduct.lowStockThreshold,
            notes: targetProduct.notes,
          });
          setNotification(`Verified and updated catalogue fields for ${targetProduct.name}.`);
        }}
      />

      {/* Owner-Only Edit Prices Modal (Product or Batch) */}
      {priceModalTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !isSavingPrice) setPriceModalTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit Pharmacy Prices"
            className="w-full max-w-sm bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden text-xs pb-safe sm:pb-0"
          >
            <div className="sm:hidden flex justify-center pt-2.5 pb-1 bg-slate-900">
              <span className="w-10 h-1 rounded-full bg-slate-600" aria-hidden="true" />
            </div>
            <div className="flex items-center justify-between px-5 py-3.5 sm:py-4 bg-slate-900 text-white">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-teal-300" />
                <h3 className="font-semibold text-sm">
                  {priceModalTarget.kind === 'product'
                    ? 'Edit Product Prices'
                    : `Edit Batch ${priceModalTarget.batch.batchNumber} Prices`}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close edit prices modal"
                onClick={() => setPriceModalTarget(null)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-white rounded-xl"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSavePriceModal} className="p-5 space-y-3.5">
              <div className="text-slate-600">
                <div className="font-bold text-slate-900">
                  {priceModalTarget.kind === 'product'
                    ? priceModalTarget.product.name
                    : priceModalTarget.productName}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Owner-only &amp; audit-logged. Changes apply to future POS sales only; past invoices retain their original prices.
                </p>
              </div>

              {priceModalTarget.kind === 'batch' && (
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl flex justify-between text-[11px]">
                  <span className="text-slate-500">Purchase Cost (read-only)</span>
                  <span className="font-mono font-bold text-slate-800">
                    {formatPaise(priceModalTarget.batch.purchasePricePaise)}
                  </span>
                </div>
              )}

              {priceModalError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-red-700 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{priceModalError}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="edit-price-sell" className="block font-semibold text-slate-700 mb-1">
                    Selling Price (₹) *
                  </label>
                  <input
                    id="edit-price-sell"
                    type="text"
                    inputMode="decimal"
                    required
                    value={editSellInput}
                    onChange={(e) => setEditSellInput(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums font-semibold"
                  />
                </div>
                <div>
                  <label htmlFor="edit-price-mrp" className="block font-semibold text-slate-700 mb-1">
                    MRP (₹) *
                  </label>
                  <input
                    id="edit-price-mrp"
                    type="text"
                    inputMode="decimal"
                    required
                    value={editMrpInput}
                    onChange={(e) => setEditMrpInput(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl tabular-nums font-semibold"
                  />
                </div>
              </div>

              {priceModalTarget.kind === 'product' && (
                <div>
                  <label htmlFor="edit-price-gst" className="block font-semibold text-slate-700 mb-1">
                    GST Rate
                  </label>
                  <select
                    id="edit-price-gst"
                    value={editGstInput}
                    onChange={(e) => setEditGstInput(Number(e.target.value) as 0 | 5 | 12 | 18)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    <option value={0}>0%</option>
                    <option value={5}>5%</option>
                    <option value={12}>12%</option>
                    <option value={18}>18%</option>
                  </select>
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPriceModalTarget(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingPrice}
                  className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold"
                >
                  {isSavingPrice ? 'Saving...' : 'Save Prices'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* General Retail Items Modals */}
      <GeneralItemModal
        open={isGeneralModalOpen}
        pharmacyId={currentPharmacy?.pharmacyId || ''}
        currentRole={currentRole}
        categories={generalCategories}
        existingItems={generalItems}
        editingItem={editingGeneralItem}
        onClose={() => {
          setIsGeneralModalOpen(false);
          setEditingGeneralItem(null);
        }}
        onSubmit={handleGeneralItemSubmit}
      />

      <GeneralCategoriesModal
        open={isCategoriesModalOpen}
        categories={generalCategories}
        onClose={() => setIsCategoriesModalOpen(false)}
        onSave={async (nextCategories) => {
          await saveGeneralCategories(nextCategories);
          setNotification('General item categories updated.');
        }}
      />

      <GeneralStockModal
        open={Boolean(generalStockModal)}
        mode={generalStockModal?.mode || 'restock'}
        item={generalStockModal?.item || null}
        onClose={() => setGeneralStockModal(null)}
        onRestock={async (params) => {
          const res = await updateGeneralItemStock({
            itemId: params.itemId,
            mode: 'restock',
            quantity: params.quantity,
            reason: params.reason,
            batchNumber: params.batchNumber,
            expiryDate: params.expiryDate,
          });
          setNotification(
            `Restocked +${params.quantity} units. Updated stock: ${res.balanceAfter}.`
          );
        }}
        onAdjust={async (params) => {
          const res = await updateGeneralItemStock({
            itemId: params.itemId,
            mode: 'adjustment',
            quantity: params.adjustedQuantity,
            reason: params.reason,
          });
          setNotification(
            `Stock adjusted from ${res.previousQty} to ${res.balanceAfter} (Δ ${res.delta > 0 ? `+${res.delta}` : res.delta}).`
          );
        }}
        onReturn={async (params) => {
          const res = await createGeneralItemReturn(params);
          setNotification(
            res.idempotentReplay
              ? 'Return already recorded (duplicate prevented).'
              : `Recorded return of ${params.quantity} units (${formatPaise(res.totalPaise)}). Stock restored.`
          );
        }}
      />

      {/* Owner-Only General Item Set Price Modal */}
      {generalPriceTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-amber-50/70 flex items-start justify-between gap-3">
              <div>
                <h3 className="font-bold text-base text-slate-900 flex items-center gap-2">
                  <IndianRupee className="w-4 h-4 text-amber-700" />
                  <span>Set Selling Price</span>
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 truncate max-w-[280px]">
                  {generalPriceTarget.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGeneralPriceTarget(null)}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center p-2 rounded-xl hover:bg-amber-100 text-slate-600"
                aria-label="Close pricing modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form noValidate onSubmit={handleSaveGeneralPrice} className="p-5 space-y-4">
              <div className="text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 flex items-center justify-between">
                <span className="text-slate-600">Purchase Cost</span>
                <span className="font-bold text-slate-900 tabular-nums">
                  {formatPaise(generalPriceTarget.purchaseCostPaise)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">Selling Price (₹) *</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={giPriceSell}
                    onChange={(e) => setGiPriceSell(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-teal-500/30 focus:border-teal-600"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">MRP (₹) *</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={giPriceMrp}
                    onChange={(e) => setGiPriceMrp(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-teal-500/30 focus:border-teal-600"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-slate-700">GST %</span>
                <select
                  value={giPriceGst}
                  onChange={(e) => setGiPriceGst(Number(e.target.value) as 0 | 5 | 12 | 18)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm bg-white"
                >
                  <option value={0}>0% (Exempt / Nil)</option>
                  <option value={5}>5%</option>
                  <option value={12}>12%</option>
                  <option value={18}>18%</option>
                </select>
              </label>
              {giPriceError && (
                <div role="alert" className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 font-medium">
                  {giPriceError}
                </div>
              )}
              <div className="flex items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setGeneralPriceTarget(null)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold text-sm hover:bg-slate-50 min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGiPrice}
                  className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold text-sm min-h-[44px]"
                >
                  {savingGiPrice ? 'Saving...' : 'Approve & Save Price'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
