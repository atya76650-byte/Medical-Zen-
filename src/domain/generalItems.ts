import type {
  Batch,
  GeneralItem,
  GeneralItemCategory,
  GeneralItemMovement,
  GeneralItemPricingStatus,
  PharmacySettings,
  Product,
  ProductType,
  StockMovement,
  TaxCategory,
  UserRole,
} from '../types/pharmacy.ts';
import { formatExpiryDisplay, normaliseBarcode } from './rules.ts';
import { normalizeHsnCode } from './taxRules.ts';

export const NON_EXPIRING_BATCH_EXPIRY_ISO = '2099-12-31T18:29:59.999Z';
export const DEFAULT_GENERAL_BATCH_NUMBER = 'GENERAL';
export const GENERAL_ITEM_VIRTUAL_BATCH_PREFIX = 'GI_';

export const DEFAULT_GENERAL_ITEM_CATEGORIES: GeneralItemCategory[] = [
  { categoryId: 'personal_care', name: 'Personal Care', isDefault: true, status: 'active', sortOrder: 1 },
  { categoryId: 'oral_care', name: 'Oral Care', isDefault: true, status: 'active', sortOrder: 2 },
  { categoryId: 'hygiene_sanitation', name: 'Hygiene and Sanitation', isDefault: true, status: 'active', sortOrder: 3 },
  { categoryId: 'baby_care', name: 'Baby Care', isDefault: true, status: 'active', sortOrder: 4 },
  { categoryId: 'first_aid_accessories', name: 'First Aid Accessories', isDefault: true, status: 'active', sortOrder: 5 },
  { categoryId: 'general_wellness_accessories', name: 'General Wellness Accessories', isDefault: true, status: 'active', sortOrder: 6 },
  { categoryId: 'household_essentials', name: 'Household Essentials', isDefault: true, status: 'active', sortOrder: 7 },
  { categoryId: 'other', name: 'Other', isDefault: true, status: 'active', sortOrder: 8 },
];

export const GENERAL_ITEM_UNIT_OPTIONS = [
  'piece',
  'pack',
  'bottle',
  'box',
  'tube',
  'sachet',
  'roll',
  'pair',
  'kit',
  'jar',
  'pouch',
  'unit',
] as const;

const REGULATED_PHARMA_KEYWORD_RE =
  /\b(schedule\s*h1?|rx\s*only|prescription\s*only|antibiotic|amoxicillin|azithromycin|ciprofloxacin|cefixime|alprazolam|clonazepam|tramadol|zolpidem|insulin|paracetamol\s*\d+\s*mg|metformin|atorvastatin|pantoprazole|ibuprofen\s*\d+\s*mg|diclofenac|omeprazole)\b/i;

export function getProductType(product?: Pick<Product, 'productType'> | null): ProductType {
  return product?.productType === 'general' ? 'general' : 'medicine';
}

export function isGeneralItem(product?: Pick<Product, 'productType'> | null): boolean {
  return product?.productType === 'general';
}

export function isMedicineProduct(product?: Pick<Product, 'productType'> | null): boolean {
  return product?.productType !== 'general';
}

export function isGeneralItemVirtualBatchId(batchId: string): boolean {
  return typeof batchId === 'string' && batchId.startsWith(GENERAL_ITEM_VIRTUAL_BATCH_PREFIX);
}

export function getGeneralItemIdFromVirtualBatchId(batchId: string): string | null {
  return isGeneralItemVirtualBatchId(batchId)
    ? batchId.slice(GENERAL_ITEM_VIRTUAL_BATCH_PREFIX.length)
    : null;
}

export function toGeneralItemVirtualBatchId(itemId: string): string {
  return `${GENERAL_ITEM_VIRTUAL_BATCH_PREFIX}${itemId}`;
}

export function isNonExpiringBatch(
  batch?: Pick<Batch, 'isNonExpiring' | 'expiryDate'> | null
): boolean {
  if (!batch) return false;
  if (batch.isNonExpiring === true) return true;
  if (typeof batch.expiryDate === 'string' && batch.expiryDate.startsWith('2099-')) return true;
  return false;
}

