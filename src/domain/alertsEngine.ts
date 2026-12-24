import type {
  Batch,
  Branch,
  GeneralItem,
  InventoryAdjustment,
  PharmacySettings,
  Product,
  Purchase,
  Sale,
  StockMovement,
  Supplier,
} from '../types/pharmacy.ts';
import {
  buildExpiryManagementSummary,
  doesRecordMatchBranch,
  type ExpiryManagementSummary,
} from './inventoryErp.ts';
import {
  computeSmartReorderSuggestions,
  type SmartReorderSuggestion,
} from './inventoryIntelligence.ts';
import {
  generalItemToBatchView,
  generalItemToProductView,
  isNonExpiringBatch,
} from './generalItems.ts';
import { formatExpiryDisplay, getDaysUntilExpiry, isBatchExpired } from './rules.ts';

export type UnifiedAlertCategory =
  | 'out_of_stock'
  | 'low_stock'
  | 'expiring_soon'
  | 'expired';

export type UnifiedAlertSeverity = 'critical' | 'high' | 'warning';

export type ExpiringWindowBucket = '0_30' | '31_60' | '61_90' | 'extended';

export interface AlertBatchDistribution {
  batchId: string;
  batchNumber: string;
  quantityOnHand: number;
  expiryDate: string;
  isNonExpiring: boolean;
  status: Batch['status'];
  isExpired: boolean;
  daysRemaining: number | null;
}

export interface UnifiedInventoryAlert {
  id: string;
  category: UnifiedAlertCategory;
  severity: UnifiedAlertSeverity;
  fingerprint: string;
  isDismissed: boolean;
  pharmacyId: string;
  branchId: string | null;
  branchName: string;
  productId: string;
  generalItemId: string | null;
  batchId: string | null;
  itemKind: 'medicine' | 'general';
  productName: string;
  subtitle: string;
  sku: string | null;
  barcode: string | null;
  baseUnit: string;
  batchNumber: string | null;
  expiryDate: string | null;
  expiryDisplay: string | null;
  daysRemaining: number | null;
  expiringWindow: ExpiringWindowBucket | null;
  currentStock: number;
  batchQuantity: number | null;
  reorderThreshold: number;
  deficitUnits: number;
  expiredUnits: number;
  quarantinedUnits: number;
  batchCount: number;
  batches: AlertBatchDistribution[];
  costValuePaise: number;
  mrpValuePaise: number;
  supplierName: string | null;
  statusLabel: string;
  explanation: string;
}

export interface UnifiedAlertsCounts {
  all: number;
  lowStock: number;
  outOfStock: number;
  expiringSoon: number;
  expiring30: number;
  expiring60: number;
  expiring90: number;
  expired: number;
  returnCandidates: number;
  quarantined: number;
  writtenOff: number;
  reorder: number;
  dismissedCount: number;
  activeVisibleCount: number;
}

export interface UnifiedAlertsResult {
  branchId: string | null;
  defaultBranchId: string | null;
  branchName: string;
  warningWindowDays: number;
  defaultLowStockThreshold: number;
  allAlerts: UnifiedInventoryAlert[];
  outOfStockAlerts: UnifiedInventoryAlert[];
  lowStockAlerts: UnifiedInventoryAlert[];
  expiringSoonAlerts: UnifiedInventoryAlert[];
  expiredAlerts: UnifiedInventoryAlert[];
  counts: UnifiedAlertsCounts;
  expirySummary: ExpiryManagementSummary;
  reorderSuggestions: SmartReorderSuggestion[];
}

export interface UnifiedAlertsInput {
  products: Product[];
  batches: Batch[];
  generalItems?: GeneralItem[];
  branches?: Branch[];
  branchId: string | null;
  defaultBranchId?: string | null;
  pharmacySettings?: PharmacySettings | null;
  stockMovements?: StockMovement[];
  inventoryAdjustments?: InventoryAdjustment[];
  sales?: Sale[];
  purchases?: Purchase[];
  suppliers?: Supplier[];
  referenceDate?: Date;
  dismissedFingerprints?: Record<string, string>;
}

