import type { OperatingExpenseCategory, LedgerPaymentMode } from '../types/pharmacy.ts';
import type { ParsedSpreadsheet } from './spreadsheetParser.ts';
import { isValidGstin, isValidPincode, normaliseIndianPhone } from './rules.ts';

export type EasySwitchSourceId =
  | 'easysol'
  | 'marg_erp'
  | 'vyapar'
  | 'mybillbook'
  | 'generic_excel'
  | 'custom_csv';

export type EasySwitchCategoryId =
  | 'business_profiles'
  | 'customers'
  | 'suppliers'
  | 'general_inventory'
  | 'historical_accounting'
  | 'opening_balances'
  | 'expenses';

export interface EasySwitchSourceDef {
  id: EasySwitchSourceId;
  label: string;
  description: string;
  exportHint: string;
}

export const EASYSWITCH_SOURCES: EasySwitchSourceDef[] = [
  {
    id: 'easysol',
    label: 'EasySol',
    description: 'User-exported CSV/XLSX reports from EasySol pharmacy software.',
    exportHint: 'Export Customer Master, Supplier Master, Item List, or Ledger as CSV/XLSX.',
  },
  {
    id: 'marg_erp',
    label: 'Marg ERP',
    description: 'User-exported Excel/CSV sheets from Marg ERP.',
    exportHint: 'Export Accounts, Sundry Debtors/Creditors, or Stock Ledger to Excel (.xlsx) or CSV.',
  },
  {
    id: 'vyapar',
    label: 'Vyapar',
    description: 'Spreadsheet exports generated from Vyapar.',
    exportHint: 'Use Reports → Export to Excel (.xlsx) for Parties, Items, or Expenses.',
  },
  {
    id: 'mybillbook',
    label: 'myBillBook',
    description: 'Party, inventory, or expense exports from myBillBook.',
    exportHint: 'Download CSV/Excel sheets from myBillBook Parties or Items reports.',
  },
  {
    id: 'generic_excel',
    label: 'Generic Excel (.xlsx)',
    description: 'Any clean .xlsx spreadsheet export with column headers in row 1.',
    exportHint: 'Keep one header row at the top; avoid merged cells and formulas.',
  },
  {
    id: 'custom_csv',
    label: 'Custom CSV',
    description: 'UTF-8 comma, tab, or semicolon delimited CSV (supports Hindi text).',
    exportHint: 'Save with UTF-8 encoding to preserve Hindi Devanagari characters.',
  },
];

export interface EasySwitchFieldDef {
  key: string;
  label: string;
  required: boolean;
  type: 'text' | 'phone' | 'money' | 'integer' | 'date' | 'gstin' | 'pincode' | 'enum';
  aliases: string[];
  hint?: string;
}

export interface EasySwitchCategoryDef {
  id: EasySwitchCategoryId;
  label: string;
  description: string;
  firestoreSupportedDirectly: boolean;
  backendNote?: string;
  fields: EasySwitchFieldDef[];
}

