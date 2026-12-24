import { MedicineCatalogItem, DosageForm } from '../types/pharmacy.ts';
import { rankMedicineCandidates } from './medicineMatcher.ts';
import { parseScanPayload } from './scanPayloadParser.ts';

export interface ParsedGs1Data {
  isGs1: boolean;
  raw: string;
  gtin: string;
  gtin13: string;
  batchNumber: string | null;
  mfgDate: string | null; // YYYY-MM-DD (AI 11)
  expiryDate: string | null; // YYYY-MM-DD (AI 17)
  serialNumber: string | null;
}

/**
 * Parses 1D barcodes and 2D GS1 DataMatrix / Digital Link / QR payloads with Application Identifiers:
 * - (01) GTIN-14
 * - (10) Batch / Lot number
 * - (11) Production / Manufacturing date (YYMMDD)
 * - (17) Expiry date (YYMMDD)
 * - (21) Serial number (optional)
 */
export function parseGs1Barcode(rawInput: string): ParsedGs1Data {
  const parsed = parseScanPayload(rawInput);
  return {
    isGs1: parsed.isGs1,
    raw: parsed.raw,
    gtin: parsed.gtin,
    gtin13: parsed.gtin13,
    batchNumber: parsed.batchNumber,
    mfgDate: parsed.mfgDate,
    expiryDate: parsed.expiryDate,
    serialNumber: parsed.serialNumber,
  };
}

export type ExpiryAlertSeverity = 'expired' | 'expiring_soon' | 'valid' | 'unknown';

export interface ExpiryAlertStatus {
  status: ExpiryAlertSeverity;
  daysRemaining: number | null;
  label: string;
  isAlert: boolean;
}

/**
 * Evaluates expiry date (YYYY-MM-DD or ISO).
 * Returns isAlert: true if expired or expiring within 30 days.
 */
export function getExpiryAlertStatus(
  expiryDateStr: string | null | undefined,
  referenceDate: Date = new Date()
): ExpiryAlertStatus {
  if (!expiryDateStr || !expiryDateStr.trim()) {
    return { status: 'unknown', daysRemaining: null, label: 'No expiry entered', isAlert: false };
  }

  const trimmed = expiryDateStr.trim();
  let expDate: Date;

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map((n) => parseInt(n, 10));
    expDate = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
  } else if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const [y, m] = trimmed.split('-').map((n) => parseInt(n, 10));
    expDate = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
  } else {
    expDate = new Date(trimmed);
  }

  if (Number.isNaN(expDate.getTime())) {
    return { status: 'unknown', daysRemaining: null, label: 'Invalid date', isAlert: false };
  }

  const refStartUtc = Date.UTC(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth(),
    referenceDate.getUTCDate()
  );
  const expStartUtc = Date.UTC(
    expDate.getUTCFullYear(),
    expDate.getUTCMonth(),
    expDate.getUTCDate()
  );

  const daysRemaining = Math.round((expStartUtc - refStartUtc) / (1000 * 60 * 60 * 24));

  if (daysRemaining < 0) {
    return {
      status: 'expired',
      daysRemaining,
      label: `Expired ${Math.abs(daysRemaining)} day${Math.abs(daysRemaining) === 1 ? '' : 's'} ago — Do NOT dispense or take`,
      isAlert: true,
    };
  }

  if (daysRemaining <= 30) {
    return {
      status: 'expiring_soon',
      daysRemaining,
      label:
        daysRemaining === 0
          ? 'Expires today — Immediate attention required'
          : `Expiring soon in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}`,
      isAlert: true,
    };
  }

  return {
    status: 'valid',
    daysRemaining,
    label: `Valid (${daysRemaining} days remaining)`,
    isAlert: false,
  };
}

export function fuzzyMatchCatalogByBrand(
  brandQuery: string | null | undefined,
  catalog: MedicineCatalogItem[]
): { item: MedicineCatalogItem; score: number } | null {
  if (!brandQuery || !brandQuery.trim() || catalog.length === 0) return null;

  const ranked = rankMedicineCandidates(brandQuery, catalog, { limit: 3, minScore: 0.55 });
  if (!ranked.bestMatch || ranked.bestMatch.confidence === 'none') {
    return null;
  }

  return {
    item: ranked.bestMatch.record,
    score: ranked.bestMatch.score,
  };
}

