import type {
  Batch,
  DosageForm,
  Product,
  UnifiedCatalogueSearchResult,
  UserRole,
} from '../types/pharmacy.ts';
import { normalizeDosageForm } from './gs1Parser.ts';
import { normalizeText, parsePackUnits } from './medicineMatcher.ts';

export interface CatalogueIdentityDraft {
  catalogueId: string;
  name: string;
  genericName: string;
  composition: string;
  strength: string;
  dosageForm: DosageForm;
  manufacturer: string;
  packSize: string;
  unitsPerPack: number;
  barcodes: string[];
  origin: 'firestore_catalogue' | 'reference_index';
  verified: boolean;
  source: string;
}

export interface PharmacyInventoryIntakeInput {
  quantity: number | string;
  batchNumber: string;
  expiryDate: string; // YYYY-MM-DD or YYYY-MM
  purchasePricePaise: number | null | undefined;
  sellingPricePaise: number | null | undefined;
  mrpPaise: number | null | undefined;
}

export interface ValidatedInventoryIntake {
  quantity: number;
  batchNumber: string;
  expiryDate: string; // Normalized ISO date string (YYYY-MM-DD)
  purchasePricePaise: number;
  sellingPricePaise: number;
  mrpPaise: number;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; field: string; error: string };

/**
 * Extracts strictly identification-only metadata from a master catalogue entry.
 * NEVER copies, defaults, or imports purchase cost, selling price, or MRP.
 */
export function buildCatalogueIdentityDraft(
  entry: Pick<
    UnifiedCatalogueSearchResult,
    | 'catalogueId'
    | 'name'
    | 'genericName'
    | 'composition'
    | 'strength'
    | 'dosageForm'
    | 'manufacturer'
    | 'packSize'
    | 'unitsPerPack'
    | 'barcodes'
    | 'origin'
    | 'verified'
    | 'source'
  >
): CatalogueIdentityDraft {
  const genericName = (entry.genericName || '').trim();
  const composition = (entry.composition || genericName || '').trim();
  const packSize = (entry.packSize || '1 strip').trim();
  const rawBarcodes = Array.isArray(entry.barcodes) ? entry.barcodes : [];
  const barcodes = Array.from(
    new Set(rawBarcodes.map((b) => String(b || '').replace(/[\s-]/g, '').trim()).filter((b) => /^\d{8,14}$/.test(b)))
  ).slice(0, 10);

  return {
    catalogueId: entry.catalogueId.trim(),
    name: entry.name.trim(),
    genericName,
    composition,
    strength: (entry.strength || '').trim(),
    dosageForm: normalizeDosageForm(String(entry.dosageForm || 'tablet')),
    manufacturer: (entry.manufacturer || '').trim(),
    packSize,
    unitsPerPack: Math.max(1, Math.round(entry.unitsPerPack || parsePackUnits(packSize) || 1)),
    barcodes,
    origin: entry.origin === 'firestore_catalogue' ? 'firestore_catalogue' : 'reference_index',
    verified: Boolean(entry.verified),
    source: entry.source || 'indian_medicine_index_250k',
  };
}

/**
 * Normalizes a YYYY-MM or YYYY-MM-DD expiry date input to YYYY-MM-DD (last day of month for YYYY-MM).
 */
export function normalizeExpiryDateInput(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return trimmed;
  }
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const [y, m] = trimmed.split('-').map(Number);
    if (m < 1 || m > 12) return null;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  return null;
}

/**
 * Deterministic batch key safe for Firestore document IDs.
 */
export function buildNormalizedBatchKey(batchNumber: string, expiryDate: string): string {
  const normBatch = batchNumber
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const normExp = expiryDate.replace(/[^0-9]/g, '').slice(0, 8);
  return `${normBatch || 'BATCH'}_${normExp || 'EXP'}`;
}

/**
 * Strictly validates pharmacy-entered inventory batch & pricing fields.
 * Rejects missing, zero, negative, non-integer prices and ensures sellingPrice <= MRP.
 */