export const EASYSWITCH_CATEGORIES: EasySwitchCategoryDef[] = [
  {
    id: 'customers',
    label: 'Customer Directory',
    description: 'Customer names, mobile numbers, GSTIN, credit limits, and opening Udhaar balances.',
    firestoreSupportedDirectly: true,
    fields: [
      { key: 'name', label: 'Customer Name', required: true, type: 'text', aliases: ['customer name', 'party name', 'customer', 'party', 'name', 'account name', 'ग्राहक का नाम', 'ग्राहक'] },
      { key: 'phone', label: 'Phone / Mobile', required: true, type: 'phone', aliases: ['phone', 'mobile', 'contact', 'mobile no', 'phone no', 'contact no', 'whatsapp', 'मोबाइल', 'फोन'] },
      { key: 'email', label: 'Email', required: false, type: 'text', aliases: ['email', 'e-mail', 'email id'] },
      { key: 'address', label: 'Address', required: false, type: 'text', aliases: ['address', 'billing address', 'city', 'location', 'पता'] },
      { key: 'gstin', label: 'GSTIN', required: false, type: 'gstin', aliases: ['gstin', 'gst no', 'gst number', 'gst'] },
      { key: 'creditLimit', label: 'Credit Limit (₹)', required: false, type: 'money', aliases: ['credit limit', 'udhaar limit', 'limit'] },
      { key: 'openingBalance', label: 'Opening Balance (₹)', required: false, type: 'money', aliases: ['opening balance', 'balance', 'outstanding', 'due', 'receivable', 'udhaar', 'closing balance', 'बकाया'] },
    ],
  },
  {
    id: 'suppliers',
    label: 'Supplier Directory',
    description: 'Distributors, wholesalers, GSTIN, phone, and drug licence details.',
    firestoreSupportedDirectly: false,
    backendNote: 'Saving suppliers directly requires deployed Cloud Functions on Blaze/upgraded environments; dry-run validation & reconciliation export always work locally.',
    fields: [
      { key: 'name', label: 'Supplier Name', required: true, type: 'text', aliases: ['supplier name', 'supplier', 'vendor', 'distributor', 'party name', 'account name', 'company', 'सप्लायर'] },
      { key: 'phone', label: 'Phone / Mobile', required: false, type: 'phone', aliases: ['phone', 'mobile', 'contact', 'mobile no', 'phone no'] },
      { key: 'gstin', label: 'GSTIN', required: false, type: 'gstin', aliases: ['gstin', 'gst no', 'gst number', 'gst'] },
      { key: 'drugLicenceNo', label: 'Drug Licence No.', required: false, type: 'text', aliases: ['dl no', 'drug licence', 'drug license', 'licence', 'license'] },
      { key: 'address', label: 'Address', required: false, type: 'text', aliases: ['address', 'city', 'location'] },
      { key: 'openingBalance', label: 'Opening Payable (₹)', required: false, type: 'money', aliases: ['opening balance', 'balance', 'payable', 'outstanding', 'closing balance'] },
    ],
  },
  {
    id: 'general_inventory',
    label: 'General Retail Inventory',
    description: 'OTC retail goods, personal care, hygiene, baby care, SKU, barcode, MRP, and stock qty.',
    firestoreSupportedDirectly: true,
    fields: [
      { key: 'name', label: 'Item Name', required: true, type: 'text', aliases: ['item name', 'product name', 'product', 'item', 'name', 'description', 'material', 'उत्पाद का नाम'] },
      { key: 'category', label: 'Category', required: false, type: 'text', aliases: ['category', 'group', 'type', 'department', 'श्रेणी'] },
      { key: 'brand', label: 'Brand', required: false, type: 'text', aliases: ['brand', 'company', 'manufacturer', 'mfg'] },
      { key: 'sku', label: 'SKU / Code', required: false, type: 'text', aliases: ['sku', 'item code', 'code', 'product code'] },
      { key: 'barcode', label: 'Barcode / EAN', required: false, type: 'text', aliases: ['barcode', 'ean', 'gtin', 'upc'] },
      { key: 'mrp', label: 'MRP (₹)', required: true, type: 'money', aliases: ['mrp', 'selling price', 'sale price', 'rate', 'price'] },
      { key: 'purchasePrice', label: 'Purchase Cost (₹)', required: false, type: 'money', aliases: ['cost', 'purchase price', 'cost price', 'buy price', 'pts', 'ptr', 'purchase rate', 'खरीद मूल्य'] },
      { key: 'quantity', label: 'Stock Quantity', required: false, type: 'integer', aliases: ['quantity', 'qty', 'stock', 'opening stock', 'on hand', 'closing stock', 'मात्रा'] },
      { key: 'gstPercent', label: 'GST %', required: false, type: 'integer', aliases: ['gst%', 'gst percent', 'gst rate', 'tax', 'tax%', 'gst'] },
    ],
  },
  {
    id: 'expenses',
    label: 'Expense Records',
    description: 'Rent, salaries, electricity, freight, and miscellaneous operating expense vouchers.',
    firestoreSupportedDirectly: true,
    fields: [
      { key: 'expenseDate', label: 'Expense Date', required: true, type: 'date', aliases: ['date', 'expense date', 'voucher date', 'bill date', 'तारीख'] },
      { key: 'category', label: 'Category', required: true, type: 'enum', aliases: ['category', 'head', 'account', 'expense type', 'ledger', 'श्रेणी'] },
      { key: 'description', label: 'Description', required: true, type: 'text', aliases: ['description', 'particulars', 'narration', 'notes', 'remarks', 'details', 'विवरण'] },
      { key: 'amount', label: 'Amount (₹)', required: true, type: 'money', aliases: ['amount', 'total', 'debit', 'expense amount', 'value', 'राशि'] },
      { key: 'vendorName', label: 'Vendor / Payee', required: false, type: 'text', aliases: ['vendor', 'payee', 'paid to', 'party name', 'supplier'] },
      { key: 'paymentMode', label: 'Payment Mode', required: false, type: 'enum', aliases: ['payment mode', 'mode', 'paid by', 'method'] },
      { key: 'referenceNo', label: 'Reference / Voucher No.', required: false, type: 'text', aliases: ['reference', 'ref no', 'voucher no', 'bill no', 'invoice no'] },
    ],
  },
  {
    id: 'opening_balances',
    label: 'Opening Balances',
    description: 'Customer opening Udhaar balances reconciled against existing customer accounts.',
    firestoreSupportedDirectly: true,
    fields: [
      { key: 'customerName', label: 'Customer Name', required: true, type: 'text', aliases: ['customer name', 'party name', 'customer', 'party', 'name', 'account name'] },
      { key: 'phone', label: 'Phone / Mobile', required: true, type: 'phone', aliases: ['phone', 'mobile', 'contact', 'mobile no', 'phone no'] },
      { key: 'openingBalance', label: 'Opening Balance (₹)', required: true, type: 'money', aliases: ['opening balance', 'balance', 'outstanding', 'due', 'amount', 'बकाया'] },
      { key: 'balanceType', label: 'Dr / Cr', required: false, type: 'text', aliases: ['type', 'dr/cr', 'drcr', 'balance type', 'side'] },
      { key: 'asOfDate', label: 'As-Of Date', required: false, type: 'date', aliases: ['date', 'as of', 'opening date'] },
    ],
  },
  {
    id: 'business_profiles',
    label: 'Business Profile',
    description: 'Store name, address, state, PIN code, phone, GSTIN, and Drug Licence details.',
    firestoreSupportedDirectly: true,
    fields: [
      { key: 'name', label: 'Pharmacy Name', required: true, type: 'text', aliases: ['pharmacy name', 'business name', 'store name', 'company name', 'name'] },
      { key: 'addressLine', label: 'Address', required: true, type: 'text', aliases: ['address', 'address line', 'street'] },
      { key: 'city', label: 'City', required: true, type: 'text', aliases: ['city', 'town'] },
      { key: 'state', label: 'State', required: true, type: 'text', aliases: ['state', 'province'] },
      { key: 'pincode', label: 'PIN Code', required: true, type: 'pincode', aliases: ['pincode', 'pin', 'pin code', 'postal code', 'zip'] },
      { key: 'phone', label: 'Phone', required: true, type: 'phone', aliases: ['phone', 'mobile', 'contact'] },
      { key: 'gstin', label: 'GSTIN', required: false, type: 'gstin', aliases: ['gstin', 'gst no', 'gst'] },
      { key: 'drugLicenceNo', label: 'Drug Licence No.', required: false, type: 'text', aliases: ['dl no', 'drug licence', 'drug license'] },
    ],
  },
  {
    id: 'historical_accounting',
    label: 'Historical Accounting Records',
    description: 'Validate and reconcile historical ledger vouchers without overwriting live invoices.',
    firestoreSupportedDirectly: false,
    backendNote: 'Historical vouchers are validated and preserved as a reconciliation report only so live immutable GST invoices and ledgers are never overwritten.',
    fields: [
      { key: 'date', label: 'Entry Date', required: true, type: 'date', aliases: ['date', 'voucher date', 'invoice date', 'bill date'] },
      { key: 'voucherNo', label: 'Voucher / Bill No.', required: true, type: 'text', aliases: ['voucher no', 'bill no', 'invoice no', 'ref no', 'number'] },
      { key: 'partyName', label: 'Party Name', required: true, type: 'text', aliases: ['party name', 'customer', 'supplier', 'account', 'ledger'] },
      { key: 'debit', label: 'Debit (₹)', required: false, type: 'money', aliases: ['debit', 'dr', 'debit amount'] },
      { key: 'credit', label: 'Credit (₹)', required: false, type: 'money', aliases: ['credit', 'cr', 'credit amount'] },
      { key: 'narration', label: 'Narration', required: false, type: 'text', aliases: ['narration', 'description', 'particulars', 'notes'] },
    ],
  },
];

