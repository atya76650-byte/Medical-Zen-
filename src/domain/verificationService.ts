import { Batch, Product, ProductBarcode } from '../types/pharmacy.ts';
import { getExpiryAlertStatus } from './gs1Parser.ts';
import {
  ParsedScanPayload,
  sha256HexSync,
} from './scanPayloadParser.ts';

export type VerificationStatus =
  | 'decoded'
  | 'parsed'
  | 'catalogue_matched'
  | 'verification_unavailable'
  | 'verified_by_source'
  | 'mismatch'
  | 'invalid_or_unsupported';

export interface VerificationEvidence {
  status: VerificationStatus;
  statusLabel: string;
  providerId: string;
  providerName: string;
  isOfficiallyVerified: boolean;
  isCatalogueMatched: boolean;
  summary: string;
  discrepancies: string[];
  checkedAt: string;
}

export interface VerificationLookupContext {
  parsed: ParsedScanPayload;
  matchedProduct?: Product | null;
  matchedCatalogueName?: string | null;
  matchedCatalogueMrpRupees?: number | null;
  isDiscontinuedReference?: boolean;
  existingBarcodes?: ProductBarcode[];
  existingBatches?: Batch[];
}

export interface MedicineVerificationProvider {
  readonly id: string;
  readonly displayName: string;
  readonly isOfficialRegistry: boolean;
  verify(ctx: VerificationLookupContext): Promise<VerificationEvidence>;
}

/**
 * Honest default adapter when no official regulatory API (CDSCO / GS1 Verified by GS1 / NPPA)
 * is provisioned. Never fabricates official verification.
 */
export class UnconfiguredOfficialVerificationProvider implements MedicineVerificationProvider {
  readonly id = 'none_configured';
  readonly displayName = 'Official Regulatory Verification Not Configured';
  readonly isOfficialRegistry = false;

  async verify(ctx: VerificationLookupContext): Promise<VerificationEvidence> {
    const { parsed, matchedProduct, matchedCatalogueName, existingBatches = [] } = ctx;
    const nowIso = new Date().toISOString();

    if (parsed.classification === 'unknown' || parsed.parseErrors.length > 0) {
      return {
        status: 'invalid_or_unsupported',
        statusLabel: 'Invalid / Unsupported Payload',
        providerId: this.id,
        providerName: this.displayName,
        isOfficiallyVerified: false,
        isCatalogueMatched: Boolean(matchedProduct || matchedCatalogueName),
        summary:
          parsed.parseErrors[0] ||
          'Payload could not be parsed as a valid product barcode or GS1 medicine structure.',
        discrepancies: [...parsed.parseErrors],
        checkedAt: nowIso,
      };
    }

    if (parsed.classification === 'qr_url' || parsed.classification === 'qr_text') {
      return {
        status: 'parsed',
        statusLabel:
          parsed.classification === 'qr_url'
            ? 'QR URL Parsed (Not Verified)'
            : 'QR Text Decoded (Not a Product Registry ID)',
        providerId: this.id,
        providerName: this.displayName,
        isOfficiallyVerified: false,
        isCatalogueMatched: false,
        summary:
          parsed.classification === 'qr_url'
            ? 'Web link extracted locally. No automated external fetch or regulatory authenticity verification was performed.'
            : 'Plain text decoded locally without GTIN/GS1 identifiers. Match manually in the medicine catalogue if needed.',
        discrepancies: [...parsed.parseWarnings],
        checkedAt: nowIso,
      };
    }

    const comparison = compareScannedWithCatalogue({
      parsed,
      matchedProduct,
      matchedCatalogueName,
      matchedCatalogueMrpRupees: ctx.matchedCatalogueMrpRupees,
      isDiscontinuedReference: ctx.isDiscontinuedReference,
      existingBatches,
    });

    if (comparison.hasBlockingMismatch) {
      return {
        status: 'mismatch',
        statusLabel: 'Comparison Mismatch / Review Required',
        providerId: this.id,
        providerName: this.displayName,
        isOfficiallyVerified: false,
        isCatalogueMatched: Boolean(matchedProduct || matchedCatalogueName),
        summary:
          'Scanned payload conflicts with check-digit or existing pharmacy catalogue/batch records.',
        discrepancies: comparison.discrepancies
          .filter((d) => d.severity === 'error' || d.severity === 'warning')
          .map((d) => d.message),
        checkedAt: nowIso,
      };
    }

    if (matchedProduct || matchedCatalogueName) {
      return {
        status: 'catalogue_matched',
        statusLabel: 'Matched in Catalogue (Regulatory Verification Unavailable)',
        providerId: this.id,
        providerName: this.displayName,
        isOfficiallyVerified: false,
        isCatalogueMatched: true,
        summary:
          'Matched against local pharmacy / reference catalogue records. No official manufacturer/regulator API is configured to verify pack authenticity.',
        discrepancies: comparison.discrepancies.map((d) => d.message),
        checkedAt: nowIso,
      };
    }

    return {
      status: 'verification_unavailable',
      statusLabel: 'Official Verification Unavailable',
      providerId: this.id,
      providerName: this.displayName,
      isOfficiallyVerified: false,
      isCatalogueMatched: false,
      summary:
        parsed.isGs1
          ? 'GS1 structure parsed locally, but no official regulatory verification service is configured and no linked pharmacy product matched yet.'
          : '1D barcode parsed locally, but no official verification service is configured and no linked product matched yet.',
      discrepancies: comparison.discrepancies.map((d) => d.message),
      checkedAt: nowIso,
    };
  }
}

