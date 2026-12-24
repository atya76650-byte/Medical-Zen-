import type {
  Batch,
  InventoryAdjustment,
  InventoryAdjustmentReason,
  PackagingUnitConfig,
  PackagingUnitName,
  Product,
  Purchase,
  Sale,
  StockMovement,
  StockMovementType,
  Supplier,
} from '../types/pharmacy.ts';
import { getDaysUntilExpiry, getKolkataExpiryEndMs, isBatchExpired } from './rules.ts';

// ============================================================================
// 1. Pack & Base-Unit Conversion Engine (Zero Implicit Catalogue Inference)
// ============================================================================

export interface EffectivePackagingOption {
  unitName: PackagingUnitName;
  label: string;
  unitsPerPackaging: number;
  isBaseUnit: boolean;
  isDefaultSaleUnit: boolean;
  isDefaultPurchaseUnit: boolean;
}

export function getProductBaseUnitLabel(product: Pick<Product, 'baseUnit'>): string {
  return (product.baseUnit || 'unit').trim() || 'unit';
}

export function getConfirmedPackagingOptions(
  product: Pick<Product, 'baseUnit' | 'packagingUnits' | 'packConfigConfirmed'>
): EffectivePackagingOption[] {
  const baseLabel = getProductBaseUnitLabel(product);
  const normalizedBaseUnitName: PackagingUnitName =
    baseLabel === 'tablet' || baseLabel === 'bottle' || baseLabel === 'pack' || baseLabel === 'strip' || baseLabel === 'box'
      ? (baseLabel as PackagingUnitName)
      : 'unit';

  const baseOption: EffectivePackagingOption = {
    unitName: normalizedBaseUnitName,
    label: `${baseLabel} (Base = 1)`,
    unitsPerPackaging: 1,
    isBaseUnit: true,
    isDefaultSaleUnit: true,
    isDefaultPurchaseUnit: true,
  };

  if (product.packConfigConfirmed !== true || !Array.isArray(product.packagingUnits)) {
    return [baseOption];
  }

  const seen = new Set<string>([baseOption.unitName]);
  const extras: EffectivePackagingOption[] = [];

  for (const cfg of product.packagingUnits) {
    if (!cfg || !cfg.unitName || !Number.isInteger(cfg.unitsPerPackaging) || cfg.unitsPerPackaging < 1) {
      continue;
    }
    if (cfg.unitsPerPackaging === 1 && cfg.unitName === baseOption.unitName) {
      baseOption.isDefaultSaleUnit = Boolean(cfg.isDefaultSaleUnit ?? baseOption.isDefaultSaleUnit);
      baseOption.isDefaultPurchaseUnit = Boolean(cfg.isDefaultPurchaseUnit ?? baseOption.isDefaultPurchaseUnit);
      continue;
    }
    if (seen.has(cfg.unitName)) continue;
    seen.add(cfg.unitName);
    extras.push({
      unitName: cfg.unitName,
      label: cfg.label?.trim() || `${cfg.unitName} (${cfg.unitsPerPackaging} ${baseLabel})`,
      unitsPerPackaging: cfg.unitsPerPackaging,
      isBaseUnit: cfg.unitsPerPackaging === 1,
      isDefaultSaleUnit: Boolean(cfg.isDefaultSaleUnit),
      isDefaultPurchaseUnit: Boolean(cfg.isDefaultPurchaseUnit),
    });
  }

  if (extras.some((e) => e.isDefaultSaleUnit)) {
    baseOption.isDefaultSaleUnit = false;
  }
  if (extras.some((e) => e.isDefaultPurchaseUnit)) {
    baseOption.isDefaultPurchaseUnit = false;
  }

  return [baseOption, ...extras];
}