export interface ColumnMappingSuggestion {
  fieldKey: string;
  sourceHeader: string;
  confidence: 'high' | 'medium' | 'low' | 'unmapped';
  confirmed: boolean;
}

const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
  '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
};

export function normalizeUnicodeDigits(raw: string): string {
  return String(raw || '').replace(/[०-९]/g, (d) => DEVANAGARI_DIGITS[d] || d);
}

/**
 * Parses Indian currency strings (e.g. "₹1,23,456.50", "(500.00)", "1200 Dr", "450 Cr", Devanagari digits)
 * strictly into integer paise. Returns null if invalid.
 */
export function parseIndianAmountToPaise(raw: string): {
  paise: number | null;
  dcFlag: 'dr' | 'cr' | null;
  error?: string;
} {
  const s = normalizeUnicodeDigits(raw).trim();
  if (!s) return { paise: null, dcFlag: null };

  let dcFlag: 'dr' | 'cr' | null = null;
  let cleaned = s.replace(/₹|rs\.?|inr|\s+/gi, '');

  const dcMatch = /(dr|cr)\.?$/i.exec(cleaned);
  if (dcMatch) {
    dcFlag = dcMatch[1].toLowerCase() as 'dr' | 'cr';
    cleaned = cleaned.slice(0, dcMatch.index);
  }

  let isNegative = false;
  if (/^\((.+)\)$/.test(cleaned)) {
    isNegative = true;
    cleaned = cleaned.slice(1, -1);
  } else if (cleaned.startsWith('-')) {
    isNegative = true;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) {
    cleaned = cleaned.slice(1);
  }

  cleaned = cleaned.replace(/,/g, '');
  if (!/^\d+(\.\d{1,4})?$/.test(cleaned)) {
    return { paise: null, dcFlag, error: `Invalid amount format: "${raw}"` };
  }

  const num = Number(cleaned);
  if (!Number.isFinite(num) || num > 1_000_000_000) {
    return { paise: null, dcFlag, error: `Amount out of range: "${raw}"` };
  }
  const paise = Math.round(num * 100) * (isNegative ? -1 : 1);
  return { paise, dcFlag };
}