export function formatBatchExpiryLabel(
  batch?: Pick<Batch, 'isNonExpiring' | 'expiryDate'> | null
): string {
  if (!batch) return '—';
  if (isNonExpiringBatch(batch)) return 'No expiry';
  return formatExpiryDisplay(batch.expiryDate);
}

export function formatBatchCodeLabel(
  batch?: Pick<Batch, 'batchNumber' | 'isNonExpiring' | 'expiryDate'> | null
): string {
  if (!batch) return '—';
  if (batch.batchNumber === DEFAULT_GENERAL_BATCH_NUMBER && isNonExpiringBatch(batch)) {
    return 'General stock';
  }
  return batch.batchNumber;
}

export function buildGeneralItemId(pharmacyId: string, idempotencyKey: string): string {
  const safePh = pharmacyId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const safeKey = idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (!safePh || !safeKey) {
    throw new Error('Invalid pharmacyId or idempotencyKey for general item ID.');
  }
  return `gi_${safePh}_${safeKey}`.slice(0, 128);
}

export function buildGeneralItemReturnId(pharmacyId: string, idempotencyKey: string): string {
  const safePh = pharmacyId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const safeKey = idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (!safePh || !safeKey) {
    throw new Error('Invalid pharmacyId or idempotencyKey for general item return ID.');
  }
  return `gir_${safePh}_${safeKey}`.slice(0, 128);
}

export function resolveGeneralCategories(
  settings?: Pick<PharmacySettings, 'generalItemCategories'> | null
): GeneralItemCategory[] {
  const configured = Array.isArray(settings?.generalItemCategories)
    ? settings!.generalItemCategories
    : [];
  if (configured.length === 0) {
    return DEFAULT_GENERAL_ITEM_CATEGORIES.map((c) => ({ ...c }));
  }

  const byId = new Map<string, GeneralItemCategory>();
  for (const cat of configured) {
    if (cat && typeof cat.categoryId === 'string' && cat.categoryId.trim()) {
      byId.set(cat.categoryId.trim(), {
        categoryId: cat.categoryId.trim(),
        name: String(cat.name || '').trim() || cat.categoryId.trim(),
        isDefault: Boolean(cat.isDefault),
        status: cat.status === 'inactive' ? 'inactive' : 'active',
        sortOrder: Number.isFinite(cat.sortOrder) ? cat.sortOrder : 99,
        createdAt: cat.createdAt ?? null,
        updatedAt: cat.updatedAt ?? null,
      });
    }
  }

  for (const def of DEFAULT_GENERAL_ITEM_CATEGORIES) {
    if (!byId.has(def.categoryId)) {
      byId.set(def.categoryId, { ...def });
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name);
  });
}

export function getCategoryDisplayName(
  categories: GeneralItemCategory[],
  categoryId?: string | null,
  fallbackName?: string | null
): string {
  if (categoryId) {
    const found = categories.find((c) => c.categoryId === categoryId);
    if (found) return found.name;
  }
  return fallbackName?.trim() || 'Other';
}

export function slugifyCategoryId(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return base || `cat_${Date.now().toString(36)}`;
}

export function normalizeSku(sku?: string | null): string {
  return String(sku || '').trim().replace(/\s+/g, '-').slice(0, 64);
}

export function detectRegulatedPharmaRisk(name: string, brand?: string | null): string | null {
  const combined = `${name || ''} ${brand || ''}`.trim();
  if (!combined) return null;
  if (REGULATED_PHARMA_KEYWORD_RE.test(combined)) {
    return 'This item name looks like a regulated medicine or prescription product. Regulated medicines must be added through the Medicines workflow, not General Items.';
  }
  return null;
}

export type GeneralItemPermissionAction =
  | 'view'
  | 'bill'
  | 'create'
  | 'edit_details'
  | 'edit_prices'
  | 'add_stock'
  | 'adjust_stock'
  | 'deactivate'
  | 'manage_categories';

export function canPerformGeneralItemAction(
  role: UserRole | string | null,
  _action: GeneralItemPermissionAction
): boolean {
  return role === 'owner';
}