export interface ParsedCsvResult {
  headers: string[];
  rows: Record<string, string>[];
}

/**
 * RFC-4180 CSV parser supporting quoted fields, embedded commas, and escaped quotes.
 */
export function parseMedicineCsv(csvText: string): ParsedCsvResult {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let currentField = '';
  let currentRow: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentField.trim());
        if (currentRow.some((cell) => cell.length > 0)) {
          records.push(currentRow);
        }
        currentRow = [];
        currentField = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        currentRow.push(currentField.trim());
        if (currentRow.some((cell) => cell.length > 0)) {
          records.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell.length > 0)) {
      records.push(currentRow);
    }
  }

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = records[0].map((h, idx) => h || `Column_${idx + 1}`);
  const rows = records.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = cells[idx] ?? '';
    });
    return obj;
  });

  return { headers, rows };
}

export interface CsvColumnMapping {
  brandName: string;
  genericSalt: string;
  manufacturer: string;
  packSize: string;
  mrp: string;
  barcode?: string;
  strength?: string;
  dosageForm?: string;
  category?: string;
}

export function normalizeDosageForm(raw: string | null | undefined): DosageForm {
  const lower = (raw || '').toLowerCase();
  if (lower.includes('cap')) return 'capsule';
  if (lower.includes('syr') || lower.includes('liq') || lower.includes('susp')) return 'syrup';
  if (lower.includes('inj') || lower.includes('vial')) return 'injection';
  if (lower.includes('cream') || lower.includes('gel') || lower.includes('oint')) return 'cream';
  if (lower.includes('drop')) return 'drops';
  if (lower.includes('tab')) return 'tablet';
  return 'other';
}

export function inferStrengthFromText(text: string): string {
  const match = text.match(/\b(\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|%)(?:\s*\/\s*\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu))?)\b/i);
  return match ? match[1] : '';
}

export function mapCsvRowsToCatalogItems(
  rows: Record<string, string>[],
  mapping: CsvColumnMapping
): Array<Omit<MedicineCatalogItem, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'>> {
  const result: Array<Omit<MedicineCatalogItem, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'>> = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const brandName = (row[mapping.brandName] || '').trim().slice(0, 160);
    if (!brandName) continue;

    const genericSalt = (row[mapping.genericSalt] || '').trim().slice(0, 240);
    const manufacturer = (row[mapping.manufacturer] || '').trim().slice(0, 160);
    const packSize = (row[mapping.packSize] || '').trim().slice(0, 80) || '1 strip';
    const rawMrp = (row[mapping.mrp] || '0').replace(/[^0-9.]/g, '');
    const mrpParsed = parseFloat(rawMrp);
    const mrp = Number.isFinite(mrpParsed) && mrpParsed >= 0 ? Math.min(mrpParsed, 1000000) : 0;

    const rawBarcode = mapping.barcode ? (row[mapping.barcode] || '').replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const fallbackSlug = brandName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 16) || `item${i}`;
    const barcode = rawBarcode.length >= 3 ? rawBarcode.slice(0, 64) : `CSV-${fallbackSlug}-${i + 1}`;

    const explicitStrength = mapping.strength ? (row[mapping.strength] || '').trim() : '';
    const strength = (explicitStrength || inferStrengthFromText(brandName) || inferStrengthFromText(genericSalt) || 'Standard').slice(0, 80);

    const dosageForm = mapping.dosageForm
      ? normalizeDosageForm(row[mapping.dosageForm])
      : normalizeDosageForm(`${brandName} ${packSize}`);

    const category = mapping.category
      ? (row[mapping.category] || 'General Medicine').trim().slice(0, 100)
      : 'General Medicine';

    result.push({
      barcode,
      linkedBarcodes: [],
      brandName,
      brandNameLower: brandName.toLowerCase(),
      genericSalt,
      strength,
      dosageForm,
      manufacturer,
      packSize,
      mrp,
      category,
      source: 'csv_import',
    });
  }

  return result;
}