/**
 * Parses DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, or Excel serial dates into YYYY-MM-DD (IST).
 */
export function parseFlexibleDateToIso(raw: string): string | null {
  const s = normalizeUnicodeDigits(raw).trim();
  if (!s) return null;

  // YYYY-MM-DD
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    if (isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  // DD/MM/YYYY or DD-MM-YYYY (Indian standard)
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  // Excel serial date number (e.g. 46000)
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial >= 25_000 && serial <= 75_000) {
      const epochMs = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000;
      const dt = new Date(epochMs);
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
        dt.getUTCDate()
      ).padStart(2, '0')}`;
    }
  }

  return null;
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeExpenseCategory(raw: string): OperatingExpenseCategory {
  const s = String(raw || '').toLowerCase();
  if (s.includes('rent') || s.includes('lease') || s.includes('किराया')) return 'rent';
  if (s.includes('salar') || s.includes('wage') || s.includes('staff') || s.includes('वेतन')) return 'salaries';
  if (s.includes('util') || s.includes('electr') || s.includes('water') || s.includes('power') || s.includes('बिजली')) return 'utilities';
  if (s.includes('freight') || s.includes('logist') || s.includes('deliver') || s.includes('transport') || s.includes('भाड़ा')) return 'logistics';
  if (s.includes('maint') || s.includes('repair')) return 'maintenance';
  if (s.includes('soft') || s.includes('subscr') || s.includes('internet') || s.includes('wifi')) return 'software';
  if (s.includes('market') || s.includes('advert') || s.includes('promo')) return 'marketing';
  return 'misc';
}

export function normalizePaymentMode(raw: string): LedgerPaymentMode {
  const s = String(raw || '').toLowerCase();
  if (s.includes('upi') || s.includes('gpay') || s.includes('phonepe') || s.includes('paytm')) return 'upi';
  if (s.includes('bank') || s.includes('neft') || s.includes('rtgs') || s.includes('imps')) return 'bank_transfer';
  if (s.includes('cheq') || s.includes('check')) return 'bank_transfer';
  if (s.includes('card') || s.includes('pos')) return 'card';
  return 'cash';
}

export function autoSuggestMappings(
  headers: string[],
  categoryId: EasySwitchCategoryId
): ColumnMappingSuggestion[] {
  const def = EASYSWITCH_CATEGORIES.find((c) => c.id === categoryId)!;
  const usedHeaders = new Set<string>();

  return def.fields.map((field) => {
    const normalizedHeaders = headers.map((h) => ({
      raw: h,
      norm: h.toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim(),
    }));

    // 1. Exact alias match -> high confidence
    for (const alias of field.aliases) {
      const hit = normalizedHeaders.find((h) => h.norm === alias && !usedHeaders.has(h.raw));
      if (hit) {
        usedHeaders.add(hit.raw);
        return { fieldKey: field.key, sourceHeader: hit.raw, confidence: 'high', confirmed: true };
      }
    }

    // 2. Partial contains match -> medium confidence (requires owner confirmation!)
    for (const alias of field.aliases) {
      if (alias.length < 3) continue;
      const hit = normalizedHeaders.find((h) => h.norm.includes(alias) && !usedHeaders.has(h.raw));
      if (hit) {
        usedHeaders.add(hit.raw);
        return { fieldKey: field.key, sourceHeader: hit.raw, confidence: 'medium', confirmed: false };
      }
    }

    return { fieldKey: field.key, sourceHeader: '', confidence: 'unmapped', confirmed: !field.required };
  });
}

export interface ValidationIssue {
  rowNumber: number;
  severity: 'error' | 'warning';
  code:
    | 'missing_required'
    | 'invalid_amount'
    | 'invalid_date'
    | 'invalid_gstin'
    | 'invalid_pincode'
    | 'invalid_phone'
    | 'duplicate_in_file'
    | 'duplicate_existing'
    | 'duplicate_identifier'
    | 'formula_detected'
    | 'inconsistent_balance'
    | 'unsupported_record_type';
  field: string;
  message: string;
}

export interface ValidatedImportRow {
  rowNumber: number;
  fingerprint: string;
  normalized: Record<string, string | number | null>;
  status: 'valid' | 'warning' | 'error';
  issues: ValidationIssue[];
}

export interface ValidationReport {
  importId: string;
  categoryId: EasySwitchCategoryId;
  sourceId: EasySwitchSourceId;
  totalRows: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  duplicateCount: number;
  formulaRowCount: number;
  rows: ValidatedImportRow[];
  issues: ValidationIssue[];
}

function makeFingerprint(categoryId: string, parts: Array<string | number | null | undefined>): string {
  const key = [categoryId, ...parts.map((p) => String(p ?? '').trim().toLowerCase())].join('|');
  // Simple stable FNV-1a 32-bit hash for idempotency keys
  let h = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `es_${categoryId}_${(h >>> 0).toString(36)}`;
}

export function generateImportId(categoryId: EasySwitchCategoryId): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `imp_${categoryId}_${Date.now().toString(36)}_${rand}`;
}

export interface ExistingDataSnapshot {
  customerPhones?: Set<string>;
  supplierNames?: Set<string>;
  itemBarcodes?: Set<string>;
  itemSkus?: Set<string>;
  expenseRefs?: Set<string>;
}

/**
 * Validates all parsed spreadsheet rows in chunks (async-yielding for large files like 5,000+ rows).
 * Never silently skips invalid rows — every row is returned with explicit status and issues.
 */
export async function validateImportRowsChunked(params: {
  sheet: ParsedSpreadsheet;
  categoryId: EasySwitchCategoryId;
  sourceId: EasySwitchSourceId;
  mappings: ColumnMappingSuggestion[];
  existing?: ExistingDataSnapshot;
  importId?: string;
  chunkSize?: number;
  onProgress?: (processed: number, total: number) => void;
}): Promise<ValidationReport> {
  const {
    sheet,
    categoryId,
    sourceId,
    mappings,
    existing = {},
    importId = generateImportId(categoryId),
    chunkSize = 250,
    onProgress,
  } = params;

  const def = EASYSWITCH_CATEGORIES.find((c) => c.id === categoryId)!;
  const mapByField = new Map<string, string>();
  for (const m of mappings) {
    if (m.sourceHeader) mapByField.set(m.fieldKey, m.sourceHeader);
  }

  const seenFingerprints = new Set<string>();
  const seenIdentifiers = new Set<string>();
  const rows: ValidatedImportRow[] = [];
  const allIssues: ValidationIssue[] = [];

  let validCount = 0;
  let warningCount = 0;
  let errorCount = 0;
  let duplicateCount = 0;
  let formulaRowCount = 0;

  for (let i = 0; i < sheet.rows.length; i += 1) {
    const rawRow = sheet.rows[i];
    const issues: ValidationIssue[] = [];
    const normalized: Record<string, string | number | null> = {};

    // Formula safety detection
    if (rawRow.formulaCells.length > 0) {
      formulaRowCount += 1;
      issues.push({
        rowNumber: rawRow.rowNumber,
        severity: 'error',
        code: 'formula_detected',
        field: rawRow.formulaCells[0],
        message: `Spreadsheet formula or unsafe prefix detected in column "${rawRow.formulaCells[0]}". Export values only (no formulas).`,
      });
    }

    // Extract & validate each mapped field
    for (const field of def.fields) {
      const header = mapByField.get(field.key);
      const rawVal = header ? (rawRow.cells[header] ?? '').trim() : '';

      if (field.required && !rawVal) {
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'error',
          code: 'missing_required',
          field: field.key,
          message: `Missing required field "${field.label}".`,
        });
        normalized[field.key] = null;
        continue;
      }

      if (!rawVal) {
        normalized[field.key] = null;
        continue;
      }

      if (field.type === 'phone') {
        const cleaned = normaliseIndianPhone(normalizeUnicodeDigits(rawVal));
        if (!cleaned || cleaned.length < 10) {
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'error',
            code: 'invalid_phone',
            field: field.key,
            message: `Invalid mobile number "${rawVal}". Expected 10-digit Indian mobile number.`,
          });
          normalized[field.key] = rawVal;
        } else {
          normalized[field.key] = cleaned;
        }
      } else if (field.type === 'money') {
        const parsed = parseIndianAmountToPaise(rawVal);
        if (parsed.paise === null) {
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'error',
            code: 'invalid_amount',
            field: field.key,
            message: parsed.error || `Invalid amount "${rawVal}".`,
          });
          normalized[field.key] = null;
        } else {
          normalized[field.key] = parsed.paise;
          if (parsed.dcFlag) {
            normalized[`${field.key}DcFlag`] = parsed.dcFlag;
          }
        }
      } else if (field.type === 'integer') {
        const numStr = normalizeUnicodeDigits(rawVal).replace(/,/g, '');
        if (!/^-?\d+$/.test(numStr)) {
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'error',
            code: 'invalid_amount',
            field: field.key,
            message: `Invalid whole number "${rawVal}" for ${field.label}.`,
          });
          normalized[field.key] = null;
        } else {
          normalized[field.key] = parseInt(numStr, 10);
        }
      } else if (field.type === 'date') {
        const iso = parseFlexibleDateToIso(rawVal);
        if (!iso) {
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'error',
            code: 'invalid_date',
            field: field.key,
            message: `Invalid date "${rawVal}". Use DD/MM/YYYY or YYYY-MM-DD.`,
          });
          normalized[field.key] = null;
        } else {
          normalized[field.key] = iso;
        }
      } else if (field.type === 'gstin') {
        const upper = rawVal.toUpperCase().replace(/\s+/g, '');
        if (!isValidGstin(upper)) {
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'warning',
            code: 'invalid_gstin',
            field: field.key,
            message: `GSTIN "${rawVal}" does not match 15-character format.`,
          });
        }
        normalized[field.key] = upper;
      } else if (field.type === 'pincode') {
        const pin = normalizeUnicodeDigits(rawVal).replace(/\s+/g, '');
        if (!isValidPincode(pin)) {
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'error',
            code: 'invalid_pincode',
            field: field.key,
            message: `Invalid 6-digit PIN code "${rawVal}".`,
          });
        }
        normalized[field.key] = pin;
      } else if (field.type === 'enum' && categoryId === 'expenses') {
        if (field.key === 'category') normalized[field.key] = normalizeExpenseCategory(rawVal);
        else if (field.key === 'paymentMode') normalized[field.key] = normalizePaymentMode(rawVal);
        else normalized[field.key] = rawVal;
      } else {
        normalized[field.key] = rawVal;
      }
    }

    // Category-specific cross-field integrity checks
    if (categoryId === 'historical_accounting') {
      const dr = typeof normalized.debit === 'number' ? normalized.debit : 0;
      const cr = typeof normalized.credit === 'number' ? normalized.credit : 0;
      if (dr < 0 || cr < 0) {
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'error',
          code: 'inconsistent_balance',
          field: 'debit',
          message: 'Debit and credit amounts must be non-negative.',
        });
      }
      if (dr === 0 && cr === 0) {
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'warning',
          code: 'inconsistent_balance',
          field: 'debit',
          message: 'Both Debit and Credit are ₹0.00.',
        });
      }
    }

    if (categoryId === 'general_inventory') {
      const mrp = typeof normalized.mrp === 'number' ? normalized.mrp : 0;
      const cost = typeof normalized.purchasePrice === 'number' ? normalized.purchasePrice : 0;
      if (mrp <= 0) {
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'error',
          code: 'invalid_amount',
          field: 'mrp',
          message: 'MRP must be greater than ₹0.00.',
        });
      } else if (cost > mrp) {
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'warning',
          code: 'inconsistent_balance',
          field: 'purchasePrice',
          message: 'Purchase cost exceeds MRP — please double-check before importing.',
        });
      }
    }

    if (categoryId === 'expenses') {
      const amt = typeof normalized.amount === 'number' ? normalized.amount : 0;
      if (amt <= 0) {
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'error',
          code: 'invalid_amount',
          field: 'amount',
          message: 'Expense amount must be greater than ₹0.00.',
        });
      }
    }

    // Build stable idempotency fingerprint & detect duplicates
    let fingerprint = '';
    if (categoryId === 'customers') {
      const phone = String(normalized.phone || '');
      fingerprint = makeFingerprint(categoryId, [normalized.name, phone]);
      if (phone && seenIdentifiers.has(`phone:${phone}`)) {
        duplicateCount += 1;
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'error',
          code: 'duplicate_identifier',
          field: 'phone',
          message: `Duplicate mobile number ${phone} inside uploaded file.`,
        });
      } else if (phone) {
        seenIdentifiers.add(`phone:${phone}`);
        if (existing.customerPhones?.has(phone)) {
          duplicateCount += 1;
          issues.push({
            rowNumber: rawRow.rowNumber,
            severity: 'warning',
            code: 'duplicate_existing',
            field: 'phone',
            message: `Customer with mobile ${phone} already exists — will not overwrite automatically.`,
          });
        }
      }
    } else if (categoryId === 'suppliers') {
      const sName = String(normalized.name || '').toLowerCase();
      fingerprint = makeFingerprint(categoryId, [sName, normalized.gstin]);
      if (sName && existing.supplierNames?.has(sName)) {
        duplicateCount += 1;
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'warning',
          code: 'duplicate_existing',
          field: 'name',
          message: `Supplier "${normalized.name}" already exists.`,
        });
      }
    } else if (categoryId === 'general_inventory') {
      const barcode = String(normalized.barcode || '');
      const sku = String(normalized.sku || '');
      fingerprint = makeFingerprint(categoryId, [normalized.name, sku, barcode]);
      if (barcode && (seenIdentifiers.has(`bc:${barcode}`) || existing.itemBarcodes?.has(barcode))) {
        duplicateCount += 1;
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: existing.itemBarcodes?.has(barcode) ? 'warning' : 'error',
          code: existing.itemBarcodes?.has(barcode) ? 'duplicate_existing' : 'duplicate_identifier',
          field: 'barcode',
          message: `Barcode ${barcode} already exists${existing.itemBarcodes?.has(barcode) ? ' in store' : ' in this file'}.`,
        });
      }
      if (barcode) seenIdentifiers.add(`bc:${barcode}`);
      if (sku && seenIdentifiers.has(`sku:${sku.toLowerCase()}`)) {
        duplicateCount += 1;
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'error',
          code: 'duplicate_identifier',
          field: 'sku',
          message: `Duplicate SKU "${sku}" inside uploaded file.`,
        });
      }
      if (sku) seenIdentifiers.add(`sku:${sku.toLowerCase()}`);
    } else if (categoryId === 'expenses') {
      fingerprint = makeFingerprint(categoryId, [
        normalized.expenseDate,
        normalized.category,
        normalized.amount,
        normalized.referenceNo || normalized.description,
      ]);
      const ref = String(normalized.referenceNo || '');
      if (ref && existing.expenseRefs?.has(ref)) {
        duplicateCount += 1;
        issues.push({
          rowNumber: rawRow.rowNumber,
          severity: 'warning',
          code: 'duplicate_existing',
          field: 'referenceNo',
          message: `Expense reference "${ref}" already exists in store.`,
        });
      }
    } else {
      fingerprint = makeFingerprint(categoryId, Object.values(normalized));
    }

    if (seenFingerprints.has(fingerprint)) {
      duplicateCount += 1;
      issues.push({
        rowNumber: rawRow.rowNumber,
        severity: 'error',
        code: 'duplicate_in_file',
        field: 'row',
        message: 'Exact duplicate row detected inside uploaded file.',
      });
    } else {
      seenFingerprints.add(fingerprint);
    }

    const hasError = issues.some((x) => x.severity === 'error');
    const hasWarn = issues.some((x) => x.severity === 'warning');
    const status: ValidatedImportRow['status'] = hasError ? 'error' : hasWarn ? 'warning' : 'valid';
    if (status === 'error') errorCount += 1;
    else if (status === 'warning') warningCount += 1;
    else validCount += 1;

    rows.push({ rowNumber: rawRow.rowNumber, fingerprint, normalized, status, issues });
    allIssues.push(...issues);

    if (chunkSize > 0 && (i + 1) % chunkSize === 0) {
      onProgress?.(i + 1, sheet.rows.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  onProgress?.(sheet.rows.length, sheet.rows.length);

  return {
    importId,
    categoryId,
    sourceId,
    totalRows: sheet.rows.length,
    validCount,
    warningCount,
    errorCount,
    duplicateCount,
    formulaRowCount,
    rows,
    issues: allIssues,
  };
}

export function buildValidationReportCsv(report: ValidationReport): string {
  const esc = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ['Row', 'Severity', 'Code', 'Field', 'Message'];
  const lines = report.issues.map((i) =>
    [String(i.rowNumber + 1), i.severity, i.code, i.field, i.message].map(esc).join(',')
  );
  return '\uFEFF' + [header.join(','), ...lines].join('\n');
}

export interface EasySwitchHistoryRecord {
  importId: string;
  pharmacyId: string;
  sourceId: EasySwitchSourceId;
  categoryId: EasySwitchCategoryId;
  fileName: string; // metadata only — never retains uploaded file contents!
  dryRun: boolean;
  startedAt: string;
  completedAt: string;
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  failedCount: number;
  status: 'completed' | 'partial' | 'dry_run' | 'failed' | 'rolled_back';
  importedFingerprints: string[];
  createdRecordIds: Array<{ entityType: string; entityId: string }>;
  rollbackEligible: boolean;
  errorSample?: string | null;
}

export function getEasySwitchHistoryStorageKey(pharmacyId: string): string {
  return `mz_easyswitch_history_${pharmacyId}`;
}

export function loadEasySwitchHistory(pharmacyId: string | undefined): EasySwitchHistoryRecord[] {
  if (typeof window === 'undefined' || !pharmacyId) return [];
  try {
    const raw = window.localStorage.getItem(getEasySwitchHistoryStorageKey(pharmacyId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((r) => r && r.pharmacyId === pharmacyId)
      : [];
  } catch {
    return [];
  }
}

export function saveEasySwitchHistory(
  pharmacyId: string | undefined,
  records: EasySwitchHistoryRecord[]
): void {
  if (typeof window === 'undefined' || !pharmacyId) return;
  try {
    // Keep last 25 import summaries only (bounded storage, zero file bytes retained)
    window.localStorage.setItem(
      getEasySwitchHistoryStorageKey(pharmacyId),
      JSON.stringify(records.slice(0, 25))
    );
  } catch {
    // Ignore quota errors
  }
}

export function collectImportedFingerprints(
  history: EasySwitchHistoryRecord[],
  categoryId: EasySwitchCategoryId
): Set<string> {
  const out = new Set<string>();
  for (const h of history) {
    if (h.dryRun || h.status === 'rolled_back' || h.categoryId !== categoryId) continue;
    for (const fp of h.importedFingerprints) out.add(fp);
  }
  return out;
}