export function canSetGeneralItemPrice(role: UserRole | string | null): boolean {
  return role === 'owner';
}

export function canSellGeneralItemInPos(item: Pick<GeneralItem, 'status' | 'pricingStatus' | 'sellingPricePaise' | 'currentStockQty'>): {
  allowed: boolean;
  reason: string | null;
} {
  if (item.status !== 'active') {
    return { allowed: false, reason: 'This item is inactive and cannot be sold.' };
  }
  if (item.pricingStatus !== 'configured' || item.sellingPricePaise == null || item.sellingPricePaise <= 0) {
    return {
      allowed: false,
      reason: 'Selling price is pending owner configuration. Ask the pharmacy owner to set the price before selling.',
    };
  }
  if (item.currentStockQty <= 0) {
    return { allowed: false, reason: 'Out of stock.' };
  }
  return { allowed: true, reason: null };
}

export interface GeneralItemBranchOption {
  branchId: string;
  status: string;
  isDefault?: boolean;
}

export interface GeneralItemBranchResolution {
  ok: boolean;
  branchId: string | null;
  source:
    | 'requested'
    | 'membership_default'
    | 'pharmacy_default'
    | 'branch_default'
    | 'first_authorized'
    | 'pharmacy_wide'
    | 'unauthorized';
  error?: string;
}

export function resolveGeneralItemBranchId(params: {
  requestedBranchId?: string | null;
  branches: GeneralItemBranchOption[];
  role: UserRole | string | null;
  enableBranches?: boolean;
  membershipDefaultBranchId?: string | null;
  allowedBranchIds?: string[] | null;
  pharmacyDefaultBranchId?: string | null;
}): GeneralItemBranchResolution {
  const activeBranches = params.branches.filter(
    (b) => b && typeof b.branchId === 'string' && b.branchId.trim().length > 0 && b.status === 'active'
  );

  // Branch management disabled -> allow pharmacy-wide mode when no branch requested
  if (params.enableBranches !== true && (!params.requestedBranchId || !params.requestedBranchId.trim())) {
    if (params.enableBranches === false || activeBranches.length === 0) {
      return { ok: true, branchId: null, source: 'pharmacy_wide' };
    }
  }

  // No active branches exist
  if (activeBranches.length === 0) {
    if (params.enableBranches === true) {
      return {
        ok: false,
        branchId: null,
        source: 'unauthorized',
        error: 'Branch management is enabled for this pharmacy, but no active branch exists.',
      };
    }
    if (params.requestedBranchId && params.requestedBranchId.trim().length > 0) {
      return {
        ok: false,
        branchId: null,
        source: 'unauthorized',
        error: 'The selected branch is no longer active for this pharmacy.',
      };
    }
    return { ok: true, branchId: null, source: 'pharmacy_wide' };
  }

  if (params.role !== 'owner') {
    return {
      ok: false,
      branchId: null,
      source: 'unauthorized',
      error: 'Active pharmacy owner access is required.',
    };
  }
  const authorizedBranches = activeBranches;

  if (authorizedBranches.length === 0) {
    return {
      ok: false,
      branchId: null,
      source: 'unauthorized',
      error: 'No active branch is authorized for your account in this pharmacy.',
    };
  }

  const requested = params.requestedBranchId?.trim() || null;
  if (requested) {
    const match = authorizedBranches.find((b) => b.branchId === requested);
    if (!match) {
      return {
        ok: false,
        branchId: null,
        source: 'unauthorized',
        error: 'Selected branch is not active or not authorized for your account.',
      };
    }
    return { ok: true, branchId: match.branchId, source: 'requested' };
  }

  if (params.membershipDefaultBranchId) {
    const memDefault = authorizedBranches.find((b) => b.branchId === params.membershipDefaultBranchId);
    if (memDefault) return { ok: true, branchId: memDefault.branchId, source: 'membership_default' };
  }
  if (params.pharmacyDefaultBranchId) {
    const phDefault = authorizedBranches.find((b) => b.branchId === params.pharmacyDefaultBranchId);
    if (phDefault) return { ok: true, branchId: phDefault.branchId, source: 'pharmacy_default' };
  }
  const markedDefault = authorizedBranches.find((b) => b.isDefault === true);
  if (markedDefault) return { ok: true, branchId: markedDefault.branchId, source: 'branch_default' };

  return { ok: true, branchId: authorizedBranches[0].branchId, source: 'first_authorized' };
}

