import type { Batch, Product, ProductBarcode, Purchase, Sale } from '../types/pharmacy.ts';
import { linkBarcodeRemote, upsertProductRemote } from './repositories/inventoryRepository.ts';
import { postPurchaseRemote, savePurchaseDraftRemote } from './repositories/purchaseRepository.ts';

export const LEGACY_SESSION_KEYS = [
  'mz_pharmacy',
  'mz_products',
  'mz_barcodes',
  'mz_batches',
  'mz_purchases',
  'mz_sales',
  'mz_movements',
  'mz_invitations',
  'mz_memberships',
  'mz_audits',
] as const;

export interface LegacySessionSummary {
  hasData: boolean;
  productsCount: number;
  barcodesCount: number;
  batchesCount: number;
  purchasesCount: number;
  salesCount: number;
  rawSnapshot: Record<string, unknown>;
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function detectLegacySessionData(): LegacySessionSummary {
  if (typeof window === 'undefined') {
    return {
      hasData: false,
      productsCount: 0,
      barcodesCount: 0,
      batchesCount: 0,
      purchasesCount: 0,
      salesCount: 0,
      rawSnapshot: {},
    };
  }

  const rawSnapshot: Record<string, unknown> = {};
  for (const key of LEGACY_SESSION_KEYS) {
    const parsed = safeParseJson<unknown>(window.sessionStorage.getItem(key));
    if (parsed !== null) {
      rawSnapshot[key] = parsed;
    }
  }

  const products = Array.isArray(rawSnapshot.mz_products) ? (rawSnapshot.mz_products as Product[]) : [];
  const barcodes = Array.isArray(rawSnapshot.mz_barcodes) ? (rawSnapshot.mz_barcodes as ProductBarcode[]) : [];
  const batches = Array.isArray(rawSnapshot.mz_batches) ? (rawSnapshot.mz_batches as Batch[]) : [];
  const purchases = Array.isArray(rawSnapshot.mz_purchases) ? (rawSnapshot.mz_purchases as Purchase[]) : [];
  const sales = Array.isArray(rawSnapshot.mz_sales) ? (rawSnapshot.mz_sales as Sale[]) : [];

  const hasNonDemoData =
    products.length > 0 || barcodes.length > 0 || batches.length > 0 || purchases.length > 0 || sales.length > 0;

  return {
    hasData: hasNonDemoData,
    productsCount: products.length,
    barcodesCount: barcodes.length,
    batchesCount: batches.length,
    purchasesCount: purchases.length,
    salesCount: sales.length,
    rawSnapshot,
  };
}

export function downloadLegacySessionBackup() {
  if (typeof window === 'undefined') return;
  const summary = detectLegacySessionData();
  const payload = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      source: 'medical_zen_legacy_sessionStorage',
      ...summary.rawSnapshot,
    },
    null,
    2
  );
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `medical-zen-legacy-session-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function clearLegacySessionStorage() {
  if (typeof window === 'undefined') return;
  for (const key of LEGACY_SESSION_KEYS) {
    window.sessionStorage.removeItem(key);
  }
}

export interface LegacyImportResult {
  productsImported: number;
  barcodesImported: number;
  openingBatchPurchaseId: string | null;
  errors: string[];
}

/**
 * Safely imports legacy sessionStorage products, barcodes, and active batch stock
 * into the authenticated Cloud pharmacy via Cloud Functions (never touches demo fixtures silently).
 */
export async function importLegacySessionToPharmacy(pharmacyId: string): Promise<LegacyImportResult> {
  const summary = detectLegacySessionData();
  const legacyProducts = Array.isArray(summary.rawSnapshot.mz_products)
    ? (summary.rawSnapshot.mz_products as Product[])
    : [];
  const legacyBarcodes = Array.isArray(summary.rawSnapshot.mz_barcodes)
    ? (summary.rawSnapshot.mz_barcodes as ProductBarcode[])
    : [];
  const legacyBatches = Array.isArray(summary.rawSnapshot.mz_batches)
    ? (summary.rawSnapshot.mz_batches as Batch[])
    : [];

  const productIdMap = new Map<string, string>();
  const errors: string[] = [];
  let productsImported = 0;
  let barcodesImported = 0;

  for (const prod of legacyProducts) {
    try {
      const gst = ([0, 5, 12, 18].includes(prod.gstPercent) ? prod.gstPercent : 12) as
        | 0
        | 5
        | 12
        | 18;
      const res = await upsertProductRemote({
        pharmacyId,
        name: prod.name,
        genericName: prod.genericName || undefined,
        strength: prod.strength || 'Standard',
        dosageForm: prod.dosageForm || 'tablet',
        manufacturer: prod.manufacturer || undefined,
        packSize: prod.packSize || '1 unit',
        unitsPerPack: Math.max(1, prod.unitsPerPack || 1),
        mrpPaise: Math.max(100, prod.mrpPaise || 100),
        gstPercent: gst,
        isScheduleH: Boolean(prod.isScheduleH),
        lowStockThreshold: Math.max(0, prod.lowStockThreshold ?? 10),
        notes: prod.notes || undefined,
        status: prod.status === 'archived' ? 'archived' : 'active',
        source: 'imported',
      });
      productIdMap.set(prod.productId, res.productId);
      productsImported += 1;
    } catch (err) {
      errors.push(
        `Product "${prod.name}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  for (const bc of legacyBarcodes) {
    const mappedProductId = productIdMap.get(bc.productId);
    if (!mappedProductId) continue;
    try {
      await linkBarcodeRemote({
        pharmacyId,
        productId: mappedProductId,
        barcode: bc.barcode,
        symbology: bc.symbology || 'EAN_13',
        source: 'legacy_migration',
      });
      barcodesImported += 1;
    } catch (err) {
      errors.push(
        `Barcode "${bc.barcode}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  let openingBatchPurchaseId: string | null = null;
  const activeStockLines = legacyBatches
    .filter((b) => b.status === 'active' && b.quantityOnHand > 0 && productIdMap.has(b.productId))
    .map((b) => ({
      productId: productIdMap.get(b.productId)!,
      batchNumber: b.batchNumber,
      expiryDate: b.expiryDate,
      quantity: b.quantityOnHand,
      purchasePricePaise: Math.max(0, b.purchasePricePaise || 0),
      sellingPricePaise: Math.max(0, b.sellingPricePaise || 0),
    }));

  if (activeStockLines.length > 0) {
    try {
      const draftRes = await savePurchaseDraftRemote({
        pharmacyId,
        supplierName: 'Opening Stock Migration',
        supplierInvoiceNo: `LEGACY-${new Date().toISOString().slice(0, 10)}`,
        purchaseDate: new Date().toISOString().slice(0, 10),
        idempotencyKey: `legacy-mig-${Date.now()}`,
        lines: activeStockLines,
      });
      await postPurchaseRemote({
        purchaseId: draftRes.purchaseId,
        mergeLines: true,
        idempotencyKey: `legacy-mig-post-${draftRes.purchaseId}`,
      });
      openingBatchPurchaseId = draftRes.purchaseId;
    } catch (err) {
      errors.push(
        `Opening stock import: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    productsImported,
    barcodesImported,
    openingBatchPurchaseId,
    errors,
  };
}