export function convertPackagingToBaseUnits(
  product: Pick<Product, 'name' | 'baseUnit' | 'packagingUnits' | 'packConfigConfirmed'>,
  unitName: PackagingUnitName | string,
  packQuantity: number
): {
  baseUnits: number;
  unitsPerPackaging: number;
  unitName: string;
} {
  if (!Number.isInteger(packQuantity) || packQuantity <= 0) {
    throw new Error(`Quantity must be a positive whole number for ${product.name}.`);
  }

  const cleanUnit = (unitName || '').trim().toLowerCase();
  const baseLabel = getProductBaseUnitLabel(product).toLowerCase();

  if (!cleanUnit || cleanUnit === 'unit' || cleanUnit === baseLabel) {
    return {
      baseUnits: packQuantity,
      unitsPerPackaging: 1,
      unitName: cleanUnit || baseLabel || 'unit',
    };
  }

  if (product.packConfigConfirmed !== true) {
    throw new Error(
      `Pack configuration is unconfirmed for "${product.name}". Confirm packaging conversions explicitly before transacting in ${cleanUnit}.`
    );
  }

  const matched = (product.packagingUnits || []).find(
    (u) => u.unitName.toLowerCase() === cleanUnit
  );
  if (!matched || !Number.isInteger(matched.unitsPerPackaging) || matched.unitsPerPackaging < 1) {
    throw new Error(
      `Packaging unit "${cleanUnit}" is not configured for "${product.name}".`
    );
  }

  return {
    baseUnits: packQuantity * matched.unitsPerPackaging,
    unitsPerPackaging: matched.unitsPerPackaging,
    unitName: matched.unitName,
  };
}

export function formatBaseUnitsWithPackSummary(
  product: Pick<Product, 'baseUnit' | 'packagingUnits' | 'packConfigConfirmed'>,
  baseUnits: number
): string {
  const baseLabel = getProductBaseUnitLabel(product);
  const absUnits = Math.abs(baseUnits);
  if (product.packConfigConfirmed !== true || !Array.isArray(product.packagingUnits)) {
    return `${baseUnits} ${baseLabel}${absUnits === 1 ? '' : 's'}`;
  }
  const stripOrPack = product.packagingUnits
    .filter((u) => u.unitsPerPackaging > 1)
    .sort((a, b) => a.unitsPerPackaging - b.unitsPerPackaging)[0];
  if (!stripOrPack) {
    return `${baseUnits} ${baseLabel}${absUnits === 1 ? '' : 's'}`;
  }
  const wholePacks = Math.floor(absUnits / stripOrPack.unitsPerPackaging);
  const rem = absUnits % stripOrPack.unitsPerPackaging;
  if (wholePacks <= 0) {
    return `${baseUnits} ${baseLabel}${absUnits === 1 ? '' : 's'}`;
  }
  const packSummary = rem > 0
    ? `${wholePacks} ${stripOrPack.unitName} + ${rem} ${baseLabel}`
    : `${wholePacks} ${stripOrPack.unitName}${wholePacks === 1 ? '' : 's'}`;
  return `${baseUnits} ${baseLabel} (${packSummary})`;
}

// ============================================================================
// 2. Branch Isolation & FEFO Batch Selection Engine
// ============================================================================

export function doesRecordMatchBranch(
  recordBranchId: string | null | undefined,
  selectedBranchId: string | null | undefined,
  defaultBranchId?: string | null
): boolean {
  if (!selectedBranchId) return true;
  if (recordBranchId === selectedBranchId) return true;
  if (!recordBranchId && defaultBranchId && selectedBranchId === defaultBranchId) {
    return true;
  }
  return false;
}

export interface FefoSelectionOptions {
  branchId?: string | null;
  defaultBranchId?: string | null;
  referenceDate?: Date;
}

export function selectFefoBatches(
  batches: Batch[],
  productId: string,
  options: FefoSelectionOptions = {}
): Batch[] {
  const refDate = options.referenceDate ?? new Date();
  return batches
    .filter((b) => {
      if (b.productId !== productId) return false;
      if (b.status !== 'active') return false;
      if (!Number.isInteger(b.quantityOnHand) || b.quantityOnHand <= 0) return false;
      if (isBatchExpired(b.expiryDate, refDate)) return false;
      if (!doesRecordMatchBranch(b.branchId, options.branchId, options.defaultBranchId)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const expA = getKolkataExpiryEndMs(a.expiryDate);
      const expB = getKolkataExpiryEndMs(b.expiryDate);
      if (expA !== expB) return expA - expB;
      const createdCmp = (a.createdAt || '').localeCompare(b.createdAt || '');
      if (createdCmp !== 0) return createdCmp;
      return a.batchId.localeCompare(b.batchId);
    });
}

export function pickDefaultFefoBatch(
  batches: Batch[],
  productId: string,
  options: FefoSelectionOptions = {}
): Batch | null {
  return selectFefoBatches(batches, productId, options)[0] ?? null;
}

export function allocateFefoStock(
  batches: Batch[],
  productId: string,
  requestedBaseUnits: number,
  options: FefoSelectionOptions = {}
): {
  allocations: Array<{ batch: Batch; quantity: number }>;
  totalAllocated: number;
  shortfall: number;
} {
  if (!Number.isInteger(requestedBaseUnits) || requestedBaseUnits <= 0) {
    return { allocations: [], totalAllocated: 0, shortfall: 0 };
  }
  const eligible = selectFefoBatches(batches, productId, options);
  const allocations: Array<{ batch: Batch; quantity: number }> = [];
  let remaining = requestedBaseUnits;

  for (const batch of eligible) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, batch.quantityOnHand);
    if (take > 0) {
      allocations.push({ batch, quantity: take });
      remaining -= take;
    }
  }

  return {
    allocations,
    totalAllocated: requestedBaseUnits - remaining,
    shortfall: remaining,
  };
}