export interface GeneralItemDraftInput {
  name: string;
  brand?: string | null;
  categoryId: string;
  sku?: string | null;
  barcode?: string | null;
  unit: string;
  packSize?: string | null;
  purchaseCostPaise: number;
  sellingPricePaise: number | null;
  mrpPaise: number | null;
  initialQuantity: number;
  reorderLevel?: number;
  hsnCode?: string | null;
  taxCategory: TaxCategory;
  gstPercent: 0 | 5 | 12 | 18;
  trackBatchExpiry: boolean;
  batchNumber?: string | null;
  expiryDate?: string | null; // YYYY-MM-DD or ISO
  supplierName?: string | null;
  notes?: string | null;
  confirmNotRegulatedMedicine?: boolean;
}

export interface GeneralItemValidationResult {
  valid: boolean;
  error: string | null;
  warning: string | null;
  normalized: {
    name: string;
    nameLower: string;
    brand: string | null;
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
  } | null;
}

export function validateGeneralItemDraft(params: {
  draft: GeneralItemDraftInput;
  pharmacyId: string;
  role: UserRole | string | null;
  existingItems: GeneralItem[];
  excludeItemId?: string | null;
  isCreate: boolean;
  allowedGstRates?: number[];
}): GeneralItemValidationResult {
  const {
    draft,
    pharmacyId,
    role,
    existingItems,
    excludeItemId,
    isCreate,
    allowedGstRates = [0, 5, 12, 18],
  } = params;

  const cleanName = draft.name.trim();
  if (cleanName.length < 2 || cleanName.length > 160) {
    return { valid: false, error: 'Product name must be between 2 and 160 characters.', warning: null, normalized: null };
  }

  const pharmaWarning = detectRegulatedPharmaRisk(cleanName, draft.brand);
  if (pharmaWarning && !draft.confirmNotRegulatedMedicine) {
    return {
      valid: false,
      error: `${pharmaWarning} Please add it under Medicines or confirm it is a non-regulated retail accessory.`,
      warning: pharmaWarning,
      normalized: null,
    };
  }

  const cleanCategoryId = draft.categoryId.trim();
  if (!cleanCategoryId || cleanCategoryId.length > 64) {
    return { valid: false, error: 'Select a valid category for this general item.', warning: pharmaWarning, normalized: null };
  }

  const cleanUnit = draft.unit.trim().toLowerCase();
  if (!cleanUnit || cleanUnit.length > 30) {
    return { valid: false, error: 'Select or enter a valid selling unit (e.g. piece, bottle, pack).', warning: pharmaWarning, normalized: null };
  }

  const cleanBrand = draft.brand?.trim() ? draft.brand.trim().slice(0, 120) : null;
  const cleanSku = normalizeSku(draft.sku) || null;
  const skuLower = cleanSku ? cleanSku.toLowerCase() : null;
  const cleanPackSize = draft.packSize?.trim() ? draft.packSize.trim().slice(0, 80) : `1 ${cleanUnit}`;

  let cleanBarcode: string | null = null;
  if (draft.barcode && draft.barcode.trim()) {
    const normalizedBc = normaliseBarcode(draft.barcode);
    if (!/^\d{8,14}$/.test(normalizedBc)) {
      return { valid: false, error: 'Barcode must be 8 to 14 digits (or leave blank).', warning: pharmaWarning, normalized: null };
    }
    cleanBarcode = normalizedBc;
  }

  let cleanHsn: string | null = null;
  if (draft.hsnCode && draft.hsnCode.trim()) {
    const h = normalizeHsnCode(draft.hsnCode);
    if (!/^[0-9]{4,8}$/.test(h)) {
      return { valid: false, error: 'HSN code must be 4 to 8 numeric digits (or leave blank).', warning: pharmaWarning, normalized: null };
    }
    cleanHsn = h;
  }

  if (!allowedGstRates.includes(draft.gstPercent)) {
    return { valid: false, error: 'Selected GST rate is not configured in pharmacy tax rules.', warning: pharmaWarning, normalized: null };
  }
  if (draft.taxCategory !== 'taxable' && draft.gstPercent !== 0) {
    return {
      valid: false,
      error: `${draft.taxCategory.replace('_', '-')} items must carry a 0% GST rate.`,
      warning: pharmaWarning,
      normalized: null,
    };
  }

  if (!Number.isSafeInteger(draft.purchaseCostPaise) || draft.purchaseCostPaise < 0 || draft.purchaseCostPaise > 100000000) {
    return { valid: false, error: 'Purchase cost must be a valid non-negative amount.', warning: pharmaWarning, normalized: null };
  }

  const canPrice = canSetGeneralItemPrice(role);
  let sellingPricePaise: number | null = null;
  let mrpPaise: number | null = null;
  let pricingStatus: GeneralItemPricingStatus = 'pending_price';

  if (canPrice) {
    const hasSell = draft.sellingPricePaise != null && draft.sellingPricePaise > 0;
    const hasMrp = draft.mrpPaise != null && draft.mrpPaise > 0;
    if (hasSell || hasMrp) {
      if (!Number.isSafeInteger(draft.mrpPaise) || (draft.mrpPaise ?? 0) <= 0 || (draft.mrpPaise ?? 0) > 100000000) {
        return { valid: false, error: 'MRP must be a positive amount in rupees.', warning: pharmaWarning, normalized: null };
      }
      if (
        !Number.isSafeInteger(draft.sellingPricePaise) ||
        (draft.sellingPricePaise ?? 0) <= 0 ||
        (draft.sellingPricePaise ?? 0) > 100000000
      ) {
        return { valid: false, error: 'Selling price must be a positive amount in rupees.', warning: pharmaWarning, normalized: null };
      }
      if (draft.sellingPricePaise! > draft.mrpPaise!) {
        return { valid: false, error: 'Selling price cannot exceed MRP.', warning: pharmaWarning, normalized: null };
      }
      sellingPricePaise = draft.sellingPricePaise!;
      mrpPaise = draft.mrpPaise!;
      pricingStatus = 'configured';
    } else if (!isCreate) {
      // Editing an existing item as owner requires valid pricing when clearing isn't intended
      return { valid: false, error: 'Enter valid selling price and MRP before saving.', warning: pharmaWarning, normalized: null };
    }
  } else {
    // Non-owners CANNOT set selling price or MRP -> always saved as pending_price
    sellingPricePaise = null;
    mrpPaise = null;
    pricingStatus = 'pending_price';
  }

  if (isCreate && (!Number.isSafeInteger(draft.initialQuantity) || draft.initialQuantity < 0 || draft.initialQuantity > 1000000)) {
    return {
      valid: false,
      error: 'Initial quantity must be a whole number (0 or greater).',
      warning: pharmaWarning,
      normalized: null,
    };
  }

  const reorderLevel = Math.min(1000000, Math.max(0, Math.round(draft.reorderLevel ?? 5)));

  // Tenant-scoped duplicate checks (barcode & SKU)
  if (cleanBarcode) {
    const dupBc = existingItems.find(
      (it) =>
        it.pharmacyId === pharmacyId &&
        it.barcode === cleanBarcode &&
        (!excludeItemId || it.itemId !== excludeItemId)
    );
    if (dupBc) {
      return {
        valid: false,
        error: `Barcode ${cleanBarcode} is already assigned to "${dupBc.name}" in your pharmacy.`,
        warning: pharmaWarning,
        normalized: null,
      };
    }
  }

  if (skuLower) {
    const dupSku = existingItems.find(
      (it) =>
        it.pharmacyId === pharmacyId &&
        (!excludeItemId || it.itemId !== excludeItemId) &&
        (it.skuLower || it.sku?.toLowerCase()) === skuLower
    );
    if (dupSku) {
      return {
        valid: false,
        error: `SKU "${cleanSku}" is already used by "${dupSku.name}" in your pharmacy.`,
        warning: pharmaWarning,
        normalized: null,
      };
    }
  }

  const trackBatchExpiry = Boolean(draft.trackBatchExpiry);
  let batchNumber: string | null = null;
  let expiryDate: string | null = null;

  if (trackBatchExpiry) {
    batchNumber = draft.batchNumber?.trim() ? draft.batchNumber.trim().slice(0, 64) : null;
    expiryDate = draft.expiryDate?.trim() ? draft.expiryDate.trim().slice(0, 32) : null;
    if (!batchNumber && !expiryDate) {
      return {
        valid: false,
        error: 'Enter a batch number or expiry date, or turn off batch/expiry tracking.',
        warning: pharmaWarning,
        normalized: null,
      };
    }
  }

  return {
    valid: true,
    error: null,
    warning: pharmaWarning,
    normalized: {
      name: cleanName,
      nameLower: cleanName.toLowerCase(),
      brand: cleanBrand,
      sku: cleanSku,
      skuLower,
      barcode: cleanBarcode,
      unit: cleanUnit,
      packSize: cleanPackSize,
      purchaseCostPaise: draft.purchaseCostPaise,
      sellingPricePaise,
      mrpPaise,
      pricingStatus,
      initialQuantity: isCreate ? draft.initialQuantity : 0,
      reorderLevel,
      hsnCode: cleanHsn,
      taxCategory: draft.taxCategory,
      gstPercent: draft.gstPercent,
      trackBatchExpiry,
      batchNumber,
      expiryDate,
      supplierName: draft.supplierName?.trim() ? draft.supplierName.trim().slice(0, 160) : null,
      notes: draft.notes?.trim() ? draft.notes.trim().slice(0, 400) : null,
    },
  };
}