export function validatePharmacyInventoryIntake(
  input: PharmacyInventoryIntakeInput
): ValidationResult<ValidatedInventoryIntake> {
  const qtyRaw = typeof input.quantity === 'string' ? Number(input.quantity.trim()) : Number(input.quantity);
  if (!Number.isFinite(qtyRaw) || !Number.isInteger(qtyRaw) || qtyRaw <= 0) {
    return { ok: false, field: 'quantity', error: 'Quantity must be a positive whole number.' };
  }
  if (qtyRaw > 1000000) {
    return { ok: false, field: 'quantity', error: 'Quantity exceeds the maximum allowed limit (1,000,000).' };
  }

  const batchNumber = (input.batchNumber || '').trim();
  if (!batchNumber || batchNumber.length > 64) {
    return { ok: false, field: 'batchNumber', error: 'Batch number is required (1 to 64 characters).' };
  }

  const normalizedExpiry = normalizeExpiryDateInput(input.expiryDate);
  if (!normalizedExpiry) {
    return { ok: false, field: 'expiryDate', error: 'Please enter a valid expiry date (YYYY-MM-DD or YYYY-MM).' };
  }

  const purchase = input.purchasePricePaise;
  if (typeof purchase !== 'number' || !Number.isInteger(purchase) || purchase <= 0) {
    return { ok: false, field: 'purchasePrice', error: 'Purchase cost is required and must be greater than ₹0.00.' };
  }

  const selling = input.sellingPricePaise;
  if (typeof selling !== 'number' || !Number.isInteger(selling) || selling <= 0) {
    return { ok: false, field: 'sellingPrice', error: 'Selling price is required and must be greater than ₹0.00.' };
  }

  const mrp = input.mrpPaise;
  if (typeof mrp !== 'number' || !Number.isInteger(mrp) || mrp <= 0) {
    return { ok: false, field: 'mrp', error: 'MRP is required and must be greater than ₹0.00.' };
  }

  if (selling > mrp) {
    return {
      ok: false,
      field: 'sellingPrice',
      error: 'Selling price cannot exceed MRP.',
    };
  }

  if (mrp > 100000000) {
    return { ok: false, field: 'mrp', error: 'MRP exceeds the maximum allowed value.' };
  }

  return {
    ok: true,
    value: {
      quantity: qtyRaw,
      batchNumber,
      expiryDate: normalizedExpiry,
      purchasePricePaise: purchase,
      sellingPricePaise: selling,
      mrpPaise: mrp,
    },
  };
}

/**
 * Enforces owner-only protected pricing authorization and sellingPrice <= MRP invariant.
 */
export function validateProtectedPriceUpdate(params: {
  role: UserRole | null;
  sellingPricePaise: number;
  mrpPaise: number;
}): ValidationResult<{ sellingPricePaise: number; mrpPaise: number }> {
  if (params.role !== 'owner') {
    return {
      ok: false,
      field: 'role',
      error: 'Only the pharmacy owner can configure or change selling price and MRP.',
    };
  }
  if (!Number.isInteger(params.mrpPaise) || params.mrpPaise <= 0 || params.mrpPaise > 100000000) {
    return {
      ok: false,
      field: 'mrp',
      error: 'MRP must be a positive amount.',
    };
  }
  if (
    !Number.isInteger(params.sellingPricePaise) ||
    params.sellingPricePaise <= 0 ||
    params.sellingPricePaise > 100000000
  ) {
    return {
      ok: false,
      field: 'sellingPrice',
      error: 'Selling price must be a positive amount.',
    };
  }
  if (params.sellingPricePaise > params.mrpPaise) {
    return {
      ok: false,
      field: 'sellingPrice',
      error: 'Selling price cannot exceed MRP.',
    };
  }
  return {
    ok: true,
    value: {
      sellingPricePaise: params.sellingPricePaise,
      mrpPaise: params.mrpPaise,
    },
  };
}

/**
 * Strictly checks whether a pharmacy already has a product matching the selected catalogue medicine.
 * Scoped strictly to `pharmacyId` so one pharmacy's inventory never collides with another's.
 */
export function findExistingPharmacyProduct(
  products: Product[],
  pharmacyId: string,
  catalogueEntry: {
    catalogueId?: string | null;
    name: string;
    strength?: string | null;
    dosageForm?: string | null;
  }
): Product | null {
  if (!pharmacyId) return null;
  const targetCatId = (catalogueEntry.catalogueId || '').trim();
  const normName = normalizeText(catalogueEntry.name);
  const normStrength = normalizeText(catalogueEntry.strength || '').replace(/\s+/g, '');
  const normForm = catalogueEntry.dosageForm
    ? normalizeDosageForm(String(catalogueEntry.dosageForm))
    : null;

  const tenantProducts = products.filter(
    (p) => p.pharmacyId === pharmacyId && p.status === 'active'
  );

  if (targetCatId) {
    const byCatId = tenantProducts.find((p) => p.catalogueId === targetCatId);
    if (byCatId) return byCatId;
  }

  return (
    tenantProducts.find((p) => {
      if (normalizeText(p.name) !== normName) return false;
      const pStrength = normalizeText(p.strength || '').replace(/\s+/g, '');
      if (normStrength && pStrength && normStrength !== pStrength) return false;
      if (normForm && p.dosageForm && normForm !== p.dosageForm) return false;
      return true;
    }) || null
  );
}

/**
 * Resolves the pharmacy's authoritative selling price for POS display & billing.
 * Prefers the active batch's pharmacy-configured selling price, falling back to
 * the pharmacy's own product sellingPricePaise or mrpPaise. NEVER reads master catalogue.
 */
export function resolvePharmacySellingPricePaise(
  product: Pick<Product, 'sellingPricePaise' | 'mrpPaise'>,
  activeBatch?: Pick<Batch, 'sellingPricePaise'> | null
): number {
  if (
    activeBatch &&
    typeof activeBatch.sellingPricePaise === 'number' &&
    activeBatch.sellingPricePaise > 0
  ) {
    return activeBatch.sellingPricePaise;
  }
  if (typeof product.sellingPricePaise === 'number' && product.sellingPricePaise > 0) {
    return product.sellingPricePaise;
  }
  return product.mrpPaise;
}