// ============================================================================
// 3. Authorized Inventory Adjustment Rules
// ============================================================================

export const INVENTORY_ADJUSTMENT_REASON_META: Record<
  InventoryAdjustmentReason,
  {
    label: string;
    movementType: StockMovementType;
    direction: 'decrease' | 'increase' | 'either';
    requiresZeroStock?: boolean;
  }
> = {
  damage: { label: 'Damage / Breakage', movementType: 'write_off', direction: 'decrease' },
  physical_count_mismatch: {
    label: 'Physical Count / Stocktake Mismatch',
    movementType: 'adjustment',
    direction: 'either',
  },
  expired_stock: { label: 'Expired Stock Write-Off', movementType: 'write_off', direction: 'decrease' },
  recalled_stock: { label: 'Manufacturer / Regulatory Recall', movementType: 'write_off', direction: 'decrease' },
  theft_or_loss: { label: 'Theft / Pilferage / Loss', movementType: 'write_off', direction: 'decrease' },
  supplier_return: { label: 'Supplier Return Adjustment', movementType: 'return_out', direction: 'decrease' },
  inward_correction: {
    label: 'Correction of Inward Entry',
    movementType: 'adjustment',
    direction: 'either',
  },
};

export function validateInventoryAdjustmentRequest(params: {
  previousQuantity: number;
  adjustedQuantity: number;
  reason: InventoryAdjustmentReason;
  referenceDocument?: string;
}): {
  quantityDelta: number;
  movementType: StockMovementType;
} {
  const { previousQuantity, adjustedQuantity, reason, referenceDocument } = params;
  if (!Number.isInteger(previousQuantity) || previousQuantity < 0) {
    throw new Error('Current batch stock must be a non-negative integer.');
  }
  if (!Number.isInteger(adjustedQuantity) || adjustedQuantity < 0) {
    throw new Error('Adjusted quantity must be a non-negative whole number.');
  }
  if (referenceDocument !== undefined) {
    const cleanRef = referenceDocument.trim();
    if (cleanRef.length < 2) {
      throw new Error('A reference document ID (e.g. Stocktake sheet, Debit Note, or Incident #) is required.');
    }
  }
  const quantityDelta = adjustedQuantity - previousQuantity;
  if (quantityDelta === 0) {
    throw new Error('Adjusted quantity equals current stock on hand; no adjustment needed.');
  }
  const meta = INVENTORY_ADJUSTMENT_REASON_META[reason];
  if (!meta) {
    throw new Error(`Unsupported inventory adjustment reason: ${reason}`);
  }
  if (meta.direction === 'decrease' && quantityDelta > 0) {
    throw new Error(
      `Reason "${meta.label}" cannot increase stock. Use "Physical Count Mismatch" or "Correction of Inward Entry" for positive variance.`
    );
  }
  return {
    quantityDelta,
    movementType: meta.movementType,
  };
}

// ============================================================================
// 4. Expiry Management & Action History Analytics
// ============================================================================

export interface ExpiryBatchItem {
  batch: Batch;
  productName: string;
  strength: string;
  daysLeft: number;
  costValuePaise: number;
  mrpValuePaise: number;
}

export interface ExpiryTrendBucket {
  monthKey: string; // YYYY-MM or 'EXPIRED'
  label: string;
  batchCount: number;
  units: number;
  costValuePaise: number;
  mrpValuePaise: number;
}

export interface ExpiryActionHistoryItem {
  id: string;
  createdAt: string;
  actionLabel: string;
  batchId: string;
  batchNumber: string;
  productName: string;
  quantityDelta: number;
  reason: string;
  referenceDocument?: string | null;
  actorUid: string;
}