export class VerificationServiceRegistry {
  private providers: MedicineVerificationProvider[] = [];
  private fallback = new UnconfiguredOfficialVerificationProvider();

  registerProvider(provider: MedicineVerificationProvider): void {
    this.providers = [
      ...this.providers.filter((p) => p.id !== provider.id),
      provider,
    ];
  }

  unregisterProvider(providerId: string): void {
    this.providers = this.providers.filter((p) => p.id !== providerId);
  }

  listProviders(): MedicineVerificationProvider[] {
    return [...this.providers];
  }

  async verifyPayload(ctx: VerificationLookupContext): Promise<VerificationEvidence> {
    if (this.providers.length === 0) {
      return this.fallback.verify(ctx);
    }

    let lastEvidence: VerificationEvidence | null = null;
    for (const provider of this.providers) {
      try {
        const res = await provider.verify(ctx);
        lastEvidence = res;
        if (res.isOfficiallyVerified || res.status === 'mismatch') {
          return res;
        }
      } catch {
        // Provider offline or unreachable -> fail closed/explicitly to fallback notice
      }
    }

    if (lastEvidence) return lastEvidence;
    return this.fallback.verify(ctx);
  }
}

export const defaultVerificationRegistry = new VerificationServiceRegistry();

export async function verifyMedicinePayload(
  ctx: VerificationLookupContext,
  registry: VerificationServiceRegistry = defaultVerificationRegistry
): Promise<VerificationEvidence> {
  return registry.verifyPayload(ctx);
}

export interface ComparisonDiscrepancy {
  field: string;
  severity: 'error' | 'warning' | 'info';
  scannedValue: string;
  catalogueValue: string;
  message: string;
}

export interface CatalogueComparisonResult {
  matchedProduct: Product | null;
  matchedBatch: Batch | null;
  matchingBatches: Batch[];
  hasBlockingMismatch: boolean;
  discrepancies: ComparisonDiscrepancy[];
}