/**
 * Normalizes Firestore Timestamp, Date, epoch ms, or date strings into ISO/calendar strings
 * without failing when an intermediate repository passes raw snapshot data.
 */
export function normalizeAlertTimestamp(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'object') {
    const maybe = value as { toDate?: () => Date; seconds?: number; nanoseconds?: number };
    if (typeof maybe.toDate === 'function') {
      try {
        const d = maybe.toDate();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
      } catch {
        return null;
      }
    }
    if (typeof maybe.seconds === 'number' && Number.isFinite(maybe.seconds)) {
      const ns = typeof maybe.nanoseconds === 'number' ? maybe.nanoseconds : 0;
      const d = new Date(maybe.seconds * 1000 + Math.floor(ns / 1e6));
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
  }
  return null;
}

export function resolveEffectiveDefaultBranchId(params: {
  defaultBranchId?: string | null;
  pharmacySettings?: Pick<PharmacySettings, 'defaultBranchId'> | null;
  branches?: Array<Pick<Branch, 'branchId' | 'isDefault'>>;
}): string | null {
  if (params.defaultBranchId) return params.defaultBranchId;
  if (params.pharmacySettings?.defaultBranchId) return params.pharmacySettings.defaultBranchId;
  const fallback = params.branches?.find((b) => b.isDefault)?.branchId;
  return fallback || null;
}

export function resolveWarningWindowDays(
  pharmacySettings?: Pick<PharmacySettings, 'expiryAlertDays'> | null
): number {
  const configured = pharmacySettings?.expiryAlertDays;
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return Math.min(365, Math.max(7, Math.round(configured)));
  }
  return 90;
}

const SEVERITY_RANK: Record<UnifiedAlertSeverity, number> = {
  critical: 0,
  high: 1,
  warning: 2,
};

const CATEGORY_RANK: Record<UnifiedAlertCategory, number> = {
  expired: 0,
  out_of_stock: 1,
  expiring_soon: 2,
  low_stock: 3,
};

function resolveExpiringWindow(daysRemaining: number): ExpiringWindowBucket {
  if (daysRemaining <= 30) return '0_30';
  if (daysRemaining <= 60) return '31_60';
  if (daysRemaining <= 90) return '61_90';
  return 'extended';
}

export function matchesAlertSearch(
  alert: Pick<
    UnifiedInventoryAlert,
    'productName' | 'subtitle' | 'sku' | 'barcode' | 'batchNumber' | 'supplierName' | 'batches'
  >,
  rawQuery: string
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (alert.productName.toLowerCase().includes(q)) return true;
  if (alert.subtitle.toLowerCase().includes(q)) return true;
  if (alert.sku && alert.sku.toLowerCase().includes(q)) return true;
  if (alert.barcode && alert.barcode.toLowerCase().includes(q)) return true;
  if (alert.batchNumber && alert.batchNumber.toLowerCase().includes(q)) return true;
  if (alert.supplierName && alert.supplierName.toLowerCase().includes(q)) return true;
  return alert.batches.some((b) => b.batchNumber.toLowerCase().includes(q));
}

