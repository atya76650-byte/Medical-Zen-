import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AuditLog,
  Batch,
  BatchStatus,
  Branch,
  Customer,
  CustomerLedgerEntry,
  CustomerPayment,
  GeneralItem,
  GeneralItemCategory,
  GeneralItemMovement,
  GeneralItemReturn,
  HeldBill,
  HeldBillLine,
  InventoryAdjustment,
  InventoryAdjustmentReason,
  InvoiceBranding,
  LedgerPaymentMode,
  Membership,
  OperatingExpense,
  OperatingExpenseCategory,
  PackagingUnitConfig,
  PaymentComponent,
  PaymentMode,
  Pharmacy,
  PharmacySettings,
  Product,
  ProductBarcode,
  Purchase,
  PurchaseSupplyType,
  ReturnDisposition,
  ReturnInspectionOutcome,
  ReturnInspectionStatus,
  ReturnRecord,
  ReturnRefundMode,
  ReturnType,
  Sale,
  ScanAuditEventPayload,
  ScheduleHPrescription,
  SharedInvoiceData,
  StockAdjustmentRequest,
  StockMovement,
  StockTransfer,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
  TaxCategory,
  UserRole,
} from '../types/pharmacy.ts';
import { useFirebaseAuth } from './firebaseAuth.tsx';
import { apiFetch } from '../lib/apiClient.ts';
import { parseGs1Barcode } from '../domain/gs1Parser.ts';
import {
  allocateDiscount,
  computeKolkataDueDate,
  computePurchaseSummary,
  computeRoundOff,
  findPotentialDuplicateSupplier,
  getFinancialYear,
  getKolkataDateString,
  isBatchExpired,
  maskCustomerPhone,
  normaliseIndianPhone,
  normaliseSupplierCode,
  normaliseSupplierNameKey,
  normaliseSupplierPhone,
  proratePurchaseReturnLines,
  prorateSalesReturnLines,
  reconcileSplitTenders,
  roundHalfUp,
} from '../domain/rules.ts';
import {
  doesRecordMatchBranch,
  planBranchMigration,
  planBranchRollback,
  validateInventoryAdjustmentRequest,
} from '../domain/inventoryErp.ts';
import {
  computeApproveStockAdjustmentRequestPlan,
  computeCreateStockAdjustmentRequestPlan,
  computeRejectStockAdjustmentRequestPlan,
  resolveAdjustmentReferenceDocument,
} from '../domain/stockAdjustmentPlan.ts';
import { findStarterMedicineByBarcode } from './medicineCatalogService.ts';
import { setDemoModeSessionFlag } from '../lib/demoMode.ts';
import {
  computeGstTaxSplit,
  getEffectiveTaxRules,
  resolveApplicableTaxRule,
} from '../domain/taxRules.ts';
import {
  adjustCustomerUdhaarRemote,
  createPharmacyRemote,
  ensureCanonicalOwnerDocsRemote,
  runBranchMigrationRemote,
  saveGeneralCategoriesRemote,
  saveInvoiceBrandingRemote,
  subscribeBranches,
  subscribePharmacyDoc,
  subscribePharmacyMemberships,
  subscribePharmacySettings,
  subscribeUserMemberships,
  updatePharmacyRemote,
  updatePharmacySettingsRemote,
  upsertBranchRemote,
  type UpsertBranchPayload,
  type UpdatePharmacySettingsPayload,
} from './repositories/pharmacyRepository.ts';
import {
  buildNormalizedBatchKey,
  findExistingPharmacyProduct,
  validateProtectedPriceUpdate,
  type CatalogueIdentityDraft,
  type ValidatedInventoryIntake,
} from '../domain/cataloguePricing.ts';
import {
  adjustInventoryStockRemote,
  approveStockAdjustmentRequestRemote,
  cancelStockTransferRemote,
  changeBatchStatusRemote,
  confirmProductPackagingRemote,
  createStockAdjustmentRequestRemote,
  dispatchStockTransferRemote,
  linkBarcodeRemote,
  logScanAuditRemote,
  lookupBarcodeRemote,
  receiveStockTransferRemote,
  rejectStockAdjustmentRequestRemote,
  saveCatalogueInventoryRemote,
  subscribeBatches,
  subscribeInventoryAdjustments,
  subscribeProductBarcodes,
  subscribeProducts,
  subscribeStockAdjustmentRequests,
  subscribeStockMovements,
  subscribeStockTransfers,
  updateBatchPricesRemote,
  updateProductPricesRemote,
  upsertProductRemote,
} from './repositories/inventoryRepository.ts';
import {
  createGeneralItemDocRemote,
  createGeneralItemReturnDocRemote,
  migrateLegacyGeneralItemsDocRemote,
  setGeneralItemPricingDocRemote,
  subscribeGeneralItemMovements,
  subscribeGeneralItemReturns,
  subscribeGeneralItems,
  updateGeneralItemDocRemote,
  updateGeneralItemStockDocRemote,
  type CreateGeneralItemInput,
  type UpdateGeneralItemInput,
} from './repositories/generalItemsRepository.ts';
import {
  buildGeneralItemId,
  buildGeneralItemReturnId,
  canPerformGeneralItemAction,
  canSellGeneralItemInPos,
  canSetGeneralItemPrice,
  generalItemToBatchView,
  generalItemToProductView,
  getCategoryDisplayName,
  getGeneralItemIdFromVirtualBatchId,
  isGeneralItemVirtualBatchId,
  resolveGeneralCategories,
  resolveGeneralItemBranchId,
} from '../domain/generalItems.ts';
import {
  findUnmigratedLegacyGeneralProducts,
  mapLegacyProductToGeneralItem,
} from '../domain/generalItemMigration.ts';
import {
  approveReorderDraftPosRemote,
  postPurchaseRemote,
  recordSupplierPaymentRemote,
  savePurchaseDraftRemote,
  subscribePurchases,
  subscribeSupplierLedger,
  subscribeSupplierPayments,
  subscribeSuppliers,
  upsertSupplierRemote,
  type UpsertSupplierPayload,
} from './repositories/purchaseRepository.ts';
import {
  cancelSaleRemote,
  createReturnRemote,
  deleteHeldBillRemote,
  getSharedInvoiceRemote,
  inspectSalesReturnRemote,
  parkHeldBillRemote,
  postSaleRemote,
  recordCustomerPaymentRemote,
  revokeShareLinkRemote,
  rotateShareLinkRemote,
  subscribeCustomerLedger,
  subscribeCustomerPayments,
  subscribeCustomers,
  subscribeHeldBills,
  subscribeReturns,
  subscribeSales,
  upsertCustomerRemote,
  type ParkHeldBillPayload,
  type UpsertCustomerPayload,
} from './repositories/salesRepository.ts';
import { subscribeAuditLogs } from './repositories/auditRepository.ts';
import {
  recordOperatingExpenseRemote,
  subscribeOperatingExpenses,
  voidOperatingExpenseRemote,
} from './repositories/expenseRepository.ts';
import type { FirestoreSyncError } from './repositories/firestoreUtils.ts';
import {
  clearLegacySessionStorage,
  detectLegacySessionData,
  downloadLegacySessionBackup,
  importLegacySessionToPharmacy,
  type LegacyImportResult,
  type LegacySessionSummary,
} from './legacySessionMigration.ts';
import {
  FIREBASE_PROJECT_ID,
  FIRESTORE_DATABASE_ID,
  OperationType,
} from '../firebase.ts';
import { getScopedStorageKey } from '../lib/firebaseConfig.ts';
import {
  resolvePharmacyEntitlement,
  type PharmacyEntitlement,
} from '../domain/subscription.ts';
import {
  assertAuthorizedPharmacyOperation,
  authorizePharmacyOperation,
  type PharmacyAuthorizationDecision,
  type PharmacyOperationType,
} from '../domain/accessControl.ts';
import {
  getCanonicalMembershipId,
  hasCanonicalActiveMembership,
  selectActiveMembership,
  shouldWaitForPharmacyDoc,
} from '../domain/canonicalOwner.ts';
import {
  buildUserProfileSyncKey,
  normalizeUserProfileFields,
} from '../domain/userProfile.ts';
import { syncUserProfileRemote } from './repositories/userRepository.ts';
import {
  canStartOperationalSubscriptions,
  canStartPharmacyDocSubscription,
  computeRetryBackoffMs,
  deriveWorkspaceInitPhase,
  deriveWorkspaceSyncStatus,
  getRequiredWorkspaceCollections,
  isTransientSyncDiagnosticCode,
  mapDiagnosticCodeToCollectionStatus,
  type CollectionLoadStatus,
  type CollectionSyncMeta,
  type WorkspaceInitPhase,
  type WorkspaceSyncStatus,
} from '../domain/syncLifecycle.ts';

const SELECTED_PHARMACY_KEY = 'selected_pharmacy_id';
const SELECTED_BRANCH_KEY = 'selected_branch_id';

function getSelectedPharmacyStorageKey(uid: string | null | undefined): string {
  return getScopedStorageKey(SELECTED_PHARMACY_KEY, {
    projectId: FIREBASE_PROJECT_ID,
    databaseId: FIRESTORE_DATABASE_ID,
    uid: uid || 'anon',
  });
}

function getSelectedBranchStorageKey(uid: string | null | undefined): string {
  return getScopedStorageKey(SELECTED_BRANCH_KEY, {
    projectId: FIREBASE_PROJECT_ID,
    databaseId: FIRESTORE_DATABASE_ID,
    uid: uid || 'anon',
  });
}

interface AppState {
  currentUser: {
    uid: string;
    email: string;
    emailVerified: boolean;
  } | null;
  currentPharmacy: Pharmacy | null;
  pharmacySettings: PharmacySettings | null;
  pharmacies: Pharmacy[];
  branches: Branch[];
  selectedBranchId: string | null;
  memberships: Membership[];
  products: Product[];
  productBarcodes: ProductBarcode[];
  batches: Batch[];
  purchases: Purchase[];
  sales: Sale[];
  stockMovements: StockMovement[];
  auditLogs: AuditLog[];
  inventoryAdjustments: InventoryAdjustment[];
  stockAdjustmentRequests: StockAdjustmentRequest[];
  stockTransfers: StockTransfer[];
  customers: Customer[];
  suppliers: Supplier[];
  customerPayments: CustomerPayment[];
  customerLedger: CustomerLedgerEntry[];
  supplierPayments: SupplierPayment[];
  supplierLedger: SupplierLedgerEntry[];
  returns: ReturnRecord[];
  heldBills: HeldBill[];
  operatingExpenses: OperatingExpense[];
  isOnline: boolean;
}

interface PharmacyContextType extends AppState {
  authReady: boolean;
  pharmacyLoading: boolean;
  dataLoading: boolean;
  dataSyncStatus: WorkspaceSyncStatus;
  workspaceInitPhase: WorkspaceInitPhase;
  collectionStates: Record<string, CollectionLoadStatus>;
  collectionMeta: Record<string, CollectionSyncMeta>;
  failedCollections: string[];
  incompleteCollections: string[];
  cachedCollections: string[];
  lastSyncedAt: string | null;
  isDataReady: boolean;
  syncError: FirestoreSyncError | null;
  lastMutationError: string | null;
  clearMutationError: () => void;
  retrySync: () => void;

  isDemoMode: boolean;
  activateDemoMode: () => void;
  exitDemoMode: () => void;

  isPlatformAdmin: boolean;
  adminCheckLoading: boolean;
  subscriptionAccess: PharmacyEntitlement;
  authorizeOperation: (
    operation: PharmacyOperationType,
    opts?: { branchId?: string | null }
  ) => PharmacyAuthorizationDecision;

  legacySessionSummary: LegacySessionSummary;
  exportLegacySession: () => void;
  importLegacySession: () => Promise<LegacyImportResult>;
  clearLegacySession: () => void;

  currentRole: UserRole | null;
  currentMembership: Membership | null;
  revokedMembership: Membership | null;
  allowedBranches: Branch[];
  switchPharmacy: (pharmacyId: string) => void;
  setSelectedBranchId: (branchId: string | null) => void;

  createPharmacy: (data: Partial<Pharmacy>) => Promise<string>;
  updatePharmacy: (data: Partial<Pharmacy>) => Promise<void>;
  saveInvoiceBranding: (branding: InvoiceBranding) => Promise<void>;
  updatePharmacySettings: (
    patch: Omit<UpdatePharmacySettingsPayload, 'pharmacyId'>
  ) => Promise<void>;
  upsertBranch: (
    data: Omit<UpsertBranchPayload, 'pharmacyId'>
  ) => Promise<string>;

  adjustCustomerUdhaar: (params: {
    customerId: string;
    saleId?: string | null;
    direction: 'debit' | 'credit' | 'reversal';
    amountPaise: number;
    reason: string;
    referenceNumber?: string | null;
    idempotencyKey?: string;
  }) => Promise<{ success: boolean; entryId: string; newCreditBalancePaise: number }>;
  recordCustomerPayment: (params: {
    customerId: string;
    saleId?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
    notes?: string | null;
    selectedSaleIds?: string[];
    allocationStrategy?: 'fifo' | 'selected';
    idempotencyKey?: string;
  }) => Promise<{
    success: boolean;
    paymentId: string;
    receiptNumber?: string;
    newCreditBalancePaise: number;
    allocations?: Array<{ saleId: string; invoiceNumber: string; appliedPaise: number; remainingAfterPaise: number }>;
    idempotentReplay?: boolean;
  }>;
  runBranchMigration: (params: {
    action: 'plan' | 'apply' | 'rollback';
    defaultBranchId?: string;
    migrationId?: string;
  }) => Promise<{
    success: boolean;
    action: 'plan' | 'apply' | 'rollback';
    migrationId?: string;
    defaultBranchId?: string;
    counts: Record<string, number>;
  }>;

  upsertProduct: (data: Partial<Product>) => Promise<Product>;
  addCatalogueInventoryBatch: (params: {
    identity: CatalogueIdentityDraft;
    intake: ValidatedInventoryIntake;
    existingProductId?: string | null;
    gstPercent: 0 | 5 | 12 | 18;
    lowStockThreshold: number;
    isScheduleH: boolean;
    supplierName: string;
  }) => Promise<{ productId: string; batchId: string; movementId: string; reusedProduct: boolean }>;
  updateProductPrices: (params: {
    productId: string;
    sellingPricePaise: number;
    mrpPaise: number;
    gstPercent: 0 | 5 | 12 | 18;
  }) => Promise<void>;
  updateBatchPrices: (params: {
    batchId: string;
    sellingPricePaise: number;
    mrpPaise: number;
  }) => Promise<void>;
  confirmProductPackaging: (params: {
    productId: string;
    baseUnit: string;
    packagingUnits: PackagingUnitConfig[];
    minStockUnits?: number;
    maxStockUnits?: number;
  }) => Promise<void>;
  archiveProduct: (productId: string) => Promise<void>;
  generalCategories: GeneralItemCategory[];
  generalItems: GeneralItem[];
  generalItemMovements: GeneralItemMovement[];
  generalItemReturns: GeneralItemReturn[];
  legacyGeneralProducts: Product[];
  createGeneralItem: (
    params: Omit<CreateGeneralItemInput, 'pharmacyId' | 'branchId'>
  ) => Promise<{ itemId: string; idempotentReplay: boolean }>;
  updateGeneralItem: (params: {
    itemId: string;
    patch: UpdateGeneralItemInput['patch'];
  }) => Promise<void>;
  setGeneralItemPricing: (params: {
    itemId: string;
    sellingPricePaise: number;
    mrpPaise: number;
    gstPercent: 0 | 5 | 12 | 18;
  }) => Promise<void>;
  setGeneralItemStatus: (itemId: string, status: 'active' | 'archived') => Promise<void>;
  updateGeneralItemStock: (params: {
    itemId: string;
    mode: 'restock' | 'adjustment';
    quantity: number;
    reason: string;
    batchNumber?: string | null;
    expiryDate?: string | null;
  }) => Promise<{ movementId: string; previousQty: number; balanceAfter: number; delta: number }>;
  createGeneralItemReturn: (params: {
    itemId: string;
    quantity: number;
    saleId: string | null;
    refundMode: ReturnRefundMode;
    reason: string;
    idempotencyKey: string;
  }) => Promise<{ returnId: string; totalPaise: number; idempotentReplay: boolean }>;
  migrateLegacyGeneralItems: () => Promise<{ migrated: number; skipped: number }>;
  saveGeneralCategories: (categories: GeneralItemCategory[]) => Promise<void>;
  linkBarcode: (productId: string, barcode: string, symbology?: string) => Promise<void>;
  lookupBarcode: (barcode: string) => Promise<{
    found: boolean;
    source?: string;
    productId?: string;
    name?: string;
    brand?: string;
    quantity?: string;
    imageUrl?: string;
    attribution?: string;
    notFound?: boolean;
  }>;

  savePurchaseDraft: (purchase: Partial<Purchase>) => Promise<string>;
  postPurchase: (
    purchase: Partial<Purchase>,
    optionsOrMerge?:
      | boolean
      | {
          mergeLines?: boolean;
          allowExpiredException?: boolean;
          expiredExceptionReason?: string;
          receivedDate?: string;
        }
  ) => Promise<{ purchaseId: string; grnNumber?: string }>;
  approveReorderDraftPos: (params: {
    branchId?: string | null;
    items: Array<{
      productId: string;
      supplierId?: string | null;
      supplierName?: string;
      quantity: number;
      purchasePricePaise: number;
      notes?: string;
    }>;
  }) => Promise<{ createdPurchaseIds: string[]; poNumbers: string[] }>;
  postSale: (params: {
    idempotencyKey: string;
    lines: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      packUnit?: string;
      packQty?: number;
      unitPriceOverride?: number;
      overrideReason?: string;
      hsnCodeSnapshot?: string | null;
      taxCategorySnapshot?: TaxCategory;
    }>;
    customerId?: string | null;
    customerName?: string | null;
    customerPhone?: string | null;
    customerGstin?: string | null;
    supplyType?: PurchaseSupplyType;
    placeOfSupplyState?: string | null;
    paymentMode: PaymentMode;
    paymentComponents?: PaymentComponent[];
    amountPaidPaise: number;
    discountPaise?: number;
    scheduleH?: ScheduleHPrescription | null;
  }) => Promise<{ saleId: string; invoiceNumber: string; totalPaise: number; shareToken: string }>;
  cancelSale: (saleId: string, reason: string) => Promise<void>;
  changeBatchStatus: (
    batchId: string,
    action: 'quarantine' | 'return' | 'write_off',
    reason?: string
  ) => Promise<void>;
  adjustInventoryStock: (params: {
    batchId: string;
    adjustedQuantity: number;
    expectedPreviousQuantity?: number;
    reason: InventoryAdjustmentReason;
    referenceDocument?: string;
    notes?: string | null;
    markBatchStatus?: BatchStatus;
  }) => Promise<{
    adjustmentId: string;
    movementId: string;
    previousQuantity: number;
    adjustedQuantity: number;
    quantityDelta: number;
  }>;
  createStockAdjustmentRequest: (params: {
    batchId: string;
    requestedQuantity: number;
    reason: InventoryAdjustmentReason;
    notes?: string | null;
    markBatchStatus?: BatchStatus | null;
  }) => Promise<{
    requestId: string;
    requestNumber: string;
    currentQuantitySnapshot: number;
    requestedQuantity: number;
    quantityDelta: number;
    status: 'pending';
  }>;
  approveStockAdjustmentRequest: (params: {
    requestId: string;
  }) => Promise<{
    requestId: string;
    requestNumber: string;
    adjustmentId: string;
    movementId: string;
    previousQuantity: number;
    adjustedQuantity: number;
    quantityDelta: number;
  }>;
  rejectStockAdjustmentRequest: (params: {
    requestId: string;
    rejectionReason: string;
  }) => Promise<{
    requestId: string;
    status: 'rejected';
    rejectionReason: string;
  }>;
  dispatchStockTransfer: (params: {
    sourceBranchId: string;
    destBranchId: string;
    dispatchNotes?: string | null;
    lines: Array<{ productId: string; sourceBatchId: string; quantity: number }>;
  }) => Promise<{ transferId: string; transferNumber: string }>;
  receiveStockTransfer: (params: {
    transferId: string;
    receiveNotes?: string | null;
  }) => Promise<{ transferId: string; status: string }>;
  cancelStockTransfer: (params: {
    transferId: string;
    cancelReason: string;
  }) => Promise<{ transferId: string; status: string }>;

  upsertCustomer: (
    data: Omit<UpsertCustomerPayload, 'pharmacyId'>
  ) => Promise<{ customerId: string; deduplicated?: boolean }>;

  upsertSupplier: (data: Omit<UpsertSupplierPayload, 'pharmacyId'>) => Promise<string>;
  recordSupplierPayment: (params: {
    supplierId: string;
    purchaseId?: string | null;
    paymentDate?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
    notes?: string | null;
  }) => Promise<{ paymentId: string; voucherNumber?: string; newPayableBalancePaise: number }>;

  createReturn: (params: {
    type: ReturnType;
    referenceId: string;
    reason: string;
    refundMode: ReturnRefundMode;
    lines: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      unitPricePaise?: number;
      disposition?: ReturnDisposition;
    }>;
  }) => Promise<{
    returnId: string;
    creditNoteNumber?: string | null;
    debitNoteNumber?: string | null;
    totalPaise: number;
    inspectionStatus?: ReturnInspectionStatus;
  }>;

  inspectSalesReturn: (params: {
    returnId: string;
    inspectionNotes?: string;
    lineOutcomes: Array<{
      productId: string;
      batchId: string;
      outcome: Exclude<ReturnInspectionOutcome, 'pending'>;
    }>;
  }) => Promise<{
    returnId: string;
    restockedCount: number;
    quarantinedCount: number;
    writtenOffCount: number;
  }>;

  parkHeldBill: (
    params: Omit<ParkHeldBillPayload, 'pharmacyId' | 'branchId'> & { branchId?: string | null }
  ) => Promise<string>;
  deleteHeldBill: (heldBillId: string) => Promise<void>;

  revokeShareLink: (saleId: string) => Promise<void>;
  rotateShareLink: (
    saleId: string,
    expiryDays?: number
  ) => Promise<{ shareToken: string; shareExpiresAt?: string }>;
  getSharedInvoiceAsync: (token: string) => Promise<SharedInvoiceData | null>;
  getSharedInvoice: (token: string) => SharedInvoiceData | null;

  recordOperatingExpense: (params: {
    branchId?: string | null;
    expenseDate: string;
    category: OperatingExpenseCategory;
    description: string;
    vendorName?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
  }) => Promise<{ expenseId: string; voucherNumber: string }>;
  voidOperatingExpense: (params: { expenseId: string; voidReason: string }) => Promise<void>;
  logScanAudit: (payload: ScanAuditEventPayload) => Promise<void>;
}

const PharmacyContext = createContext<PharmacyContextType | null>(null);

function makeIdempKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const PharmacyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { firebaseUser, authReady } = useFirebaseAuth();

  // Demo mode is permanently disabled for clean production release.
  const isDemoMode = false;
  const [demoProducts, setDemoProducts] = useState<Product[]>([]);
  const [demoBarcodes, setDemoBarcodes] = useState<ProductBarcode[]>([]);
  const [demoBatches, setDemoBatches] = useState<Batch[]>([]);
  const [demoSales, setDemoSales] = useState<Sale[]>([]);
  const [demoMovements, setDemoMovements] = useState<StockMovement[]>([]);
  const [demoCustomers, setDemoCustomers] = useState<Customer[]>([]);
  const [demoCustomerPayments, setDemoCustomerPayments] = useState<CustomerPayment[]>([]);
  const [demoCustomerLedger, setDemoCustomerLedger] = useState<CustomerLedgerEntry[]>([]);
  const [demoSuppliers, setDemoSuppliers] = useState<Supplier[]>([]);
  const [demoPurchases, setDemoPurchases] = useState<Purchase[]>([]);
  const [demoSupplierPayments, setDemoSupplierPayments] = useState<SupplierPayment[]>([]);
  const [demoSupplierLedger, setDemoSupplierLedger] = useState<SupplierLedgerEntry[]>([]);
  const [demoReturns, setDemoReturns] = useState<ReturnRecord[]>([]);
  const [demoHeldBills, setDemoHeldBills] = useState<HeldBill[]>([]);
  const [demoBranches, setDemoBranches] = useState<Branch[]>([]);
  const [demoSettings, setDemoSettings] = useState<PharmacySettings>(
    null as unknown as PharmacySettings
  );
  const [demoPharmacy, setDemoPharmacy] = useState<Pharmacy>(null as unknown as Pharmacy);
  const [demoAdjustments, setDemoAdjustments] = useState<InventoryAdjustment[]>([]);
  const [demoAdjustmentRequests, setDemoAdjustmentRequests] = useState<StockAdjustmentRequest[]>([]);
  const [demoTransfers, setDemoTransfers] = useState<StockTransfer[]>([]);
  const [demoMemberships, setDemoMemberships] = useState<Membership[]>([]);
  const [demoExpenses, setDemoExpenses] = useState<OperatingExpense[]>([]);
  const [demoAuditLogs, setDemoAuditLogs] = useState<AuditLog[]>([]);
  const [demoGeneralItems, setDemoGeneralItems] = useState<GeneralItem[]>([]);
  const [demoGeneralItemMovements, setDemoGeneralItemMovements] = useState<GeneralItemMovement[]>([]);
  const [demoGeneralItemReturns, setDemoGeneralItemReturns] = useState<GeneralItemReturn[]>([]);

  useEffect(() => {
    setDemoModeSessionFlag(false);
  }, []);

  // Live Firestore states
  const [userMemberships, setUserMemberships] = useState<Membership[]>([]);
  const [pharmacyMemberships, setPharmacyMemberships] = useState<Membership[]>([]);
  const [pharmacyMap, setPharmacyMap] = useState<Record<string, Pharmacy>>({});
  const [resolvedPharmacyIds, setResolvedPharmacyIds] = useState<Record<string, boolean>>({});
  const [selectedPharmacyId, setSelectedPharmacyId] = useState<string | null>(() =>
    typeof window !== 'undefined' && firebaseUser?.uid
      ? window.sessionStorage.getItem(getSelectedPharmacyStorageKey(firebaseUser.uid))
      : null
  );
  const [selectedBranchId, setSelectedBranchIdState] = useState<string | null>(() =>
    typeof window !== 'undefined' && firebaseUser?.uid
      ? window.sessionStorage.getItem(getSelectedBranchStorageKey(firebaseUser.uid))
      : null
  );

  // Reload or clear scoped pharmacy/branch selection whenever the signed-in account changes
  useEffect(() => {
    if (!authReady) return;
    if (!firebaseUser?.uid) {
      setSelectedPharmacyId(null);
      setSelectedBranchIdState(null);
      return;
    }
    if (typeof window !== 'undefined') {
      setSelectedPharmacyId(
        window.sessionStorage.getItem(getSelectedPharmacyStorageKey(firebaseUser.uid))
      );
      setSelectedBranchIdState(
        window.sessionStorage.getItem(getSelectedBranchStorageKey(firebaseUser.uid))
      );
    }
  }, [authReady, firebaseUser?.uid]);


  const [pharmacySettings, setPharmacySettings] = useState<PharmacySettings | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [revokedMembership, setRevokedMembership] = useState<Membership | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [productBarcodes, setProductBarcodes] = useState<ProductBarcode[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [stockMovements, setStockMovements] = useState<StockMovement[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [inventoryAdjustments, setInventoryAdjustments] = useState<InventoryAdjustment[]>([]);
  const [stockAdjustmentRequests, setStockAdjustmentRequests] = useState<
    StockAdjustmentRequest[]
  >([]);
  const [stockTransfers, setStockTransfers] = useState<StockTransfer[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [customerPayments, setCustomerPayments] = useState<CustomerPayment[]>([]);
  const [customerLedger, setCustomerLedger] = useState<CustomerLedgerEntry[]>([]);
  const [supplierPayments, setSupplierPayments] = useState<SupplierPayment[]>([]);
  const [supplierLedger, setSupplierLedger] = useState<SupplierLedgerEntry[]>([]);
  const [returns, setReturns] = useState<ReturnRecord[]>([]);
  const [heldBills, setHeldBills] = useState<HeldBill[]>([]);
  const [operatingExpenses, setOperatingExpenses] = useState<OperatingExpense[]>([]);
  const [generalItems, setGeneralItems] = useState<GeneralItem[]>([]);
  const [generalItemMovements, setGeneralItemMovements] = useState<GeneralItemMovement[]>([]);
  const [generalItemReturns, setGeneralItemReturns] = useState<GeneralItemReturn[]>([]);

  const [pharmacyLoading, setPharmacyLoading] = useState<boolean>(false);
  const [membershipsResolvedForUid, setMembershipsResolvedForUid] = useState<string | null>(null);
  const [dataLoading, setDataLoading] = useState<boolean>(false);
  const [collectionStates, setCollectionStates] = useState<Record<string, CollectionLoadStatus>>({});
  const [collectionMeta, setCollectionMeta] = useState<Record<string, CollectionSyncMeta>>({});
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<FirestoreSyncError | null>(null);
  const [lastMutationError, setLastMutationError] = useState<string | null>(null);
  const [syncRetryNonce, setSyncRetryNonce] = useState<number>(0);
  const [isPlatformAdmin, setIsPlatformAdmin] = useState<boolean>(false);
  const [adminCheckLoading, setAdminCheckLoading] = useState<boolean>(false);

  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [legacySessionSummary, setLegacySessionSummary] = useState<LegacySessionSummary>(() =>
    detectLegacySessionData()
  );

  const repairedOwnerDocsRef = useRef<Set<string>>(new Set());
  const lastSyncedUserKeyRef = useRef<string | null>(null);
  const membershipsTokenRefreshedForUidRef = useRef<string | null>(null);
  const transientRetryAttemptRef = useRef<number>(0);
  const pendingCreatedPharmacyRef = useRef<{
    pharmacyId: string;
    expiresAtMs: number;
  } | null>(null);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const clearOperationalState = useCallback(() => {
    setPharmacyMemberships([]);
    setPharmacySettings(null);
    setBranches([]);
    setProducts([]);
    setProductBarcodes([]);
    setBatches([]);
    setPurchases([]);
    setSales([]);
    setStockMovements([]);
    setAuditLogs([]);
    setInventoryAdjustments([]);
    setStockAdjustmentRequests([]);
    setStockTransfers([]);
    setCustomers([]);
    setSuppliers([]);
    setCustomerPayments([]);
    setCustomerLedger([]);
    setSupplierPayments([]);
    setSupplierLedger([]);
    setReturns([]);
    setHeldBills([]);
    setOperatingExpenses([]);
    setGeneralItems([]);
    setGeneralItemMovements([]);
    setGeneralItemReturns([]);
    setCollectionStates({});
    setCollectionMeta({});
    setLastSyncedAt(null);
  }, []);

  // Derive authenticated user
  const currentUser = useMemo(() => {
    if (!firebaseUser) return null;
    return {
      uid: firebaseUser.uid,
      email: (firebaseUser.email || '').toLowerCase(),
      emailVerified: firebaseUser.emailVerified,
    };
  }, [firebaseUser]);

  // 0. Check Platform Super Admin status for verified signed-in users
  useEffect(() => {
    if (isDemoMode || !authReady) {
      if (isDemoMode) {
        setIsPlatformAdmin(false);
        setAdminCheckLoading(false);
      }
      return;
    }

    if (!firebaseUser || !firebaseUser.emailVerified) {
      setIsPlatformAdmin(false);
      setAdminCheckLoading(false);
      return;
    }

    let cancelled = false;
    setAdminCheckLoading(true);

    const checkAdmin = async () => {
      try {
        const res = await apiFetch('/api/auth/platform-admin-status', { method: 'GET' });
        if (!res.ok) {
          if (!cancelled) setIsPlatformAdmin(false);
          return;
        }
        const data = (await res.json()) as { isPlatformAdmin?: boolean; role?: string | null };
        if (!cancelled) {
          setIsPlatformAdmin(data.isPlatformAdmin === true && data.role === 'SUPER_ADMIN');
        }
      } catch {
        if (!cancelled) {
          setIsPlatformAdmin(false);
        }
      } finally {
        if (!cancelled) {
          setAdminCheckLoading(false);
        }
      }
    };

    void checkAdmin();
    return () => {
      cancelled = true;
    };
  }, [isDemoMode, authReady, firebaseUser?.uid, firebaseUser?.emailVerified]);

  // 1. User memberships listener + automatic invitation claiming on sign-in
  useEffect(() => {
    if (isDemoMode) {
      setPharmacyLoading(false);
      return;
    }

    if (!authReady) {
      return;
    }

    if (!firebaseUser || !firebaseUser.emailVerified) {
      pendingCreatedPharmacyRef.current = null;
      membershipsTokenRefreshedForUidRef.current = null;
      setUserMemberships([]);
      setRevokedMembership(null);
      setPharmacyMap({});
      setResolvedPharmacyIds({});
      setIsPlatformAdmin(false);
      clearOperationalState();
      setMembershipsResolvedForUid(null);
      setPharmacyLoading(false);
      setDataLoading(false);
      setSyncError(null);
      return;
    }

    // Clear previous account state immediately on user switch
    setUserMemberships([]);
    setRevokedMembership(null);
    setPharmacyMap({});
    setResolvedPharmacyIds({});
    clearOperationalState();
    setMembershipsResolvedForUid(null);
    setPharmacyLoading(true);
    setSyncError(null);

    const activeUid = firebaseUser.uid;
    let cancelled = false;

    const unsubMemberships = subscribeUserMemberships(
      activeUid,
      (mems) => {
        if (cancelled) return;
        const ownedMems = mems.filter((m) => m.uid === activeUid);
        const pending = pendingCreatedPharmacyRef.current;
        if (pending && Date.now() < pending.expiresAtMs) {
          const foundPending = ownedMems.some((m) => m.pharmacyId === pending.pharmacyId);
          if (foundPending) {
            setUserMemberships(ownedMems);
          } else {
            // Preserve newly created optimistic membership if an earlier/cached empty snapshot arrives first
            setUserMemberships((prev) => {
              const optimistic = prev.find(
                (m) => m.uid === activeUid && m.pharmacyId === pending.pharmacyId
              );
              if (!optimistic) return ownedMems;
              return [
                optimistic,
                ...ownedMems.filter((m) => m.pharmacyId !== pending.pharmacyId),
              ];
            });
          }
        } else {
          if (pending) pendingCreatedPharmacyRef.current = null;
          setUserMemberships(ownedMems);
        }
        setMembershipsResolvedForUid(activeUid);
        setPharmacyLoading(false);
      },
      (err) => {
        if (cancelled) return;
        if (
          err.isPermissionDenied &&
          firebaseUser.emailVerified &&
          membershipsTokenRefreshedForUidRef.current !== activeUid
        ) {
          membershipsTokenRefreshedForUidRef.current = activeUid;
          void firebaseUser
            .getIdToken(true)
            .then(() => {
              if (!cancelled) {
                setSyncRetryNonce((n) => n + 1);
              }
            })
            .catch(() => {
              if (!cancelled) {
                setSyncError(err);
                setMembershipsResolvedForUid(activeUid);
                setPharmacyLoading(false);
              }
            });
          return;
        }
        setSyncError(err);
        setMembershipsResolvedForUid(activeUid);
        setPharmacyLoading(false);
      },
      (revoked) => {
        if (cancelled) return;
        setRevokedMembership(revoked);
      }
    );

    return () => {
      cancelled = true;
      unsubMemberships();
    };
  }, [isDemoMode, authReady, firebaseUser?.uid, firebaseUser?.emailVerified, syncRetryNonce, clearOperationalState]);

  // Scope memberships strictly to the currently authenticated UID to prevent cross-account leakage during switches
  const scopedUserMemberships = useMemo(() => {
    if (!firebaseUser?.uid) return [];
    return userMemberships.filter((m) => m.uid === firebaseUser.uid);
  }, [userMemberships, firebaseUser?.uid]);

  // 2. Subscribe to pharmacy docs for every active membership
  const membershipPharmacyIds = useMemo(
    () =>
      Array.from(new Set(scopedUserMemberships.map((m) => m.pharmacyId)))
        .sort()
        .join(','),
    [scopedUserMemberships]
  );

  useEffect(() => {
    const ids = membershipPharmacyIds ? membershipPharmacyIds.split(',') : [];
    const canSubscribe = canStartPharmacyDocSubscription({
      isDemoMode,
      authReady,
      uid: firebaseUser?.uid,
      emailVerified: firebaseUser?.emailVerified === true,
      membershipsResolvedForUid,
      membershipPharmacyIds: ids,
    });

    if (!canSubscribe) {
      const pending = pendingCreatedPharmacyRef.current;
      if (ids.length === 0 && !(pending && Date.now() < pending.expiresAtMs)) {
        setPharmacyMap({});
        setResolvedPharmacyIds({});
      }
      return;
    }

    const activeUid = firebaseUser!.uid;
    let cancelled = false;
    const idSet = new Set(ids);
    setResolvedPharmacyIds((prev) => {
      const next: Record<string, boolean> = {};
      for (const id of ids) {
        if (prev[id]) next[id] = true;
      }
      return next;
    });

    const unsubs = ids.map((pid) =>
      subscribePharmacyDoc(
        pid,
        (docData) => {
          if (cancelled) return;
          const pending = pendingCreatedPharmacyRef.current;
          const isPendingThisPharmacy =
            pending && pending.pharmacyId === pid && Date.now() < pending.expiresAtMs;

          if (!docData) {
            if (isPendingThisPharmacy) {
              // Wait for server write propagation before treating newly created doc as missing
              return;
            }
            setPharmacyMap((prev) => {
              const next = { ...prev };
              delete next[pid];
              return next;
            });
            setResolvedPharmacyIds((prev) => ({ ...prev, [pid]: true }));
            return;
          }

          if (docData.ownerUid && docData.ownerUid !== activeUid) {
            setPharmacyMap((prev) => {
              const next = { ...prev };
              delete next[pid];
              return next;
            });
            setResolvedPharmacyIds((prev) => ({ ...prev, [pid]: true }));
            return;
          }

          if (pending && pending.pharmacyId === pid) {
            pendingCreatedPharmacyRef.current = null;
          }
          setPharmacyMap((prev) => ({ ...prev, [pid]: docData }));
          setResolvedPharmacyIds((prev) => ({ ...prev, [pid]: true }));
        },
        (err) => {
          if (cancelled) return;
          if (
            err.isPermissionDenied &&
            firebaseUser?.emailVerified &&
            membershipsTokenRefreshedForUidRef.current !== activeUid
          ) {
            membershipsTokenRefreshedForUidRef.current = activeUid;
            void firebaseUser
              .getIdToken(true)
              .then(() => {
                if (!cancelled) {
                  setSyncRetryNonce((n) => n + 1);
                }
              })
              .catch(() => {
                if (!cancelled) {
                  if (idSet.has(pid)) {
                    setResolvedPharmacyIds((prev) => ({ ...prev, [pid]: true }));
                  }
                  setSyncError((prev) => prev || err);
                }
              });
            return;
          }
          if (idSet.has(pid)) {
            setResolvedPharmacyIds((prev) => ({ ...prev, [pid]: true }));
          }
          setSyncError((prev) => prev || err);
        }
      )
    );

    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [
    isDemoMode,
    authReady,
    firebaseUser?.uid,
    firebaseUser?.emailVerified,
    membershipsResolvedForUid,
    membershipPharmacyIds,
    syncRetryNonce,
  ]);

  const activePharmacyId = useMemo(() => {
    if (scopedUserMemberships.length === 0) return null;
    if (
      selectedPharmacyId &&
      scopedUserMemberships.some((m) => m.pharmacyId === selectedPharmacyId)
    ) {
      return selectedPharmacyId;
    }
    return scopedUserMemberships[0].pharmacyId;
  }, [scopedUserMemberships, selectedPharmacyId]);

  const activeMembership = useMemo(() => {
    if (isDemoMode) {
      return { ...demoMemberships[0], role: 'owner' as const };
    }
    return selectActiveMembership(scopedUserMemberships, activePharmacyId, currentUser?.uid);
  }, [isDemoMode, demoMemberships, activePharmacyId, currentUser?.uid, scopedUserMemberships]);

  const hasCanonicalMembership = useMemo(() => {
    if (isDemoMode) return true;
    return hasCanonicalActiveMembership(scopedUserMemberships, activePharmacyId, currentUser?.uid);
  }, [isDemoMode, scopedUserMemberships, activePharmacyId, currentUser?.uid]);

  const currentRole: UserRole | null = activeMembership?.role || null;

  const activePharmacyDoc = useMemo(() => {
    if (isDemoMode) return demoPharmacy;
    if (!activePharmacyId) return null;
    return pharmacyMap[activePharmacyId] || null;
  }, [isDemoMode, demoPharmacy, activePharmacyId, pharmacyMap]);

  const activePharmacyDocResolved = Boolean(
    activePharmacyId && resolvedPharmacyIds[activePharmacyId]
  );

  // 2a. Automatically create & update /users/{uid} when a verified user arrives or switches pharmacy/role
  useEffect(() => {
    if (isDemoMode || !authReady) return;

    if (!firebaseUser || !firebaseUser.emailVerified) {
      if (!firebaseUser) {
        lastSyncedUserKeyRef.current = null;
      }
      return;
    }

    if (membershipsResolvedForUid !== firebaseUser.uid) {
      return;
    }

    const input = {
      uid: firebaseUser.uid,
      email: firebaseUser.email,
      emailVerified: firebaseUser.emailVerified,
      displayName: firebaseUser.displayName,
      photoURL: firebaseUser.photoURL,
      providerIds: firebaseUser.providerData.map((p) => p?.providerId),
      activePharmacyId: activePharmacyId ?? null,
      activeRole: currentRole ?? null,
    };

    const normalized = normalizeUserProfileFields(input);
    if (!normalized) return;

    const syncKey = buildUserProfileSyncKey(normalized);
    if (lastSyncedUserKeyRef.current === syncKey) return;
    lastSyncedUserKeyRef.current = syncKey;

    void syncUserProfileRemote(input).catch(() => {
      if (lastSyncedUserKeyRef.current === syncKey) {
        lastSyncedUserKeyRef.current = null;
      }
    });
  }, [
    isDemoMode,
    authReady,
    firebaseUser,
    membershipsResolvedForUid,
    activePharmacyId,
    currentRole,
    syncRetryNonce,
  ]);

  // 3. Subscribe to operational collections ONLY after auth, membership, pharmacy doc, owner match,
  // pending onboarding commit, and subscription state are all verified and settled.
  const hasPendingCreateForActive = Boolean(
    activePharmacyId &&
      pendingCreatedPharmacyRef.current &&
      pendingCreatedPharmacyRef.current.pharmacyId === activePharmacyId &&
      Date.now() < pendingCreatedPharmacyRef.current.expiresAtMs
  );

  const canSubscribeOperational = canStartOperationalSubscriptions({
    isDemoMode,
    authReady,
    uid: firebaseUser?.uid,
    email: firebaseUser?.email,
    emailVerified: firebaseUser?.emailVerified === true,
    membershipsResolvedForUid,
    activePharmacyId,
    currentRole,
    hasCanonicalMembership,
    activePharmacyDocResolved,
    pharmacyDoc: activePharmacyDoc,
    hasPendingCreateCommit: hasPendingCreateForActive,
    subscriptionResolved: Boolean(activePharmacyDoc && activePharmacyDocResolved),
  });

  useEffect(() => {
    if (isDemoMode) {
      setDataLoading(false);
      return;
    }

    clearOperationalState();

    if (!canSubscribeOperational || !activePharmacyId || !currentRole) {
      setDataLoading(false);
      return;
    }

    const requiredNames = getRequiredWorkspaceCollections(currentRole);
    const initialStates: Record<string, CollectionLoadStatus> = {};
    for (const name of requiredNames) {
      initialStates[name] = 'loading';
    }
    setCollectionStates(initialStates);
    setCollectionMeta({});
    setLastSyncedAt(null);
    setDataLoading(true);
    setSyncError(null);

    const settled = new Map<string, CollectionLoadStatus>();
    const pendingInitial = new Set<string>(requiredNames);
    const updateStatus = (name: string, nextStatus: CollectionLoadStatus) => {
      if (tornDown) return;
      settled.set(name, nextStatus);
      pendingInitial.delete(name);
      setCollectionStates((prev) =>
        prev[name] === nextStatus ? prev : { ...prev, [name]: nextStatus }
      );
      if (pendingInitial.size === 0) {
        setDataLoading(false);
        const allHealthy = requiredNames.every((reqName) => {
          const st = settled.get(reqName);
          return st === 'loaded' || st === 'empty';
        });
        if (allHealthy) {
          setLastSyncedAt(new Date().toISOString());
        } else {
          setLastSyncedAt(null);
        }
      }
    };

    let tornDown = false;
    const unsubs: Array<() => void> = [];
    const teardown = () => {
      if (tornDown) return;
      tornDown = true;
      unsubs.forEach((u) => u());
    };

    const makeMetaHandler = (collectionName: string) => (meta: CollectionSyncMeta) => {
      if (tornDown) return;
      setCollectionMeta((prev) => ({ ...prev, [collectionName]: meta }));
      if (meta.truncated) {
        updateStatus(collectionName, 'incomplete');
      }
    };

    const makeErrHandler = (collectionName: string) => (err: FirestoreSyncError) => {
      if (tornDown) return;
      const status: CollectionLoadStatus =
        err.code === 'resource-exhausted'
          ? 'incomplete'
          : mapDiagnosticCodeToCollectionStatus(err.diagnosticCode);
      updateStatus(collectionName, status);
      setSyncError((prev) => prev || err);
      if (
        err.diagnosticCode === 'AUTHENTICATION_REQUIRED' ||
        err.diagnosticCode === 'EMAIL_NOT_VERIFIED'
      ) {
        teardown();
      }
    };

    const makeListHandler = <T,>(collectionName: string, setter: (rows: T[]) => void) => (
      rows: T[]
    ) => {
      if (tornDown) return;
      setter(rows);
      updateStatus(collectionName, rows.length === 0 ? 'empty' : 'loaded');
    };

    const makeDocHandler = <T,>(collectionName: string, setter: (doc: T | null) => void) => (
      docData: T | null
    ) => {
      if (tornDown) return;
      setter(docData);
      updateStatus(collectionName, docData ? 'loaded' : 'empty');
    };

    const canReadSupplierAndPurchaseData = currentRole === 'owner';

    unsubs.push(
      subscribePharmacySettings(
        activePharmacyId,
        makeDocHandler('settings', setPharmacySettings),
        makeErrHandler('settings')
      ),
      subscribeBranches(
        activePharmacyId,
        makeListHandler('branches', setBranches),
        makeErrHandler('branches')
      ),
      subscribeProducts(
        activePharmacyId,
        makeListHandler('products', setProducts),
        makeErrHandler('products')
      ),
      subscribeProductBarcodes(
        activePharmacyId,
        makeListHandler('productBarcodes', setProductBarcodes),
        makeErrHandler('productBarcodes')
      ),
      subscribeBatches(
        activePharmacyId,
        makeListHandler('batches', setBatches),
        makeErrHandler('batches')
      ),
      subscribeSales(
        activePharmacyId,
        makeListHandler('sales', setSales),
        makeErrHandler('sales'),
        makeMetaHandler('sales')
      ),
      subscribeStockMovements(
        activePharmacyId,
        makeListHandler('stockMovements', setStockMovements),
        makeErrHandler('stockMovements')
      ),
      subscribeStockTransfers(
        activePharmacyId,
        makeListHandler('stockTransfers', setStockTransfers),
        makeErrHandler('stockTransfers')
      ),
      subscribeCustomers(
        activePharmacyId,
        makeListHandler('customers', setCustomers),
        makeErrHandler('customers'),
        makeMetaHandler('customers')
      ),
      subscribeCustomerPayments(
        activePharmacyId,
        makeListHandler('customerPayments', setCustomerPayments),
        makeErrHandler('customerPayments')
      ),
      subscribeCustomerLedger(
        activePharmacyId,
        makeListHandler('customerLedger', setCustomerLedger),
        makeErrHandler('customerLedger')
      ),
      subscribeReturns(
        activePharmacyId,
        makeListHandler('returns', setReturns),
        makeErrHandler('returns')
      ),
      subscribeHeldBills(
        activePharmacyId,
        makeListHandler('heldBills', setHeldBills),
        makeErrHandler('heldBills')
      ),
      subscribeGeneralItems(
        activePharmacyId,
        makeListHandler('generalItems', setGeneralItems),
        makeErrHandler('generalItems')
      ),
      subscribeGeneralItemMovements(
        activePharmacyId,
        makeListHandler('generalItemMovements', setGeneralItemMovements),
        makeErrHandler('generalItemMovements')
      ),
      subscribeGeneralItemReturns(
        activePharmacyId,
        makeListHandler('generalItemReturns', setGeneralItemReturns),
        makeErrHandler('generalItemReturns')
      )
    );

    if (canReadSupplierAndPurchaseData) {
      unsubs.push(
        subscribeInventoryAdjustments(
          activePharmacyId,
          makeListHandler('inventoryAdjustments', setInventoryAdjustments),
          makeErrHandler('inventoryAdjustments')
        ),
        subscribeStockAdjustmentRequests(
          activePharmacyId,
          makeListHandler('stockAdjustmentRequests', setStockAdjustmentRequests),
          makeErrHandler('stockAdjustmentRequests')
        ),
        subscribePurchases(
          activePharmacyId,
          makeListHandler('purchases', setPurchases),
          makeErrHandler('purchases')
        ),
        subscribeSuppliers(
          activePharmacyId,
          makeListHandler('suppliers', setSuppliers),
          makeErrHandler('suppliers')
        ),
        subscribeSupplierPayments(
          activePharmacyId,
          makeListHandler('supplierPayments', setSupplierPayments),
          makeErrHandler('supplierPayments')
        ),
        subscribeSupplierLedger(
          activePharmacyId,
          makeListHandler('supplierLedger', setSupplierLedger),
          makeErrHandler('supplierLedger')
        ),
        subscribeOperatingExpenses(
          activePharmacyId,
          makeListHandler('operatingExpenses', setOperatingExpenses),
          makeErrHandler('operatingExpenses')
        )
      );
    }

    if (currentRole === 'owner') {
      unsubs.push(
        subscribePharmacyMemberships(
          activePharmacyId,
          makeListHandler('memberships', setPharmacyMemberships),
          makeErrHandler('memberships')
        ),
        subscribeAuditLogs(
          activePharmacyId,
          makeListHandler('auditLogs', setAuditLogs),
          makeErrHandler('auditLogs')
        )
      );
    }

    return teardown;
  }, [
    isDemoMode,
    canSubscribeOperational,
    activePharmacyId,
    currentRole,
    syncRetryNonce,
    clearOperationalState,
  ]);

  const allowedBranches = useMemo(() => {
    const rawBranches = isDemoMode ? demoBranches : branches;
    const activeOnly = rawBranches.filter((b) => b.status === 'active');
    if (
      activeMembership &&
      activeMembership.role !== 'owner' &&
      Array.isArray(activeMembership.allowedBranchIds) &&
      activeMembership.allowedBranchIds.length > 0
    ) {
      const allowedSet = new Set(activeMembership.allowedBranchIds);
      return activeOnly.filter((b) => allowedSet.has(b.branchId));
    }
    return activeOnly;
  }, [isDemoMode, demoBranches, branches, activeMembership]);

  // Keep selectedBranchId valid for active pharmacy and member's allowed branches
  useEffect(() => {
    if (allowedBranches.length === 0) {
      if (selectedBranchId !== null) setSelectedBranchIdState(null);
      return;
    }
    if (selectedBranchId && allowedBranches.some((b) => b.branchId === selectedBranchId)) {
      return;
    }
    const preferred =
      (activeMembership?.defaultBranchId &&
        allowedBranches.find((b) => b.branchId === activeMembership.defaultBranchId)) ||
      allowedBranches.find((b) => b.isDefault) ||
      allowedBranches[0];
    setSelectedBranchIdState(preferred ? preferred.branchId : null);
  }, [allowedBranches, activeMembership?.defaultBranchId, selectedBranchId]);

  const setSelectedBranchId = useCallback(
    (branchId: string | null) => {
      if (
        branchId &&
        allowedBranches.length > 0 &&
        !allowedBranches.some((b) => b.branchId === branchId)
      ) {
        return;
      }
      setSelectedBranchIdState(branchId);
      if (typeof window !== 'undefined' && firebaseUser?.uid) {
        const key = getSelectedBranchStorageKey(firebaseUser.uid);
        if (branchId) window.sessionStorage.setItem(key, branchId);
        else window.sessionStorage.removeItem(key);
      }
    },
    [allowedBranches, firebaseUser?.uid]
  );

  const pharmacies = useMemo(() => {
    if (isDemoMode) return [demoPharmacy];
    return scopedUserMemberships
      .map((m) => pharmacyMap[m.pharmacyId])
      .filter((p): p is Pharmacy => Boolean(p));
  }, [isDemoMode, demoPharmacy, scopedUserMemberships, pharmacyMap]);

  const currentPharmacy = activePharmacyDoc;

  // 2b. Auto-repair non-canonical owner membership documents (e.g. manually created Auto-ID doc in Console)
  // and ensure initial settings/{pharmacyId} exists before operational listeners subscribe.
  useEffect(() => {
    if (
      isDemoMode ||
      !authReady ||
      !firebaseUser?.emailVerified ||
      !activePharmacyId ||
      !activeMembership ||
      hasCanonicalMembership ||
      !currentPharmacy
    ) {
      return;
    }

    const attemptKey = `${activePharmacyId}_${firebaseUser.uid}_${syncRetryNonce}`;
    if (repairedOwnerDocsRef.current.has(attemptKey)) {
      return;
    }
    repairedOwnerDocsRef.current.add(attemptKey);

    let cancelled = false;

    void ensureCanonicalOwnerDocsRemote(currentPharmacy, { createCanonicalMembership: true })
      .then((repaired) => {
        if (cancelled) return;
        if (repaired) {
          setSyncRetryNonce((n) => n + 1);
        } else {
          setSyncError({
            code: 'permission-denied',
            diagnosticCode: 'FIRESTORE_GET_DENIED',
            diagnosticRef: 'MZ-GET-PERM-MEMB',
            collection: 'memberships',
            message:
              'Owner membership record requires verification before workspace data can load. Retry sync or contact support. (MZ-GET-PERM-MEMB)',
            path: 'memberships',
            operationType: OperationType.GET,
            isPermissionDenied: true,
            isOffline: false,
          });
        }
      })
      .catch((err: any) => {
        if (cancelled) return;
        setSyncError({
          code: typeof err?.code === 'string' ? err.code : 'permission-denied',
          diagnosticCode: 'FIRESTORE_WRITE_DENIED',
          diagnosticRef: 'MZ-CREA-PERM-MEMB',
          collection: 'memberships',
          message:
            'Could not initialize verified Pharmacy Owner membership. Retry sync or confirm workspace ownership. (MZ-CREA-PERM-MEMB)',
          path: 'memberships',
          operationType: OperationType.CREATE,
          isPermissionDenied: true,
          isOffline: false,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    isDemoMode,
    authReady,
    firebaseUser?.uid,
    firebaseUser?.emailVerified,
    activePharmacyId,
    activeMembership,
    hasCanonicalMembership,
    currentPharmacy,
    syncRetryNonce,
  ]);

  const subscriptionAccess = useMemo<PharmacyEntitlement>(() => {
    if (isDemoMode) {
      return resolvePharmacyEntitlement({
        subscriptionStatus: 'active',
        planId: 'professional',
        paymentStatus: 'complimentary',
        membershipExpiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
      });
    }
    return resolvePharmacyEntitlement(currentPharmacy);
  }, [isDemoMode, currentPharmacy]);

  const workspacePharmacyLoading = shouldWaitForPharmacyDoc({
    membershipsLoading:
      pharmacyLoading ||
      Boolean(
        !isDemoMode &&
          firebaseUser?.emailVerified &&
          membershipsResolvedForUid !== firebaseUser.uid &&
          !syncError
      ),
    activePharmacyId,
    hasActivePharmacyDoc: Boolean(currentPharmacy),
    activePharmacyDocResolved,
    hasSyncError: Boolean(syncError),
  });

  const requiredWorkspaceCollections = useMemo(
    () => getRequiredWorkspaceCollections(currentRole),
    [currentRole]
  );

  const derivedWorkspaceSync = useMemo(
    () =>
      deriveWorkspaceSyncStatus({
        isDemoMode,
        isOnline,
        pharmacyLoading: workspacePharmacyLoading,
        dataLoading,
        hasGlobalError: Boolean(syncError),
        globalErrorDiagnosticCode: syncError?.diagnosticCode ?? null,
        subscriptionResolved: Boolean(currentPharmacy && activePharmacyDocResolved),
        subscriptionOperational: subscriptionAccess.isOperational,
        requiredCollections: requiredWorkspaceCollections,
        collectionStates,
      }),
    [
      isDemoMode,
      isOnline,
      workspacePharmacyLoading,
      dataLoading,
      syncError,
      currentPharmacy,
      activePharmacyDocResolved,
      subscriptionAccess.isOperational,
      requiredWorkspaceCollections,
      collectionStates,
    ]
  );

  const workspaceInitPhase = useMemo(
    () =>
      deriveWorkspaceInitPhase({
        isDemoMode,
        authReady,
        isOnline,
        isAuthenticated: Boolean(firebaseUser),
        emailVerified: firebaseUser?.emailVerified === true,
        membershipsResolved: Boolean(
          firebaseUser?.uid && membershipsResolvedForUid === firebaseUser.uid
        ),
        hasActivePharmacyId: Boolean(activePharmacyId),
        activePharmacyDocResolved,
        hasActivePharmacyDoc: Boolean(currentPharmacy),
        canSubscribeOperational,
        dataLoading,
        syncStatus: derivedWorkspaceSync.status,
      }),
    [
      isDemoMode,
      authReady,
      isOnline,
      firebaseUser,
      membershipsResolvedForUid,
      activePharmacyId,
      activePharmacyDocResolved,
      currentPharmacy,
      canSubscribeOperational,
      dataLoading,
      derivedWorkspaceSync.status,
    ]
  );

  // Controlled retry with exponential backoff strictly for transient errors (never permission-denied or missing-index).
  useEffect(() => {
    if (isDemoMode || !authReady || !isOnline || !firebaseUser?.emailVerified) {
      transientRetryAttemptRef.current = 0;
      return;
    }
    if (derivedWorkspaceSync.isDataReady || !syncError) {
      if (derivedWorkspaceSync.isDataReady) {
        transientRetryAttemptRef.current = 0;
      }
      return;
    }
    if (!isTransientSyncDiagnosticCode(syncError.diagnosticCode)) {
      return;
    }
    if (transientRetryAttemptRef.current >= 3) {
      return;
    }
    const delayMs = computeRetryBackoffMs(transientRetryAttemptRef.current);
    transientRetryAttemptRef.current += 1;
    const timer = window.setTimeout(() => {
      setSyncRetryNonce((n) => n + 1);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [
    isDemoMode,
    authReady,
    isOnline,
    firebaseUser?.uid,
    firebaseUser?.emailVerified,
    derivedWorkspaceSync.isDataReady,
    syncError,
  ]);

  const authorizeOperation = useCallback(
    (
      operation: PharmacyOperationType,
      opts?: { branchId?: string | null }
    ): PharmacyAuthorizationDecision => {
      return authorizePharmacyOperation({
        user: currentUser,
        pharmacyId: currentPharmacy?.pharmacyId ?? null,
        pharmacy: currentPharmacy,
        membership: activeMembership,
        operation,
        branchId: opts?.branchId ?? selectedBranchId,
        settings: pharmacySettings,
        activeBranches: branches,
      });
    },
    [
      isDemoMode,
      demoPharmacy,
      demoSettings,
      demoBranches,
      currentUser,
      currentPharmacy,
      activeMembership,
      selectedBranchId,
      pharmacySettings,
      branches,
    ]
  );

  const assertCanMutateOperation = useCallback(
    (operation: PharmacyOperationType, branchId?: string | null) => {
      if (isDemoMode) return;
      assertAuthorizedPharmacyOperation({
        user: currentUser,
        pharmacyId: currentPharmacy?.pharmacyId ?? null,
        pharmacy: currentPharmacy,
        membership: activeMembership,
        operation,
        branchId: branchId ?? selectedBranchId,
        settings: pharmacySettings,
        activeBranches: branches,
      });
    },
    [
      isDemoMode,
      currentUser,
      currentPharmacy,
      activeMembership,
      selectedBranchId,
      pharmacySettings,
      branches,
    ]
  );

  const switchPharmacy = useCallback(
    (pharmacyId: string) => {
      setSelectedPharmacyId(pharmacyId);
      setSelectedBranchIdState(null);
      if (typeof window !== 'undefined' && firebaseUser?.uid) {
        window.sessionStorage.setItem(getSelectedPharmacyStorageKey(firebaseUser.uid), pharmacyId);
        window.sessionStorage.removeItem(getSelectedBranchStorageKey(firebaseUser.uid));
      }
    },
    [firebaseUser?.uid]
  );

  const retrySync = useCallback(() => {
    membershipsTokenRefreshedForUidRef.current = null;
    setSyncError(null);
    setSyncRetryNonce((n) => n + 1);
  }, []);

  const activateDemoMode = useCallback(() => {
    setDemoModeSessionFlag(false);
  }, []);

  const exitDemoMode = useCallback(() => {
    setDemoModeSessionFlag(false);
  }, []);

  const trackMutation = async <T,>(fn: () => Promise<T>): Promise<T> => {
    setLastMutationError(null);
    try {
      return await fn();
    } catch (err: any) {
      const msg = err?.message || 'Operation failed';
      setLastMutationError(msg);
      throw err;
    }
  };

  // ── Actions ──────────────────────────────────────────────────────────────────



  const createPharmacy = async (data: Partial<Pharmacy>): Promise<string> => {
    if (isDemoMode) {
      throw new Error('Cannot create a cloud pharmacy inside Dev Demo Mode.');
    }
    const res = await trackMutation(() =>
      createPharmacyRemote({
        name: data.name || '',
        addressLine: data.addressLine || '',
        city: data.city || '',
        state: data.state || '',
        pincode: data.pincode || '',
        phone: data.phone || '',
        gstin: data.gstin ?? null,
        drugLicenceNo: data.drugLicenceNo ?? null,
        invoicePrefix: data.invoicePrefix || 'MZ',
        ...((data as any).requestId ? { requestId: String((data as any).requestId) } : {}),
      })
    );
    pendingCreatedPharmacyRef.current = {
      pharmacyId: res.pharmacyId,
      expiresAtMs: Date.now() + 15000,
    };
    setSyncError(null);
    setCollectionStates({});
    setCollectionMeta({});
    setLastSyncedAt(null);
    if (res.membership) {
      const createdMembership = res.membership;
      setUserMemberships((prev) => [
        createdMembership,
        ...prev.filter((m) => m.pharmacyId !== res.pharmacyId),
      ]);
      setRevokedMembership(null);
    }
    if (res.pharmacy) {
      const createdPharmacy = res.pharmacy;
      setPharmacyMap((prev) => ({
        ...prev,
        [res.pharmacyId]: createdPharmacy,
      }));
    }
    switchPharmacy(res.pharmacyId);
    if (firebaseUser?.uid) {
      setMembershipsResolvedForUid(firebaseUser.uid);
    }
    setPharmacyLoading(false);
    return res.pharmacyId;
  };

  const updatePharmacy = async (data: Partial<Pharmacy>) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoPharmacy((prev) => ({ ...prev, ...data, updatedAt: now }));
      if (data.invoiceBranding !== undefined) {
        setDemoSettings((prev) => ({ ...prev, invoiceBranding: data.invoiceBranding, updatedAt: now }));
      }
      return;
    }
    await trackMutation(() => updatePharmacyRemote(currentPharmacy.pharmacyId, data));
  };

  const saveInvoiceBranding = async (branding: InvoiceBranding) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoPharmacy((prev) => ({ ...prev, invoiceBranding: branding, updatedAt: now }));
      setDemoSettings((prev) => ({ ...prev, invoiceBranding: branding, updatedAt: now }));
      return;
    }
    await trackMutation(() => saveInvoiceBrandingRemote(currentPharmacy.pharmacyId, branding));
  };

  const updatePharmacySettings = async (
    patch: Omit<UpdatePharmacySettingsPayload, 'pharmacyId'>
  ) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoSettings((prev) => ({ ...prev, ...patch, updatedAt: now }));
      setDemoPharmacy((prev) => ({
        ...prev,
        ...(patch.invoicePrefix !== undefined ? { invoicePrefix: patch.invoicePrefix } : {}),
        ...(patch.roundOffBill !== undefined ? { roundOffBill: patch.roundOffBill } : {}),
        ...(patch.requireScheduleHDetails !== undefined
          ? { requireScheduleHDetails: patch.requireScheduleHDetails }
          : {}),
        ...(patch.retentionNote !== undefined ? { retentionNote: patch.retentionNote } : {}),
        ...(patch.invoiceBranding !== undefined ? { invoiceBranding: patch.invoiceBranding } : {}),
        updatedAt: now,
      }));
      return;
    }
    await trackMutation(() =>
      updatePharmacySettingsRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...patch,
      })
    );
  };

  const upsertBranch = async (
    data: Omit<UpsertBranchPayload, 'pharmacyId'>
  ): Promise<string> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const branchId = data.branchId || `br_${Date.now()}`;
      const now = new Date().toISOString();
      const nextBranch: Branch = {
        branchId,
        pharmacyId: currentPharmacy.pharmacyId,
        name: data.name,
        code: data.code.toUpperCase(),
        addressLine: data.addressLine,
        city: data.city,
        state: data.state,
        pincode: data.pincode,
        phone: data.phone,
        drugLicenceNo: data.drugLicenceNo ?? null,
        gstin: data.gstin ?? null,
        isDefault: Boolean(data.isDefault),
        status: data.status || 'active',
        createdAt: now,
        updatedAt: now,
        createdByUid: currentUser?.uid || 'demo',
      };
      setDemoBranches((prev) => [
        ...prev
          .filter((b) => b.branchId !== branchId)
          .map((b) => (nextBranch.isDefault ? { ...b, isDefault: false } : b)),
        nextBranch,
      ]);
      return branchId;
    }
    const res = await trackMutation(() =>
      upsertBranchRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...data,
      })
    );
    return res.branchId;
  };



  const upsertProduct = async (data: Partial<Product>): Promise<Product> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const resolvedTaxCat: TaxCategory = data.taxCategory || 'taxable';
    const gstPercent = (
      resolvedTaxCat !== 'taxable'
        ? 0
        : [0, 5, 12, 18].includes(Number(data.gstPercent))
          ? Number(data.gstPercent)
          : 12
    ) as 0 | 5 | 12 | 18;
    const hsnCode = data.hsnCode !== undefined ? data.hsnCode : null;
    const now = new Date().toISOString();

    if (isDemoMode) {
      const productId = data.productId || `prod_${Date.now()}`;
      const existing = demoProducts.find((p) => p.productId === productId);
      const nextMrp = data.mrpPaise || existing?.mrpPaise || 100;
      const nextSell =
        data.sellingPricePaise !== undefined
          ? data.sellingPricePaise
          : existing?.sellingPricePaise ?? nextMrp;
      if (nextSell <= 0 || nextSell > nextMrp) {
        throw new Error('Selling price must be positive and cannot exceed MRP.');
      }
      const next: Product = {
        productId,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: data.branchId ?? selectedBranchId ?? null,
        catalogueId: data.catalogueId ?? existing?.catalogueId,
        name: data.name || existing?.name || '',
        genericName: data.genericName ?? existing?.genericName,
        composition: data.composition ?? existing?.composition,
        strength: data.strength || existing?.strength || 'Standard',
        dosageForm: data.dosageForm || existing?.dosageForm || 'tablet',
        manufacturer: data.manufacturer ?? existing?.manufacturer,
        packSize: data.packSize || existing?.packSize || '1 unit',
        unitsPerPack: data.unitsPerPack || existing?.unitsPerPack || 1,
        sellingPricePaise: nextSell,
        mrpPaise: nextMrp,
        gstPercent,
        hsnCode: hsnCode !== null ? hsnCode : existing?.hsnCode ?? '30049099',
        taxCategory: data.taxCategory ?? existing?.taxCategory ?? 'taxable',
        isScheduleH: data.isScheduleH ?? existing?.isScheduleH ?? false,
        lowStockThreshold: data.lowStockThreshold ?? existing?.lowStockThreshold ?? 10,
        notes: data.notes ?? existing?.notes,
        status: data.status || existing?.status || 'active',
        source: data.source || existing?.source || 'pharmacy_entered',
        verified: existing?.verified ?? false,
        verifiedByUid: existing?.verifiedByUid ?? null,
        verifiedAt: existing?.verifiedAt ?? null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        createdByUid: existing?.createdByUid || currentUser?.uid || 'demo',
      };
      setDemoProducts((prev) => [...prev.filter((p) => p.productId !== productId), next]);
      return next;
    }

    const res = await trackMutation(() =>
      upsertProductRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        productId: data.productId,
        branchId: data.branchId ?? selectedBranchId ?? null,
        catalogueId: data.catalogueId,
        name: data.name || '',
        genericName: data.genericName,
        composition: data.composition,
        strength: data.strength || 'Standard',
        dosageForm: data.dosageForm || 'tablet',
        manufacturer: data.manufacturer,
        packSize: data.packSize || '1 unit',
        unitsPerPack: Math.max(1, Number(data.unitsPerPack || 1)),
        baseUnit: data.baseUnit,
        packagingUnits: data.packagingUnits,
        packConfigConfirmed: data.packConfigConfirmed,
        minStockUnits: data.minStockUnits,
        maxStockUnits: data.maxStockUnits,
        sellingPricePaise:
          data.sellingPricePaise !== undefined
            ? Math.max(1, Math.round(Number(data.sellingPricePaise)))
            : undefined,
        mrpPaise: Math.max(1, Math.round(Number(data.mrpPaise || 100))),
        gstPercent,
        hsnCode: hsnCode ?? undefined,
        taxCategory: resolvedTaxCat,
        isScheduleH: Boolean(data.isScheduleH),
        lowStockThreshold: Math.max(0, Number(data.lowStockThreshold ?? 10)),
        notes: data.notes,
        status: data.status === 'archived' ? 'archived' : 'active',
        source: data.source || 'pharmacy_entered',
      })
    );

    return {
      productId: res.productId,
      pharmacyId: currentPharmacy.pharmacyId,
      branchId: data.branchId ?? selectedBranchId ?? null,
      catalogueId: data.catalogueId,
      name: data.name || '',
      genericName: data.genericName,
      composition: data.composition,
      strength: data.strength || 'Standard',
      dosageForm: data.dosageForm || 'tablet',
      manufacturer: data.manufacturer,
      packSize: data.packSize || '1 unit',
      unitsPerPack: Math.max(1, Number(data.unitsPerPack || 1)),
      baseUnit: data.baseUnit,
      packagingUnits: data.packagingUnits,
      packConfigConfirmed: data.packConfigConfirmed,
      minStockUnits: data.minStockUnits,
      maxStockUnits: data.maxStockUnits,
      sellingPricePaise: data.sellingPricePaise,
      mrpPaise: Math.max(1, Math.round(Number(data.mrpPaise || 100))),
      gstPercent,
      hsnCode: hsnCode ?? undefined,
      taxCategory: resolvedTaxCat,
      isScheduleH: Boolean(data.isScheduleH),
      lowStockThreshold: Math.max(0, Number(data.lowStockThreshold ?? 10)),
      notes: data.notes,
      status: data.status === 'archived' ? 'archived' : 'active',
      source: data.source || 'pharmacy_entered',
      verified: Boolean(data.verified),
      verifiedByUid: data.verifiedByUid || null,
      verifiedAt: data.verifiedAt || null,
      createdAt: data.createdAt || now,
      updatedAt: now,
      createdByUid: currentUser?.uid || '',
    };
  };

  const addCatalogueInventoryBatch = async (params: {
    identity: CatalogueIdentityDraft;
    intake: ValidatedInventoryIntake;
    existingProductId?: string | null;
    gstPercent: 0 | 5 | 12 | 18;
    lowStockThreshold: number;
    isScheduleH: boolean;
    supplierName: string;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const roleCheck = validateProtectedPriceUpdate({
      role: currentRole,
      sellingPricePaise: params.intake.sellingPricePaise,
      mrpPaise: params.intake.mrpPaise,
    });
    if (!roleCheck.ok) {
      throw new Error(roleCheck.error);
    }

    const activeList = isDemoMode ? demoProducts : products;
    const matchedExisting =
      (params.existingProductId
        ? activeList.find(
            (p) => p.productId === params.existingProductId && p.pharmacyId === currentPharmacy.pharmacyId
          )
        : null) ||
      findExistingPharmacyProduct(activeList, currentPharmacy.pharmacyId, params.identity);

    if (isDemoMode) {
      const now = new Date().toISOString();
      const reusedProduct = Boolean(matchedExisting);
      const productId = matchedExisting?.productId || `prod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      if (!reusedProduct) {
        const newProduct: Product = {
          productId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          catalogueId: params.identity.catalogueId,
          name: params.identity.name,
          genericName: params.identity.genericName || undefined,
          composition: params.identity.composition || undefined,
          strength: params.identity.strength || 'Standard',
          dosageForm: params.identity.dosageForm,
          manufacturer: params.identity.manufacturer || undefined,
          packSize: params.identity.packSize,
          unitsPerPack: params.identity.unitsPerPack,
          sellingPricePaise: params.intake.sellingPricePaise,
          mrpPaise: params.intake.mrpPaise,
          gstPercent: params.gstPercent,
          hsnCode: '30049099',
          taxCategory: params.gstPercent === 0 ? 'exempt' : 'taxable',
          isScheduleH: Boolean(params.isScheduleH),
          lowStockThreshold: Math.max(0, Math.round(params.lowStockThreshold || 0)),
          status: 'active',
          source: 'catalogue',
          verified: true,
          verifiedByUid: currentUser?.uid || 'demo',
          verifiedAt: now,
          createdAt: now,
          updatedAt: now,
          createdByUid: currentUser?.uid || 'demo',
        };
        setDemoProducts((prev) => [newProduct, ...prev]);

        if (params.identity.barcodes.length > 0) {
          setDemoBarcodes((prev) => {
            const existingSet = new Set(prev.map((b) => `${b.pharmacyId}_${b.barcode}`));
            const additions: ProductBarcode[] = [];
            for (const bc of params.identity.barcodes) {
              const id = `${currentPharmacy.pharmacyId}_${bc}`;
              if (!existingSet.has(id)) {
                additions.push({
                  id,
                  pharmacyId: currentPharmacy.pharmacyId,
                  productId,
                  barcode: bc,
                  symbology: bc.length === 14 ? 'GS1_GTIN14' : 'EAN_13',
                  source: 'catalogue',
                  verified: true,
                  verifiedByUid: currentUser?.uid || 'demo',
                  verifiedAt: now,
                });
              }
            }
            return [...prev, ...additions];
          });
        }
      }

      const batchKey = buildNormalizedBatchKey(params.intake.batchNumber, params.intake.expiryDate);
      const batchId = `${currentPharmacy.pharmacyId}_${productId}_${batchKey}_${Date.now().toString(36)}`;
      const movementId = `mov_${makeIdempKey('cat')}`;
      const newBatch: Batch = {
        batchId,
        batchKey,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId ?? null,
        productId,
        batchNumber: params.intake.batchNumber,
        expiryDate: params.intake.expiryDate,
        quantityOnHand: params.intake.quantity,
        purchasePricePaise: params.intake.purchasePricePaise,
        sellingPricePaise: params.intake.sellingPricePaise,
        mrpPaise: params.intake.mrpPaise,
        supplierName: params.supplierName.trim() || 'Direct Entry',
        purchaseId: null,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      setDemoBatches((prev) => [newBatch, ...prev]);
      setDemoMovements((prev) => [
        {
          id: movementId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          batchId,
          productId,
          type: 'purchase_in',
          quantityDelta: params.intake.quantity,
          balanceAfter: params.intake.quantity,
          referenceType: 'manual',
          referenceId: batchId,
          reason: reusedProduct ? 'Added batch from catalogue' : 'Initial batch from catalogue',
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        },
        ...prev,
      ]);
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${makeIdempKey('cat')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || 'demo',
          action: 'catalogue_batch_added',
          entityType: 'batch',
          entityId: batchId,
          before: null,
          after: {
            productId,
            batchNumber: params.intake.batchNumber,
            expiryDate: params.intake.expiryDate,
            quantityOnHand: params.intake.quantity,
            purchasePricePaise: params.intake.purchasePricePaise,
            sellingPricePaise: params.intake.sellingPricePaise,
            mrpPaise: params.intake.mrpPaise,
            reusedProduct,
          },
          reason: reusedProduct ? 'Duplicate medicine prevented; added new batch' : 'Catalogue intake',
          createdAt: now,
        },
        ...prev,
      ]);

      return { productId, batchId, movementId, reusedProduct };
    }

    return trackMutation(() =>
      saveCatalogueInventoryRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId ?? null,
        existingProductId: matchedExisting?.productId ?? null,
        identity: params.identity,
        intake: params.intake,
        gstPercent: params.gstPercent,
        lowStockThreshold: params.lowStockThreshold,
        isScheduleH: params.isScheduleH,
        supplierName: params.supplierName,
      })
    );
  };

  const updateProductPrices = async (params: {
    productId: string;
    sellingPricePaise: number;
    mrpPaise: number;
    gstPercent: 0 | 5 | 12 | 18;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const validation = validateProtectedPriceUpdate({
      role: currentRole,
      sellingPricePaise: params.sellingPricePaise,
      mrpPaise: params.mrpPaise,
    });
    if (!validation.ok) throw new Error(validation.error);

    const activeList = isDemoMode ? demoProducts : products;
    const existing = activeList.find(
      (p) => p.productId === params.productId && p.pharmacyId === currentPharmacy.pharmacyId
    );
    if (!existing) throw new Error('Product not found in this pharmacy.');

    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoProducts((prev) =>
        prev.map((p) =>
          p.productId === params.productId
            ? {
                ...p,
                mrpPaise: validation.value.mrpPaise,
                sellingPricePaise: validation.value.sellingPricePaise,
                gstPercent: params.gstPercent,
                updatedAt: now,
              }
            : p
        )
      );
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${makeIdempKey('price')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || 'demo',
          action: 'product_price_updated',
          entityType: 'product',
          entityId: params.productId,
          before: {
            mrpPaise: existing.mrpPaise,
            sellingPricePaise: existing.sellingPricePaise ?? existing.mrpPaise,
            gstPercent: existing.gstPercent,
          },
          after: {
            mrpPaise: validation.value.mrpPaise,
            sellingPricePaise: validation.value.sellingPricePaise,
            gstPercent: params.gstPercent,
          },
          reason: 'Owner updated product selling price / MRP',
          createdAt: now,
        },
        ...prev,
      ]);
      return;
    }

    await trackMutation(() =>
      updateProductPricesRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        productId: params.productId,
        prev: {
          mrpPaise: existing.mrpPaise,
          sellingPricePaise: existing.sellingPricePaise,
          gstPercent: existing.gstPercent,
        },
        next: {
          mrpPaise: validation.value.mrpPaise,
          sellingPricePaise: validation.value.sellingPricePaise,
          gstPercent: params.gstPercent,
        },
      })
    );
  };

  const updateBatchPrices = async (params: {
    batchId: string;
    sellingPricePaise: number;
    mrpPaise: number;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const validation = validateProtectedPriceUpdate({
      role: currentRole,
      sellingPricePaise: params.sellingPricePaise,
      mrpPaise: params.mrpPaise,
    });
    if (!validation.ok) throw new Error(validation.error);

    const activeBatches = isDemoMode ? demoBatches : batches;
    const existing = activeBatches.find(
      (b) => b.batchId === params.batchId && b.pharmacyId === currentPharmacy.pharmacyId
    );
    if (!existing) throw new Error('Batch not found in this pharmacy.');

    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoBatches((prev) =>
        prev.map((b) =>
          b.batchId === params.batchId
            ? {
                ...b,
                sellingPricePaise: validation.value.sellingPricePaise,
                mrpPaise: validation.value.mrpPaise,
                updatedAt: now,
              }
            : b
        )
      );
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${makeIdempKey('bprice')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || 'demo',
          action: 'batch_price_updated',
          entityType: 'batch',
          entityId: params.batchId,
          before: {
            sellingPricePaise: existing.sellingPricePaise,
            mrpPaise: existing.mrpPaise ?? existing.sellingPricePaise,
          },
          after: {
            sellingPricePaise: validation.value.sellingPricePaise,
            mrpPaise: validation.value.mrpPaise,
          },
          reason: 'Owner updated batch selling price / MRP',
          createdAt: now,
        },
        ...prev,
      ]);
      return;
    }

    await trackMutation(() =>
      updateBatchPricesRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        batchId: params.batchId,
        prev: {
          sellingPricePaise: existing.sellingPricePaise,
          mrpPaise: existing.mrpPaise,
        },
        next: {
          sellingPricePaise: validation.value.sellingPricePaise,
          mrpPaise: validation.value.mrpPaise,
        },
      })
    );
  };

  const confirmProductPackaging = async (params: {
    productId: string;
    baseUnit: string;
    packagingUnits: PackagingUnitConfig[];
    minStockUnits?: number;
    maxStockUnits?: number;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const defaultSale =
        params.packagingUnits.find((u) => u.isDefaultSaleUnit) || params.packagingUnits[0];
      const now = new Date().toISOString();
      setDemoProducts((prev) =>
        prev.map((p) =>
          p.productId === params.productId
            ? {
                ...p,
                baseUnit: params.baseUnit.trim().toLowerCase(),
                packagingUnits: params.packagingUnits,
                unitsPerPack: defaultSale ? defaultSale.unitsPerPackaging : p.unitsPerPack,
                packConfigConfirmed: true,
                packConfirmedByUid: currentUser?.uid || 'demo',
                packConfirmedAt: now,
                ...(params.minStockUnits !== undefined
                  ? { minStockUnits: params.minStockUnits, lowStockThreshold: params.minStockUnits }
                  : {}),
                ...(params.maxStockUnits !== undefined ? { maxStockUnits: params.maxStockUnits } : {}),
                updatedAt: now,
              }
            : p
        )
      );
      return;
    }
    await trackMutation(() => {
      assertCanMutateOperation('write_inventory');
      return confirmProductPackagingRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
      });
    });
  };

  const archiveProduct = async (productId: string) => {
    const activeProducts = isDemoMode ? demoProducts : products;
    const target = activeProducts.find((p) => p.productId === productId);
    if (!target) throw new Error('Product not found');
    await upsertProduct({ ...target, status: 'archived' });
  };

  const activeEffectiveSettings = isDemoMode ? demoSettings : pharmacySettings;
  const generalCategories = useMemo(
    () => resolveGeneralCategories(activeEffectiveSettings),
    [activeEffectiveSettings]
  );

  const activeGeneralItems = isDemoMode ? demoGeneralItems : generalItems;
  const activeGeneralItemMovements = isDemoMode ? demoGeneralItemMovements : generalItemMovements;
  const activeGeneralItemReturns = isDemoMode ? demoGeneralItemReturns : generalItemReturns;
  const legacyGeneralProducts = useMemo(
    () =>
      findUnmigratedLegacyGeneralProducts(
        isDemoMode ? demoProducts : products,
        activeGeneralItems
      ),
    [isDemoMode, demoProducts, products, activeGeneralItems]
  );

  const createGeneralItem: PharmacyContextType['createGeneralItem'] = async (params) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (!canPerformGeneralItemAction(currentRole, 'create')) {
      throw new Error('Only active members of this pharmacy can add general retail items.');
    }

    const branchResolution = resolveGeneralItemBranchId({
      requestedBranchId: selectedBranchId ?? null,
      branches: isDemoMode ? demoBranches : branches,
      role: currentRole,
      enableBranches: activeEffectiveSettings?.enableBranches,
      membershipDefaultBranchId: activeMembership?.defaultBranchId ?? null,
      allowedBranchIds: activeMembership?.allowedBranchIds ?? null,
      pharmacyDefaultBranchId: activeEffectiveSettings?.defaultBranchId ?? null,
    });
    if (!branchResolution.ok) {
      throw new Error(branchResolution.error || 'Unable to verify an authorized branch for this pharmacy.');
    }
    const resolvedBranchId = branchResolution.branchId;

    // Enforce protected pricing even at the client boundary (Firestore Rules also enforce server-side)
    const enforcedPricingStatus = canSetGeneralItemPrice(currentRole)
      ? params.pricingStatus
      : 'pending_price';
    const safeSellingPricePaise = enforcedPricingStatus === 'configured' ? params.sellingPricePaise : null;
    const safeMrpPaise = enforcedPricingStatus === 'configured' ? params.mrpPaise : null;

    if (isDemoMode) {
      const itemId = buildGeneralItemId(currentPharmacy.pharmacyId, params.idempotencyKey);
      if (demoGeneralItems.some((g) => g.itemId === itemId)) {
        return { itemId, idempotentReplay: true };
      }
      if (
        params.barcode &&
        demoGeneralItems.some((g) => g.pharmacyId === currentPharmacy.pharmacyId && g.barcode === params.barcode)
      ) {
        throw new Error(`Barcode ${params.barcode} is already assigned to another general item.`);
      }
      if (
        params.skuLower &&
        demoGeneralItems.some((g) => g.pharmacyId === currentPharmacy.pharmacyId && g.skuLower === params.skuLower)
      ) {
        throw new Error(`SKU "${params.sku}" is already used in your pharmacy.`);
      }
      const now = new Date().toISOString();
      const newItem: GeneralItem = {
        itemId,
        idempotencyKey: params.idempotencyKey,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: resolvedBranchId,
        name: params.name.trim(),
        nameLower: params.name.trim().toLowerCase(),
        brand: params.brand,
        categoryId: params.categoryId,
        categoryName: params.categoryName,
        sku: params.sku,
        skuLower: params.skuLower,
        barcode: params.barcode,
        unit: params.unit,
        packSize: params.packSize,
        purchaseCostPaise: params.purchaseCostPaise,
        sellingPricePaise: safeSellingPricePaise,
        mrpPaise: safeMrpPaise,
        pricingStatus: enforcedPricingStatus,
        currentStockQty: Math.max(0, Math.trunc(params.initialQuantity)),
        reorderLevel: Math.max(0, Math.trunc(params.reorderLevel)),
        hsnCode: params.hsnCode,
        taxCategory: params.taxCategory,
        gstPercent: params.gstPercent,
        trackBatchExpiry: params.trackBatchExpiry,
        batchNumber: params.trackBatchExpiry ? params.batchNumber : null,
        expiryDate: params.trackBatchExpiry ? params.expiryDate : null,
        supplierName: params.supplierName,
        notes: params.notes,
        status: 'active',
        createdByUid: currentUser?.uid || 'demo',
        createdAt: now,
        updatedAt: now,
      };
      setDemoGeneralItems((prev) => [...prev, newItem].sort((a, b) => a.name.localeCompare(b.name)));
      return { itemId, idempotentReplay: false };
    }

    return trackMutation(() =>
      createGeneralItemDocRemote({
        ...params,
        pricingStatus: enforcedPricingStatus,
        sellingPricePaise: safeSellingPricePaise,
        mrpPaise: safeMrpPaise,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: resolvedBranchId,
      })
    );
  };

  const updateGeneralItem: PharmacyContextType['updateGeneralItem'] = async ({ itemId, patch }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (!canPerformGeneralItemAction(currentRole, 'edit_details')) {
      throw new Error('Only the pharmacy owner can edit general item details or prices.');
    }
    const prev = activeGeneralItems.find((g) => g.itemId === itemId);
    if (!prev) throw new Error('General item not found.');

    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoGeneralItems((list) =>
        list.map((g) =>
          g.itemId === itemId
            ? {
                ...g,
                ...patch,
                ...(patch.name !== undefined ? { nameLower: patch.name.trim().toLowerCase() } : {}),
                updatedAt: now,
              }
            : g
        )
      );
      return;
    }

    await trackMutation(() =>
      updateGeneralItemDocRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        itemId,
        prev,
        patch,
      })
    );
  };

  const setGeneralItemPricing: PharmacyContextType['setGeneralItemPricing'] = async (params) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (!canSetGeneralItemPrice(currentRole)) {
      throw new Error('Only the pharmacy owner can set or change protected selling prices and MRP.');
    }
    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoGeneralItems((list) =>
        list.map((g) =>
          g.itemId === params.itemId
            ? {
                ...g,
                sellingPricePaise: params.sellingPricePaise,
                mrpPaise: params.mrpPaise,
                gstPercent: params.gstPercent,
                pricingStatus: 'configured',
                updatedAt: now,
              }
            : g
        )
      );
      return;
    }
    await trackMutation(() =>
      setGeneralItemPricingDocRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
      })
    );
  };

  const setGeneralItemStatus = async (itemId: string, status: 'active' | 'archived') => {
    await updateGeneralItem({ itemId, patch: { status } });
  };

  const updateGeneralItemStock: PharmacyContextType['updateGeneralItemStock'] = async (params) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const action = params.mode === 'restock' ? 'add_stock' : 'adjust_stock';
    if (!canPerformGeneralItemAction(currentRole, action)) {
      throw new Error('Only the pharmacy owner can add or adjust general item stock.');
    }

    if (isDemoMode) {
      const target = demoGeneralItems.find((g) => g.itemId === params.itemId);
      if (!target) throw new Error('General item not found.');
      const previousQty = Math.max(0, target.currentStockQty);
      const balanceAfter =
        params.mode === 'restock'
          ? previousQty + Math.trunc(params.quantity)
          : Math.trunc(params.quantity);
      if (balanceAfter < 0 || balanceAfter > 1000000) {
        throw new Error('Stock quantity must be between 0 and 1,000,000.');
      }
      const delta = balanceAfter - previousQty;
      if (delta === 0) throw new Error('Stock quantity did not change.');
      const now = new Date().toISOString();
      const movementId = makeIdempKey('gim');
      setDemoGeneralItems((list) =>
        list.map((g) =>
          g.itemId === params.itemId
            ? {
                ...g,
                currentStockQty: balanceAfter,
                ...(params.batchNumber !== undefined && g.trackBatchExpiry
                  ? { batchNumber: params.batchNumber }
                  : {}),
                ...(params.expiryDate !== undefined && g.trackBatchExpiry
                  ? { expiryDate: params.expiryDate }
                  : {}),
                updatedAt: now,
              }
            : g
        )
      );
      setDemoGeneralItemMovements((prev) => [
        {
          movementId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: target.branchId,
          itemId: params.itemId,
          itemNameSnapshot: target.name,
          type: params.mode === 'restock' ? 'restock' : 'adjustment',
          quantityDelta: delta,
          balanceAfter,
          referenceId: null,
          reason: params.reason || (params.mode === 'restock' ? 'Stock replenished' : 'Stock adjusted'),
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        },
        ...prev,
      ]);
      return { movementId, previousQty, balanceAfter, delta };
    }

    return trackMutation(() =>
      updateGeneralItemStockDocRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
      })
    );
  };

  const createGeneralItemReturn: PharmacyContextType['createGeneralItemReturn'] = async (params) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const item = activeGeneralItems.find((g) => g.itemId === params.itemId);
    if (!item) throw new Error('General item not found.');

    if (isDemoMode) {
      const returnId = buildGeneralItemReturnId(currentPharmacy.pharmacyId, params.idempotencyKey);
      const existing = demoGeneralItemReturns.find((r) => r.returnId === returnId);
      if (existing) {
        return { returnId, totalPaise: existing.totalPaise, idempotentReplay: true };
      }
      const now = new Date().toISOString();
      const unitPricePaise = item.sellingPricePaise ?? 0;
      const totalPaise = unitPricePaise * params.quantity;
      const nextQty = Math.min(1000000, Math.max(0, item.currentStockQty) + params.quantity);
      setDemoGeneralItems((list) =>
        list.map((g) =>
          g.itemId === params.itemId ? { ...g, currentStockQty: nextQty, updatedAt: now } : g
        )
      );
      setDemoGeneralItemMovements((prev) => [
        {
          movementId: makeIdempKey('gim'),
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: item.branchId,
          itemId: params.itemId,
          itemNameSnapshot: item.name,
          type: 'sales_return_in',
          quantityDelta: params.quantity,
          balanceAfter: nextQty,
          referenceId: returnId,
          reason: params.reason,
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        },
        ...prev,
      ]);
      setDemoGeneralItemReturns((prev) => [
        {
          returnId,
          idempotencyKey: params.idempotencyKey,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: item.branchId,
          saleId: params.saleId,
          reason: params.reason,
          refundMode: params.refundMode,
          totalPaise,
          lines: [
            {
              itemId: item.itemId,
              itemNameSnapshot: item.name,
              quantity: params.quantity,
              unitPricePaise,
              lineTotalPaise: totalPaise,
            },
          ],
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        },
        ...prev,
      ]);
      return { returnId, totalPaise, idempotentReplay: false };
    }

    return trackMutation(() =>
      createGeneralItemReturnDocRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: item.branchId ?? selectedBranchId ?? null,
        idempotencyKey: params.idempotencyKey,
        saleId: params.saleId,
        reason: params.reason,
        refundMode: params.refundMode,
        lines: [{ itemId: params.itemId, quantity: params.quantity }],
      })
    );
  };

  const migrateLegacyGeneralItems = async (): Promise<{ migrated: number; skipped: number }> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (currentRole !== 'owner') {
      throw new Error('Only the pharmacy owner can migrate legacy general items.');
    }
    const candidates = legacyGeneralProducts.map((legacyProduct) =>
      mapLegacyProductToGeneralItem({
        legacyProduct,
        batches: isDemoMode ? demoBatches : batches,
        migratedByUid: currentUser?.uid || 'owner',
      })
    );
    if (candidates.length === 0) return { migrated: 0, skipped: 0 };

    if (isDemoMode) {
      setDemoGeneralItems((prev) => {
        const existingIds = new Set(prev.map((g) => g.itemId));
        const additions = candidates.filter((c) => !existingIds.has(c.itemId));
        return [...prev, ...additions].sort((a, b) => a.name.localeCompare(b.name));
      });
      return { migrated: candidates.length, skipped: 0 };
    }

    return trackMutation(() => migrateLegacyGeneralItemsDocRemote(candidates));
  };

  const saveGeneralCategories = async (categories: GeneralItemCategory[]) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (!canPerformGeneralItemAction(currentRole, 'manage_categories')) {
      throw new Error('Only the pharmacy owner can manage general item categories.');
    }
    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoSettings((prev) => ({
        ...prev,
        generalItemCategories: categories.map((c, i) => ({
          ...c,
          sortOrder: Number.isFinite(c.sortOrder) ? c.sortOrder : i + 1,
          updatedAt: now,
        })),
        updatedAt: now,
      }));
      setDemoAuditLogs((prev) => [
        {
          id: makeIdempKey('al'),
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || 'demo',
          action: 'general_categories_updated',
          entityType: 'category',
          entityId: currentPharmacy.pharmacyId,
          before: null,
          after: { categoryCount: categories.length },
          createdAt: now,
        },
        ...prev,
      ]);
      return;
    }

    await trackMutation(() =>
      saveGeneralCategoriesRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        categories,
      })
    );
  };

  const linkBarcode = async (
    productId: string,
    barcode: string,
    symbology: string = 'EAN_13'
  ) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const cleanBarcode = barcode.replace(/[\s-]/g, '').trim();
    if (isDemoMode) {
      const now = new Date().toISOString();
      setDemoBarcodes((prev) => [
        ...prev.filter((b) => b.barcode !== cleanBarcode),
        {
          id: `${currentPharmacy.pharmacyId}_${cleanBarcode}`,
          pharmacyId: currentPharmacy.pharmacyId,
          productId,
          barcode: cleanBarcode,
          symbology,
          source: 'user_scan',
          verified: true,
          verifiedByUid: currentUser?.uid || 'demo',
          verifiedAt: now,
        },
      ]);
      return;
    }

    await trackMutation(() =>
      linkBarcodeRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        productId,
        barcode: cleanBarcode,
        symbology,
        source: 'user_scan',
      })
    );
  };

  const lookupBarcode = async (barcode: string) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const parsed = parseGs1Barcode(barcode);
    const clean = barcode.replace(/[\s-]/g, '').trim();
    const candidates = new Set<string>([parsed.gtin, parsed.gtin13, clean].filter(Boolean));
    for (const c of Array.from(candidates)) {
      if (/^\d{14}$/.test(c) && c.startsWith('0')) candidates.add(c.slice(1));
      if (/^\d{13}$/.test(c)) candidates.add(`0${c}`);
    }

    const activeBarcodes = isDemoMode ? demoBarcodes : productBarcodes;
    const mapping = activeBarcodes.find(
      (b) => b.pharmacyId === currentPharmacy.pharmacyId && candidates.has(b.barcode) && b.verified
    );
    if (mapping) {
      return { found: true, source: 'pharmacy_catalogue', productId: mapping.productId };
    }

    const starterHit = findStarterMedicineByBarcode(barcode);
    if (starterHit) {
      return {
        found: true,
        source: 'starter_catalogue',
        name: starterHit.brandName,
        brand: starterHit.manufacturer,
        quantity: starterHit.packSize,
      };
    }

    try {
      const lookupCode = parsed.gtin13 || parsed.gtin || clean;
      const res = await apiFetch('/api/lookupBarcode', {
        method: 'POST',
        body: JSON.stringify({
          barcode: lookupCode,
          pharmacyId: currentPharmacy.pharmacyId,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.found) return json;
      }
    } catch {
      // Fall through to Cloud Function lookupBarcode
    }

    if (!isDemoMode && /^\d{8,14}$/.test(parsed.gtin13 || parsed.gtin || clean)) {
      try {
        const cfRes = await lookupBarcodeRemote({
          pharmacyId: currentPharmacy.pharmacyId,
          barcode: parsed.gtin13 || parsed.gtin || clean,
        });
        return cfRes as any;
      } catch {
        // Ignore fallback failure
      }
    }

    return { found: false, notFound: true };
  };

  const savePurchaseDraft = async (purchase: Partial<Purchase>): Promise<string> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (!purchase.lines || purchase.lines.length === 0) {
      throw new Error('Purchase must contain at least one item line');
    }

    if (isDemoMode) {
      const id = purchase.purchaseId || `pur_${Date.now()}`;
      const existingPur = demoPurchases.find((p) => p.purchaseId === id);
      if (existingPur?.status === 'posted') {
        throw new Error('Cannot edit an already posted purchase.');
      }
      const linkedSupplier = purchase.supplierId
        ? demoSuppliers.find((s) => s.supplierId === purchase.supplierId) || null
        : null;
      if (purchase.supplierId && !linkedSupplier) {
        throw new Error('Selected supplier not found.');
      }
      if (linkedSupplier?.status === 'archived') {
        throw new Error(`Supplier ${linkedSupplier.name} is archived.`);
      }

      const now = new Date().toISOString();
      const supplyType = purchase.supplyType ?? 'intra_state';
      const headerTaxMode = purchase.taxMode ?? 'exclusive';
      const resolvedGstin = purchase.supplierGstin ?? linkedSupplier?.gstin ?? null;

      const summary = computePurchaseSummary({
        lines: purchase.lines.map((l) => ({
          quantity: l.quantity,
          freeQuantity: l.freeQuantity ?? 0,
          purchasePricePaise: l.purchasePricePaise,
          discountPaise: l.discountPaise ?? 0,
          gstPercent: l.gstPercent ?? 0,
          taxMode: l.taxMode ?? headerTaxMode,
        })),
        invoiceDiscountPaise: purchase.invoiceDiscountPaise ?? 0,
        supplyType,
        itcEligibility: purchase.itcEligibility,
        hasSupplierGstin: Boolean(resolvedGstin),
      });

      const computedLines = purchase.lines.map((l, idx) => {
        const calc = summary.lines[idx];
        return {
          ...l,
          freeQuantity: calc.freeQuantity,
          discountPaise: calc.discountPaise,
          gstPercent: calc.gstPercent,
          taxMode: l.taxMode ?? headerTaxMode,
          taxablePaise: calc.taxablePaise,
          gstPaise: calc.gstPaise,
          cgstPaise: calc.cgstPaise,
          sgstPaise: calc.sgstPaise,
          igstPaise: calc.igstPaise,
          effectiveUnitCostPaise: calc.effectiveUnitCostPaise,
          lineTotalPaise: calc.lineTotalPaise,
        };
      });

      let poNumber = existingPur?.poNumber || purchase.poNumber || '';
      if (!poNumber) {
        const poSeq = demoPharmacy.nextPurchaseOrderSeq ?? 1;
        poNumber = `${demoPharmacy.invoicePrefix}/PO/${getFinancialYear()}/${String(poSeq).padStart(5, '0')}`;
        setDemoPharmacy((prev) => ({ ...prev, nextPurchaseOrderSeq: poSeq + 1 }));
      }

      const invoiceDate = purchase.purchaseDate || getKolkataDateString();
      const termsDays = purchase.paymentTermsDays ?? linkedSupplier?.paymentTermsDays ?? 0;
      const dueDate = purchase.dueDate || computeKolkataDueDate(invoiceDate, termsDays);

      const draft: Purchase = {
        purchaseId: id,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: purchase.branchId ?? selectedBranchId ?? null,
        supplierId: purchase.supplierId ?? null,
        supplierName: linkedSupplier?.name || purchase.supplierName || '',
        supplierGstin: resolvedGstin,
        poNumber,
        grnNumber: null,
        supplierInvoiceNo: purchase.supplierInvoiceNo || '',
        purchaseDate: invoiceDate,
        dueDate,
        paymentTermsDays: termsDays,
        supplyType,
        taxMode: headerTaxMode,
        taxablePaise: summary.taxablePaise,
        discountPaise: summary.totalDiscountPaise,
        invoiceDiscountPaise: summary.invoiceDiscountPaise,
        gstPaise: summary.gstPaise,
        cgstPaise: summary.cgstPaise,
        sgstPaise: summary.sgstPaise,
        igstPaise: summary.igstPaise,
        itcEligibility: summary.itcEligibilityEffective,
        itcEligiblePaise: summary.itcEligiblePaise,
        notes: purchase.notes ?? null,
        status: 'draft',
        idempotencyKey: purchase.idempotencyKey || makeIdempKey('pur'),
        totalPaise: summary.totalPaise,
        lines: computedLines,
        createdAt: existingPur?.createdAt || now,
        updatedAt: now,
        createdByUid: existingPur?.createdByUid || currentUser?.uid || 'demo',
      };
      setDemoPurchases((prev) => [draft, ...prev.filter((p) => p.purchaseId !== id)]);
      return id;
    }

    const res = await trackMutation(() =>
      savePurchaseDraftRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        purchaseId: purchase.purchaseId,
        branchId: purchase.branchId ?? selectedBranchId ?? null,
        supplierId: purchase.supplierId ?? null,
        supplierName: purchase.supplierName || 'Wholesale Supplier',
        supplierGstin: purchase.supplierGstin ?? null,
        supplierInvoiceNo: purchase.supplierInvoiceNo || `INV-${Date.now()}`,
        purchaseDate: purchase.purchaseDate || getKolkataDateString(),
        dueDate: purchase.dueDate ?? null,
        paymentTermsDays: purchase.paymentTermsDays,
        supplyType: purchase.supplyType,
        itcEligibility: purchase.itcEligibility,
        taxMode: purchase.taxMode,
        invoiceDiscountPaise: purchase.invoiceDiscountPaise,
        notes: purchase.notes ?? null,
        idempotencyKey: purchase.idempotencyKey || makeIdempKey('pur'),
        lines: purchase.lines!.map((l) => ({
          productId: l.productId,
          productNameSnapshot: l.productNameSnapshot,
          batchNumber: l.batchNumber,
          mfgDate: l.mfgDate || null,
          expiryDate: l.expiryDate,
          quantity: l.quantity,
          freeQuantity: l.freeQuantity ?? 0,
          purchasePricePaise: l.purchasePricePaise,
          sellingPricePaise: l.sellingPricePaise,
          discountPaise: l.discountPaise ?? 0,
          gstPercent: ([0, 5, 12, 18].includes(Number(l.gstPercent))
            ? Number(l.gstPercent)
            : 0) as 0 | 5 | 12 | 18,
          ...(l.hsnCodeSnapshot !== undefined ? { hsnCodeSnapshot: l.hsnCodeSnapshot } : {}),
          ...(l.taxCategorySnapshot ? { taxCategorySnapshot: l.taxCategorySnapshot } : {}),
          taxMode: l.taxMode,
          ...(l.packUnit ? { packUnit: l.packUnit } : {}),
          ...(l.packQty !== undefined ? { packQty: l.packQty } : {}),
          ...(l.unitsPerPackSnapshot !== undefined
            ? { unitsPerPackSnapshot: l.unitsPerPackSnapshot }
            : {}),
        })),
      })
    );
    return res.purchaseId;
  };

  const postPurchase = async (
    purchaseData: Partial<Purchase>,
    optionsOrMerge?:
      | boolean
      | {
          mergeLines?: boolean;
          allowExpiredException?: boolean;
          expiredExceptionReason?: string;
          receivedDate?: string;
        }
  ): Promise<{ purchaseId: string; grnNumber?: string }> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const opts =
      typeof optionsOrMerge === 'boolean' ? { mergeLines: optionsOrMerge } : optionsOrMerge || {};
    const mergeLines = Boolean(opts.mergeLines);
    const allowExpiredException = Boolean(opts.allowExpiredException);
    const expiredExceptionReason = (opts.expiredExceptionReason || '').trim();

    if (isDemoMode) {
      const linkedSupplier = purchaseData.supplierId
        ? demoSuppliers.find((s) => s.supplierId === purchaseData.supplierId) || null
        : null;
      if (purchaseData.supplierId && !linkedSupplier) {
        throw new Error('Selected supplier not found.');
      }
      if (linkedSupplier?.status === 'archived') {
        throw new Error(`Supplier ${linkedSupplier.name} is archived and cannot receive new GRNs.`);
      }

      const expiredBatches = (purchaseData.lines || [])
        .filter((l) => isBatchExpired(l.expiryDate))
        .map((l) => l.batchNumber);
      if (expiredBatches.length > 0 && (!allowExpiredException || expiredExceptionReason.length < 5)) {
        throw new Error(
          `Batch ${expiredBatches.join(', ')} is already expired. Explicit pharmacy owner authorization and a reason (min 5 characters) are required.`
        );
      }

      // Check existing batches in the SAME branch before mutating state
      const targetBranchId = purchaseData.branchId ?? selectedBranchId ?? null;
      const defaultBrId = demoSettings.defaultBranchId ?? null;
      for (const l of purchaseData.lines || []) {
        const cleanBatchNo = l.batchNumber.trim();
        const existing = demoBatches.find(
          (b) =>
            b.pharmacyId === currentPharmacy.pharmacyId &&
            b.productId === l.productId &&
            b.batchNumber.trim().toUpperCase() === cleanBatchNo.toUpperCase() &&
            doesRecordMatchBranch(b.branchId, targetBranchId, defaultBrId)
        );
        if (existing && !mergeLines) {
          throw new Error(`batch_exists:${cleanBatchNo}`);
        }
        if (existing && existing.status !== 'active') {
          throw new Error(`Batch ${cleanBatchNo} is ${existing.status} and cannot be merged.`);
        }
      }

      const id = await savePurchaseDraft(purchaseData);
      const now = new Date().toISOString();
      const receivedDate = opts.receivedDate || purchaseData.receivedDate || getKolkataDateString();
      const grnSeq = demoPharmacy.nextGrnSeq ?? 1;
      const grnNumber = `${demoPharmacy.invoicePrefix}/GRN/${getFinancialYear()}/${String(grnSeq).padStart(5, '0')}`;
      setDemoPharmacy((prev) => ({ ...prev, nextGrnSeq: grnSeq + 1 }));

      const supplyType = purchaseData.supplyType ?? 'intra_state';
      const headerTaxMode = purchaseData.taxMode ?? 'exclusive';
      const resolvedGstin = purchaseData.supplierGstin ?? linkedSupplier?.gstin ?? null;
      const summary = computePurchaseSummary({
        lines: (purchaseData.lines || []).map((l) => ({
          quantity: l.quantity,
          freeQuantity: l.freeQuantity ?? 0,
          purchasePricePaise: l.purchasePricePaise,
          discountPaise: l.discountPaise ?? 0,
          gstPercent: l.gstPercent ?? 0,
          taxMode: l.taxMode ?? headerTaxMode,
        })),
        invoiceDiscountPaise: purchaseData.invoiceDiscountPaise ?? 0,
        supplyType,
        itcEligibility: purchaseData.itcEligibility,
        hasSupplierGstin: Boolean(resolvedGstin),
      });

      const computedLines = (purchaseData.lines || []).map((l, idx) => {
        const calc = summary.lines[idx];
        return {
          ...l,
          freeQuantity: calc.freeQuantity,
          discountPaise: calc.discountPaise,
          gstPercent: calc.gstPercent,
          taxMode: l.taxMode ?? headerTaxMode,
          taxablePaise: calc.taxablePaise,
          gstPaise: calc.gstPaise,
          cgstPaise: calc.cgstPaise,
          sgstPaise: calc.sgstPaise,
          igstPaise: calc.igstPaise,
          effectiveUnitCostPaise: calc.effectiveUnitCostPaise,
          lineTotalPaise: calc.lineTotalPaise,
        };
      });

      const invoiceDate = purchaseData.purchaseDate || receivedDate;
      const termsDays = purchaseData.paymentTermsDays ?? linkedSupplier?.paymentTermsDays ?? 0;
      const dueDate = purchaseData.dueDate || computeKolkataDueDate(invoiceDate, termsDays);

      setDemoPurchases((prev) =>
        prev.map((p) =>
          p.purchaseId === id
            ? {
                ...p,
                status: 'posted',
                grnNumber,
                receivedDate,
                dueDate,
                paymentTermsDays: termsDays,
                totalPaise: summary.totalPaise,
                taxablePaise: summary.taxablePaise,
                gstPaise: summary.gstPaise,
                cgstPaise: summary.cgstPaise,
                sgstPaise: summary.sgstPaise,
                igstPaise: summary.igstPaise,
                itcEligibility: summary.itcEligibilityEffective,
                itcEligiblePaise: summary.itcEligiblePaise,
                lines: computedLines,
                expiredExceptionReason: expiredBatches.length > 0 ? expiredExceptionReason : null,
                postedAt: now,
                updatedAt: now,
              }
            : p
        )
      );

      const newMovements: StockMovement[] = [];
      const runningBalances = new Map<string, number>();
      for (const b of demoBatches) {
        runningBalances.set(b.batchId, b.quantityOnHand);
      }

      const nextBatches = [...demoBatches];
      computedLines.forEach((l) => {
        const cleanBatchNo = l.batchNumber.trim();
        const existingIdx = nextBatches.findIndex(
          (b) =>
            b.pharmacyId === currentPharmacy.pharmacyId &&
            b.productId === l.productId &&
            b.batchNumber.trim().toUpperCase() === cleanBatchNo.toUpperCase() &&
            doesRecordMatchBranch(b.branchId, targetBranchId, defaultBrId)
        );
        const existingBatch = existingIdx >= 0 ? nextBatches[existingIdx] : null;
        const batchId = existingBatch
          ? existingBatch.batchId
          : `batch_demo_${targetBranchId || 'main'}_${l.productId}_${cleanBatchNo}`;
        const prevQty = runningBalances.get(batchId) ?? 0;
        const physicalIn = l.quantity + (l.freeQuantity ?? 0);
        const nextQty = prevQty + physicalIn;
        runningBalances.set(batchId, nextQty);

        const prevValuation = existingBatch && prevQty > 0 ? prevQty * existingBatch.purchasePricePaise : 0;
        const weightedCost =
          nextQty > 0 ? roundHalfUp((prevValuation + (l.taxablePaise ?? 0)) / nextQty) : l.purchasePricePaise;

        const updatedBatch: Batch = {
          batchId,
          batchKey: cleanBatchNo.toUpperCase(),
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: targetBranchId,
          productId: l.productId,
          batchNumber: cleanBatchNo,
          mfgDate: l.mfgDate || existingBatch?.mfgDate || null,
          expiryDate: l.expiryDate,
          quantityOnHand: nextQty,
          purchasePricePaise: weightedCost,
          sellingPricePaise: l.sellingPricePaise,
          supplierName: linkedSupplier?.name || purchaseData.supplierName || '',
          supplierId: purchaseData.supplierId ?? null,
          purchaseId: id,
          status: 'active',
          createdAt: existingBatch?.createdAt || now,
          updatedAt: now,
        };
        if (existingIdx >= 0) {
          nextBatches[existingIdx] = updatedBatch;
        } else {
          nextBatches.push(updatedBatch);
        }

        newMovements.push({
          id: `sm_${makeIdempKey('pur')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: targetBranchId,
          batchId,
          productId: l.productId,
          type: 'purchase_in',
          quantityDelta: physicalIn,
          balanceAfter: nextQty,
          referenceType: 'purchase',
          referenceId: id,
          reason: expiredBatches.length > 0 ? expiredExceptionReason : null,
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        });
      });
      setDemoBatches(nextBatches);
      setDemoMovements((prev) => [...newMovements, ...prev]);

      if (linkedSupplier) {
        const nextPayable = linkedSupplier.payableBalancePaise + summary.totalPaise;
        setDemoSuppliers((prev) =>
          prev.map((s) =>
            s.supplierId === linkedSupplier.supplierId
              ? {
                  ...s,
                  payableBalancePaise: nextPayable,
                  totalPurchasedPaise: s.totalPurchasedPaise + summary.totalPaise,
                  lastPurchaseAt: now,
                  updatedAt: now,
                }
              : s
          )
        );
        setDemoSupplierLedger((prev) => [
          {
            entryId: `sl_${makeIdempKey('grn')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: targetBranchId,
            supplierId: linkedSupplier.supplierId,
            entryType: 'purchase_invoice',
            amountDeltaPaise: summary.totalPaise,
            balanceAfterPaise: nextPayable,
            referenceType: 'purchase',
            referenceId: id,
            referenceNumber: grnNumber,
            invoiceNumber: purchaseData.supplierInvoiceNo || null,
            dueDate,
            paymentMode: null,
            notes: `GRN ${grnNumber} (${purchaseData.supplierInvoiceNo || 'Invoice'})`,
            createdAt: now,
            createdByUid: currentUser?.uid || 'demo',
          },
          ...prev,
        ]);
      }

      return { purchaseId: id, grnNumber };
    }

    const idempotencyKey = purchaseData.idempotencyKey || makeIdempKey('pur');
    const purchaseId = await savePurchaseDraft({ ...purchaseData, idempotencyKey });
    const postRes = await trackMutation(() =>
      postPurchaseRemote({
        purchaseId,
        mergeLines,
        allowExpiredException,
        expiredExceptionReason: allowExpiredException ? expiredExceptionReason : undefined,
        receivedDate: opts.receivedDate,
        idempotencyKey,
      })
    );
    return { purchaseId: postRes.purchaseId, grnNumber: postRes.grnNumber };
  };

  const approveReorderDraftPos = async (params: {
    branchId?: string | null;
    items: Array<{
      productId: string;
      supplierId?: string | null;
      supplierName?: string;
      quantity: number;
      purchasePricePaise: number;
      notes?: string;
    }>;
  }): Promise<{ createdPurchaseIds: string[]; poNumbers: string[] }> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (params.items.length === 0) throw new Error('Select at least one item to generate a draft PO.');
    if (isDemoMode) {
      const grouped = new Map<string, typeof params.items>();
      for (const item of params.items) {
        const key = item.supplierId || `unassigned_${item.supplierName || 'Preferred'}`;
        const list = grouped.get(key) || [];
        list.push(item);
        grouped.set(key, list);
      }
      const createdPurchaseIds: string[] = [];
      const poNumbers: string[] = [];
      for (const [, groupItems] of grouped.entries()) {
        const supId = groupItems[0].supplierId || null;
        const sup = supId ? demoSuppliers.find((s) => s.supplierId === supId) : null;
        const supName = sup?.name || groupItems[0].supplierName || 'Preferred Supplier';
        const poId = await savePurchaseDraft({
          branchId: params.branchId ?? selectedBranchId ?? null,
          supplierId: supId,
          supplierName: supName,
          supplierGstin: sup?.gstin ?? null,
          supplierInvoiceNo: `REORDER-DRAFT-${Date.now().toString().slice(-4)}`,
          purchaseDate: getKolkataDateString(),
          paymentTermsDays: sup?.paymentTermsDays ?? 30,
          notes: `Owner-approved reorder suggestion (${groupItems.map((i) => i.notes).filter(Boolean).slice(0, 2).join('; ')})`,
          lines: groupItems.map((item) => {
            const prod = demoProducts.find((p) => p.productId === item.productId);
            return {
              productId: item.productId,
              productNameSnapshot: prod?.name || item.productId,
              batchNumber: 'PENDING-GRN',
              expiryDate: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
              quantity: item.quantity,
              freeQuantity: 0,
              purchasePricePaise: item.purchasePricePaise,
              sellingPricePaise: prod?.mrpPaise || item.purchasePricePaise,
              gstPercent: (prod?.gstPercent ?? 12) as 0 | 5 | 12 | 18,
              lineTotalPaise: item.quantity * item.purchasePricePaise,
            };
          }),
        });
        createdPurchaseIds.push(poId);
      }
      return { createdPurchaseIds, poNumbers };
    }
    const res = await trackMutation(() =>
      approveReorderDraftPosRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: params.branchId ?? selectedBranchId ?? null,
        idempotencyKey: makeIdempKey('reord'),
        items: params.items,
      })
    );
    return { createdPurchaseIds: res.createdPurchaseIds, poNumbers: res.poNumbers };
  };

  const postSale = async (params: {
    idempotencyKey: string;
    lines: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      packUnit?: string;
      packQty?: number;
      unitPriceOverride?: number;
      overrideReason?: string;
      hsnCodeSnapshot?: string | null;
      taxCategorySnapshot?: TaxCategory;
    }>;
    customerId?: string | null;
    customerName?: string | null;
    customerPhone?: string | null;
    customerGstin?: string | null;
    supplyType?: PurchaseSupplyType;
    placeOfSupplyState?: string | null;
    paymentMode: PaymentMode;
    paymentComponents?: PaymentComponent[];
    amountPaidPaise: number;
    discountPaise?: number;
    scheduleH?: ScheduleHPrescription | null;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');

    if (isDemoMode) {
      const now = new Date().toISOString();
      const saleId = `${currentPharmacy.pharmacyId}_${params.idempotencyKey}`;

      const linkedCustomer = params.customerId
        ? demoCustomers.find((c) => c.customerId === params.customerId) || null
        : null;
      if (params.customerId && !linkedCustomer) {
        throw new Error('Selected customer not found.');
      }
      if (linkedCustomer?.status === 'archived') {
        throw new Error('Cannot link a sale to an archived customer.');
      }

      const demoAllProducts = [...demoProducts, ...demoGeneralItems.map(generalItemToProductView)];
      const demoAllBatches = [...demoBatches, ...demoGeneralItems.map(generalItemToBatchView)];

      const requestedByBatch = new Map<string, number>();
      for (const l of params.lines) {
        const giId = getGeneralItemIdFromVirtualBatchId(l.batchId);
        if (giId) {
          const gi = demoGeneralItems.find((g) => g.itemId === giId);
          if (!gi) throw new Error('A general item in your cart no longer exists.');
          const sellCheck = canSellGeneralItemInPos(gi);
          if (!sellCheck.allowed) throw new Error(`${gi.name}: ${sellCheck.reason}`);
        }
        const prod = demoAllProducts.find((p) => p.productId === l.productId);
        if (l.packUnit && prod) {
          const cleanU = l.packUnit.trim().toLowerCase();
          const baseU = String(prod.baseUnit || 'unit').trim().toLowerCase();
          if (cleanU !== 'unit' && cleanU !== baseU && prod.packConfigConfirmed !== true) {
            throw new Error(
              `Pack configuration is unconfirmed for ${prod.name}. Confirm packaging conversions before selling by ${cleanU}.`
            );
          }
        }
        requestedByBatch.set(l.batchId, (requestedByBatch.get(l.batchId) || 0) + l.quantity);
      }
      for (const [bId, totalQty] of requestedByBatch.entries()) {
        const batch = demoAllBatches.find((b) => b.batchId === bId);
        if (
          batch &&
          selectedBranchId &&
          !isGeneralItemVirtualBatchId(bId) &&
          !doesRecordMatchBranch(batch.branchId, selectedBranchId, demoSettings.defaultBranchId)
        ) {
          throw new Error(`Batch ${batch.batchNumber} belongs to another branch.`);
        }
        if (!batch || batch.quantityOnHand < totalQty) {
          throw new Error(`Insufficient stock for batch ${batch?.batchNumber || bId}`);
        }
      }

      const todayIst = getKolkataDateString();
      const activeRules = getEffectiveTaxRules(demoSettings);
      const supplyType: PurchaseSupplyType =
        params.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
      const placeOfSupplyState =
        params.placeOfSupplyState ?? demoSettings.defaultSupplyState ?? demoPharmacy.state;

      const subtotalLines = params.lines.map((l, idx) => {
        const prod = demoAllProducts.find((p) => p.productId === l.productId)!;
        const batch = demoAllBatches.find((b) => b.batchId === l.batchId)!;
        const unitPrice = batch.sellingPricePaise;
        const resolvedRule = resolveApplicableTaxRule({
          product: prod,
          lineHsnCode: l.hsnCodeSnapshot,
          lineTaxCategory: l.taxCategorySnapshot,
          lineGstPercent: prod?.gstPercent,
          rules: activeRules,
          referenceDateIst: todayIst,
        });
        return {
          idx,
          prod,
          batch,
          l,
          unitPrice,
          rawSubtotal: unitPrice * l.quantity,
          hsnCode: resolvedRule.hsnCode,
          taxCategory: resolvedRule.taxCategory,
          gstPercent: resolvedRule.gstPercent,
        };
      });

      const subtotalPaise = subtotalLines.reduce((s, x) => s + x.rawSubtotal, 0);
      const discountPaise = params.discountPaise || 0;
      const allocated = allocateDiscount(
        subtotalLines.map((x) => ({
          id: String(x.idx),
          subtotalPaise: x.rawSubtotal,
          gstPercent: x.gstPercent,
        })),
        discountPaise
      );

      const linesOut = subtotalLines.map((x, i) => {
        const split = computeGstTaxSplit({
          grossInclusivePaise: allocated[i].discountedTotalPaise,
          gstPercent: x.gstPercent,
          taxCategory: x.taxCategory,
          supplyType,
        });
        return {
          productId: x.l.productId,
          productNameSnapshot: x.prod?.name || 'Item',
          strengthSnapshot: x.prod?.strength || '',
          batchId: x.l.batchId,
          batchNumberSnapshot: x.batch?.batchNumber || '',
          expiryDateSnapshot: x.batch?.expiryDate || now,
          quantity: x.l.quantity,
          ...(x.l.packUnit ? { packUnit: x.l.packUnit } : {}),
          ...(typeof x.l.packQty === 'number' ? { packQty: x.l.packQty } : {}),
          unitPricePaise: x.unitPrice,
          lineTotalPaise: allocated[i].discountedTotalPaise,
          gstPercent: x.gstPercent,
          gstPaise: split.gstPaise,
          hsnCodeSnapshot: x.hsnCode,
          taxCategorySnapshot: x.taxCategory,
          cgstPaise: split.cgstPaise,
          sgstPaise: split.sgstPaise,
          igstPaise: split.igstPaise,
          costPricePaiseSnapshot: x.batch?.purchasePricePaise || 0,
          productTypeSnapshot: (x.prod?.productType === 'general' ? 'general' : 'medicine') as 'medicine' | 'general',
          categoryIdSnapshot: x.prod?.categoryId ?? null,
          categoryNameSnapshot:
            x.prod?.productType === 'general'
              ? getCategoryDisplayName(
                  resolveGeneralCategories(demoSettings),
                  x.prod?.categoryId,
                  x.prod?.categoryName
                )
              : null,
          brandSnapshot: x.prod?.brand ?? null,
        };
      });

      const totalGstPaise = linesOut.reduce((s, x) => s + x.gstPaise, 0);
      const { finalTotalPaise: finalTotal, roundOffPaise } = computeRoundOff(
        subtotalPaise - discountPaise,
        Boolean(demoPharmacy.roundOffBill)
      );

      const rawComponents: PaymentComponent[] =
        params.paymentComponents && params.paymentComponents.length > 0
          ? params.paymentComponents
          : params.paymentMode === 'split'
            ? []
            : params.paymentMode === 'credit'
              ? [
                  ...(Math.min(finalTotal, params.amountPaidPaise) > 0
                    ? [{ mode: 'cash' as const, amountPaise: Math.min(finalTotal, params.amountPaidPaise) }]
                    : []),
                  ...(finalTotal - Math.min(finalTotal, params.amountPaidPaise) > 0
                    ? [{ mode: 'credit' as const, amountPaise: finalTotal - Math.min(finalTotal, params.amountPaidPaise) }]
                    : []),
                ]
              : [{ mode: params.paymentMode, amountPaise: params.amountPaidPaise }];

      const paymentSummary = reconcileSplitTenders(finalTotal, rawComponents);
      if (paymentSummary.creditDuePaise > 0) {
        if (demoSettings.udhaarEnabled === false) {
          throw new Error('Udhaar (credit sales) is disabled in Pharmacy Settings.');
        }
        if (demoSettings.allowNewCreditSales === false) {
          throw new Error('New credit sales are currently paused in Pharmacy Settings.');
        }
        if (!linkedCustomer) {
          throw new Error('An active customer profile must be selected for credit / Udhar sales.');
        }
        if (linkedCustomer.udhaarEnabled === false) {
          throw new Error(`Udhaar is disabled for customer "${linkedCustomer.name}".`);
        }
        const effectiveCreditLimit =
          typeof linkedCustomer.creditLimitPaise === 'number'
            ? linkedCustomer.creditLimitPaise
            : typeof demoSettings.defaultCreditLimitPaise === 'number'
              ? demoSettings.defaultCreditLimitPaise
              : null;
        if (
          effectiveCreditLimit !== null &&
          effectiveCreditLimit >= 0 &&
          linkedCustomer.creditBalancePaise + paymentSummary.creditDuePaise > effectiveCreditLimit
        ) {
          throw new Error(
            `Credit sale exceeds customer credit limit of ₹${(effectiveCreditLimit / 100).toFixed(2)}.`
          );
        }
      }
      const creditPeriodDays =
        paymentSummary.creditDuePaise > 0
          ? linkedCustomer?.creditPeriodDays ?? demoSettings.defaultCreditPeriodDays ?? 30
          : null;
      const creditDueDate =
        paymentSummary.creditDuePaise > 0 && creditPeriodDays !== null
          ? computeKolkataDueDate(now, creditPeriodDays)
          : null;

      const runningBalances = new Map<string, number>();
      for (const b of demoAllBatches) {
        runningBalances.set(b.batchId, b.quantityOnHand);
      }

      const seq = demoPharmacy.nextInvoiceSeq;
      const finYear = getFinancialYear();
      const invoiceNumber = `${demoPharmacy.invoicePrefix}/${finYear}/${String(seq).padStart(5, '0')}`;
      const shareToken = makeIdempKey('share');
      const shareExpiresAt = new Date(Date.now() + 30 * 86400000).toISOString();

      const saleMovements: StockMovement[] = [];
      const saleGiMovements: GeneralItemMovement[] = [];
      for (const l of params.lines) {
        const prevBal = runningBalances.get(l.batchId) ?? 0;
        const balAfter = Math.max(0, prevBal - l.quantity);
        runningBalances.set(l.batchId, balAfter);
        const giId = getGeneralItemIdFromVirtualBatchId(l.batchId);
        if (giId) {
          const gi = demoGeneralItems.find((g) => g.itemId === giId);
          saleGiMovements.push({
            movementId: `gim_${makeIdempKey('sale')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: gi?.branchId ?? selectedBranchId ?? null,
            itemId: giId,
            itemNameSnapshot: gi?.name || 'General Item',
            type: 'sale_out',
            quantityDelta: -l.quantity,
            balanceAfter: balAfter,
            referenceId: saleId,
            reason: 'POS sale',
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          });
        } else {
          saleMovements.push({
            id: `sm_${makeIdempKey('sale')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: selectedBranchId ?? null,
            batchId: l.batchId,
            productId: l.productId,
            type: 'sale_out',
            quantityDelta: -l.quantity,
            balanceAfter: balAfter,
            referenceType: 'sale',
            referenceId: saleId,
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          });
        }
      }

      setDemoSales((prev) => [
        {
          saleId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          customerId: params.customerId ?? null,
          invoiceNumber,
          financialYear: finYear,
          customerName: params.customerName || linkedCustomer?.name || null,
          customerPhone: params.customerPhone || linkedCustomer?.phone || null,
          customerGstin:
            (params.customerGstin && params.customerGstin.trim().toUpperCase()) ||
            linkedCustomer?.gstin ||
            null,
          supplyType,
          placeOfSupplyState,
          subtotalPaise,
          discountPaise,
          gstPaise: totalGstPaise,
          roundOffPaise,
          totalPaise: finalTotal,
          paymentMode: paymentSummary.paymentMode,
          paymentComponents: paymentSummary.paymentComponents,
          paymentStatus: paymentSummary.paymentStatus,
          collectedPaise: paymentSummary.collectedPaise,
          creditDuePaise: paymentSummary.creditDuePaise,
          creditPaidPaise: 0,
          creditRemainingPaise: paymentSummary.creditDuePaise,
          creditDueDate,
          creditSettledAt: null,
          amountPaidPaise: paymentSummary.amountPaidPaise,
          changePaise: paymentSummary.changePaise,
          status: 'completed',
          shareToken,
          shareRevoked: false,
          shareExpiresAt,
          scheduleH: params.scheduleH || null,
          lines: linesOut,
          createdAt: now,
          updatedAt: now,
          createdByUid: currentUser?.uid || 'demo',
        },
        ...prev,
      ]);

      if (linkedCustomer) {
        const nextCredit = linkedCustomer.creditBalancePaise + paymentSummary.creditDuePaise;
        setDemoCustomers((prev) =>
          prev.map((c) =>
            c.customerId === linkedCustomer.customerId
              ? {
                  ...c,
                  totalSpentPaise: c.totalSpentPaise + finalTotal,
                  totalInvoicesCount: (c.totalInvoicesCount ?? 0) + 1,
                  lastPurchaseAt: now,
                  creditBalancePaise: nextCredit,
                  updatedAt: now,
                }
              : c
          )
        );
        if (paymentSummary.creditDuePaise > 0) {
          setDemoCustomerLedger((prev) => [
            {
              entryId: `cl_${makeIdempKey('sale')}`,
              pharmacyId: currentPharmacy.pharmacyId,
              branchId: selectedBranchId ?? null,
              customerId: linkedCustomer.customerId,
              entryType: 'sale_credit',
              amountDeltaPaise: paymentSummary.creditDuePaise,
              balanceAfterPaise: nextCredit,
              referenceType: 'sale',
              referenceId: saleId,
              referenceNumber: invoiceNumber,
              paymentMode: null,
              notes:
                paymentSummary.paymentMode === 'split'
                  ? 'Split-tender credit component'
                  : 'Credit sale',
              createdAt: now,
              createdByUid: currentUser?.uid || 'demo',
            },
            ...prev,
          ]);
        }
      }

      setDemoBatches((prev) =>
        prev.map((b) => {
          const sold = params.lines
            .filter((l) => l.batchId === b.batchId)
            .reduce((s, l) => s + l.quantity, 0);
          return sold > 0
            ? { ...b, quantityOnHand: Math.max(0, b.quantityOnHand - sold), updatedAt: now }
            : b;
        })
      );
      if (saleGiMovements.length > 0) {
        setDemoGeneralItems((prev) =>
          prev.map((g) => {
            const sold = params.lines
              .filter((l) => getGeneralItemIdFromVirtualBatchId(l.batchId) === g.itemId)
              .reduce((s, l) => s + l.quantity, 0);
            return sold > 0
              ? { ...g, currentStockQty: Math.max(0, g.currentStockQty - sold), updatedAt: now }
              : g;
          })
        );
        setDemoGeneralItemMovements((prev) => [...saleGiMovements, ...prev]);
      }
      if (saleMovements.length > 0) {
        setDemoMovements((prev) => [...saleMovements, ...prev]);
      }
      setDemoPharmacy((p) => ({ ...p, nextInvoiceSeq: seq + 1 }));
      return { saleId, invoiceNumber, totalPaise: finalTotal, shareToken };
    }

    return await trackMutation(() =>
      postSaleRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId ?? null,
        customerId: params.customerId ?? null,
        idempotencyKey: params.idempotencyKey,
        lines: params.lines.map((l) => ({
          productId: l.productId,
          batchId: l.batchId,
          quantity: l.quantity,
          ...(l.packUnit ? { packUnit: l.packUnit } : {}),
          ...(typeof l.packQty === 'number' ? { packQty: l.packQty } : {}),
          ...(l.hsnCodeSnapshot !== undefined ? { hsnCodeSnapshot: l.hsnCodeSnapshot } : {}),
          ...(l.taxCategorySnapshot ? { taxCategorySnapshot: l.taxCategorySnapshot } : {}),
        })),
        customerName: params.customerName ?? null,
        customerPhone: params.customerPhone ?? null,
        customerGstin: params.customerGstin ?? null,
        supplyType: params.supplyType ?? 'intra_state',
        placeOfSupplyState: params.placeOfSupplyState ?? null,
        paymentMode: params.paymentMode,
        paymentComponents: params.paymentComponents,
        amountPaidPaise: params.amountPaidPaise,
        discountPaise: params.discountPaise ?? 0,
        scheduleH: params.scheduleH ?? null,
      })
    );
  };

  const cancelSale = async (saleId: string, reason: string) => {
    if (isDemoMode) {
      const target = demoSales.find((s) => s.saleId === saleId);
      if (!target || target.status === 'cancelled') return;
      const now = new Date().toISOString();
      const restoredMovements: StockMovement[] = [];
      const runningBalances = new Map<string, number>();
      for (const b of demoBatches) {
        runningBalances.set(b.batchId, b.quantityOnHand);
      }

      setDemoBatches((prev) =>
        prev.map((b) => {
          const restored = target.lines
            .filter((l) => l.batchId === b.batchId)
            .reduce((s, l) => s + l.quantity, 0);
          if (restored <= 0) return b;
          const nextBal = b.quantityOnHand + restored;
          runningBalances.set(b.batchId, nextBal);
          return { ...b, quantityOnHand: nextBal, updatedAt: now };
        })
      );

      const restoredGeneralMovements: GeneralItemMovement[] = [];
      const runningGiBalances = new Map<string, number>();
      const giTotalsToRestore = new Map<string, number>();
      for (const g of demoGeneralItems) {
        runningGiBalances.set(g.itemId, Math.max(0, g.currentStockQty));
      }

      for (const l of target.lines) {
        const giId = getGeneralItemIdFromVirtualBatchId(l.batchId);
        if (giId) {
          const gi = demoGeneralItems.find((g) => g.itemId === giId);
          if (!gi) continue;
          const prevBal = runningGiBalances.get(giId) ?? Math.max(0, gi.currentStockQty);
          const nextBal = Math.min(1000000, prevBal + l.quantity);
          runningGiBalances.set(giId, nextBal);
          giTotalsToRestore.set(giId, (giTotalsToRestore.get(giId) || 0) + l.quantity);
          restoredGeneralMovements.push({
            movementId: `gim_${makeIdempKey('cancel')}`,
            pharmacyId: target.pharmacyId,
            branchId: gi.branchId ?? target.branchId ?? null,
            itemId: giId,
            itemNameSnapshot: gi.name,
            type: 'sale_cancel_in',
            quantityDelta: l.quantity,
            balanceAfter: nextBal,
            referenceId: saleId,
            reason,
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          });
          continue;
        }
        const batch = demoBatches.find((b) => b.batchId === l.batchId);
        if (!batch) continue;
        restoredMovements.push({
          id: `sm_${makeIdempKey('cancel')}`,
          pharmacyId: target.pharmacyId,
          branchId: target.branchId ?? null,
          batchId: l.batchId,
          productId: l.productId,
          type: 'sale_cancel_in',
          quantityDelta: l.quantity,
          balanceAfter: runningBalances.get(l.batchId) ?? batch.quantityOnHand + l.quantity,
          referenceType: 'sale_cancel',
          referenceId: saleId,
          reason,
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        });
      }
      if (giTotalsToRestore.size > 0) {
        setDemoGeneralItems((prev) =>
          prev.map((g) => {
            const restored = giTotalsToRestore.get(g.itemId) || 0;
            if (restored <= 0) return g;
            const nextBal = Math.min(1000000, Math.max(0, g.currentStockQty) + restored);
            return { ...g, currentStockQty: nextBal, updatedAt: now };
          })
        );
      }
      if (restoredGeneralMovements.length > 0) {
        setDemoGeneralItemMovements((prev) => [...restoredGeneralMovements, ...prev]);
      }

      setDemoSales((prev) =>
        prev.map((s) =>
          s.saleId === saleId
            ? {
                ...s,
                status: 'cancelled',
                paymentStatus: 'cancelled',
                cancelReason: reason,
                shareRevoked: true,
                cancelledAt: now,
                updatedAt: now,
              }
            : s
        )
      );
      if (target.customerId) {
        const linked = demoCustomers.find((c) => c.customerId === target.customerId);
        if (linked) {
          const creditAdded =
            typeof target.creditDuePaise === 'number'
              ? target.creditDuePaise
              : target.paymentMode === 'credit'
                ? Math.max(0, target.totalPaise - Math.min(target.totalPaise, target.amountPaidPaise))
                : 0;
          const reversal = Math.min(linked.creditBalancePaise, creditAdded);
          const nextCredit = Math.max(0, linked.creditBalancePaise - creditAdded);
          setDemoCustomers((prev) =>
            prev.map((c) =>
              c.customerId === linked.customerId
                ? {
                    ...c,
                    totalSpentPaise: Math.max(0, c.totalSpentPaise - target.totalPaise),
                    creditBalancePaise: nextCredit,
                    updatedAt: now,
                  }
                : c
            )
          );
          if (reversal > 0) {
            setDemoCustomerLedger((prev) => [
              {
                entryId: `cl_${makeIdempKey('cancel')}`,
                pharmacyId: target.pharmacyId,
                branchId: target.branchId ?? null,
                customerId: linked.customerId,
                entryType: 'sale_cancel_reversal',
                amountDeltaPaise: -reversal,
                balanceAfterPaise: nextCredit,
                referenceType: 'sale_cancel',
                referenceId: saleId,
                referenceNumber: target.invoiceNumber,
                paymentMode: null,
                notes: `Invoice cancelled: ${reason}`,
                createdAt: now,
                createdByUid: currentUser?.uid || 'demo',
              },
              ...prev,
            ]);
          }
        }
      }
      if (restoredMovements.length > 0) {
        setDemoMovements((prev) => [...restoredMovements, ...prev]);
      }
      return;
    }
    await trackMutation(() =>
      cancelSaleRemote({
        saleId,
        reason,
        idempotencyKey: makeIdempKey('cancel'),
      })
    );
  };

  const changeBatchStatus = async (
    batchId: string,
    action: 'quarantine' | 'return' | 'write_off',
    reason?: string
  ) => {
    if (isDemoMode) {
      const target = demoBatches.find((b) => b.batchId === batchId);
      const now = new Date().toISOString();
      const nextStatus =
        action === 'write_off' ? 'written_off' : action === 'return' ? 'returned' : 'quarantined';
      const movementType =
        action === 'write_off' ? 'write_off' : action === 'return' ? 'return_out' : 'quarantine';
      const removedQty = target ? target.quantityOnHand : 0;

      setDemoBatches((prev) =>
        prev.map((b) => (b.batchId === batchId ? { ...b, status: nextStatus, quantityOnHand: 0, updatedAt: now } : b))
      );
      if (target && removedQty > 0) {
        setDemoMovements((prev) => [
          {
            id: `sm_${makeIdempKey('batch')}`,
            pharmacyId: target.pharmacyId,
            branchId: target.branchId ?? null,
            batchId: target.batchId,
            productId: target.productId,
            type: movementType,
            quantityDelta: -removedQty,
            balanceAfter: 0,
            referenceType: 'manual',
            referenceId: target.batchId,
            reason: reason || null,
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          },
          ...prev,
        ]);
      }
      return;
    }
    await trackMutation(() =>
      changeBatchStatusRemote({
        batchId,
        action,
        reason,
        idempotencyKey: makeIdempKey('batch'),
      })
    );
  };

  const adjustInventoryStock = async (params: {
    batchId: string;
    adjustedQuantity: number;
    expectedPreviousQuantity?: number;
    reason: InventoryAdjustmentReason;
    referenceDocument?: string;
    notes?: string | null;
    markBatchStatus?: BatchStatus;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const idempKey = makeIdempKey('adj');
    const resolvedRefDoc = resolveAdjustmentReferenceDocument({
      referenceDocument: params.referenceDocument,
      seed: idempKey,
    });
    if (isDemoMode) {
      const target = demoBatches.find((b) => b.batchId === params.batchId);
      if (!target) throw new Error('Batch not found.');
      const prod = demoProducts.find((p) => p.productId === target.productId);
      if (target.status === 'written_off' || target.status === 'returned') {
        throw new Error(`Batch ${target.batchNumber} is already ${target.status} and cannot be adjusted.`);
      }
      const val = validateInventoryAdjustmentRequest({
        previousQuantity: target.quantityOnHand,
        adjustedQuantity: params.adjustedQuantity,
        reason: params.reason,
        referenceDocument: resolvedRefDoc,
      });
      if (
        params.expectedPreviousQuantity !== undefined &&
        params.expectedPreviousQuantity !== target.quantityOnHand
      ) {
        throw new Error('Stock changed concurrently. Refresh and retry.');
      }

      const now = new Date().toISOString();
      const adjustmentId = `adj_${Date.now()}`;
      const movementId = `sm_${makeIdempKey('adj')}`;
      const nextStatus: BatchStatus =
        params.markBatchStatus ||
        (params.adjustedQuantity === 0 && params.reason === 'expired_stock'
          ? 'written_off'
          : params.adjustedQuantity === 0 && params.reason === 'supplier_return'
            ? 'returned'
            : target.status);

      setDemoBatches((prev) =>
        prev.map((b) =>
          b.batchId === target.batchId
            ? {
                ...b,
                quantityOnHand: params.adjustedQuantity,
                status: nextStatus,
                updatedAt: now,
              }
            : b
        )
      );
      setDemoMovements((prev) => [
        {
          id: movementId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: target.branchId ?? null,
          batchId: target.batchId,
          productId: target.productId,
          type: val.movementType,
          quantityDelta: val.quantityDelta,
          previousQuantity: target.quantityOnHand,
          balanceAfter: params.adjustedQuantity,
          referenceType: 'inventory_adjustment',
          referenceId: adjustmentId,
          referenceDocument: resolvedRefDoc,
          reason: `${params.reason}${params.notes ? `: ${params.notes.trim()}` : ''}`,
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        },
        ...prev,
      ]);
      setDemoAdjustments((prev) => [
        {
          adjustmentId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: target.branchId ?? null,
          productId: target.productId,
          productNameSnapshot: prod?.name || target.productId,
          batchId: target.batchId,
          batchNumberSnapshot: target.batchNumber,
          previousQuantity: target.quantityOnHand,
          adjustedQuantity: params.adjustedQuantity,
          quantityDelta: val.quantityDelta,
          reason: params.reason,
          referenceDocument: resolvedRefDoc,
          notes: params.notes?.trim() || null,
          movementId,
          adjustedByUid: currentUser?.uid || 'demo',
          createdAt: now,
        },
        ...prev,
      ]);
      return {
        adjustmentId,
        movementId,
        previousQuantity: target.quantityOnHand,
        adjustedQuantity: params.adjustedQuantity,
        quantityDelta: val.quantityDelta,
      };
    }

    return await trackMutation(() =>
      adjustInventoryStockRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
        referenceDocument: resolvedRefDoc,
        idempotencyKey: idempKey,
      })
    );
  };

  const createStockAdjustmentRequest = async (params: {
    batchId: string;
    requestedQuantity: number;
    reason: InventoryAdjustmentReason;
    notes?: string | null;
    markBatchStatus?: BatchStatus | null;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const idempotencyKey = makeIdempKey('adjreq');
    const defaultBranchId = pharmacySettings?.defaultBranchId || null;

    if (isDemoMode) {
      const target = demoBatches.find((b) => b.batchId === params.batchId);
      if (!target) throw new Error('Batch not found.');
      const prod = demoProducts.find((p) => p.productId === target.productId);
      const now = new Date().toISOString();
      const plan = computeCreateStockAdjustmentRequestPlan({
        pharmacyId: currentPharmacy.pharmacyId,
        idempotencyKey,
        reason: params.reason,
        requestedQuantity: params.requestedQuantity,
        notes: params.notes ?? null,
        markBatchStatus: params.markBatchStatus ?? null,
        requesterUid: currentUser?.uid || '',
        requesterEmail: currentUser?.email || '',
        requesterName: currentUser?.email || 'Pharmacy Owner',
        allowedBranchIds: activeMembership?.allowedBranchIds ?? null,
        selectedBranchId,
        defaultBranchId,
        isoNow: now,
        batch: {
          batchId: target.batchId,
          pharmacyId: target.pharmacyId,
          branchId: target.branchId ?? null,
          productId: target.productId,
          batchNumber: target.batchNumber,
          expiryDate: target.expiryDate,
          quantityOnHand: target.quantityOnHand,
          status: target.status,
        },
        productName: prod?.name || target.productId,
      });
      setDemoAdjustmentRequests((prev) => [
        {
          ...plan.documentData,
          createdAt: now,
          updatedAt: now,
        },
        ...prev,
      ]);
      return {
        requestId: plan.requestId,
        requestNumber: plan.requestNumber,
        currentQuantitySnapshot: plan.documentData.currentQuantitySnapshot,
        requestedQuantity: plan.documentData.requestedQuantity,
        quantityDelta: plan.quantityDelta,
        status: 'pending' as const,
      };
    }

    return await trackMutation(() => {
      assertCanMutateOperation('request_stock_adjustment');
      return createStockAdjustmentRequestRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        batchId: params.batchId,
        requestedQuantity: params.requestedQuantity,
        reason: params.reason,
        notes: params.notes ?? null,
        markBatchStatus: params.markBatchStatus ?? null,
        selectedBranchId,
        defaultBranchId: pharmacySettings?.defaultBranchId ?? null,
        idempotencyKey,
      });
    });
  };

  const approveStockAdjustmentRequest = async (params: { requestId: string }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const defaultBranchId = pharmacySettings?.defaultBranchId || null;

    if (isDemoMode) {
      const req = demoAdjustmentRequests.find((r) => r.requestId === params.requestId);
      if (!req) throw new Error('Stock adjustment request not found.');
      const batch = demoBatches.find((b) => b.batchId === req.batchId);
      if (!batch) throw new Error('Target batch not found.');
      const prod = demoProducts.find((p) => p.productId === batch.productId);
      const now = new Date().toISOString();
      const adjustmentId = `adj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const movementId = `sm_${makeIdempKey('adj')}`;
      const reviewerName = currentUser?.email || 'Pharmacy Owner';

      const plan = computeApproveStockAdjustmentRequestPlan({
        pharmacyId: currentPharmacy.pharmacyId,
        reviewerUid: currentUser?.uid || '',
        reviewerEmail: currentUser?.email || null,
        reviewerName,
        allowedBranchIds: activeMembership?.allowedBranchIds ?? null,
        selectedBranchId,
        defaultBranchId,
        adjustmentId,
        movementId,
        request: req,
        batch,
        productName: prod?.name || req.productNameSnapshot,
      });

      setDemoBatches((prev) =>
        prev.map((b) =>
          b.batchId === batch.batchId
            ? {
                ...b,
                quantityOnHand: plan.adjustedQuantity,
                status: plan.nextBatchStatus,
                updatedAt: now,
              }
            : b
        )
      );
      setDemoMovements((prev) => [
        {
          id: movementId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: plan.branchId,
          batchId: batch.batchId,
          productId: batch.productId,
          type: plan.movementType,
          quantityDelta: plan.quantityDelta,
          previousQuantity: plan.previousQuantity,
          balanceAfter: plan.adjustedQuantity,
          referenceType: 'inventory_adjustment',
          referenceId: adjustmentId,
          referenceDocument: plan.requestNumber,
          reason: plan.movementReason,
          createdByUid: currentUser?.uid || '',
          createdAt: now,
        },
        ...prev,
      ]);
      setDemoAdjustments((prev) => [
        {
          adjustmentId,
          requestId: plan.requestId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: plan.branchId,
          productId: batch.productId,
          productNameSnapshot: plan.productNameSnapshot,
          batchId: batch.batchId,
          batchNumberSnapshot: batch.batchNumber,
          previousQuantity: plan.previousQuantity,
          adjustedQuantity: plan.adjustedQuantity,
          quantityDelta: plan.quantityDelta,
          reason: req.reason,
          referenceDocument: plan.requestNumber,
          notes: req.notes ?? null,
          movementId,
          adjustedByUid: currentUser?.uid || '',
          createdAt: now,
        },
        ...prev,
      ]);
      setDemoAdjustmentRequests((prev) =>
        prev.map((r) =>
          r.requestId === req.requestId
            ? {
                ...r,
                status: 'approved',
                reviewedByUid: currentUser?.uid || '',
                reviewedByEmail: currentUser?.email || null,
                reviewedByName: reviewerName,
                reviewedAt: now,
                rejectionReason: null,
                approvedAdjustmentId: adjustmentId,
                approvedMovementId: movementId,
                updatedAt: now,
              }
            : r
        )
      );
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${Date.now()}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || '',
          action: 'inventory_adjustment_approved',
          entityType: 'adjustment_request',
          entityId: plan.requestId,
          before: { status: 'pending', quantityOnHand: plan.previousQuantity },
          after: { status: 'approved', quantityOnHand: plan.adjustedQuantity },
          reason: `${plan.requestNumber} · ${req.reason}`,
          createdAt: now,
        },
        ...prev,
      ]);

      return {
        requestId: plan.requestId,
        requestNumber: plan.requestNumber,
        adjustmentId,
        movementId,
        previousQuantity: plan.previousQuantity,
        adjustedQuantity: plan.adjustedQuantity,
        quantityDelta: plan.quantityDelta,
      };
    }

    return await trackMutation(() => {
      const targetReq = stockAdjustmentRequests.find((r) => r.requestId === params.requestId);
      assertCanMutateOperation('approve_stock_adjustment', targetReq?.branchId ?? null);
      return approveStockAdjustmentRequestRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        requestId: params.requestId,
        selectedBranchId,
        defaultBranchId: pharmacySettings?.defaultBranchId ?? null,
      });
    });
  };

  const rejectStockAdjustmentRequest = async (params: {
    requestId: string;
    rejectionReason: string;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const defaultBranchId = pharmacySettings?.defaultBranchId || null;

    if (isDemoMode) {
      const req = demoAdjustmentRequests.find((r) => r.requestId === params.requestId);
      if (!req) throw new Error('Stock adjustment request not found.');
      const plan = computeRejectStockAdjustmentRequestPlan({
        pharmacyId: currentPharmacy.pharmacyId,
        rejectionReason: params.rejectionReason,
        allowedBranchIds: activeMembership?.allowedBranchIds ?? null,
        selectedBranchId,
        defaultBranchId,
        request: req,
      });
      const now = new Date().toISOString();
      const reviewerName = currentUser?.email || 'Pharmacy Owner';

      setDemoAdjustmentRequests((prev) =>
        prev.map((r) =>
          r.requestId === req.requestId
            ? {
                ...r,
                status: 'rejected',
                rejectionReason: plan.cleanRejectionReason,
                reviewedByUid: currentUser?.uid || '',
                reviewedByEmail: currentUser?.email || null,
                reviewedByName: reviewerName,
                reviewedAt: now,
                updatedAt: now,
              }
            : r
        )
      );
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${Date.now()}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || '',
          action: 'inventory_adjustment_rejected',
          entityType: 'adjustment_request',
          entityId: plan.requestId,
          before: { status: 'pending' },
          after: { status: 'rejected', rejectionReason: plan.cleanRejectionReason },
          reason: plan.cleanRejectionReason,
          createdAt: now,
        },
        ...prev,
      ]);
      return {
        requestId: plan.requestId,
        status: 'rejected' as const,
        rejectionReason: plan.cleanRejectionReason,
      };
    }

    return await trackMutation(() => {
      const targetReq = stockAdjustmentRequests.find((r) => r.requestId === params.requestId);
      assertCanMutateOperation('reject_stock_adjustment', targetReq?.branchId ?? null);
      return rejectStockAdjustmentRequestRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        requestId: params.requestId,
        rejectionReason: params.rejectionReason,
        selectedBranchId,
        defaultBranchId: pharmacySettings?.defaultBranchId ?? null,
      });
    });
  };

  const dispatchStockTransfer = async (params: {
    sourceBranchId: string;
    destBranchId: string;
    dispatchNotes?: string | null;
    lines: Array<{ productId: string; sourceBatchId: string; quantity: number }>;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      if (params.sourceBranchId === params.destBranchId) {
        throw new Error('Source and destination branches must be different.');
      }
      const srcBr = demoBranches.find((b) => b.branchId === params.sourceBranchId);
      const dstBr = demoBranches.find((b) => b.branchId === params.destBranchId);
      if (!srcBr || !dstBr) throw new Error('Source or destination branch not found.');

      const now = new Date().toISOString();
      const transferId = `tr_${Date.now()}`;
      const seq = demoPharmacy.nextTransferSeq ?? 1;
      const transferNumber = `${demoPharmacy.invoicePrefix}/TRF/${getFinancialYear()}/${String(seq).padStart(5, '0')}`;
      setDemoPharmacy((p) => ({ ...p, nextTransferSeq: seq + 1 }));

      const batchBal = new Map(demoBatches.map((b) => [b.batchId, b.quantityOnHand]));
      const outMovements: StockMovement[] = [];
      const trLines = params.lines.map((l) => {
        const batch = demoBatches.find((b) => b.batchId === l.sourceBatchId);
        const prod = demoProducts.find((p) => p.productId === l.productId);
        if (!batch) throw new Error(`Batch ${l.sourceBatchId} not found.`);
        const curQty = batchBal.get(batch.batchId) ?? 0;
        if (l.quantity <= 0 || l.quantity > curQty) {
          throw new Error(`Insufficient stock in batch ${batch.batchNumber}.`);
        }
        const nextBal = curQty - l.quantity;
        batchBal.set(batch.batchId, nextBal);
        outMovements.push({
          id: `sm_${makeIdempKey('trout')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: params.sourceBranchId,
          batchId: batch.batchId,
          productId: l.productId,
          type: 'transfer_out',
          quantityDelta: -l.quantity,
          previousQuantity: curQty,
          balanceAfter: nextBal,
          referenceType: 'stock_transfer',
          referenceId: transferId,
          referenceDocument: transferNumber,
          reason: `Dispatched to ${dstBr.name}`,
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        });
        return {
          productId: l.productId,
          productNameSnapshot: prod?.name || l.productId,
          sourceBatchId: l.sourceBatchId,
          destBatchId: null,
          batchNumber: batch.batchNumber,
          expiryDate: batch.expiryDate,
          mfgDate: batch.mfgDate || null,
          quantity: l.quantity,
          purchasePricePaise: batch.purchasePricePaise,
          sellingPricePaise: batch.sellingPricePaise,
        };
      });

      setDemoBatches((prev) =>
        prev.map((b) =>
          batchBal.has(b.batchId) ? { ...b, quantityOnHand: batchBal.get(b.batchId)!, updatedAt: now } : b
        )
      );
      setDemoMovements((prev) => [...outMovements, ...prev]);
      setDemoTransfers((prev) => [
        {
          transferId,
          pharmacyId: currentPharmacy.pharmacyId,
          transferNumber,
          sourceBranchId: params.sourceBranchId,
          sourceBranchName: srcBr.name,
          destBranchId: params.destBranchId,
          destBranchName: dstBr.name,
          status: 'in_transit',
          dispatchNotes: params.dispatchNotes?.trim() || null,
          receiveNotes: null,
          cancelReason: null,
          lines: trLines,
          dispatchedAt: now,
          dispatchedByUid: currentUser?.uid || 'demo',
          receivedAt: null,
          receivedByUid: null,
          cancelledAt: null,
          cancelledByUid: null,
          idempotencyKey: makeIdempKey('trd'),
          createdAt: now,
          updatedAt: now,
        },
        ...prev,
      ]);
      return { transferId, transferNumber };
    }
    return await trackMutation(() =>
      dispatchStockTransferRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
        idempotencyKey: makeIdempKey('trd'),
      })
    );
  };

  const receiveStockTransfer = async (params: {
    transferId: string;
    receiveNotes?: string | null;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const tr = demoTransfers.find((t) => t.transferId === params.transferId);
      if (!tr) throw new Error('Transfer not found.');
      if (tr.status !== 'in_transit' && tr.status !== 'dispatched') {
        throw new Error(`Transfer ${tr.transferNumber} is already ${tr.status}.`);
      }

      const now = new Date().toISOString();
      const nextBatches = [...demoBatches];
      const inMovements: StockMovement[] = [];
      const updatedLines = tr.lines.map((line) => {
        const idx = nextBatches.findIndex(
          (b) =>
            b.pharmacyId === currentPharmacy.pharmacyId &&
            b.branchId === tr.destBranchId &&
            b.productId === line.productId &&
            b.batchNumber.trim().toUpperCase() === line.batchNumber.trim().toUpperCase()
        );
        if (idx >= 0) {
          const existing = nextBatches[idx];
          const nextQty = existing.quantityOnHand + line.quantity;
          nextBatches[idx] = { ...existing, quantityOnHand: nextQty, updatedAt: now };
          inMovements.push({
            id: `sm_${makeIdempKey('trin')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: tr.destBranchId,
            batchId: existing.batchId,
            productId: line.productId,
            type: 'transfer_in',
            quantityDelta: line.quantity,
            previousQuantity: existing.quantityOnHand,
            balanceAfter: nextQty,
            referenceType: 'stock_transfer',
            referenceId: tr.transferId,
            referenceDocument: tr.transferNumber,
            reason: `Received from ${tr.sourceBranchName}`,
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          });
          return { ...line, destBatchId: existing.batchId };
        } else {
          const destBatchId = `batch_tr_${tr.destBranchId}_${line.productId}_${line.batchNumber}`;
          nextBatches.push({
            batchId: destBatchId,
            batchKey: line.batchNumber.toUpperCase(),
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: tr.destBranchId,
            productId: line.productId,
            batchNumber: line.batchNumber,
            mfgDate: line.mfgDate ?? null,
            expiryDate: line.expiryDate,
            quantityOnHand: line.quantity,
            purchasePricePaise: line.purchasePricePaise,
            sellingPricePaise: line.sellingPricePaise,
            supplierName: `Transfer (${tr.sourceBranchName})`,
            purchaseId: tr.transferId,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          });
          inMovements.push({
            id: `sm_${makeIdempKey('trin')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: tr.destBranchId,
            batchId: destBatchId,
            productId: line.productId,
            type: 'transfer_in',
            quantityDelta: line.quantity,
            previousQuantity: 0,
            balanceAfter: line.quantity,
            referenceType: 'stock_transfer',
            referenceId: tr.transferId,
            referenceDocument: tr.transferNumber,
            reason: `Received from ${tr.sourceBranchName}`,
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          });
          return { ...line, destBatchId };
        }
      });

      setDemoBatches(nextBatches);
      setDemoMovements((prev) => [...inMovements, ...prev]);
      setDemoTransfers((prev) =>
        prev.map((t) =>
          t.transferId === tr.transferId
            ? {
                ...t,
                status: 'received',
                receiveNotes: params.receiveNotes?.trim() || null,
                receivedAt: now,
                receivedByUid: currentUser?.uid || 'demo',
                lines: updatedLines,
                updatedAt: now,
              }
            : t
        )
      );
      return { transferId: tr.transferId, status: 'received' };
    }
    return await trackMutation(() =>
      receiveStockTransferRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
        idempotencyKey: makeIdempKey('trr'),
      })
    );
  };

  const cancelStockTransfer = async (params: {
    transferId: string;
    cancelReason: string;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const tr = demoTransfers.find((t) => t.transferId === params.transferId);
      if (!tr) throw new Error('Transfer not found.');
      if (tr.status !== 'in_transit' && tr.status !== 'dispatched') {
        throw new Error(`Transfer ${tr.transferNumber} cannot be cancelled.`);
      }
      const now = new Date().toISOString();
      const restored = new Map<string, number>();
      const movs: StockMovement[] = [];
      for (const l of tr.lines) {
        const b = demoBatches.find((x) => x.batchId === l.sourceBatchId);
        if (!b) continue;
        const prev = restored.get(b.batchId) ?? b.quantityOnHand;
        const nextQty = prev + l.quantity;
        restored.set(b.batchId, nextQty);
        movs.push({
          id: `sm_${makeIdempKey('trc')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: tr.sourceBranchId,
          batchId: b.batchId,
          productId: l.productId,
          type: 'transfer_in',
          quantityDelta: l.quantity,
          previousQuantity: prev,
          balanceAfter: nextQty,
          referenceType: 'stock_transfer',
          referenceId: tr.transferId,
          referenceDocument: tr.transferNumber,
          reason: `Transfer cancelled: ${params.cancelReason.trim()}`,
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        });
      }
      setDemoBatches((prev) =>
        prev.map((b) =>
          restored.has(b.batchId) ? { ...b, quantityOnHand: restored.get(b.batchId)!, updatedAt: now } : b
        )
      );
      setDemoMovements((prev) => [...movs, ...prev]);
      setDemoTransfers((prev) =>
        prev.map((t) =>
          t.transferId === tr.transferId
            ? {
                ...t,
                status: 'cancelled',
                cancelReason: params.cancelReason.trim(),
                cancelledAt: now,
                cancelledByUid: currentUser?.uid || 'demo',
                updatedAt: now,
              }
            : t
        )
      );
      return { transferId: tr.transferId, status: 'cancelled' };
    }
    return await trackMutation(() =>
      cancelStockTransferRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
        idempotencyKey: makeIdempKey('trc'),
      })
    );
  };

  const adjustCustomerUdhaar = async (params: {
    customerId: string;
    saleId?: string | null;
    direction: 'debit' | 'credit' | 'reversal';
    amountPaise: number;
    reason: string;
    referenceNumber?: string | null;
    idempotencyKey?: string;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const key = params.idempotencyKey || `udhaar_adj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    if (isDemoMode) {
      const now = new Date().toISOString();
      const entryId = `adj_${Date.now()}`;
      const customer = demoCustomers.find((c) => c.customerId === params.customerId);
      if (!customer) throw new Error('Customer not found');
      const curCred = customer.creditBalancePaise || 0;
      const increases = params.direction === 'debit' || params.direction === 'reversal';
      const delta = increases ? params.amountPaise : -params.amountPaise;
      const newBalance = Math.max(0, curCred + delta);
      setDemoCustomers((prev) =>
        prev.map((c) => (c.customerId === params.customerId ? { ...c, creditBalancePaise: newBalance, updatedAt: now } : c))
      );
      const ledgerEntry: CustomerLedgerEntry = {
        entryId,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId,
        customerId: params.customerId,
        entryType: params.direction === 'reversal' ? 'repayment_reversal' : 'credit_adjustment',
        amountDeltaPaise: delta,
        balanceAfterPaise: newBalance,
        referenceType: 'manual_adjustment',
        referenceId: params.saleId || entryId,
        referenceNumber: params.referenceNumber || 'UDHAAR-ADJ',
        paymentMode: null,
        notes: params.reason,
        createdAt: now,
        createdByUid: currentUser?.uid || 'demo',
      };
      setDemoCustomerLedger((prev) => [ledgerEntry, ...prev]);
      return { success: true, entryId, newCreditBalancePaise: newBalance };
    }
    return await trackMutation(() =>
      adjustCustomerUdhaarRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId,
        customerId: params.customerId,
        saleId: params.saleId ?? null,
        direction: params.direction,
        amountPaise: params.amountPaise,
        reason: params.reason,
        referenceNumber: params.referenceNumber ?? null,
        idempotencyKey: key,
      })
    );
  };

  const recordCustomerPayment = async (params: {
    customerId: string;
    saleId?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
    notes?: string | null;
    selectedSaleIds?: string[];
    allocationStrategy?: 'fifo' | 'selected';
    idempotencyKey?: string;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const key = params.idempotencyKey || `pay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    if (isDemoMode) {
      const now = new Date().toISOString();
      const paymentId = `pay_${Date.now()}`;
      const receiptNumber = `RCP/${Date.now().toString().slice(-6)}`;
      const customer = demoCustomers.find((c) => c.customerId === params.customerId);
      if (!customer) throw new Error('Customer not found');
      const curCred = customer.creditBalancePaise || 0;
      const payAmt = Math.round(params.amountPaise);
      if (payAmt <= 0) throw new Error('Payment amount must be greater than zero.');
      if (payAmt > curCred) {
        throw new Error(`Payment amount (₹${(payAmt / 100).toFixed(2)}) exceeds outstanding dues (₹${(curCred / 100).toFixed(2)}).`);
      }

      const selectedSet =
        params.allocationStrategy === 'selected' && Array.isArray(params.selectedSaleIds) && params.selectedSaleIds.length > 0
          ? new Set(params.selectedSaleIds)
          : params.saleId
            ? new Set([params.saleId])
            : null;
      const candidates = demoSales
        .filter((s) => {
          if (s.customerId !== params.customerId || s.status !== 'completed') return false;
          const rem = typeof s.creditRemainingPaise === 'number'
            ? s.creditRemainingPaise
            : Math.max(0, (s.creditDuePaise || 0) - (s.creditPaidPaise || 0));
          if (rem <= 0) return false;
          return selectedSet ? selectedSet.has(s.saleId) : true;
        })
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      let leftToApply = payAmt;
      const allocations: Array<{ saleId: string; invoiceNumber: string; appliedPaise: number; remainingAfterPaise: number }> = [];
      const saleUpdates = new Map<string, { creditPaidPaise: number; creditRemainingPaise: number; creditSettledAt: string | null; paymentStatus: Sale['paymentStatus'] }>();
      for (const s of candidates) {
        if (leftToApply <= 0) break;
        const paidSoFar = s.creditPaidPaise || 0;
        const rem = typeof s.creditRemainingPaise === 'number'
          ? s.creditRemainingPaise
          : Math.max(0, (s.creditDuePaise || 0) - paidSoFar);
        const applied = Math.min(rem, leftToApply);
        const remainingAfter = rem - applied;
        leftToApply -= applied;
        allocations.push({
          saleId: s.saleId,
          invoiceNumber: s.invoiceNumber,
          appliedPaise: applied,
          remainingAfterPaise: remainingAfter,
        });
        saleUpdates.set(s.saleId, {
          creditPaidPaise: paidSoFar + applied,
          creditRemainingPaise: remainingAfter,
          creditSettledAt: remainingAfter === 0 ? now : s.creditSettledAt ?? null,
          paymentStatus: remainingAfter === 0 ? 'paid' : 'partial',
        });
      }

      if (saleUpdates.size > 0) {
        setDemoSales((prev) =>
          prev.map((s) => {
            const upd = saleUpdates.get(s.saleId);
            return upd ? { ...s, ...upd, updatedAt: now } : s;
          })
        );
      }

      const newCred = Math.max(0, curCred - payAmt);
      setDemoCustomers((prev) =>
        prev.map((c) =>
          c.customerId === params.customerId
            ? {
                ...c,
                creditBalancePaise: newCred,
                totalRepaymentsPaise: (c.totalRepaymentsPaise || 0) + payAmt,
                lastPaymentAt: now,
                updatedAt: now,
              }
            : c
        )
      );
      const paymentRecord: CustomerPayment = {
        paymentId,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId,
        receiptNumber,
        customerId: params.customerId,
        customerNameSnapshot: customer.name,
        saleId: params.saleId ?? (allocations.length === 1 ? allocations[0].saleId : null),
        amountPaise: payAmt,
        paymentMode: params.paymentMode,
        referenceNo: params.referenceNo ?? null,
        notes: params.notes ?? null,
        allocations: allocations.map((a) => ({
          saleId: a.saleId,
          invoiceNumber: a.invoiceNumber,
          allocatedPaise: a.appliedPaise,
          previousDuePaise: a.appliedPaise + a.remainingAfterPaise,
          remainingDuePaise: a.remainingAfterPaise,
        })),
        idempotencyKey: key,
        createdAt: now,
        createdByUid: currentUser?.uid || 'demo',
      };
      setDemoCustomerPayments((prev) => [paymentRecord, ...prev]);
      const ledgerEntry: CustomerLedgerEntry = {
        entryId: `cl_${makeIdempKey('pay')}`,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId,
        customerId: params.customerId,
        entryType: 'payment',
        amountDeltaPaise: -payAmt,
        balanceAfterPaise: newCred,
        referenceType: 'customer_payment',
        referenceId: paymentId,
        referenceNumber: receiptNumber,
        paymentMode: params.paymentMode,
        notes:
          params.notes ||
          (allocations.length > 0
            ? `Allocated to ${allocations.map((a) => a.invoiceNumber).join(', ')}`
            : 'Udhaar repayment'),
        createdAt: now,
        createdByUid: currentUser?.uid || 'demo',
      };
      setDemoCustomerLedger((prev) => [ledgerEntry, ...prev]);
      return {
        success: true,
        paymentId,
        receiptNumber,
        newCreditBalancePaise: newCred,
        allocations,
      };
    }
    return await trackMutation(() =>
      recordCustomerPaymentRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId,
        customerId: params.customerId,
        saleId: params.saleId ?? null,
        amountPaise: params.amountPaise,
        paymentMode: params.paymentMode,
        referenceNo: params.referenceNo ?? null,
        notes: params.notes ?? null,
        selectedSaleIds: params.selectedSaleIds,
        allocationStrategy: params.allocationStrategy,
        idempotencyKey: key,
      })
    );
  };

  const runBranchMigration = async (params: {
    action: 'plan' | 'apply' | 'rollback';
    defaultBranchId?: string;
    migrationId?: string;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const defaultBrId = params.defaultBranchId || demoSettings.defaultBranchId || demoBranches[0]?.branchId || '';
      const migId = params.migrationId || `mig_${Date.now()}`;
      if (params.action === 'plan') {
        const plan = planBranchMigration({
          defaultBranchId: defaultBrId,
          migrationId: migId,
          batches: demoBatches,
          purchases: demoPurchases,
          sales: demoSales,
          stockMovements: demoMovements,
          returns: demoReturns,
          heldBills: demoHeldBills,
          productsCount: demoProducts.length,
          suppliersCount: demoSuppliers.length,
          customersCount: demoCustomers.length,
        });
        return {
          success: true,
          action: 'plan' as const,
          defaultBranchId: defaultBrId,
          counts: plan.unbranchedCounts,
        };
      }
      if (params.action === 'apply') {
        const plan = planBranchMigration({
          defaultBranchId: defaultBrId,
          migrationId: migId,
          batches: demoBatches,
          purchases: demoPurchases,
          sales: demoSales,
          stockMovements: demoMovements,
          returns: demoReturns,
          heldBills: demoHeldBills,
          productsCount: demoProducts.length,
          suppliersCount: demoSuppliers.length,
          customersCount: demoCustomers.length,
        });
        setDemoBatches((prev) =>
          prev.map((b) => (b.branchId ? b : ({ ...b, branchId: defaultBrId, branchMigrationId: migId } as Batch)))
        );
        setDemoSales((prev) =>
          prev.map((s) => (s.branchId ? s : ({ ...s, branchId: defaultBrId, branchMigrationId: migId } as Sale)))
        );
        setDemoPurchases((prev) =>
          prev.map((p) => (p.branchId ? p : ({ ...p, branchId: defaultBrId, branchMigrationId: migId } as Purchase)))
        );
        setDemoMovements((prev) =>
          prev.map((m) => (m.branchId ? m : ({ ...m, branchId: defaultBrId, branchMigrationId: migId } as StockMovement)))
        );
        setDemoReturns((prev) =>
          prev.map((r) => (r.branchId ? r : ({ ...r, branchId: defaultBrId, branchMigrationId: migId } as ReturnRecord)))
        );
        setDemoHeldBills((prev) =>
          prev.map((h) => (h.branchId ? h : ({ ...h, branchId: defaultBrId, branchMigrationId: migId } as HeldBill)))
        );
        setDemoSettings((prev) => ({ ...prev, lastBranchMigrationId: migId }));
        return {
          success: true,
          action: 'apply' as const,
          migrationId: migId,
          defaultBranchId: defaultBrId,
          counts: plan.unbranchedCounts,
        };
      }
      const rbMigId = params.migrationId || demoSettings.lastBranchMigrationId || '';
      const rb = planBranchRollback({
        migrationId: rbMigId,
        batches: demoBatches as any,
        purchases: demoPurchases as any,
        sales: demoSales as any,
        stockMovements: demoMovements as any,
        returns: demoReturns as any,
        heldBills: demoHeldBills as any,
      });
      const stripMigration = (item: any) =>
        item.branchMigrationId === rbMigId ? { ...item, branchId: null, branchMigrationId: null } : item;
      setDemoBatches((prev) => prev.map(stripMigration));
      setDemoSales((prev) => prev.map(stripMigration));
      setDemoPurchases((prev) => prev.map(stripMigration));
      setDemoMovements((prev) => prev.map(stripMigration));
      setDemoReturns((prev) => prev.map(stripMigration));
      setDemoHeldBills((prev) => prev.map(stripMigration));
      setDemoSettings((prev) => ({ ...prev, lastBranchMigrationId: null }));
      const rbCounts = {
        batches: rb.batchIds.length,
        purchases: rb.purchaseIds.length,
        sales: rb.saleIds.length,
        stockMovements: rb.stockMovementIds.length,
        returns: rb.returnIds.length,
        heldBills: rb.heldBillIds.length,
        total:
          rb.batchIds.length +
          rb.purchaseIds.length +
          rb.saleIds.length +
          rb.stockMovementIds.length +
          rb.returnIds.length +
          rb.heldBillIds.length,
      };
      return {
        success: true,
        action: 'rollback' as const,
        migrationId: rbMigId,
        counts: rbCounts,
      };
    }
    return await trackMutation(() =>
      runBranchMigrationRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
      })
    );
  };

  const upsertCustomer = async (
    data: Omit<UpsertCustomerPayload, 'pharmacyId'>
  ): Promise<{ customerId: string; deduplicated?: boolean }> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const normalizedPhone = normaliseIndianPhone(data.phone);
      if (!normalizedPhone) {
        throw new Error('Enter a valid 10-digit Indian mobile number.');
      }
      const now = new Date().toISOString();

      if (!data.customerId) {
        const duplicate = demoCustomers.find(
          (c) => c.pharmacyId === currentPharmacy.pharmacyId && c.phone === normalizedPhone
        );
        if (duplicate) {
          setDemoCustomers((prev) =>
            prev.map((c) =>
              c.customerId === duplicate.customerId
                ? {
                    ...c,
                    name: data.name.trim(),
                    address: data.address ?? c.address ?? null,
                    notes: data.notes ?? c.notes ?? null,
                    status: 'active',
                    updatedAt: now,
                  }
                : c
            )
          );
          return { customerId: duplicate.customerId, deduplicated: true };
        }
      } else {
        const collision = demoCustomers.find(
          (c) =>
            c.pharmacyId === currentPharmacy.pharmacyId &&
            c.phone === normalizedPhone &&
            c.customerId !== data.customerId
        );
        if (collision) {
          throw new Error(`Another customer (${collision.name}) already uses this mobile number.`);
        }
      }

      const customerId = data.customerId || `cust_${Date.now()}`;
      const existing = demoCustomers.find((c) => c.customerId === customerId);

      const next: Customer = {
        customerId,
        pharmacyId: currentPharmacy.pharmacyId,
        name: data.name.trim(),
        phone: normalizedPhone,
        email: data.email ?? null,
        address: data.address ?? null,
        gstin: data.gstin ?? null,
        udhaarEnabled:
          data.udhaarEnabled !== undefined
            ? data.udhaarEnabled
            : existing?.udhaarEnabled ?? true,
        creditLimitPaise:
          data.creditLimitPaise !== undefined
            ? data.creditLimitPaise
            : existing?.creditLimitPaise ?? null,
        creditPeriodDays:
          data.creditPeriodDays !== undefined
            ? data.creditPeriodDays
            : existing?.creditPeriodDays ?? null,
        notes: data.notes ?? null,
        status: data.status || 'active',
        creditBalancePaise: existing?.creditBalancePaise ?? 0,
        totalRepaymentsPaise: existing?.totalRepaymentsPaise ?? 0,
        lastPaymentAt: existing?.lastPaymentAt ?? null,
        totalSpentPaise: existing?.totalSpentPaise ?? 0,
        totalInvoicesCount: existing?.totalInvoicesCount ?? 0,
        lastPurchaseAt: existing?.lastPurchaseAt ?? null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        createdByUid: existing?.createdByUid || currentUser?.uid || 'demo',
      };
      setDemoCustomers((prev) => [...prev.filter((c) => c.customerId !== customerId), next]);
      return { customerId, deduplicated: false };
    }
    const res = await trackMutation(() =>
      upsertCustomerRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...data,
      })
    );
    return { customerId: res.customerId, deduplicated: res.deduplicated };
  };



  const upsertSupplier = async (
    data: Omit<UpsertSupplierPayload, 'pharmacyId'>
  ): Promise<string> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const dup = findPotentialDuplicateSupplier(
        demoSuppliers,
        {
          name: data.name,
          phone: data.phone,
          gstin: data.gstin,
          supplierCode: data.supplierCode,
        },
        data.supplierId
      );
      if (dup) {
        const label =
          dup.reason === 'supplierCode'
            ? 'supplier code'
            : dup.reason === 'gstin'
              ? 'GSTIN'
              : dup.reason === 'phone'
                ? 'phone number'
                : 'normalized name';
        throw new Error(
          `Duplicate ${label}: already matches "${dup.matchedSupplier.name}". Edit the existing supplier instead.`
        );
      }

      const supplierId = data.supplierId || `sup_${Date.now()}`;
      const now = new Date().toISOString();
      const existing = demoSuppliers.find((s) => s.supplierId === supplierId);
      const normPhone = data.phone?.trim()
        ? normaliseSupplierPhone(data.phone)
        : null;
      if (data.phone?.trim() && !normPhone) {
        throw new Error('Enter a valid 10-digit Indian mobile or STD phone number.');
      }
      const normCode = normaliseSupplierCode(data.supplierCode);
      const canonicalNameKey = normaliseSupplierNameKey(data.name);
      const openingBalancePaise = existing
        ? existing.openingBalancePaise ?? 0
        : Math.max(0, Math.round(data.openingBalancePaise ?? 0));
      const initialPayablePaise = existing ? existing.payableBalancePaise : openingBalancePaise;

      const next: Supplier = {
        supplierId,
        pharmacyId: currentPharmacy.pharmacyId,
        supplierCode: normCode,
        name: data.name.trim(),
        canonicalNameKey,
        contactPerson: data.contactPerson?.trim() || null,
        phone: normPhone,
        email: data.email?.trim() || null,
        address: data.address?.trim() || null,
        gstin: data.gstin ? data.gstin.trim().toUpperCase() : null,
        drugLicenceNo: data.drugLicenceNo?.trim() || null,
        paymentTermsDays: data.paymentTermsDays ?? existing?.paymentTermsDays ?? 30,
        leadTimeDays: data.leadTimeDays ?? existing?.leadTimeDays ?? undefined,
        openingBalancePaise,
        notes: data.notes?.trim() || null,
        status: data.status || 'active',
        payableBalancePaise: initialPayablePaise,
        totalPurchasedPaise: existing?.totalPurchasedPaise ?? 0,
        totalReturnedPaise: existing?.totalReturnedPaise ?? 0,
        totalPaidPaise: existing?.totalPaidPaise ?? 0,
        lastPurchaseAt: existing?.lastPurchaseAt ?? null,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        createdByUid: existing?.createdByUid || currentUser?.uid || 'demo',
      };
      setDemoSuppliers((prev) => [...prev.filter((s) => s.supplierId !== supplierId), next]);

      if (!existing && openingBalancePaise > 0) {
        setDemoSupplierLedger((prev) => [
          {
            entryId: `sl_${makeIdempKey('open')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: null,
            supplierId,
            entryType: 'opening_balance',
            amountDeltaPaise: openingBalancePaise,
            balanceAfterPaise: openingBalancePaise,
            referenceType: 'supplier_opening',
            referenceId: supplierId,
            referenceNumber: normCode || supplierId,
            invoiceNumber: null,
            dueDate: null,
            paymentMode: null,
            notes: 'Opening payable balance',
            createdAt: now,
            createdByUid: currentUser?.uid || 'demo',
          },
          ...prev,
        ]);
      }

      return supplierId;
    }
    const res = await trackMutation(() =>
      upsertSupplierRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...data,
      })
    );
    return res.supplierId;
  };

  const recordSupplierPayment = async (params: {
    supplierId: string;
    purchaseId?: string | null;
    paymentDate?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
    notes?: string | null;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const sup = demoSuppliers.find((s) => s.supplierId === params.supplierId);
      if (!sup) throw new Error('Supplier not found.');
      if (params.amountPaise <= 0) throw new Error('Payment amount must be greater than zero.');
      if (params.amountPaise > sup.payableBalancePaise) {
        throw new Error(
          `Payment exceeds outstanding supplier payable (₹${(sup.payableBalancePaise / 100).toFixed(2)}).`
        );
      }

      const now = new Date().toISOString();
      const paymentId = `spay_${Date.now()}`;
      const paySeq = demoPharmacy.nextSupplierPaymentSeq ?? 1;
      const voucherNumber = `${demoPharmacy.invoicePrefix}/PAY/${getFinancialYear()}/${String(paySeq).padStart(5, '0')}`;
      const paymentDate = params.paymentDate?.trim() || getKolkataDateString();
      const newBal = sup.payableBalancePaise - params.amountPaise;

      setDemoPharmacy((p) => ({ ...p, nextSupplierPaymentSeq: paySeq + 1 }));
      setDemoSuppliers((prev) =>
        prev.map((s) =>
          s.supplierId === params.supplierId
            ? {
                ...s,
                payableBalancePaise: newBal,
                totalPaidPaise: (s.totalPaidPaise ?? 0) + params.amountPaise,
                updatedAt: now,
              }
            : s
        )
      );
      setDemoSupplierPayments((prev) => [
        {
          paymentId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          supplierId: params.supplierId,
          supplierNameSnapshot: sup.name,
          purchaseId: params.purchaseId ?? null,
          voucherNumber,
          paymentDate,
          amountPaise: params.amountPaise,
          paymentMode: params.paymentMode,
          referenceNo: params.referenceNo ?? null,
          notes: params.notes ?? null,
          idempotencyKey: makeIdempKey('spay'),
          createdAt: now,
          createdByUid: currentUser?.uid || 'demo',
        },
        ...prev,
      ]);
      setDemoSupplierLedger((prev) => [
        {
          entryId: `sl_${makeIdempKey('pay')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          supplierId: params.supplierId,
          entryType: 'payment',
          amountDeltaPaise: -params.amountPaise,
          balanceAfterPaise: newBal,
          referenceType: 'supplier_payment',
          referenceId: paymentId,
          referenceNumber: voucherNumber,
          invoiceNumber: null,
          dueDate: null,
          paymentMode: params.paymentMode,
          notes: params.notes || (params.referenceNo ? `Ref: ${params.referenceNo}` : null),
          createdAt: now,
          createdByUid: currentUser?.uid || 'demo',
        },
        ...prev,
      ]);
      return { paymentId, voucherNumber, newPayableBalancePaise: newBal };
    }
    return await trackMutation(() =>
      recordSupplierPaymentRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId ?? null,
        ...params,
        idempotencyKey: makeIdempKey('spay'),
      })
    );
  };

  const createReturn = async (params: {
    type: ReturnType;
    referenceId: string;
    reason: string;
    refundMode: ReturnRefundMode;
    lines: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      unitPricePaise?: number;
      disposition?: ReturnDisposition;
    }>;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const now = new Date().toISOString();
      const returnId = `ret_${Date.now()}`;

      if (params.type === 'sales_return') {
        const sale = demoSales.find((s) => s.saleId === params.referenceId);
        if (!sale || sale.status !== 'completed') {
          throw new Error('Returns can only be recorded against completed sales.');
        }

        const priorReturnLines = demoReturns
          .filter((r) => r.type === 'sales_return' && r.referenceId === params.referenceId)
          .flatMap((r) => r.lines);

        const prorated = prorateSalesReturnLines(
          sale.lines,
          params.lines.map((l) => ({
            productId: l.productId,
            batchId: l.batchId,
            quantity: l.quantity,
            disposition: l.disposition ?? 'restockable',
          })),
          priorReturnLines
        );

        if (params.refundMode === 'credit_adjustment') {
          const cust = sale.customerId
            ? demoCustomers.find((c) => c.customerId === sale.customerId)
            : null;
          if (!cust) {
            throw new Error('Credit adjustment refund requires a linked customer.');
          }
          if (prorated.totalPaise > cust.creditBalancePaise) {
            throw new Error(
              `Credit adjustment (₹${(prorated.totalPaise / 100).toFixed(2)}) exceeds customer credit balance (₹${(cust.creditBalancePaise / 100).toFixed(2)}).`
            );
          }
        }

        const cnSeq = demoPharmacy.nextCreditNoteSeq ?? 1;
        const creditNoteNumber = `${demoPharmacy.invoicePrefix}/CN/${getFinancialYear()}/${String(cnSeq).padStart(5, '0')}`;
        setDemoPharmacy((p) => ({ ...p, nextCreditNoteSeq: cnSeq + 1 }));

        if (params.refundMode === 'credit_adjustment' && sale.customerId) {
          const cust = demoCustomers.find((c) => c.customerId === sale.customerId)!;
          const nextCredit = Math.max(0, cust.creditBalancePaise - prorated.totalPaise);
          setDemoCustomers((prev) =>
            prev.map((c) =>
              c.customerId === cust.customerId
                ? { ...c, creditBalancePaise: nextCredit, updatedAt: now }
                : c
            )
          );
          setDemoCustomerLedger((prev) => [
            {
              entryId: `cl_${makeIdempKey('ret')}`,
              pharmacyId: currentPharmacy.pharmacyId,
              branchId: selectedBranchId ?? null,
              customerId: cust.customerId,
              entryType: 'return_credit_adjustment',
              amountDeltaPaise: -prorated.totalPaise,
              balanceAfterPaise: nextCredit,
              referenceType: 'sales_return',
              referenceId: returnId,
              referenceNumber: creditNoteNumber,
              paymentMode: null,
              notes: `Sales return credit adjustment (${sale.invoiceNumber})`,
              createdAt: now,
              createdByUid: currentUser?.uid || 'demo',
            },
            ...prev,
          ]);
        }

        // Compliance: NEVER increment batch.quantityOnHand until inspectSalesReturn approves restock
        const retRecord: ReturnRecord = {
          returnId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          type: 'sales_return',
          referenceId: sale.saleId,
          referenceNumber: sale.invoiceNumber,
          creditNoteNumber,
          customerId: sale.customerId ?? null,
          partyName: sale.customerName ?? null,
          reason: params.reason.trim(),
          totalPaise: prorated.totalPaise,
          taxAdjustedPaise: prorated.taxAdjustedPaise,
          discountAdjustedPaise: prorated.discountAdjustedPaise,
          refundMode: params.refundMode,
          inspectionStatus: 'pending',
          inspectedAt: null,
          inspectedByUid: null,
          inspectionNotes: null,
          lines: prorated.lines.map((l) => ({
            ...l,
            inspectionOutcome: 'pending',
          })),
          idempotencyKey: makeIdempKey('ret'),
          createdAt: now,
          createdByUid: currentUser?.uid || 'demo',
        };
        setDemoReturns((prev) => [retRecord, ...prev]);
        return {
          returnId,
          creditNoteNumber,
          totalPaise: prorated.totalPaise,
          inspectionStatus: 'pending' as ReturnInspectionStatus,
        };
      }

      // purchase_return in Demo Mode
      const purchase = demoPurchases.find((p) => p.purchaseId === params.referenceId);
      if (!purchase || purchase.status !== 'posted') {
        throw new Error('Returns can only be recorded against posted purchases.');
      }

      const priorPurchaseReturnLines = demoReturns
        .filter((r) => r.type === 'purchase_return' && r.referenceId === params.referenceId)
        .flatMap((r) => r.lines);

      const batchOnHandById: Record<string, number> = {};
      for (const b of demoBatches) {
        if (b.status !== 'active' && params.lines.some((l) => l.batchId === b.batchId)) {
          throw new Error(`Batch ${b.batchNumber} is ${b.status} and cannot accept return movement.`);
        }
        batchOnHandById[b.batchId] = b.quantityOnHand;
      }

      const prorated = proratePurchaseReturnLines({
        purchaseLines: purchase.lines,
        requestedLines: params.lines.map((l) => ({
          productId: l.productId,
          batchId: l.batchId,
          batchNumber: demoBatches.find((b) => b.batchId === l.batchId)?.batchNumber || '',
          quantity: l.quantity,
        })),
        priorReturnLines: priorPurchaseReturnLines,
        batchOnHandById,
        itcEligibleOnPurchase: purchase.itcEligibility === 'eligible',
      });

      const linkedSup = purchase.supplierId
        ? demoSuppliers.find((s) => s.supplierId === purchase.supplierId) || null
        : null;

      if (params.refundMode === 'credit_adjustment' && linkedSup) {
        if (prorated.totalPaise > linkedSup.payableBalancePaise) {
          throw new Error(
            `Debit note (₹${(prorated.totalPaise / 100).toFixed(2)}) exceeds outstanding supplier payable (₹${(linkedSup.payableBalancePaise / 100).toFixed(2)}). Choose Cash/UPI/Card refund instead.`
          );
        }
      }

      const dnSeq = demoPharmacy.nextDebitNoteSeq ?? 1;
      const debitNoteNumber = `${demoPharmacy.invoicePrefix}/DN/${getFinancialYear()}/${String(dnSeq).padStart(5, '0')}`;
      setDemoPharmacy((p) => ({ ...p, nextDebitNoteSeq: dnSeq + 1 }));

      const retMovements: StockMovement[] = [];
      const runningBalances = new Map<string, number>();
      for (const b of demoBatches) {
        runningBalances.set(b.batchId, b.quantityOnHand);
      }

      setDemoBatches((prev) =>
        prev.map((b) => {
          const delta = prorated.lines
            .filter((l) => l.batchId === b.batchId)
            .reduce((s, l) => s + -l.quantity, 0);
          if (delta === 0) return b;
          const nextQty = Math.max(0, b.quantityOnHand + delta);
          runningBalances.set(b.batchId, nextQty);
          return { ...b, quantityOnHand: nextQty, updatedAt: now };
        })
      );

      for (const l of prorated.lines) {
        const nextBal = runningBalances.get(l.batchId) ?? 0;
        retMovements.push({
          id: `sm_${makeIdempKey('ret')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          batchId: l.batchId,
          productId: l.productId,
          type: 'purchase_return_out',
          quantityDelta: -l.quantity,
          balanceAfter: nextBal,
          referenceType: 'purchase_return',
          referenceId: returnId,
          reason: params.reason.trim(),
          createdByUid: currentUser?.uid || 'demo',
          createdAt: now,
        });
      }

      if (retMovements.length > 0) {
        setDemoMovements((prev) => [...retMovements, ...prev]);
      }

      if (linkedSup) {
        if (params.refundMode === 'credit_adjustment') {
          const nextPayable = Math.max(0, linkedSup.payableBalancePaise - prorated.totalPaise);
          setDemoSuppliers((prev) =>
            prev.map((s) =>
              s.supplierId === linkedSup.supplierId
                ? {
                    ...s,
                    payableBalancePaise: nextPayable,
                    totalReturnedPaise: (s.totalReturnedPaise ?? 0) + prorated.totalPaise,
                    updatedAt: now,
                  }
                : s
            )
          );
          setDemoSupplierLedger((prev) => [
            {
              entryId: `sl_${makeIdempKey('dn')}`,
              pharmacyId: currentPharmacy.pharmacyId,
              branchId: selectedBranchId ?? null,
              supplierId: linkedSup.supplierId,
              entryType: 'debit_note',
              amountDeltaPaise: -prorated.totalPaise,
              balanceAfterPaise: nextPayable,
              referenceType: 'purchase_return',
              referenceId: returnId,
              referenceNumber: debitNoteNumber,
              invoiceNumber: purchase.supplierInvoiceNo || null,
              dueDate: null,
              paymentMode: null,
              notes: `Debit Note ${debitNoteNumber} (${purchase.grnNumber || purchase.supplierInvoiceNo})`,
              createdAt: now,
              createdByUid: currentUser?.uid || 'demo',
            },
            ...prev,
          ]);
        } else {
          setDemoSuppliers((prev) =>
            prev.map((s) =>
              s.supplierId === linkedSup.supplierId
                ? {
                    ...s,
                    totalReturnedPaise: (s.totalReturnedPaise ?? 0) + prorated.totalPaise,
                    updatedAt: now,
                  }
                : s
            )
          );
        }
      }

      setDemoReturns((prev) => [
        {
          returnId,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId: selectedBranchId ?? null,
          type: 'purchase_return',
          referenceId: params.referenceId,
          referenceNumber: purchase.supplierInvoiceNo || params.referenceId,
          creditNoteNumber: null,
          debitNoteNumber,
          supplierId: purchase.supplierId ?? null,
          partyName: purchase.supplierName || null,
          reason: params.reason.trim(),
          totalPaise: prorated.totalPaise,
          taxAdjustedPaise: prorated.taxAdjustedPaise,
          itcReversalPaise: prorated.itcReversalPaise,
          refundMode: params.refundMode,
          inspectionStatus: 'inspected',
          inspectedAt: now,
          inspectedByUid: currentUser?.uid || 'demo',
          lines: prorated.lines,
          idempotencyKey: makeIdempKey('ret'),
          createdAt: now,
          createdByUid: currentUser?.uid || 'demo',
        },
        ...prev,
      ]);
      return {
        returnId,
        debitNoteNumber,
        totalPaise: prorated.totalPaise,
        inspectionStatus: 'inspected' as ReturnInspectionStatus,
      };
    }
    return await trackMutation(() =>
      createReturnRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: selectedBranchId ?? null,
        ...params,
        idempotencyKey: makeIdempKey('ret'),
      })
    );
  };

  const inspectSalesReturn = async (params: {
    returnId: string;
    inspectionNotes?: string;
    lineOutcomes: Array<{
      productId: string;
      batchId: string;
      outcome: Exclude<ReturnInspectionOutcome, 'pending'>;
    }>;
  }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const target = demoReturns.find((r) => r.returnId === params.returnId);
      if (!target || target.type !== 'sales_return') {
        throw new Error('Sales return record not found.');
      }
      if (target.inspectionStatus === 'inspected') {
        throw new Error('Sales return has already been inspected.');
      }

      const now = new Date().toISOString();
      const outcomeMap = new Map(
        params.lineOutcomes.map((o) => [`${o.productId}::${o.batchId}`, o.outcome])
      );

      let restockedCount = 0;
      let quarantinedCount = 0;
      let writtenOffCount = 0;
      const batchRestocks = new Map<string, number>();
      const batchQuarantines = new Map<string, number>();
      const newMovements: StockMovement[] = [];
      const runningBal = new Map(demoBatches.map((b) => [b.batchId, b.quantityOnHand]));

      const updatedLines = target.lines.map((line) => {
        const outcome = outcomeMap.get(`${line.productId}::${line.batchId}`);
        if (!outcome) {
          throw new Error(`Inspection outcome required for ${line.productNameSnapshot}`);
        }
        const batch = demoBatches.find((b) => b.batchId === line.batchId);
        if (!batch) throw new Error(`Batch ${line.batchId} not found.`);

        if (outcome === 'restocked') {
          if (batch.status !== 'active') {
            throw new Error(`Batch ${batch.batchNumber} is ${batch.status} and cannot be restocked.`);
          }
          if (isBatchExpired(batch.expiryDate)) {
            throw new Error(
              `Batch ${batch.batchNumber} is expired and must be quarantined or written off instead.`
            );
          }
          const nextBal = (runningBal.get(batch.batchId) ?? batch.quantityOnHand) + line.quantity;
          runningBal.set(batch.batchId, nextBal);
          batchRestocks.set(batch.batchId, (batchRestocks.get(batch.batchId) || 0) + line.quantity);
          restockedCount += line.quantity;
          newMovements.push({
            id: `sm_${makeIdempKey('insp')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            branchId: target.branchId ?? null,
            batchId: line.batchId,
            productId: line.productId,
            type: 'sales_return_in',
            quantityDelta: line.quantity,
            balanceAfter: nextBal,
            referenceType: 'sales_return',
            referenceId: target.returnId,
            reason: `Approved return inspection (${target.creditNoteNumber || target.returnId})`,
            createdByUid: currentUser?.uid || 'demo',
            createdAt: now,
          });
        } else if (outcome === 'quarantined') {
          batchQuarantines.set(
            batch.batchId,
            (batchQuarantines.get(batch.batchId) || 0) + line.quantity
          );
          quarantinedCount += line.quantity;
        } else {
          writtenOffCount += line.quantity;
        }

        return {
          ...line,
          disposition:
            outcome === 'restocked'
              ? ('restockable' as const)
              : outcome === 'quarantined'
                ? ('quarantined' as const)
                : ('written_off' as const),
          inspectionOutcome: outcome,
        };
      });

      setDemoBatches((prev) =>
        prev.map((b) => {
          const addRestock = batchRestocks.get(b.batchId) || 0;
          const addQuar = batchQuarantines.get(b.batchId) || 0;
          if (!addRestock && !addQuar) return b;
          return {
            ...b,
            quantityOnHand: b.quantityOnHand + addRestock,
            quarantinedQuantity: (b.quarantinedQuantity || 0) + addQuar,
            updatedAt: now,
          };
        })
      );
      if (newMovements.length > 0) {
        setDemoMovements((prev) => [...newMovements, ...prev]);
      }
      setDemoReturns((prev) =>
        prev.map((r) =>
          r.returnId === target.returnId
            ? {
                ...r,
                inspectionStatus: 'inspected',
                inspectedAt: now,
                inspectedByUid: currentUser?.uid || 'demo',
                inspectionNotes: params.inspectionNotes?.trim() || null,
                lines: updatedLines,
              }
            : r
        )
      );
      return {
        returnId: target.returnId,
        restockedCount,
        quarantinedCount,
        writtenOffCount,
      };
    }
    return await trackMutation(() =>
      inspectSalesReturnRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        ...params,
        idempotencyKey: makeIdempKey('insp'),
      })
    );
  };

  const parkHeldBill = async (
    params: Omit<ParkHeldBillPayload, 'pharmacyId' | 'branchId'> & { branchId?: string | null }
  ): Promise<string> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      const now = new Date().toISOString();
      const heldBillId = params.heldBillId || `hb_${Date.now()}`;
      const existing = demoHeldBills.find((b) => b.heldBillId === heldBillId);
      const next: HeldBill = {
        heldBillId,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: params.branchId ?? selectedBranchId ?? null,
        label: params.label.trim(),
        customerId: params.customerId ?? null,
        customerName: params.customerName ?? null,
        customerPhone: params.customerPhone ?? null,
        discountPaise: params.discountPaise ?? 0,
        notes: params.notes ?? null,
        lines: params.lines as HeldBillLine[],
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        createdByUid: existing?.createdByUid || currentUser?.uid || 'demo',
      };
      setDemoHeldBills((prev) => [next, ...prev.filter((b) => b.heldBillId !== heldBillId)]);
      return heldBillId;
    }
    const res = await trackMutation(() =>
      parkHeldBillRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: params.branchId ?? selectedBranchId ?? null,
        ...params,
      })
    );
    return res.heldBillId;
  };

  const deleteHeldBill = async (heldBillId: string) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      setDemoHeldBills((prev) => prev.filter((b) => b.heldBillId !== heldBillId));
      return;
    }
    await trackMutation(() =>
      deleteHeldBillRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        heldBillId,
      })
    );
  };

  const revokeShareLink = async (saleId: string) => {
    if (isDemoMode) {
      setDemoSales((prev) =>
        prev.map((s) => (s.saleId === saleId ? { ...s, shareRevoked: true } : s))
      );
      return;
    }
    await trackMutation(() => revokeShareLinkRemote(saleId));
  };

  const rotateShareLink = async (
    saleId: string,
    expiryDays: number = 30
  ): Promise<{ shareToken: string; shareExpiresAt?: string }> => {
    if (isDemoMode) {
      const token = makeIdempKey('share');
      const shareExpiresAt = new Date(Date.now() + expiryDays * 86400000).toISOString();
      setDemoSales((prev) =>
        prev.map((s) =>
          s.saleId === saleId
            ? { ...s, shareToken: token, shareRevoked: false, shareExpiresAt }
            : s
        )
      );
      return { shareToken: token, shareExpiresAt };
    }
    const res = await trackMutation(() => rotateShareLinkRemote(saleId, expiryDays));
    return { shareToken: res.shareToken, shareExpiresAt: res.shareExpiresAt };
  };

  const getSharedInvoice = (token: string): SharedInvoiceData | null => {
    const activeSales = isDemoMode ? demoSales : sales;
    const sale = activeSales.find((s) => s.shareToken === token && !s.shareRevoked);
    if (!sale || !currentPharmacy) return null;
    if (sale.shareExpiresAt && Date.now() > new Date(sale.shareExpiresAt).getTime()) {
      return null;
    }

    const creditDuePaise =
      typeof sale.creditDuePaise === 'number'
        ? sale.creditDuePaise
        : sale.paymentMode === 'credit'
          ? Math.max(0, sale.totalPaise - Math.min(sale.totalPaise, sale.amountPaidPaise))
          : 0;
    const collectedPaise =
      typeof sale.collectedPaise === 'number'
        ? sale.collectedPaise
        : Math.max(0, sale.totalPaise - creditDuePaise);

    return {
      pharmacyName: currentPharmacy.name,
      address: `${currentPharmacy.addressLine}, ${currentPharmacy.city}, ${currentPharmacy.state} - ${currentPharmacy.pincode}`,
      city: currentPharmacy.city,
      state: currentPharmacy.state,
      pincode: currentPharmacy.pincode,
      phone: currentPharmacy.phone,
      gstin: currentPharmacy.gstin,
      drugLicenceNo: currentPharmacy.drugLicenceNo,
      invoiceBranding: currentPharmacy.invoiceBranding || (isDemoMode ? demoSettings.invoiceBranding : pharmacySettings?.invoiceBranding) || {},
      invoiceNumber: sale.invoiceNumber,
      date: sale.createdAt,
      customerName: sale.customerName,
      customerPhoneMasked: maskCustomerPhone(sale.customerPhone),
      status: sale.status,
      paymentStatus:
        sale.paymentStatus ||
        (sale.status === 'cancelled'
          ? 'cancelled'
          : creditDuePaise > 0
            ? collectedPaise > 0
              ? 'partial'
              : 'credit'
            : 'paid'),
      items: sale.lines.map((l) => ({
        productName: l.productNameSnapshot,
        strength: l.strengthSnapshot,
        batchNumber: l.batchNumberSnapshot,
        expiryDate: l.expiryDateSnapshot,
        quantity: l.quantity,
        unitPricePaise: l.unitPricePaise,
        gstPercent: l.gstPercent,
        gstPaise: l.gstPaise,
        lineTotalPaise: l.lineTotalPaise,
      })),
      subtotalPaise: sale.subtotalPaise,
      discountPaise: sale.discountPaise,
      gstPaise: sale.gstPaise,
      roundOffPaise: sale.roundOffPaise,
      totalPaise: sale.totalPaise,
      paymentMode: sale.paymentMode,
      paymentComponents: sale.paymentComponents || [],
      collectedPaise,
      creditDuePaise,
      amountPaidPaise: sale.amountPaidPaise,
      changePaise: sale.changePaise,
      shareExpiresAt: sale.shareExpiresAt || null,
    };
  };

  const getSharedInvoiceRef = React.useRef(getSharedInvoice);
  getSharedInvoiceRef.current = getSharedInvoice;

  const getSharedInvoiceAsync = useCallback(async (token: string): Promise<SharedInvoiceData | null> => {
    if (isDemoMode) {
      return getSharedInvoiceRef.current(token);
    }
    return await getSharedInvoiceRemote(token);
  }, [isDemoMode]);

  const importLegacySession = async (): Promise<LegacyImportResult> => {
    if (!currentPharmacy || isDemoMode) {
      throw new Error('Sign in to a live cloud pharmacy to import legacy session data.');
    }
    const res = await importLegacySessionToPharmacy(currentPharmacy.pharmacyId);
    if (res.errors.length === 0) {
      clearLegacySessionStorage();
      setLegacySessionSummary(detectLegacySessionData());
    }
    return res;
  };

  const recordOperatingExpense = async (params: {
    branchId?: string | null;
    expenseDate: string;
    category: OperatingExpenseCategory;
    description: string;
    vendorName?: string | null;
    amountPaise: number;
    paymentMode: LedgerPaymentMode;
    referenceNo?: string | null;
  }): Promise<{ expenseId: string; voucherNumber: string }> => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    const idempotencyKey = makeIdempKey('exp');
    const targetBranch = params.branchId !== undefined ? params.branchId : selectedBranchId ?? null;
    if (isDemoMode) {
      if (!params.description.trim() || params.description.trim().length < 2) {
        throw new Error('Expense description must be at least 2 characters.');
      }
      if (params.amountPaise <= 0) {
        throw new Error('Expense amount must be greater than zero.');
      }
      const now = new Date().toISOString();
      const expenseId = `${currentPharmacy.pharmacyId}_${idempotencyKey}`;
      const seq = demoPharmacy.nextExpenseSeq ?? 1;
      const voucherNumber = `${demoPharmacy.invoicePrefix}/EXP/${getFinancialYear()}/${String(seq).padStart(5, '0')}`;
      setDemoPharmacy((p) => ({ ...p, nextExpenseSeq: seq + 1 }));
      const next: OperatingExpense = {
        expenseId,
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: targetBranch,
        expenseDate: params.expenseDate.trim(),
        category: params.category,
        description: params.description.trim(),
        vendorName: params.vendorName?.trim() || null,
        amountPaise: Math.round(params.amountPaise),
        paymentMode: params.paymentMode,
        referenceNo: params.referenceNo?.trim() || null,
        voucherNumber,
        status: 'active',
        idempotencyKey,
        createdAt: now,
        updatedAt: now,
        createdByUid: currentUser?.uid || 'demo',
      };
      setDemoExpenses((prev) => [next, ...prev]);
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${makeIdempKey('exp')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || 'demo',
          action: 'EXPENSE_RECORDED',
          entityType: 'operatingExpense',
          entityId: expenseId,
          before: null,
          after: { voucherNumber, category: next.category, amountPaise: next.amountPaise },
          reason: next.description,
          createdAt: now,
        },
        ...prev,
      ]);
      return { expenseId, voucherNumber };
    }
    const res = await trackMutation(() =>
      recordOperatingExpenseRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        branchId: targetBranch,
        expenseDate: params.expenseDate,
        category: params.category,
        description: params.description,
        vendorName: params.vendorName ?? null,
        amountPaise: params.amountPaise,
        paymentMode: params.paymentMode,
        referenceNo: params.referenceNo ?? null,
        idempotencyKey,
      })
    );
    return { expenseId: res.expenseId, voucherNumber: res.voucherNumber };
  };

  const voidOperatingExpense = async (params: { expenseId: string; voidReason: string }) => {
    if (!currentPharmacy) throw new Error('No active pharmacy');
    if (isDemoMode) {
      if (!params.voidReason.trim() || params.voidReason.trim().length < 3) {
        throw new Error('Void reason (min 3 characters) is required.');
      }
      const now = new Date().toISOString();
      setDemoExpenses((prev) =>
        prev.map((e) =>
          e.expenseId === params.expenseId
            ? { ...e, status: 'voided', voidReason: params.voidReason.trim(), updatedAt: now }
            : e
        )
      );
      setDemoAuditLogs((prev) => [
        {
          id: `aud_${makeIdempKey('voidexp')}`,
          pharmacyId: currentPharmacy.pharmacyId,
          actorUid: currentUser?.uid || 'demo',
          action: 'EXPENSE_VOIDED',
          entityType: 'operatingExpense',
          entityId: params.expenseId,
          before: { status: 'active' },
          after: { status: 'voided', voidReason: params.voidReason.trim() },
          reason: params.voidReason.trim(),
          createdAt: now,
        },
        ...prev,
      ]);
      return;
    }
    await trackMutation(() =>
      voidOperatingExpenseRemote({
        pharmacyId: currentPharmacy.pharmacyId,
        expenseId: params.expenseId,
        voidReason: params.voidReason,
      })
    );
  };

  const logScanAudit = useCallback(
    async (payload: ScanAuditEventPayload) => {
      if (!currentPharmacy) return;
      const branchId = payload.branchId ?? selectedBranchId ?? null;
      if (isDemoMode) {
        const now = new Date().toISOString();
        setDemoAuditLogs((prev) => [
          {
            id: `aud_${makeIdempKey('scan')}`,
            pharmacyId: currentPharmacy.pharmacyId,
            actorUid: currentUser?.uid || 'demo',
            action: `SCAN_${payload.staffDecision.toUpperCase()}`,
            entityType: 'scanEvent',
            entityId: payload.payloadHashSha256.slice(0, 16),
            before: null,
            after: {
              branchId,
              captureMethod: payload.captureMethod,
              classification: payload.classification,
              verificationStatus: payload.verificationStatus,
              catalogueMatchOutcome: payload.catalogueMatchOutcome,
              staffDecision: payload.staffDecision,
              productId: payload.productId ?? null,
              batchId: payload.batchId ?? null,
              purchaseId: payload.purchaseId ?? null,
            },
            reason: payload.notes ?? null,
            createdAt: now,
          },
          ...prev,
        ]);
        return;
      }
      try {
        await logScanAuditRemote({
          ...payload,
          pharmacyId: currentPharmacy.pharmacyId,
          branchId,
        });
      } catch (err) {
        // Non-blocking audit telemetry: never interrupt pharmacist scan review/cancel flows.
        console.warn('Scan audit logging failed:', err instanceof Error ? err.message : String(err));
      }
    },
    [currentPharmacy, currentUser?.uid, isDemoMode, selectedBranchId]
  );

  const clearLegacySession = useCallback(() => {
    clearLegacySessionStorage();
    setLegacySessionSummary(detectLegacySessionData());
  }, []);

  return (
    <PharmacyContext.Provider
      value={{
        currentUser,
        currentPharmacy,
        pharmacySettings: isDemoMode ? demoSettings : pharmacySettings,
        pharmacies,
        branches: isDemoMode ? demoBranches : branches,
        selectedBranchId,
        setSelectedBranchId,
        memberships: isDemoMode
          ? demoMemberships.map((m, i) => (i === 0 ? { ...m, role: 'owner' as const } : m))
          : pharmacyMemberships,

        products: isDemoMode ? demoProducts : products,
        productBarcodes: isDemoMode ? demoBarcodes : productBarcodes,
        batches: isDemoMode ? demoBatches : batches,
        purchases: isDemoMode ? demoPurchases : purchases,
        sales: isDemoMode ? demoSales : sales,
        stockMovements: isDemoMode ? demoMovements : stockMovements,
        auditLogs: isDemoMode ? demoAuditLogs : auditLogs,
        inventoryAdjustments: isDemoMode ? demoAdjustments : inventoryAdjustments,
        stockAdjustmentRequests: isDemoMode ? demoAdjustmentRequests : stockAdjustmentRequests,
        stockTransfers: isDemoMode ? demoTransfers : stockTransfers,
        customers: isDemoMode ? demoCustomers : customers,
        suppliers: isDemoMode ? demoSuppliers : suppliers,
        customerPayments: isDemoMode ? demoCustomerPayments : customerPayments,
        customerLedger: isDemoMode ? demoCustomerLedger : customerLedger,
        supplierPayments: isDemoMode ? demoSupplierPayments : supplierPayments,
        supplierLedger: isDemoMode ? demoSupplierLedger : supplierLedger,
        returns: isDemoMode ? demoReturns : returns,
        heldBills: isDemoMode ? demoHeldBills : heldBills,
        operatingExpenses: isDemoMode ? demoExpenses : operatingExpenses,
        isOnline,

        authReady,
        pharmacyLoading: workspacePharmacyLoading,
        dataLoading,
        dataSyncStatus: derivedWorkspaceSync.status,
        workspaceInitPhase,
        collectionStates,
        collectionMeta,
        failedCollections: derivedWorkspaceSync.failedCollections,
        incompleteCollections: requiredWorkspaceCollections.filter(
          (name) =>
            collectionStates[name] === 'incomplete' ||
            collectionMeta[name]?.truncated === true
        ),
        cachedCollections: requiredWorkspaceCollections.filter(
          (name) => collectionMeta[name]?.fromCache === true
        ),
        lastSyncedAt,
        isDataReady: derivedWorkspaceSync.isDataReady,
        syncError,
        lastMutationError,
        clearMutationError: () => setLastMutationError(null),
        retrySync,

        isDemoMode,
        activateDemoMode,
        exitDemoMode,

        isPlatformAdmin,
        adminCheckLoading,
        subscriptionAccess,
        authorizeOperation,

        legacySessionSummary,
        exportLegacySession: downloadLegacySessionBackup,
        importLegacySession,
        clearLegacySession,

        currentRole,
        currentMembership: activeMembership,
        revokedMembership,
        allowedBranches,
        switchPharmacy,


        createPharmacy,
        updatePharmacy,
        saveInvoiceBranding,
        updatePharmacySettings,
        upsertBranch,
        adjustCustomerUdhaar,
        recordCustomerPayment,
        runBranchMigration,
        upsertProduct,
        addCatalogueInventoryBatch,
        updateProductPrices,
        updateBatchPrices,
        confirmProductPackaging,
        archiveProduct,
        generalCategories,
        generalItems: activeGeneralItems,
        generalItemMovements: activeGeneralItemMovements,
        generalItemReturns: activeGeneralItemReturns,
        legacyGeneralProducts,
        createGeneralItem,
        updateGeneralItem,
        setGeneralItemPricing,
        setGeneralItemStatus,
        updateGeneralItemStock,
        createGeneralItemReturn,
        migrateLegacyGeneralItems,
        saveGeneralCategories,
        linkBarcode,
        lookupBarcode,
        savePurchaseDraft,
        postPurchase,
        approveReorderDraftPos,
        postSale,
        cancelSale,
        changeBatchStatus,
        adjustInventoryStock,
        createStockAdjustmentRequest,
        approveStockAdjustmentRequest,
        rejectStockAdjustmentRequest,
        dispatchStockTransfer,
        receiveStockTransfer,
        cancelStockTransfer,
        upsertCustomer,
        upsertSupplier,
        recordSupplierPayment,
        createReturn,
        inspectSalesReturn,
        parkHeldBill,
        deleteHeldBill,
        revokeShareLink,
        rotateShareLink,
        getSharedInvoiceAsync,
        getSharedInvoice,
        recordOperatingExpense,
        voidOperatingExpense,
        logScanAudit,
      }}
    >
      {children}
    </PharmacyContext.Provider>
  );
};

export const usePharmacy = () => {
  const context = useContext(PharmacyContext);
  if (!context) throw new Error('usePharmacy must be used within PharmacyProvider');
  return context;
};