export interface ExpiryManagementSummary {
  expiredBatches: ExpiryBatchItem[];
  expiring30Batches: ExpiryBatchItem[];
  expiring60Batches: ExpiryBatchItem[];
  expiring90Batches: ExpiryBatchItem[];
  supplierReturnCandidates: ExpiryBatchItem[];
  quarantinedBatches: Array<{ batch: Batch; productName: string; strength: string; units: number; costValuePaise: number }>;
  writtenOffBatches: Array<{ batch: Batch; productName: string; strength: string; unitsRemoved: number; costValuePaise: number }>;
  expiredCostValuationPaise: number;
  expiredMrpValuationPaise: number;
  expiring30CostValuationPaise: number;
  expiring60CostValuationPaise: number;
  expiring90CostValuationPaise: number;
  quarantinedCostValuationPaise: number;
  writtenOffCostValuationPaise: number;
  trendBuckets: ExpiryTrendBucket[];
  actionHistory: ExpiryActionHistoryItem[];
}

export function buildExpiryManagementSummary(params: {
  batches: Batch[];
  products: Product[];
  stockMovements: StockMovement[];
  inventoryAdjustments?: InventoryAdjustment[];
  branchId?: string | null;
  defaultBranchId?: string | null;
  referenceDate?: Date;
}): ExpiryManagementSummary {
  const {
    batches,
    products,
    stockMovements,
    inventoryAdjustments = [],
    branchId,
    defaultBranchId,
    referenceDate = new Date(),
  } = params;

  const productMap = new Map(products.map((p) => [p.productId, p]));
  const batchMap = new Map(batches.map((b) => [b.batchId, b]));
  const scopedBatches = batches.filter((b) =>
    doesRecordMatchBranch(b.branchId, branchId, defaultBranchId)
  );

  const expiredBatches: ExpiryBatchItem[] = [];
  const expiring30Batches: ExpiryBatchItem[] = [];
  const expiring60Batches: ExpiryBatchItem[] = [];
  const expiring90Batches: ExpiryBatchItem[] = [];
  const supplierReturnCandidates: ExpiryBatchItem[] = [];
  const quarantinedBatches: ExpiryManagementSummary['quarantinedBatches'] = [];
  const writtenOffBatches: ExpiryManagementSummary['writtenOffBatches'] = [];

  for (const b of scopedBatches) {
    const prod = productMap.get(b.productId);
    const productName = prod?.name || b.productId;
    const strength = prod?.strength || '';
    const daysLeft = getDaysUntilExpiry(b.expiryDate, referenceDate);

    if (b.status === 'quarantined') {
      const units = b.quarantinedQuantity ?? b.quantityOnHand;
      quarantinedBatches.push({
        batch: b,
        productName,
        strength,
        units,
        costValuePaise: units * b.purchasePricePaise,
      });
      continue;
    }

    if (b.status === 'written_off') {
      const writeOffQty = stockMovements
        .filter((m) => m.batchId === b.batchId && m.type === 'write_off')
        .reduce((s, m) => s + Math.abs(m.quantityDelta), 0);
      writtenOffBatches.push({
        batch: b,
        productName,
        strength,
        unitsRemoved: writeOffQty,
        costValuePaise: writeOffQty * b.purchasePricePaise,
      });
      continue;
    }

    if (b.status !== 'active' || b.quantityOnHand <= 0) continue;

    const item: ExpiryBatchItem = {
      batch: b,
      productName,
      strength,
      daysLeft,
      costValuePaise: b.quantityOnHand * b.purchasePricePaise,
      mrpValuePaise: b.quantityOnHand * b.sellingPricePaise,
    };

    if (isBatchExpired(b.expiryDate, referenceDate)) {
      expiredBatches.push(item);
      if ((b.supplierId || b.supplierName) && daysLeft >= -60) {
        supplierReturnCandidates.push(item);
      }
    } else if (daysLeft <= 30) {
      expiring30Batches.push(item);
      if (b.supplierId || b.supplierName) supplierReturnCandidates.push(item);
    } else if (daysLeft <= 60) {
      expiring60Batches.push(item);
      if (b.supplierId || b.supplierName) supplierReturnCandidates.push(item);
    } else if (daysLeft <= 90) {
      expiring90Batches.push(item);
      if (b.supplierId || b.supplierName) supplierReturnCandidates.push(item);
    }
  }

  expiredBatches.sort((a, b) => a.daysLeft - b.daysLeft);
  expiring30Batches.sort((a, b) => a.daysLeft - b.daysLeft);
  expiring60Batches.sort((a, b) => a.daysLeft - b.daysLeft);
  expiring90Batches.sort((a, b) => a.daysLeft - b.daysLeft);
  supplierReturnCandidates.sort((a, b) => a.daysLeft - b.daysLeft);

  // Build 6-month expiry trend buckets (+ Expired bucket)
  const kolkataNow = new Date(referenceDate.getTime() + 5.5 * 3600 * 1000);
  const baseYear = kolkataNow.getUTCFullYear();
  const baseMonth = kolkataNow.getUTCMonth();

  const bucketMap = new Map<string, ExpiryTrendBucket>();
  const orderedKeys: string[] = ['EXPIRED'];
  bucketMap.set('EXPIRED', {
    monthKey: 'EXPIRED',
    label: 'Expired',
    batchCount: 0,
    units: 0,
    costValuePaise: 0,
    mrpValuePaise: 0,
  });

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  for (let i = 0; i < 6; i++) {
    const d = new Date(Date.UTC(baseYear, baseMonth + i, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const key = `${y}-${String(m).padStart(2, '0')}`;
    orderedKeys.push(key);
    bucketMap.set(key, {
      monthKey: key,
      label: `${monthNames[m - 1]} ${String(y).slice(-2)}`,
      batchCount: 0,
      units: 0,
      costValuePaise: 0,
      mrpValuePaise: 0,
    });
  }

  for (const b of scopedBatches) {
    if (b.status !== 'active' || b.quantityOnHand <= 0) continue;
    const costVal = b.quantityOnHand * b.purchasePricePaise;
    const mrpVal = b.quantityOnHand * b.sellingPricePaise;
    if (isBatchExpired(b.expiryDate, referenceDate)) {
      const target = bucketMap.get('EXPIRED')!;
      target.batchCount += 1;
      target.units += b.quantityOnHand;
      target.costValuePaise += costVal;
      target.mrpValuePaise += mrpVal;
    } else {
      const expEndMs = getKolkataExpiryEndMs(b.expiryDate);
      if (Number.isFinite(expEndMs)) {
        const expK = new Date(expEndMs + 5.5 * 3600 * 1000);
        const key = `${expK.getUTCFullYear()}-${String(expK.getUTCMonth() + 1).padStart(2, '0')}`;
        const target = bucketMap.get(key);
        if (target) {
          target.batchCount += 1;
          target.units += b.quantityOnHand;
          target.costValuePaise += costVal;
          target.mrpValuePaise += mrpVal;
        }
      }
    }
  }

  const trendBuckets = orderedKeys.map((k) => bucketMap.get(k)!);

  // Action history from expiry-relevant movements and adjustments
  const actionHistory: ExpiryActionHistoryItem[] = [];
  const seenMovementIds = new Set<string>();

  for (const adj of inventoryAdjustments) {
    if (!doesRecordMatchBranch(adj.branchId, branchId, defaultBranchId)) continue;
    if (adj.reason === 'expired_stock' || adj.reason === 'damage' || adj.reason === 'recalled_stock' || adj.reason === 'supplier_return') {
      seenMovementIds.add(adj.movementId);
      actionHistory.push({
        id: adj.adjustmentId,
        createdAt: adj.createdAt,
        actionLabel: INVENTORY_ADJUSTMENT_REASON_META[adj.reason]?.label || adj.reason,
        batchId: adj.batchId,
        batchNumber: adj.batchNumberSnapshot,
        productName: adj.productNameSnapshot,
        quantityDelta: adj.quantityDelta,
        reason: adj.notes || adj.reason,
        referenceDocument: adj.referenceDocument,
        actorUid: adj.adjustedByUid,
      });
    }
  }

  for (const m of stockMovements) {
    if (seenMovementIds.has(m.id)) continue;
    if (!doesRecordMatchBranch(m.branchId, branchId, defaultBranchId)) continue;
    if (m.type === 'write_off' || m.type === 'quarantine' || m.type === 'return_out' || m.type === 'purchase_return_out') {
      const batch = batchMap.get(m.batchId);
      const prod = productMap.get(m.productId);
      actionHistory.push({
        id: m.id,
        createdAt: m.createdAt,
        actionLabel:
          m.type === 'write_off'
            ? 'Batch Written Off'
            : m.type === 'quarantine'
              ? 'Batch Quarantined'
              : 'Returned to Supplier',
        batchId: m.batchId,
        batchNumber: batch?.batchNumber || m.batchId,
        productName: prod?.name || m.productId,
        quantityDelta: m.quantityDelta,
        reason: m.reason || m.type,
        referenceDocument: m.referenceDocument || m.referenceId,
        actorUid: m.createdByUid,
      });
    }
  }

  actionHistory.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  const sumCost = (arr: Array<{ costValuePaise: number }>) => arr.reduce((s, x) => s + x.costValuePaise, 0);
  const sumMrp = (arr: Array<{ mrpValuePaise: number }>) => arr.reduce((s, x) => s + x.mrpValuePaise, 0);

  return {
    expiredBatches,
    expiring30Batches,
    expiring60Batches,
    expiring90Batches,
    supplierReturnCandidates,
    quarantinedBatches,
    writtenOffBatches,
    expiredCostValuationPaise: sumCost(expiredBatches),
    expiredMrpValuationPaise: sumMrp(expiredBatches),
    expiring30CostValuationPaise: sumCost(expiring30Batches),
    expiring60CostValuationPaise: sumCost(expiring60Batches),
    expiring90CostValuationPaise: sumCost(expiring90Batches),
    quarantinedCostValuationPaise: sumCost(quarantinedBatches),
    writtenOffCostValuationPaise: sumCost(writtenOffBatches),
    trendBuckets,
    actionHistory,
  };
}

// ============================================================================
// 5. Reorder Suggestion Engine (With Transparent Rationale & Owner Approval Gate)
// ============================================================================

export interface ReorderSuggestion {
  productId: string;
  productName: string;
  strength: string;
  dosageForm: Product['dosageForm'];
  baseUnit: string;
  supplierId: string | null;
  supplierName: string;
  leadTimeDays: number;
  leadTimeSource: 'supplier_configured' | 'default_assumed';
  unitsSoldLast30Days: number;
  dailyVelocity: number;
  availableNonExpiringStock: number;
  expiringWithin30Units: number;
  pendingDraftPoUnits: number;
  minStock: number;
  maxStock: number;
  reorderPoint: number;
  suggestedOrderUnits: number;
  estimatedOrderCostPaise: number;
  urgency: 'critical' | 'high' | 'medium';
  explanation: string;
  requiresOwnerApproval: true;
}

export function computeReorderSuggestions(params: {
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  purchases: Purchase[];
  suppliers: Supplier[];
  branchId?: string | null;
  defaultBranchId?: string | null;
  referenceDate?: Date;
}): ReorderSuggestion[] {
  const {
    products,
    batches,
    sales,
    purchases,
    suppliers,
    branchId,
    defaultBranchId,
    referenceDate = new Date(),
  } = params;

  const refMs = referenceDate.getTime();
  const windowStartMs = refMs - 30 * 24 * 60 * 60 * 1000;
  const supplierById = new Map(suppliers.map((s) => [s.supplierId, s]));

  // Aggregate 30-day sales velocity per product in selected branch scope
  const sold30Map = new Map<string, number>();
  for (const sale of sales) {
    if (sale.status !== 'completed') continue;
    if (!doesRecordMatchBranch(sale.branchId, branchId, defaultBranchId)) continue;
    const createdMs = new Date(sale.createdAt).getTime();
    if (!Number.isFinite(createdMs) || createdMs < windowStartMs || createdMs > refMs) continue;
    for (const line of sale.lines) {
      sold30Map.set(line.productId, (sold30Map.get(line.productId) || 0) + line.quantity);
    }
  }

  // Aggregate pending draft PO quantities per product in branch scope
  const pendingPoUnitsMap = new Map<string, number>();
  const latestSupplierByProduct = new Map<string, { supplierId: string | null; supplierName: string; lastPurchasePricePaise: number }>();

  const sortedPurchases = [...purchases].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  for (const pur of sortedPurchases) {
    if (!doesRecordMatchBranch(pur.branchId, branchId, defaultBranchId)) continue;
    for (const line of pur.lines) {
      if (pur.status === 'draft') {
        const qty = line.quantity + (line.freeQuantity ?? 0);
        pendingPoUnitsMap.set(line.productId, (pendingPoUnitsMap.get(line.productId) || 0) + qty);
      }
      if (!latestSupplierByProduct.has(line.productId)) {
        latestSupplierByProduct.set(line.productId, {
          supplierId: pur.supplierId ?? null,
          supplierName: pur.supplierName || 'Preferred Supplier',
          lastPurchasePricePaise: line.purchasePricePaise,
        });
      }
    }
  }

  const suggestions: ReorderSuggestion[] = [];

  for (const prod of products) {
    if (prod.status !== 'active') continue;

    const scopedBatches = batches.filter(
      (b) =>
        b.productId === prod.productId &&
        b.status === 'active' &&
        b.quantityOnHand > 0 &&
        doesRecordMatchBranch(b.branchId, branchId, defaultBranchId)
    );

    let availableNonExpiringStock = 0;
    let expiringWithin30Units = 0;
    let fallbackBatchSupplier: { supplierId: string | null; supplierName: string; cost: number } | null = null;

    for (const b of scopedBatches) {
      if (!fallbackBatchSupplier && (b.supplierId || b.supplierName)) {
        fallbackBatchSupplier = {
          supplierId: b.supplierId ?? null,
          supplierName: b.supplierName || 'Preferred Supplier',
          cost: b.purchasePricePaise,
        };
      }
      if (isBatchExpired(b.expiryDate, referenceDate)) continue;
      const daysLeft = getDaysUntilExpiry(b.expiryDate, referenceDate);
      if (daysLeft <= 30) {
        expiringWithin30Units += b.quantityOnHand;
      } else {
        availableNonExpiringStock += b.quantityOnHand;
      }
    }

    const unitsSoldLast30Days = sold30Map.get(prod.productId) || 0;
    const dailyVelocity = Number((unitsSoldLast30Days / 30).toFixed(2));
    const pendingDraftPoUnits = pendingPoUnitsMap.get(prod.productId) || 0;

    const supMeta = latestSupplierByProduct.get(prod.productId);
    const resolvedSupplierId = supMeta?.supplierId || fallbackBatchSupplier?.supplierId || null;
    const supplierDoc = resolvedSupplierId ? supplierById.get(resolvedSupplierId) : undefined;
    const resolvedSupplierName =
      supplierDoc?.name || supMeta?.supplierName || fallbackBatchSupplier?.supplierName || 'Unassigned Supplier';
    const configuredLeadTime =
      typeof supplierDoc?.leadTimeDays === 'number' && supplierDoc.leadTimeDays >= 1
        ? supplierDoc.leadTimeDays
        : null;
    const leadTimeDays = configuredLeadTime ?? 7;
    const leadTimeSource = configuredLeadTime ? 'supplier_configured' : 'default_assumed';

    const minStock =
      typeof prod.minStockUnits === 'number' && prod.minStockUnits >= 0
        ? prod.minStockUnits
        : prod.lowStockThreshold ?? 10;
    const velocityCoverTarget = Math.ceil(dailyVelocity * (leadTimeDays + 21));
    const maxStock =
      typeof prod.maxStockUnits === 'number' && prod.maxStockUnits > minStock
        ? prod.maxStockUnits
        : Math.max(minStock * 3, velocityCoverTarget, 20);

    const reorderPoint = Math.ceil(dailyVelocity * leadTimeDays) + minStock;
    const netPosition = availableNonExpiringStock + pendingDraftPoUnits;

    const shouldReorder = netPosition <= reorderPoint && maxStock > netPosition;
    if (!shouldReorder) continue;

    const suggestedOrderUnits = Math.max(1, maxStock - netPosition);
    const unitCostPaise =
      supMeta?.lastPurchasePricePaise ||
      fallbackBatchSupplier?.cost ||
      Math.round(prod.mrpPaise * 0.75);

    const urgency: 'critical' | 'high' | 'medium' =
      availableNonExpiringStock === 0
        ? 'critical'
        : availableNonExpiringStock < minStock || (dailyVelocity > 0 && availableNonExpiringStock / dailyVelocity <= leadTimeDays)
          ? 'high'
          : 'medium';

    const reasonParts: string[] = [];
    if (dailyVelocity > 0) {
      reasonParts.push(`${unitsSoldLast30Days} sold in 30d (${dailyVelocity}/day)`);
    } else {
      reasonParts.push(`0 sold in 30d (below min threshold ${minStock})`);
    }
    reasonParts.push(
      `Lead time ${leadTimeDays}d (${leadTimeSource === 'supplier_configured' ? 'supplier SLA' : 'default'})`
    );
    reasonParts.push(
      `Durable stock ${availableNonExpiringStock}` +
        (expiringWithin30Units > 0 ? ` (excludes ${expiringWithin30Units} expiring ≤30d)` : '') +
        (pendingDraftPoUnits > 0 ? ` + ${pendingDraftPoUnits} on pending draft PO` : '')
    );
    reasonParts.push(`Net ${netPosition} ≤ Reorder Pt ${reorderPoint} → Target Max ${maxStock}`);

    suggestions.push({
      productId: prod.productId,
      productName: prod.name,
      strength: prod.strength,
      dosageForm: prod.dosageForm,
      baseUnit: getProductBaseUnitLabel(prod),
      supplierId: resolvedSupplierId,
      supplierName: resolvedSupplierName,
      leadTimeDays,
      leadTimeSource,
      unitsSoldLast30Days,
      dailyVelocity,
      availableNonExpiringStock,
      expiringWithin30Units,
      pendingDraftPoUnits,
      minStock,
      maxStock,
      reorderPoint,
      suggestedOrderUnits,
      estimatedOrderCostPaise: suggestedOrderUnits * unitCostPaise,
      urgency,
      explanation: reasonParts.join(' · '),
      requiresOwnerApproval: true,
    });
  }

  const urgencyRank = { critical: 0, high: 1, medium: 2 };
  suggestions.sort((a, b) => {
    if (urgencyRank[a.urgency] !== urgencyRank[b.urgency]) {
      return urgencyRank[a.urgency] - urgencyRank[b.urgency];
    }
    return b.dailyVelocity - a.dailyVelocity;
  });

  return suggestions;
}

// ============================================================================
// 6. Reversible Branch Migration Planner
// ============================================================================

export interface BranchMigrationPlan {
  defaultBranchId: string;
  migrationId: string;
  unbranchedCounts: {
    batches: number;
    purchases: number;
    sales: number;
    stockMovements: number;
    returns: number;
    heldBills: number;
    total: number;
  };
  sharedMasterCounts: {
    products: number;
    suppliers: number;
    customers: number;
  };
}

export function planBranchMigration(params: {
  defaultBranchId: string;
  migrationId: string;
  batches: Array<{ branchId?: string | null }>;
  purchases: Array<{ branchId?: string | null }>;
  sales: Array<{ branchId?: string | null }>;
  stockMovements: Array<{ branchId?: string | null }>;
  returns: Array<{ branchId?: string | null }>;
  heldBills: Array<{ branchId?: string | null }>;
  productsCount: number;
  suppliersCount: number;
  customersCount: number;
}): BranchMigrationPlan {
  const countMissing = (rows: Array<{ branchId?: string | null }>) =>
    rows.filter((r) => !r.branchId).length;

  const batchesCount = countMissing(params.batches);
  const purchasesCount = countMissing(params.purchases);
  const salesCount = countMissing(params.sales);
  const movementsCount = countMissing(params.stockMovements);
  const returnsCount = countMissing(params.returns);
  const heldBillsCount = countMissing(params.heldBills);

  return {
    defaultBranchId: params.defaultBranchId,
    migrationId: params.migrationId,
    unbranchedCounts: {
      batches: batchesCount,
      purchases: purchasesCount,
      sales: salesCount,
      stockMovements: movementsCount,
      returns: returnsCount,
      heldBills: heldBillsCount,
      total:
        batchesCount +
        purchasesCount +
        salesCount +
        movementsCount +
        returnsCount +
        heldBillsCount,
    },
    sharedMasterCounts: {
      products: params.productsCount,
      suppliers: params.suppliersCount,
      customers: params.customersCount,
    },
  };
}

export function planBranchRollback(params: {
  migrationId: string;
  batches: Array<{ batchId: string; branchId?: string | null; branchMigrationId?: string | null }>;
  purchases: Array<{ purchaseId: string; branchId?: string | null; branchMigrationId?: string | null }>;
  sales: Array<{ saleId: string; branchId?: string | null; branchMigrationId?: string | null }>;
  stockMovements: Array<{ id: string; branchId?: string | null; branchMigrationId?: string | null }>;
  returns: Array<{ returnId: string; branchId?: string | null; branchMigrationId?: string | null }>;
  heldBills: Array<{ heldBillId: string; branchId?: string | null; branchMigrationId?: string | null }>;
}) {
  const matches = (r: { branchMigrationId?: string | null }) =>
    r.branchMigrationId === params.migrationId;

  return {
    migrationId: params.migrationId,
    batchIds: params.batches.filter(matches).map((b) => b.batchId),
    purchaseIds: params.purchases.filter(matches).map((p) => p.purchaseId),
    saleIds: params.sales.filter(matches).map((s) => s.saleId),
    stockMovementIds: params.stockMovements.filter(matches).map((m) => m.id),
    returnIds: params.returns.filter(matches).map((r) => r.returnId),
    heldBillIds: params.heldBills.filter(matches).map((h) => h.heldBillId),
  };
}