export function computeUnifiedAlertsSummary(input: UnifiedAlertsInput): UnifiedAlertsResult {
  const {
    products,
    batches,
    generalItems = [],
    branches = [],
    branchId,
    defaultBranchId,
    pharmacySettings,
    stockMovements = [],
    inventoryAdjustments = [],
    sales = [],
    purchases = [],
    suppliers = [],
    referenceDate = new Date(),
    dismissedFingerprints = {},
  } = input;

  const effectiveDefaultBranchId = resolveEffectiveDefaultBranchId({
    defaultBranchId,
    pharmacySettings,
    branches,
  });

  const branchNameById = new Map<string, string>();
  for (const br of branches) {
    branchNameById.set(br.branchId, br.name);
  }
  const activeBranchName =
    branchId === 'ALL'
      ? 'All Branches'
      : branchId
        ? branchNameById.get(branchId) || 'Active Branch'
        : effectiveDefaultBranchId
          ? branchNameById.get(effectiveDefaultBranchId) || 'Main Branch'
          : 'Main Branch';

  const warningWindowDays = resolveWarningWindowDays(pharmacySettings);
  const defaultLowStockThreshold =
    typeof pharmacySettings?.lowStockDefaultThreshold === 'number' &&
    Number.isFinite(pharmacySettings.lowStockDefaultThreshold) &&
    pharmacySettings.lowStockDefaultThreshold >= 0
      ? Math.round(pharmacySettings.lowStockDefaultThreshold)
      : 0;

  // Merge Medicine products & General Retail items cleanly without duplicate productIds
  const generalItemById = new Map<string, GeneralItem>();
  for (const item of generalItems) {
    generalItemById.set(item.itemId, item);
  }

  const productMap = new Map<string, Product>();
  for (const p of products) {
    productMap.set(p.productId, p);
  }
  for (const gi of generalItems) {
    if (!productMap.has(gi.itemId)) {
      productMap.set(gi.itemId, generalItemToProductView(gi));
    }
  }

  const mergedProducts = Array.from(productMap.values());

  const batchMap = new Map<string, Batch>();
  for (const b of batches) {
    batchMap.set(b.batchId, b);
  }
  for (const gi of generalItems) {
    const virtualBatch = generalItemToBatchView(gi);
    if (!batchMap.has(virtualBatch.batchId)) {
      batchMap.set(virtualBatch.batchId, virtualBatch);
    }
  }
  const mergedBatches = Array.from(batchMap.values());

  // Branch-scope batches strictly (both real medicine batches & virtual general item batches)
  const branchScopedBatches = mergedBatches.filter((b) =>
    doesRecordMatchBranch(b.branchId, branchId, effectiveDefaultBranchId)
  );

  // Filter active catalog items matching the active branch
  const activeScopedProducts = mergedProducts.filter((p) => {
    if (p.status !== 'active') return false;
    if ((p.productType || 'medicine') === 'general') {
      return doesRecordMatchBranch(p.branchId, branchId, effectiveDefaultBranchId);
    }
    if (p.branchId) {
      return doesRecordMatchBranch(p.branchId, branchId, effectiveDefaultBranchId);
    }
    return true;
  });

  // Group branch-scoped batches by productId
  const batchesByProductId = new Map<string, Batch[]>();
  for (const b of branchScopedBatches) {
    const list = batchesByProductId.get(b.productId);
    if (list) list.push(b);
    else batchesByProductId.set(b.productId, [b]);
  }

  const outOfStockAlerts: UnifiedInventoryAlert[] = [];
  const lowStockAlerts: UnifiedInventoryAlert[] = [];
  const expiringSoonAlerts: UnifiedInventoryAlert[] = [];
  const expiredAlerts: UnifiedInventoryAlert[] = [];

  const isDismissed = (id: string, fingerprint: string): boolean =>
    dismissedFingerprints[id] === fingerprint;

  for (const p of activeScopedProducts) {
    const isGeneral = (p.productType || 'medicine') === 'general';
    const gi = isGeneral ? generalItemById.get(p.productId) : undefined;
    const itemKind: 'medicine' | 'general' = isGeneral ? 'general' : 'medicine';
    const itemBatches = batchesByProductId.get(p.productId) || [];

    const reorderThreshold = Math.max(
      0,
      p.minStockUnits ?? p.lowStockThreshold ?? defaultLowStockThreshold
    );

    const sku = gi?.sku ?? p.sku ?? null;
    const barcode = gi?.barcode ?? (Array.isArray(p.barcodes) && p.barcodes.length > 0 ? p.barcodes[0] : null);
    const subtitle = isGeneral
      ? [gi?.brand || p.brand, gi?.categoryName || p.categoryName].filter(Boolean).join(' · ') || 'General Retail'
      : [p.strength, p.genericName].filter(Boolean).join(' · ') || p.dosageForm;
    const itemBranchId = p.branchId ?? (branchId && branchId !== 'ALL' ? branchId : effectiveDefaultBranchId);
    const itemBranchName = itemBranchId
      ? branchNameById.get(itemBranchId) || activeBranchName
      : activeBranchName;

    let sellableUnits = 0;
    let expiredUnits = 0;
    let quarantinedUnits = 0;
    const batchDistribution: AlertBatchDistribution[] = [];

    for (const b of itemBatches) {
      const normalizedExpiry = normalizeAlertTimestamp(b.expiryDate) || '';
      const nonExpiring = isNonExpiringBatch({
        isNonExpiring: b.isNonExpiring,
        expiryDate: normalizedExpiry,
      });

      if (b.status === 'quarantined') {
        const qUnits = Math.max(0, b.quarantinedQuantity ?? b.quantityOnHand);
        quarantinedUnits += qUnits;
        batchDistribution.push({
          batchId: b.batchId,
          batchNumber: b.batchNumber,
          quantityOnHand: qUnits,
          expiryDate: normalizedExpiry,
          isNonExpiring: nonExpiring,
          status: b.status,
          isExpired: !nonExpiring && isBatchExpired(normalizedExpiry, referenceDate),
          daysRemaining: nonExpiring ? null : getDaysUntilExpiry(normalizedExpiry, referenceDate),
        });
        continue;
      }

      if (b.status !== 'active' || b.quantityOnHand <= 0) {
        continue;
      }

      const expired = !nonExpiring && isBatchExpired(normalizedExpiry, referenceDate);
      const daysLeft = nonExpiring ? null : getDaysUntilExpiry(normalizedExpiry, referenceDate);

      batchDistribution.push({
        batchId: b.batchId,
        batchNumber: b.batchNumber,
        quantityOnHand: b.quantityOnHand,
        expiryDate: normalizedExpiry,
        isNonExpiring: nonExpiring,
        status: b.status,
        isExpired: expired,
        daysRemaining: daysLeft,
      });

      if (expired) {
        expiredUnits += b.quantityOnHand;

        const alertId = `expired:${itemKind}:${b.batchId}`;
        const fingerprint = `exp:${b.quantityOnHand}:${normalizedExpiry}:${b.status}`;
        expiredAlerts.push({
          id: alertId,
          category: 'expired',
          severity: 'critical',
          fingerprint,
          isDismissed: isDismissed(alertId, fingerprint),
          pharmacyId: p.pharmacyId,
          branchId: b.branchId ?? itemBranchId,
          branchName:
            (b.branchId && branchNameById.get(b.branchId)) || itemBranchName,
          productId: p.productId,
          generalItemId: isGeneral ? p.productId : null,
          batchId: isGeneral ? null : b.batchId,
          itemKind,
          productName: p.name,
          subtitle,
          sku,
          barcode,
          baseUnit: p.baseUnit || gi?.unit || 'units',
          batchNumber: b.batchNumber,
          expiryDate: normalizedExpiry,
          expiryDisplay: formatExpiryDisplay(normalizedExpiry),
          daysRemaining: daysLeft,
          expiringWindow: null,
          currentStock: b.quantityOnHand,
          batchQuantity: b.quantityOnHand,
          reorderThreshold,
          deficitUnits: b.quantityOnHand,
          expiredUnits: b.quantityOnHand,
          quarantinedUnits: 0,
          batchCount: 1,
          batches: [batchDistribution[batchDistribution.length - 1]],
          costValuePaise: b.quantityOnHand * b.purchasePricePaise,
          mrpValuePaise: b.quantityOnHand * b.sellingPricePaise,
          supplierName: b.supplierName || p.preferredSupplierName || null,
          statusLabel: 'Expired — Do Not Dispense',
          explanation:
            daysLeft !== null && daysLeft < 0
              ? `Expired ${Math.abs(daysLeft)} day(s) ago (${formatExpiryDisplay(normalizedExpiry)}). Excluded from sellable stock.`
              : `Expired batch (${formatExpiryDisplay(normalizedExpiry)}). Excluded from sellable stock.`,
        });
      } else {
        sellableUnits += b.quantityOnHand;

        if (!nonExpiring && daysLeft !== null && daysLeft >= 0 && daysLeft <= warningWindowDays) {
          const windowBucket = resolveExpiringWindow(daysLeft);
          const alertId = `expiring:${itemKind}:${b.batchId}`;
          const fingerprint = `soon:${b.quantityOnHand}:${normalizedExpiry}:${warningWindowDays}`;
          expiringSoonAlerts.push({
            id: alertId,
            category: 'expiring_soon',
            severity: daysLeft <= 30 ? 'high' : 'warning',
            fingerprint,
            isDismissed: isDismissed(alertId, fingerprint),
            pharmacyId: p.pharmacyId,
            branchId: b.branchId ?? itemBranchId,
            branchName:
              (b.branchId && branchNameById.get(b.branchId)) || itemBranchName,
            productId: p.productId,
            generalItemId: isGeneral ? p.productId : null,
            batchId: isGeneral ? null : b.batchId,
            itemKind,
            productName: p.name,
            subtitle,
            sku,
            barcode,
            baseUnit: p.baseUnit || gi?.unit || 'units',
            batchNumber: b.batchNumber,
            expiryDate: normalizedExpiry,
            expiryDisplay: formatExpiryDisplay(normalizedExpiry),
            daysRemaining: daysLeft,
            expiringWindow: windowBucket,
            currentStock: b.quantityOnHand,
            batchQuantity: b.quantityOnHand,
            reorderThreshold,
            deficitUnits: 0,
            expiredUnits: 0,
            quarantinedUnits: 0,
            batchCount: 1,
            batches: [batchDistribution[batchDistribution.length - 1]],
            costValuePaise: b.quantityOnHand * b.purchasePricePaise,
            mrpValuePaise: b.quantityOnHand * b.sellingPricePaise,
            supplierName: b.supplierName || p.preferredSupplierName || null,
            statusLabel:
              daysLeft === 0
                ? 'Expires Today'
                : daysLeft <= 30
                  ? 'Expiring ≤ 30 Days'
                  : daysLeft <= 60
                    ? 'Expiring 31–60 Days'
                    : daysLeft <= 90
                      ? 'Expiring 61–90 Days'
                      : `Expiring ≤ ${warningWindowDays} Days`,
            explanation: `${b.quantityOnHand} ${p.baseUnit || 'units'} expire in ${daysLeft} day(s) (${formatExpiryDisplay(normalizedExpiry)}).`,
          });
        }
      }
    }

    batchDistribution.sort((a, b) => (a.daysRemaining ?? 99999) - (b.daysRemaining ?? 99999));

    const earliestSellable = batchDistribution.find((b) => b.status === 'active' && !b.isExpired);

    if (sellableUnits === 0) {
      const alertId = `out_of_stock:${itemKind}:${p.productId}`;
      const fingerprint = `oos:${sellableUnits}:${expiredUnits}:${quarantinedUnits}:${reorderThreshold}`;
      const notes: string[] = [];
      if (expiredUnits > 0) notes.push(`${expiredUnits} expired`);
      if (quarantinedUnits > 0) notes.push(`${quarantinedUnits} quarantined`);
      const nonSellableSuffix = notes.length > 0 ? ` (${notes.join(', ')} excluded)` : '';
      const needed = reorderThreshold > 0 ? reorderThreshold : Math.max(1, p.unitsPerPack || 1);

      outOfStockAlerts.push({
        id: alertId,
        category: 'out_of_stock',
        severity: 'critical',
        fingerprint,
        isDismissed: isDismissed(alertId, fingerprint),
        pharmacyId: p.pharmacyId,
        branchId: itemBranchId,
        branchName: itemBranchName,
        productId: p.productId,
        generalItemId: isGeneral ? p.productId : null,
        batchId: null,
        itemKind,
        productName: p.name,
        subtitle,
        sku,
        barcode,
        baseUnit: p.baseUnit || gi?.unit || 'units',
        batchNumber: batchDistribution[0]?.batchNumber ?? null,
        expiryDate: batchDistribution[0]?.expiryDate ?? null,
        expiryDisplay:
          batchDistribution[0] && !batchDistribution[0].isNonExpiring
            ? formatExpiryDisplay(batchDistribution[0].expiryDate)
            : null,
        daysRemaining: batchDistribution[0]?.daysRemaining ?? null,
        expiringWindow: null,
        currentStock: 0,
        batchQuantity: null,
        reorderThreshold,
        deficitUnits: needed,
        expiredUnits,
        quarantinedUnits,
        batchCount: batchDistribution.length,
        batches: batchDistribution,
        costValuePaise: 0,
        mrpValuePaise: 0,
        supplierName: p.preferredSupplierName || null,
        statusLabel: 'Out of Stock',
        explanation: `0 sellable ${p.baseUnit || 'units'} available${nonSellableSuffix}. Need ${needed} to reach threshold.`,
      });
    } else if (reorderThreshold > 0 && sellableUnits <= reorderThreshold) {
      const deficitUnits = Math.max(0, reorderThreshold - sellableUnits);
      const alertId = `low_stock:${itemKind}:${p.productId}`;
      const fingerprint = `low:${sellableUnits}:${reorderThreshold}:${batchDistribution.length}`;
      const severity: UnifiedAlertSeverity =
        sellableUnits <= Math.max(1, Math.floor(reorderThreshold * 0.25)) ? 'high' : 'warning';

      lowStockAlerts.push({
        id: alertId,
        category: 'low_stock',
        severity,
        fingerprint,
        isDismissed: isDismissed(alertId, fingerprint),
        pharmacyId: p.pharmacyId,
        branchId: itemBranchId,
        branchName: itemBranchName,
        productId: p.productId,
        generalItemId: isGeneral ? p.productId : null,
        batchId: earliestSellable && !isGeneral ? earliestSellable.batchId : null,
        itemKind,
        productName: p.name,
        subtitle,
        sku,
        barcode,
        baseUnit: p.baseUnit || gi?.unit || 'units',
        batchNumber: earliestSellable?.batchNumber ?? null,
        expiryDate: earliestSellable?.expiryDate ?? null,
        expiryDisplay:
          earliestSellable && !earliestSellable.isNonExpiring
            ? formatExpiryDisplay(earliestSellable.expiryDate)
            : null,
        daysRemaining: earliestSellable?.daysRemaining ?? null,
        expiringWindow: null,
        currentStock: sellableUnits,
        batchQuantity: null,
        reorderThreshold,
        deficitUnits,
        expiredUnits,
        quarantinedUnits,
        batchCount: batchDistribution.filter((b) => b.status === 'active' && !b.isExpired).length,
        batches: batchDistribution,
        costValuePaise: 0,
        mrpValuePaise: 0,
        supplierName: p.preferredSupplierName || null,
        statusLabel: sellableUnits === reorderThreshold ? 'At Reorder Threshold' : 'Low Stock',
        explanation:
          deficitUnits > 0
            ? `${sellableUnits} sellable vs threshold ${reorderThreshold} (short by ${deficitUnits}).`
            : `${sellableUnits} sellable has reached the reorder threshold (${reorderThreshold}).`,
      });
    }
  }

  // Deterministic ordering within categories
  outOfStockAlerts.sort((a, b) => b.deficitUnits - a.deficitUnits || a.productName.localeCompare(b.productName));
  lowStockAlerts.sort((a, b) => a.currentStock - b.currentStock || b.deficitUnits - a.deficitUnits || a.productName.localeCompare(b.productName));
  expiringSoonAlerts.sort((a, b) => (a.daysRemaining ?? 9999) - (b.daysRemaining ?? 9999) || a.productName.localeCompare(b.productName));
  expiredAlerts.sort((a, b) => (a.daysRemaining ?? -9999) - (b.daysRemaining ?? -9999) || a.productName.localeCompare(b.productName));

  const allAlerts = [
    ...expiredAlerts,
    ...outOfStockAlerts,
    ...expiringSoonAlerts,
    ...lowStockAlerts,
  ].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const catDiff = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
    if (catDiff !== 0) return catDiff;
    return a.productName.localeCompare(b.productName);
  });

  // Preserve full existing Expiry Management & Reorder Intelligence using unified active-product records
  const activeBatchInput = branchScopedBatches.filter((b) => {
    if (b.status === 'quarantined' || b.status === 'written_off') return true;
    const prod = productMap.get(b.productId);
    if (!prod || prod.status !== 'active') return false;
    const normalizedExpiry = normalizeAlertTimestamp(b.expiryDate) || '';
    return !isNonExpiringBatch({ isNonExpiring: b.isNonExpiring, expiryDate: normalizedExpiry });
  });

  const expirySummary = buildExpiryManagementSummary({
    batches: activeBatchInput,
    products: mergedProducts,
    stockMovements,
    inventoryAdjustments,
    branchId,
    defaultBranchId: effectiveDefaultBranchId,
    referenceDate,
  });

  const reorderSuggestions = computeSmartReorderSuggestions({
    products: activeScopedProducts.filter((p) => (p.productType || 'medicine') !== 'general'),
    batches: mergedBatches.filter((b) => {
      const normalizedExpiry = normalizeAlertTimestamp(b.expiryDate) || '';
      return !isNonExpiringBatch({ isNonExpiring: b.isNonExpiring, expiryDate: normalizedExpiry });
    }),
    sales,
    purchases,
    suppliers,
    branchId,
    defaultBranchId: effectiveDefaultBranchId,
    referenceDate,
  });

  const dismissedCount = allAlerts.filter((a) => a.isDismissed).length;
  const activeVisibleCount = allAlerts.length - dismissedCount;

  const counts: UnifiedAlertsCounts = {
    all: allAlerts.length,
    lowStock: lowStockAlerts.length,
    outOfStock: outOfStockAlerts.length,
    expiringSoon: expiringSoonAlerts.length,
    expiring30: expiringSoonAlerts.filter((a) => a.expiringWindow === '0_30').length,
    expiring60: expiringSoonAlerts.filter((a) => a.expiringWindow === '31_60').length,
    expiring90: expiringSoonAlerts.filter((a) => a.expiringWindow === '61_90').length,
    expired: expiredAlerts.length,
    returnCandidates: expirySummary.supplierReturnCandidates.length,
    quarantined: expirySummary.quarantinedBatches.length,
    writtenOff: expirySummary.writtenOffBatches.length,
    reorder: reorderSuggestions.length,
    dismissedCount,
    activeVisibleCount,
  };

  return {
    branchId,
    defaultBranchId: effectiveDefaultBranchId,
    branchName: activeBranchName,
    warningWindowDays,
    defaultLowStockThreshold,
    allAlerts,
    outOfStockAlerts,
    lowStockAlerts,
    expiringSoonAlerts,
    expiredAlerts,
    counts,
    expirySummary,
    reorderSuggestions,
  };
}

/**
 * Shared badge helper for DesktopSidebar and BottomNav so every navigation surface
 * matches the exact branch-scoped, active-inventory alert count of `/alerts`.
 */
export function computeNavigationAlertCount(params: {
  products: Product[];
  batches: Batch[];
  generalItems?: GeneralItem[];
  branches?: Branch[];
  branchId: string | null;
  defaultBranchId?: string | null;
  pharmacySettings?: PharmacySettings | null;
  referenceDate?: Date;
  dismissedFingerprints?: Record<string, string>;
}): number {
  const result = computeUnifiedAlertsSummary(params);
  return result.counts.activeVisibleCount;
}
