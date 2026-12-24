import type { Batch, GeneralItem, Product } from '../types/pharmacy.ts';
import { isGeneralItem, isNonExpiringBatch } from './generalItems.ts';

/**
 * Deterministic ID for migrating legacy `products` (productType === 'general')
 * into the new `generalItems` collection. Re-running migration produces the exact
 * same document ID so it is 100% idempotent and never duplicates stock.
 */
export function buildMigratedGeneralItemId(legacyProductId: string): string {
  const safe = legacyProductId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 118);
  return `gi_mig_${safe}`;
}

export function findUnmigratedLegacyGeneralProducts(
  products: Product[],
  existingGeneralItems: GeneralItem[]
): Product[] {
  const migratedIds = new Set(
    existingGeneralItems
      .map((g) => g.legacyProductId || null)
      .filter((id): id is string => Boolean(id))
  );
  const existingItemIds = new Set(existingGeneralItems.map((g) => g.itemId));

  return products.filter(
    (p) =>
      isGeneralItem(p) &&
      !migratedIds.has(p.productId) &&
      !existingItemIds.has(buildMigratedGeneralItemId(p.productId))
  );
}

/**
 * Maps one legacy general `Product` and its associated `Batch` records into a
 * new authoritative `GeneralItem` without deleting or mutating the legacy docs.
 */
export function mapLegacyProductToGeneralItem(params: {
  legacyProduct: Product;
  batches: Batch[];
  migratedByUid: string;
}): GeneralItem {
  const { legacyProduct, batches, migratedByUid } = params;
  const activeBatches = batches.filter(
    (b) => b.productId === legacyProduct.productId && b.status === 'active'
  );
  const totalQty = activeBatches.reduce((sum, b) => sum + Math.max(0, Number(b.quantityOnHand) || 0), 0);
  const firstBatch = [...activeBatches].sort((a, b) =>
    (a.expiryDate || '').localeCompare(b.expiryDate || '')
  )[0];

  const hasValidMrp = Number.isInteger(legacyProduct.mrpPaise) && legacyProduct.mrpPaise > 0;
  const rawSell = legacyProduct.sellingPricePaise ?? legacyProduct.mrpPaise;
  const hasValidSell = Number.isInteger(rawSell) && rawSell > 0 && hasValidMrp && rawSell <= legacyProduct.mrpPaise;
  const pricingStatus = hasValidSell && hasValidMrp ? 'configured' : 'pending_price';

  const purchaseCostPaise =
    firstBatch && Number.isInteger(firstBatch.purchasePricePaise) && firstBatch.purchasePricePaise >= 0
      ? firstBatch.purchasePricePaise
      : 0;

  const hasTrackedExpiry = Boolean(firstBatch && !isNonExpiringBatch(firstBatch));
  const trackBatchExpiry = Boolean(legacyProduct.trackBatchExpiry || hasTrackedExpiry);
  const itemId = buildMigratedGeneralItemId(legacyProduct.productId);
  const gstVal = legacyProduct.gstPercent;
  const gstPercent: 0 | 5 | 12 | 18 =
    gstVal === 0 || gstVal === 5 || gstVal === 12 || gstVal === 18 ? gstVal : 0;

  const rawBranchId = firstBatch?.branchId ?? legacyProduct.branchId ?? null;
  const trimmedName = (legacyProduct.name || 'General Item').trim().slice(0, 160);
  const cleanName = trimmedName.length >= 2 ? trimmedName : `${trimmedName} Item`;
  const cleanBarcode =
    Array.isArray(legacyProduct.barcodes) && legacyProduct.barcodes[0] && /^\d{8,14}$/.test(legacyProduct.barcodes[0])
      ? legacyProduct.barcodes[0]
      : null;
  const taxCategory = legacyProduct.taxCategory || (gstPercent === 0 ? 'exempt' : 'taxable');
  const safeGstPercent: 0 | 5 | 12 | 18 = taxCategory === 'taxable' ? gstPercent : 0;

  return {
    itemId,
    idempotencyKey: `mig_${legacyProduct.productId}`.slice(0, 64),
    pharmacyId: legacyProduct.pharmacyId,
    branchId: rawBranchId || null,
    name: cleanName,
    nameLower: cleanName.toLowerCase(),
    brand: legacyProduct.brand?.trim() || null,
    categoryId: legacyProduct.categoryId?.trim() || 'other',
    categoryName: legacyProduct.categoryName?.trim() || 'Other',
    sku: legacyProduct.sku?.trim() || null,
    skuLower: legacyProduct.skuLower?.trim() || legacyProduct.sku?.trim().toLowerCase() || null,
    barcode: cleanBarcode,
    unit: (legacyProduct.baseUnit || 'piece').trim().toLowerCase().slice(0, 30),
    packSize: (legacyProduct.packSize || `1 ${legacyProduct.baseUnit || 'piece'}`).trim().slice(0, 80),
    purchaseCostPaise,
    sellingPricePaise: pricingStatus === 'configured' ? rawSell : null,
    mrpPaise: pricingStatus === 'configured' ? legacyProduct.mrpPaise : null,
    pricingStatus,
    currentStockQty: Math.min(1000000, Math.max(0, Math.trunc(totalQty))),
    reorderLevel: Math.min(1000000, Math.max(0, Math.trunc(legacyProduct.lowStockThreshold ?? 5))),
    hsnCode: legacyProduct.hsnCode && /^\d{4,8}$/.test(legacyProduct.hsnCode) ? legacyProduct.hsnCode : null,
    taxCategory,
    gstPercent: safeGstPercent,
    trackBatchExpiry,
    batchNumber: trackBatchExpiry && firstBatch?.batchNumber ? firstBatch.batchNumber.slice(0, 64) : null,
    expiryDate: trackBatchExpiry && firstBatch?.expiryDate ? firstBatch.expiryDate.slice(0, 32) : null,
    supplierName: legacyProduct.preferredSupplierName?.trim() || firstBatch?.supplierName?.trim() || null,
    notes: legacyProduct.notes?.trim() || null,
    status: legacyProduct.status === 'archived' ? 'archived' : 'active',
    legacyProductId: legacyProduct.productId,
    createdByUid: legacyProduct.createdByUid || migratedByUid,
    createdAt: legacyProduct.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}