export function validateGeneralStockAdjustment(params: {
  currentQuantity: number;
  adjustedQuantity: number;
  reason: string;
}): { valid: boolean; error: string | null; delta: number } {
  const { currentQuantity, adjustedQuantity, reason } = params;
  if (!Number.isSafeInteger(adjustedQuantity) || adjustedQuantity < 0) {
    return {
      valid: false,
      error: 'Negative stock is not allowed. Adjusted quantity must be 0 or greater.',
      delta: 0,
    };
  }
  if (adjustedQuantity > 1000000) {
    return { valid: false, error: 'Adjusted quantity exceeds safe limit (1,000,000).', delta: 0 };
  }
  const delta = adjustedQuantity - currentQuantity;
  if (delta === 0) {
    return { valid: false, error: 'New quantity matches current stock; no adjustment needed.', delta: 0 };
  }
  if (!reason.trim() || reason.trim().length < 3) {
    return { valid: false, error: 'Provide a clear reason (at least 3 characters) for audit history.', delta: 0 };
  }
  return { valid: true, error: null, delta };
}

export function validateGeneralCategoryInput(
  name: string,
  existingCategories: GeneralItemCategory[],
  editingCategoryId?: string | null
): { valid: boolean; error: string | null; cleanName: string } {
  const cleanName = name.trim().replace(/\s+/g, ' ');
  if (cleanName.length < 2 || cleanName.length > 60) {
    return { valid: false, error: 'Category name must be between 2 and 60 characters.', cleanName: '' };
  }
  const dup = existingCategories.find(
    (c) =>
      c.categoryId !== editingCategoryId &&
      c.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (dup) {
    return { valid: false, error: `Category "${dup.name}" already exists.`, cleanName: '' };
  }
  return { valid: true, error: null, cleanName };
}

/**
 * Pure read-only adapters so existing Dashboard, Reports, and POS cart math
 * consume the single authoritative `generalItems` record without duplicating storage.
 */
export function generalItemToProductView(item: GeneralItem): Product {
  const configured = item.pricingStatus === 'configured' && item.sellingPricePaise != null && item.mrpPaise != null;
  return {
    productId: item.itemId,
    pharmacyId: item.pharmacyId,
    branchId: item.branchId,
    productType: 'general',
    categoryId: item.categoryId,
    categoryName: item.categoryName,
    brand: item.brand,
    sku: item.sku,
    skuLower: item.skuLower,
    trackBatchExpiry: item.trackBatchExpiry,
    preferredSupplierName: item.supplierName,
    preferredSupplierId: null,
    name: item.name,
    genericName: 'General Retail',
    strength: item.brand || 'Retail',
    dosageForm: 'other',
    manufacturer: item.brand || 'N/A',
    packSize: item.packSize,
    unitsPerPack: 1,
    baseUnit: item.unit,
    packagingUnits: [],
    packConfigConfirmed: true,
    sellingPricePaise: configured ? item.sellingPricePaise! : 0,
    mrpPaise: configured ? item.mrpPaise! : 0,
    gstPercent: item.gstPercent,
    hsnCode: item.hsnCode,
    taxCategory: item.taxCategory,
    isScheduleH: false,
    barcodes: item.barcode ? [item.barcode] : [],
    lowStockThreshold: item.reorderLevel,
    notes: item.notes ?? undefined,
    status: item.status,
    source: 'pharmacy_entered',
    verified: configured,
    verifiedByUid: item.createdByUid,
    verifiedAt: item.updatedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    createdByUid: item.createdByUid,
  };
}

export function generalItemToBatchView(item: GeneralItem): Batch {
  const configured = item.pricingStatus === 'configured' && item.sellingPricePaise != null && item.mrpPaise != null;
  const hasExpiry = item.trackBatchExpiry && Boolean(item.expiryDate);
  const expiryIso = hasExpiry
    ? item.expiryDate!.length === 10
      ? `${item.expiryDate}T18:29:59.999Z`
      : item.expiryDate!
    : NON_EXPIRING_BATCH_EXPIRY_ISO;

  return {
    batchId: toGeneralItemVirtualBatchId(item.itemId),
    batchKey: item.batchNumber || DEFAULT_GENERAL_BATCH_NUMBER,
    pharmacyId: item.pharmacyId,
    branchId: item.branchId,
    productId: item.itemId,
    batchNumber: item.trackBatchExpiry && item.batchNumber ? item.batchNumber : DEFAULT_GENERAL_BATCH_NUMBER,
    expiryDate: expiryIso,
    isNonExpiring: !hasExpiry,
    quantityOnHand: Math.max(0, item.currentStockQty),
    purchasePricePaise: Math.max(0, item.purchaseCostPaise),
    sellingPricePaise: configured ? item.sellingPricePaise! : 0,
    mrpPaise: configured ? item.mrpPaise! : 0,
    supplierName: item.supplierName || '',
    purchaseId: null,
    status: item.status === 'active' ? 'active' : 'written_off',
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export function generalItemMovementToStockMovementView(m: GeneralItemMovement): StockMovement {
  const typeMap: Record<GeneralItemMovement['type'], StockMovement['type']> = {
    opening: 'purchase_in',
    restock: 'purchase_in',
    adjustment: 'adjustment',
    sale_out: 'sale_out',
    sale_cancel_in: 'sale_cancel_in',
    sales_return_in: 'sales_return_in',
  };
  const refTypeMap: Record<GeneralItemMovement['type'], StockMovement['referenceType']> = {
    opening: 'manual',
    restock: 'purchase',
    adjustment: 'inventory_adjustment',
    sale_out: 'sale',
    sale_cancel_in: 'sale_cancel',
    sales_return_in: 'sales_return',
  };
  return {
    id: m.movementId,
    pharmacyId: m.pharmacyId,
    branchId: m.branchId,
    batchId: toGeneralItemVirtualBatchId(m.itemId),
    productId: m.itemId,
    type: typeMap[m.type],
    quantityDelta: m.quantityDelta,
    balanceAfter: m.balanceAfter,
    referenceType: refTypeMap[m.type],
    referenceId: m.referenceId || m.itemId,
    reason: m.reason,
    createdByUid: m.createdByUid,
    createdAt: m.createdAt,
  };
}