export function compareScannedWithCatalogue(params: {
  parsed: ParsedScanPayload;
  matchedProduct?: Product | null;
  matchedCatalogueName?: string | null;
  matchedCatalogueMrpRupees?: number | null;
  isDiscontinuedReference?: boolean;
  existingBatches?: Batch[];
  referenceDate?: Date;
}): CatalogueComparisonResult {
  const {
    parsed,
    matchedProduct = null,
    matchedCatalogueName = null,
    matchedCatalogueMrpRupees = null,
    isDiscontinuedReference = false,
    existingBatches = [],
    referenceDate = new Date(),
  } = params;

  const discrepancies: ComparisonDiscrepancy[] = [];
  let hasBlockingMismatch = false;

  if (parsed.gtinCheckDigitValid === false) {
    hasBlockingMismatch = true;
    discrepancies.push({
      field: 'GTIN Check Digit',
      severity: 'error',
      scannedValue: parsed.gtin || parsed.raw,
      catalogueValue: 'Valid GS1 check digit required',
      message: `GTIN "${parsed.gtin || parsed.raw}" failed check-digit checksum.`,
    });
  }

  for (const err of parsed.parseErrors) {
    hasBlockingMismatch = true;
    discrepancies.push({
      field: 'Payload Syntax',
      severity: 'error',
      scannedValue: parsed.raw.slice(0, 64),
      catalogueValue: 'Valid format',
      message: err,
    });
  }

  if (isDiscontinuedReference) {
    discrepancies.push({
      field: 'Catalogue Status',
      severity: 'warning',
      scannedValue: parsed.primaryBarcode || parsed.raw.slice(0, 32),
      catalogueValue: 'Discontinued in reference index',
      message: `${matchedCatalogueName || 'Selected medicine'} is marked discontinued in the reference index.`,
    });
  }

  if (
    matchedProduct &&
    matchedCatalogueMrpRupees !== null &&
    matchedCatalogueMrpRupees > 0 &&
    matchedProduct.mrpPaise > 0
  ) {
    const productMrpRupees = matchedProduct.mrpPaise / 100;
    if (Math.abs(productMrpRupees - matchedCatalogueMrpRupees) > 0.01) {
      discrepancies.push({
        field: 'MRP',
        severity: 'info',
        scannedValue: `Ref ₹${matchedCatalogueMrpRupees.toFixed(2)}`,
        catalogueValue: `Pharmacy ₹${productMrpRupees.toFixed(2)}`,
        message: `Pharmacy MRP (₹${productMrpRupees.toFixed(2)}) differs from reference MRP (₹${matchedCatalogueMrpRupees.toFixed(2)}).`,
      });
    }
  }

  if (parsed.expiryDate) {
    const expAlert = getExpiryAlertStatus(parsed.expiryDate, referenceDate);
    if (expAlert.status === 'expired') {
      hasBlockingMismatch = true;
      discrepancies.push({
        field: 'Expiry Date',
        severity: 'error',
        scannedValue: parsed.expiryDate,
        catalogueValue: 'Unexpired batch required',
        message: expAlert.label,
      });
    } else if (expAlert.status === 'expiring_soon') {
      discrepancies.push({
        field: 'Expiry Date',
        severity: 'warning',
        scannedValue: parsed.expiryDate,
        catalogueValue: '> 30 days shelf life',
        message: expAlert.label,
      });
    }
  }

  const productBatches = matchedProduct
    ? existingBatches.filter(
        (b) => b.productId === matchedProduct.productId && b.status === 'active'
      )
    : [];

  let matchedBatch: Batch | null = null;
  if (parsed.batchNumber && productBatches.length > 0) {
    const scannedLotNorm = parsed.batchNumber.trim().toUpperCase();
    matchedBatch =
      productBatches.find(
        (b) => b.batchNumber.trim().toUpperCase() === scannedLotNorm
      ) || null;

    if (matchedBatch) {
      const batchExpiryPrefix = (matchedBatch.expiryDate || '').slice(0, 7);
      const scannedExpiryPrefix = (parsed.expiryDate || '').slice(0, 7);
      if (scannedExpiryPrefix && batchExpiryPrefix && scannedExpiryPrefix !== batchExpiryPrefix) {
        hasBlockingMismatch = true;
        discrepancies.push({
          field: 'Batch Expiry',
          severity: 'error',
          scannedValue: `${scannedLotNorm} (${parsed.expiryDate})`,
          catalogueValue: `${matchedBatch.batchNumber} (${matchedBatch.expiryDate.slice(0, 10)})`,
          message: `Scanned expiry (${parsed.expiryDate}) does not match existing pharmacy batch ${matchedBatch.batchNumber} expiry (${matchedBatch.expiryDate.slice(0, 10)}).`,
        });
      }
    } else {
      discrepancies.push({
        field: 'Batch Number',
        severity: 'info',
        scannedValue: scannedLotNorm,
        catalogueValue: `${productBatches.length} existing active batch(es)`,
        message: `Scanned batch ${scannedLotNorm} is not yet present under ${matchedProduct?.name || 'this product'}. Confirm inward purchase or select an existing batch.`,
      });
    }
  }

  return {
    matchedProduct,
    matchedBatch,
    matchingBatches: productBatches,
    hasBlockingMismatch,
    discrepancies,
  };
}

export function buildSafePayloadPreview(raw: string, maxLen: number = 96): {
  payloadHashSha256: string;
  sanitizedPreview: string;
} {
  const trimmed = raw.trim();
  const hash = sha256HexSync(trimmed);
  let safe = trimmed.replace(/[\u0000-\u001f\u007f]/g, ' ');
  // Redact userinfo from URLs if present
  safe = safe.replace(/^(https?:\/\/)([^/@\s]+)@/i, '$1[redacted]@');
  if (safe.length > maxLen) {
    safe = `${safe.slice(0, maxLen - 3)}...`;
  }
  return {
    payloadHashSha256: hash,
    sanitizedPreview: safe,
  };
}
