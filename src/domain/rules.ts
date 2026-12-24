/**
 * Medical Zen - Domain Rules & Financial Calculations
 * Strict enforcement of paise-only integers, GST back-out, largest-remainder discount allocation,
 * half-up rounding, GTIN check-digit validation, and Indian financial year invoice formatting.
 */

// Domain Rule 1: Money is integer paise only (₹1 = 100 paise)
export function parseRupeesToPaise(input: string | number): number {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('Invalid money amount');
    return Math.round(input * 100);
  }

  const trimmed = input.trim().replace(/,/g, '');
  if (!trimmed) return 0;

  // Strict regex: up to 2 decimal places only
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new Error('Invalid rupee format: maximum 2 decimal places allowed');
  }

  const parts = trimmed.split('.');
  const whole = parseInt(parts[0], 10);
  const fraction = parts[1] ? parts[1].padEnd(2, '0') : '00';

  return whole * 100 + parseInt(fraction.slice(0, 2), 10);
}

// Display with ₹ and Indian numbering system (e.g., ₹1,23,456.00)
export function formatPaise(paise: number, includeSymbol: boolean = true): string {
  if (typeof paise !== 'number' || !Number.isFinite(paise)) {
    return 'Unavailable';
  }
  const isNegative = paise < 0;
  const absPaise = Math.abs(Math.round(paise));
  const rupees = Math.floor(absPaise / 100);
  const remainder = absPaise % 100;
  const paiseStr = remainder.toString().padStart(2, '0');

  // Indian number grouping: last 3 digits, then groups of 2
  const rStr = rupees.toString();
  let formattedRupees = '';
  if (rStr.length <= 3) {
    formattedRupees = rStr;
  } else {
    const last3 = rStr.slice(-3);
    const leading = rStr.slice(0, -3);
    const groups = leading.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formattedRupees = `${groups},${last3}`;
  }

  const prefix = isNegative ? '-' : '';
  const symbol = includeSymbol ? '₹' : '';
  return `${prefix}${symbol}${formattedRupees}.${paiseStr}`;
}

// Domain Rule 4: Round half up to nearest integer (paisa)
export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

// Domain Rule 2: MRP is GST-inclusive. Backing out taxable and GST:
// taxable_paise = round_half_up(line_total_paise * 100 / (100 + gst_percent))
// gst_paise = line_total_paise - taxable_paise
export interface TaxBreakdown {
  lineTotalPaise: number;
  taxablePaise: number;
  gstPaise: number;
  gstPercent: number;
}

export function computeGst(lineTotalPaise: number, gstPercent: number): TaxBreakdown {
  if (lineTotalPaise < 0) throw new Error('Line total cannot be negative');
  if (gstPercent < 0) throw new Error('GST percent cannot be negative');

  if (gstPercent === 0) {
    return {
      lineTotalPaise,
      taxablePaise: lineTotalPaise,
      gstPaise: 0,
      gstPercent: 0,
    };
  }

  const taxablePaise = roundHalfUp((lineTotalPaise * 100) / (100 + gstPercent));
  const gstPaise = lineTotalPaise - taxablePaise;

  return {
    lineTotalPaise,
    taxablePaise,
    gstPaise,
    gstPercent,
  };
}

// Domain Rule 3: Discounts (Owner-only).
// Apply discount to tax-inclusive subtotal, allocate across lines proportionally
// by largest-remainder rounding (Hamilton-Hare method) so allocated amounts sum exactly to discount.
export interface LineItemForDiscount {
  id: string;
  subtotalPaise: number;
  gstPercent: number;
}

export interface AllocatedDiscountLine {
  id: string;
  originalSubtotalPaise: number;
  discountAllocatedPaise: number;
  discountedTotalPaise: number;
  taxablePaise: number;
  gstPaise: number;
  gstPercent: number;
}

export function allocateDiscount(
  lines: LineItemForDiscount[],
  totalDiscountPaise: number
): AllocatedDiscountLine[] {
  const totalSubtotal = lines.reduce((acc, l) => acc + l.subtotalPaise, 0);

  if (totalDiscountPaise < 0) {
    throw new Error('Discount cannot be negative');
  }
  if (totalDiscountPaise > totalSubtotal) {
    throw new Error('Discount cannot exceed subtotal');
  }

  if (lines.length === 0 || totalDiscountPaise === 0 || totalSubtotal === 0) {
    return lines.map((l) => {
      const tax = computeGst(l.subtotalPaise, l.gstPercent);
      return {
        id: l.id,
        originalSubtotalPaise: l.subtotalPaise,
        discountAllocatedPaise: 0,
        discountedTotalPaise: l.subtotalPaise,
        taxablePaise: tax.taxablePaise,
        gstPaise: tax.gstPaise,
        gstPercent: l.gstPercent,
      };
    });
  }

  // Calculate proportional quotas with remainders
  const allocations = lines.map((line, index) => {
    const exactQuota = (totalDiscountPaise * line.subtotalPaise) / totalSubtotal;
    const base = Math.floor(exactQuota);
    const remainder = exactQuota - base;
    return {
      index,
      line,
      base,
      remainder,
      allocated: base,
    };
  });

  const sumBase = allocations.reduce((acc, a) => acc + a.base, 0);
  let remainderToDistribute = totalDiscountPaise - sumBase;

  // Sort descending by remainder, breaking ties by index
  allocations.sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    return a.index - b.index;
  });

  for (let i = 0; i < remainderToDistribute; i++) {
    allocations[i].allocated += 1;
  }

  // Restore original order
  allocations.sort((a, b) => a.index - b.index);

  return allocations.map((a) => {
    const discountedTotalPaise = a.line.subtotalPaise - a.allocated;
    const tax = computeGst(discountedTotalPaise, a.line.gstPercent);
    return {
      id: a.line.id,
      originalSubtotalPaise: a.line.subtotalPaise,
      discountAllocatedPaise: a.allocated,
      discountedTotalPaise,
      taxablePaise: tax.taxablePaise,
      gstPaise: tax.gstPaise,
      gstPercent: a.line.gstPercent,
    };
  });
}

// Domain Rule 4: Round off bill setting
// When enabled, grand total is rounded to nearest whole rupee (00 paise).
// roundOffPaise is stored separately: totalWithRoundOff - grandTotalBeforeRoundOff.
export function computeRoundOff(
  grandTotalPaise: number,
  roundOffEnabled: boolean
): { finalTotalPaise: number; roundOffPaise: number } {
  if (!roundOffEnabled) {
    return { finalTotalPaise: grandTotalPaise, roundOffPaise: 0 };
  }

  const remainder = grandTotalPaise % 100;
  if (remainder === 0) {
    return { finalTotalPaise: grandTotalPaise, roundOffPaise: 0 };
  }

  let finalTotalPaise = grandTotalPaise;
  if (remainder >= 50) {
    finalTotalPaise = grandTotalPaise + (100 - remainder);
  } else {
    finalTotalPaise = grandTotalPaise - remainder;
  }

  const roundOffPaise = finalTotalPaise - grandTotalPaise;
  return { finalTotalPaise, roundOffPaise };
}

export const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function getKolkataDateString(date: Date = new Date()): string {
  const kolkata = new Date(date.getTime() + KOLKATA_OFFSET_MS);
  const year = kolkata.getUTCFullYear();
  const month = (kolkata.getUTCMonth() + 1).toString().padStart(2, '0');
  const day = kolkata.getUTCDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getDefaultFutureExpiryInput(
  monthsAhead: number = 24,
  referenceDate: Date = new Date()
): string {
  const kolkata = new Date(referenceDate.getTime() + KOLKATA_OFFSET_MS);
  const target = new Date(
    Date.UTC(kolkata.getUTCFullYear(), kolkata.getUTCMonth() + monthsAhead, 1)
  );
  const month = (target.getUTCMonth() + 1).toString().padStart(2, '0');
  const year = target.getUTCFullYear();
  return `${month}/${year}`;
}

// Domain Rule 6: Invoice numbers format: {invoicePrefix}/{financialYear}/{seq padded to 5 digits}
// Financial year runs 1 April to 31 March (Asia/Kolkata).
export function getFinancialYear(date: Date = new Date()): string {
  const kolkataDate = new Date(date.getTime() + KOLKATA_OFFSET_MS);
  const year = kolkataDate.getUTCFullYear();
  const month = kolkataDate.getUTCMonth() + 1; // 1-12

  if (month >= 4) {
    const nextYearShort = ((year + 1) % 100).toString().padStart(2, '0');
    return `${year}-${nextYearShort}`;
  } else {
    const prevYear = year - 1;
    const currentYearShort = (year % 100).toString().padStart(2, '0');
    return `${prevYear}-${currentYearShort}`;
  }
}

export function formatInvoiceNumber(
  prefix: string,
  financialYear: string,
  sequence: number
): string {
  const cleanPrefix = (prefix || 'MZ').trim().toUpperCase();
  const paddedSeq = sequence.toString().padStart(5, '0');
  return `${cleanPrefix}/${financialYear}/${paddedSeq}`;
}

export function kolkataEndOfMonthUtcMs(year: number, month1To12: number): number {
  return Date.UTC(year, month1To12, 0, 23, 59, 59, 999) - KOLKATA_OFFSET_MS;
}

export function kolkataDayStartUtcMs(year: number, month1To12: number, day: number): number {
  return Date.UTC(year, month1To12 - 1, day, 0, 0, 0, 0) - KOLKATA_OFFSET_MS;
}

export function kolkataDayEndUtcMs(year: number, month1To12: number, day: number): number {
  return Date.UTC(year, month1To12 - 1, day, 23, 59, 59, 999) - KOLKATA_OFFSET_MS;
}

function getKolkataDayNumber(utcMs: number): number {
  const k = new Date(utcMs + KOLKATA_OFFSET_MS);
  return Math.floor(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()) / DAY_MS);
}

// Domain Rule 7: Expiry calculation in Asia/Kolkata
// Expiry represents the end of the declared expiry month in Asia/Kolkata (23:59:59.999 +05:30).
// Batch is expired once the current instant is past the end of the expiry month (00:00:00.000 IST of next month).
export function parseExpiryMonthYear(input: string): { expiryDate: Date; display: string } {
  const match = input.trim().match(/^(\d{1,2})\/(\d{4})$/);
  if (!match) {
    throw new Error('Expiry must be formatted as MM/YYYY');
  }

  const month = parseInt(match[1], 10);
  const year = parseInt(match[2], 10);

  if (month < 1 || month > 12) {
    throw new Error('Month must be between 01 and 12');
  }
  if (year < 2000 || year > 2100) {
    throw new Error('Year must be valid');
  }

  // Last millisecond of the declared month in Asia/Kolkata, represented in UTC
  const lastDayKolkataUtc = new Date(kolkataEndOfMonthUtcMs(year, month));
  const display = `${month.toString().padStart(2, '0')}/${year}`;

  return { expiryDate: lastDayKolkataUtc, display };
}

export function getKolkataExpiryEndMs(expiryDate: Date | string | number): number {
  if (typeof expiryDate === 'string') {
    const trimmed = expiryDate.trim();
    if (!trimmed) return NaN;
    if (/^\d{1,2}\/\d{4}$/.test(trimmed)) {
      try {
        return parseExpiryMonthYear(trimmed).expiryDate.getTime();
      } catch {
        return NaN;
      }
    }
    const ymMatch = trimmed.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
    if (ymMatch) {
      const y = parseInt(ymMatch[1], 10);
      const m = parseInt(ymMatch[2], 10);
      if (m >= 1 && m <= 12) {
        return kolkataEndOfMonthUtcMs(y, m);
      }
    }
  }

  const d = new Date(expiryDate);
  if (Number.isNaN(d.getTime())) return NaN;

  // Both legacy UTC month-end timestamps (...T23:59:59.999Z) and IST month-end timestamps (...T18:29:59.999Z)
  // share the declared calendar year & month in UTC.
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  return kolkataEndOfMonthUtcMs(year, month);
}

export function formatExpiryDisplay(date: Date | string | number): string {
  if (typeof date === 'string' && (date.startsWith('2099-') || date.startsWith('2099/'))) {
    return '—';
  }
  if (typeof date === 'string' && /^\d{1,2}\/\d{4}$/.test(date.trim())) {
    const [m, y] = date.trim().split('/');
    if (parseInt(y, 10) >= 2099) return '—';
    return `${m.padStart(2, '0')}/${y}`;
  }
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '—';
  const year = d.getUTCFullYear();
  if (year >= 2099) return '—';
  const month = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  return `${month}/${year}`;
}

export function isBatchExpired(expiryDate: Date | string | number, referenceDate: Date = new Date()): boolean {
  const expiryEndMs = getKolkataExpiryEndMs(expiryDate);
  if (!Number.isFinite(expiryEndMs)) return true;
  return referenceDate.getTime() > expiryEndMs;
}

export function getDaysUntilExpiry(expiryDate: Date | string | number, referenceDate: Date = new Date()): number {
  const expiryEndMs = getKolkataExpiryEndMs(expiryDate);
  if (!Number.isFinite(expiryEndMs)) return -1;
  return getKolkataDayNumber(expiryEndMs) - getKolkataDayNumber(referenceDate.getTime());
}

// Barcode Check-Digit Validation (GTIN 8, 12, 13, 14)
export function validateGtinCheckDigit(barcode: string): boolean {
  const cleaned = barcode.trim();
  if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(cleaned)) {
    return false;
  }

  const digits = cleaned.split('').map((d) => parseInt(d, 10));
  const checkDigit = digits.pop()!;
  
  // From right to left, alternating multipliers 3 and 1
  let sum = 0;
  let multiplier = 3;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += digits[i] * multiplier;
    multiplier = multiplier === 3 ? 1 : 3;
  }

  const calculatedCheck = (10 - (sum % 10)) % 10;
  return checkDigit === calculatedCheck;
}

// Normalise barcode input
export function normaliseBarcode(raw: string): string {
  return raw.replace(/[\s-]/g, '').trim();
}

// Generate secure share token (32+ chars)
export function generateShareToken(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = '';
  // Try crypto.getRandomValues if available
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const array = new Uint8Array(36);
    crypto.getRandomValues(array);
    for (let i = 0; i < 36; i++) {
      token += chars[array[i] % chars.length];
    }
  } else {
    for (let i = 0; i < 36; i++) {
      token += chars[Math.floor(Math.random() * chars.length)];
    }
  }
  return token;
}

// GSTIN Validator (15 alphanumeric characters)
export function isValidGstin(gstin: string | null | undefined): boolean {
  if (!gstin) return true; // nullable
  const regex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  return regex.test(gstin.trim().toUpperCase());
}

// Indian Pincode Validator (6 digits)
export function isValidPincode(pincode: string): boolean {
  return /^[1-9][0-9]{5}$/.test(pincode.trim());
}

// Customer Phone Validator & Normalizer (+91 with 10 digits starting with 6, 7, 8, or 9)
export function normaliseIndianPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  let tenDigit: string | null = null;
  if (digits.length === 10) {
    tenDigit = digits;
  } else if (digits.length === 12 && digits.startsWith('91')) {
    tenDigit = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    tenDigit = digits.slice(1);
  }
  if (tenDigit && /^[6-9]\d{9}$/.test(tenDigit)) {
    return `+91${tenDigit}`;
  }
  return null;
}

// Domain Rule 8: Asia/Kolkata Calendar Reporting Boundaries
export type ReportDatePreset = 'today' | '7days' | 'month' | 'fytd' | 'custom';

export interface KolkataDateRange {
  startMs: number;
  endMs: number;
  isValid: boolean;
  error?: string;
}

function parseStrictIsoDateParts(dateStr: string | undefined): { year: number; month: number; day: number } | null {
  if (!dateStr) return null;
  const match = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function getKolkataDateRangeBounds(
  preset: ReportDatePreset,
  customStart?: string,
  customEnd?: string,
  referenceDate: Date = new Date()
): KolkataDateRange {
  const kNow = new Date(referenceDate.getTime() + KOLKATA_OFFSET_MS);
  const kYear = kNow.getUTCFullYear();
  const kMonth = kNow.getUTCMonth() + 1;
  const kDay = kNow.getUTCDate();

  if (preset === 'today') {
    return {
      startMs: kolkataDayStartUtcMs(kYear, kMonth, kDay),
      endMs: kolkataDayEndUtcMs(kYear, kMonth, kDay),
      isValid: true,
    };
  }

  if (preset === '7days') {
    const startMs = Date.UTC(kYear, kMonth - 1, kDay - 6, 0, 0, 0, 0) - KOLKATA_OFFSET_MS;
    return {
      startMs,
      endMs: kolkataDayEndUtcMs(kYear, kMonth, kDay),
      isValid: true,
    };
  }

  if (preset === 'month') {
    return {
      startMs: kolkataDayStartUtcMs(kYear, kMonth, 1),
      endMs: kolkataDayEndUtcMs(kYear, kMonth, kDay),
      isValid: true,
    };
  }

  if (preset === 'fytd') {
    const fyStartYear = kMonth >= 4 ? kYear : kYear - 1;
    return {
      startMs: kolkataDayStartUtcMs(fyStartYear, 4, 1),
      endMs: kolkataDayEndUtcMs(kYear, kMonth, kDay),
      isValid: true,
    };
  }

  const startParts = parseStrictIsoDateParts(customStart);
  const endParts = parseStrictIsoDateParts(customEnd);
  if (!startParts || !endParts) {
    return {
      startMs: NaN,
      endMs: NaN,
      isValid: false,
      error: 'Enter valid start and end dates (YYYY-MM-DD).',
    };
  }

  const startMs = kolkataDayStartUtcMs(startParts.year, startParts.month, startParts.day);
  const endMs = kolkataDayEndUtcMs(endParts.year, endParts.month, endParts.day);
  if (startMs > endMs) {
    return {
      startMs,
      endMs,
      isValid: false,
      error: 'Start date cannot be after end date.',
    };
  }

  return {
    startMs,
    endMs,
    isValid: true,
  };
}

// Domain Rule 9: Controlled POS Cash Tender Amount Sync
export interface ResolveCashTenderParams {
  paymentMode: 'cash' | 'upi' | 'card' | 'credit';
  finalTotalPaise: number;
  currentAmountPaidRupees: string;
  isManualOverride: boolean;
}

export function resolveCashTenderAmount(params: ResolveCashTenderParams): {
  amountPaidRupees: string;
  isManualOverride: boolean;
} {
  const { paymentMode, finalTotalPaise, currentAmountPaidRupees, isManualOverride } = params;

  if (paymentMode === 'credit') {
    return { amountPaidRupees: '0', isManualOverride: false };
  }

  const synced = (Math.max(0, finalTotalPaise) / 100).toFixed(2);

  if (paymentMode === 'upi' || paymentMode === 'card') {
    return { amountPaidRupees: synced, isManualOverride: false };
  }

  if (isManualOverride) {
    return { amountPaidRupees: currentAmountPaidRupees, isManualOverride: true };
  }

  return { amountPaidRupees: synced, isManualOverride: false };
}

// Domain Rule 10: POS Cart Duplicate-Batch & Aggregate Stock Allocation Validation
export interface CartBatchLineInput {
  productId: string;
  productName?: string;
  batchId: string;
  batchNumber?: string;
  quantity: number;
  quantityOnHand: number;
}

export interface CartBatchValidationResult {
  valid: boolean;
  error: string | null;
  totalsByBatchId: Record<string, number>;
}

export function validateCartBatchAllocation(lines: CartBatchLineInput[]): CartBatchValidationResult {
  const totalsByBatchId: Record<string, number> = {};
  const seenBatchIds = new Set<string>();

  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      return {
        valid: false,
        error: `Quantity must be a positive whole number for ${line.productName || 'selected item'}.`,
        totalsByBatchId,
      };
    }

    if (seenBatchIds.has(line.batchId)) {
      const label = line.batchNumber ? `Batch ${line.batchNumber}` : line.batchId;
      return {
        valid: false,
        error: `Duplicate batch line detected for ${line.productName || 'item'} (${label}). Combine quantities onto a single line.`,
        totalsByBatchId,
      };
    }
    seenBatchIds.add(line.batchId);

    totalsByBatchId[line.batchId] = (totalsByBatchId[line.batchId] || 0) + line.quantity;

    if (totalsByBatchId[line.batchId] > line.quantityOnHand) {
      const label = line.batchNumber ? `Batch ${line.batchNumber}` : line.batchId;
      return {
        valid: false,
        error: `Requested ${totalsByBatchId[line.batchId]} units for ${line.productName || 'item'} (${label}), but only ${line.quantityOnHand} units are available.`,
        totalsByBatchId,
      };
    }
  }

  return {
    valid: true,
    error: null,
    totalsByBatchId,
  };
}

// Domain Rule 11: Per-Batch Stock Ledger Reconciliation
export interface BatchReconciliationMismatch {
  batchId: string;
  batchNumber: string;
  productId: string;
  productName: string;
  recordedQuantity: number;
  ledgerQuantity: number;
  difference: number;
  reason: 'ledger_mismatch' | 'negative_stock' | 'orphan_movement';
}

export interface StockReconciliationResult {
  pass: boolean;
  salesPass: boolean;
  stockPass: boolean;
  checkedBatchCount: number;
  checkedMovementCount: number;
  mismatches: BatchReconciliationMismatch[];
}

export function reconcileBatchStock(params: {
  batches: Array<{
    batchId: string;
    batchNumber: string;
    productId: string;
    quantityOnHand: number;
  }>;
  stockMovements: Array<{
    batchId: string;
    productId: string;
    quantityDelta: number;
  }>;
  completedSales: Array<{ totalPaise: number }>;
  reportedSalesTotalPaise: number;
  products?: Array<{ productId: string; name: string }>;
}): StockReconciliationResult {
  const { batches, stockMovements, completedSales, reportedSalesTotalPaise, products = [] } = params;

  const actualSalesSum = completedSales.reduce((acc, s) => acc + s.totalPaise, 0);
  const salesPass = actualSalesSum === reportedSalesTotalPaise;

  const productNameMap = new Map<string, string>();
  for (const p of products) {
    productNameMap.set(p.productId, p.name);
  }

  const ledgerSumByBatch = new Map<string, { sum: number; productId: string }>();
  for (const m of stockMovements) {
    const existing = ledgerSumByBatch.get(m.batchId);
    if (existing) {
      existing.sum += m.quantityDelta;
    } else {
      ledgerSumByBatch.set(m.batchId, { sum: m.quantityDelta, productId: m.productId });
    }
  }

  const seenBatchIds = new Set<string>();
  const mismatches: BatchReconciliationMismatch[] = [];

  for (const b of batches) {
    seenBatchIds.add(b.batchId);
    const ledgerQuantity = ledgerSumByBatch.get(b.batchId)?.sum ?? 0;
    const difference = b.quantityOnHand - ledgerQuantity;

    if (b.quantityOnHand < 0) {
      mismatches.push({
        batchId: b.batchId,
        batchNumber: b.batchNumber,
        productId: b.productId,
        productName: productNameMap.get(b.productId) || b.productId,
        recordedQuantity: b.quantityOnHand,
        ledgerQuantity,
        difference,
        reason: 'negative_stock',
      });
    } else if (b.quantityOnHand !== ledgerQuantity) {
      mismatches.push({
        batchId: b.batchId,
        batchNumber: b.batchNumber,
        productId: b.productId,
        productName: productNameMap.get(b.productId) || b.productId,
        recordedQuantity: b.quantityOnHand,
        ledgerQuantity,
        difference,
        reason: 'ledger_mismatch',
      });
    }
  }

  for (const [batchId, entry] of ledgerSumByBatch.entries()) {
    if (!seenBatchIds.has(batchId) && entry.sum !== 0) {
      mismatches.push({
        batchId,
        batchNumber: 'Missing batch record',
        productId: entry.productId,
        productName: productNameMap.get(entry.productId) || entry.productId,
        recordedQuantity: 0,
        ledgerQuantity: entry.sum,
        difference: -entry.sum,
        reason: 'orphan_movement',
      });
    }
  }

  const stockPass = mismatches.length === 0;
  return {
    pass: salesPass && stockPass,
    salesPass,
    stockPass,
    checkedBatchCount: batches.length,
    checkedMovementCount: stockMovements.length,
    mismatches,
  };
}

// Domain Rule 12: RFC 4180 CSV Quoting & Spreadsheet Formula-Injection Mitigation
export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);

  // Do not prepend apostrophe to valid numerical values (e.g. -1.00, +25.50, -42, 0.00)
  const isPureNumber = /^[\s]*[-+]?\d+(?:\.\d+)?[\s]*$/.test(text);

  // Neutralize spreadsheet formula triggers (=, +, -, @, \t, \r), including after leading spaces
  if (!isPureNumber && /^[\s]*[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildSafeCsv(
  headers: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>,
  includeBom: boolean = true
): string {
  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')),
  ];
  const body = lines.join('\r\n');
  return includeBom ? `\uFEFF${body}` : body;
}

// Domain Rule 13: Two-Role Route Access Control (Owner-only pharmacy operations)
export function canAccessRoute(
  role: 'owner' | string | null | undefined,
  pathname: string
): boolean {
  const cleanPath = (pathname.split('?')[0].split('#')[0] || '/').replace(/\/+$/, '') || '/';

  if (cleanPath.startsWith('/i/')) {
    return true;
  }

  return role === 'owner';
}

// Domain Rule 14: Split-Tender Reconciliation (Cash / UPI / Card / Credit)
export type SplitPaymentComponentMode = 'cash' | 'upi' | 'card' | 'credit';
export type SplitPaymentMode = SplitPaymentComponentMode | 'split';
export type SalePaymentStatus = 'paid' | 'partial' | 'credit' | 'cancelled';

export interface SplitPaymentComponentInput {
  mode: SplitPaymentComponentMode;
  amountPaise: number;
  reference?: string | null;
}

export interface ReconciledSplitPayment {
  paymentMode: SplitPaymentMode;
  paymentComponents: Array<{
    mode: SplitPaymentComponentMode;
    amountPaise: number;
    reference?: string | null;
  }>;
  paymentStatus: SalePaymentStatus;
  collectedPaise: number;
  creditDuePaise: number;
  amountPaidPaise: number; // gross tendered (cash + upi + card)
  changePaise: number;
}

export function reconcileSplitTenders(
  grandTotalPaise: number,
  rawComponents: SplitPaymentComponentInput[]
): ReconciledSplitPayment {
  if (!Number.isInteger(grandTotalPaise) || grandTotalPaise < 0) {
    throw new Error('Grand total must be a non-negative integer in paise');
  }

  const byMode = new Map<SplitPaymentComponentMode, { amountPaise: number; reference?: string | null }>();
  for (const comp of rawComponents) {
    if (!Number.isInteger(comp.amountPaise) || comp.amountPaise < 0) {
      throw new Error(`Invalid tender amount for ${comp.mode}`);
    }
    if (comp.amountPaise === 0) continue;
    const prev = byMode.get(comp.mode);
    const trimmedRef = comp.reference?.trim() || null;
    if (prev) {
      byMode.set(comp.mode, {
        amountPaise: prev.amountPaise + comp.amountPaise,
        reference: trimmedRef || prev.reference || null,
      });
    } else {
      byMode.set(comp.mode, {
        amountPaise: comp.amountPaise,
        reference: trimmedRef,
      });
    }
  }

  if (grandTotalPaise === 0 && byMode.size === 0) {
    return {
      paymentMode: 'cash',
      paymentComponents: [],
      paymentStatus: 'paid',
      collectedPaise: 0,
      creditDuePaise: 0,
      amountPaidPaise: 0,
      changePaise: 0,
    };
  }

  const components = Array.from(byMode.entries()).map(([mode, v]) => ({
    mode,
    amountPaise: v.amountPaise,
    reference: v.reference ?? null,
  }));

  if (components.length === 0) {
    throw new Error('At least one payment tender is required');
  }

  const cashPaise = byMode.get('cash')?.amountPaise ?? 0;
  const upiPaise = byMode.get('upi')?.amountPaise ?? 0;
  const cardPaise = byMode.get('card')?.amountPaise ?? 0;
  const creditPaise = byMode.get('credit')?.amountPaise ?? 0;

  const nonCashPaise = upiPaise + cardPaise + creditPaise;
  if (nonCashPaise > grandTotalPaise) {
    throw new Error('Non-cash tenders (UPI, card, credit) cannot exceed the invoice total');
  }

  const totalTenderedPaise = cashPaise + nonCashPaise;
  if (totalTenderedPaise < grandTotalPaise) {
    throw new Error('Total tendered payment is less than the invoice grand total');
  }

  const changePaise = totalTenderedPaise - grandTotalPaise;
  const netCashPaise = cashPaise - changePaise;
  const collectedPaise = netCashPaise + upiPaise + cardPaise;
  const creditDuePaise = creditPaise;
  const amountPaidPaise = cashPaise + upiPaise + cardPaise;

  const paymentMode: SplitPaymentMode =
    components.length === 1 ? components[0].mode : 'split';

  const paymentStatus: SalePaymentStatus =
    creditDuePaise === 0
      ? 'paid'
      : collectedPaise === 0
        ? 'credit'
        : 'partial';

  return {
    paymentMode,
    paymentComponents: components,
    paymentStatus,
    collectedPaise,
    creditDuePaise,
    amountPaidPaise,
    changePaise,
  };
}

// Domain Rule 15: Sales Return Remaining Quantity & Proration Math
export interface OriginalSaleLineForReturn {
  productId: string;
  productNameSnapshot: string;
  batchId: string;
  batchNumberSnapshot: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  gstPercent: number;
  gstPaise: number;
}

export interface PriorReturnLineSummary {
  productId: string;
  batchId: string;
  quantity: number;
  lineTotalPaise: number;
}

export interface ReturnableLineAllowance {
  key: string;
  soldQty: number;
  priorReturnedQty: number;
  remainingQty: number;
  priorReturnedAmountPaise: number;
}

export function computeReturnableQuantities(
  saleLines: OriginalSaleLineForReturn[],
  priorReturnLines: PriorReturnLineSummary[]
): Record<string, ReturnableLineAllowance> {
  const priorMap = new Map<string, { qty: number; amountPaise: number }>();
  for (const r of priorReturnLines) {
    const key = `${r.productId}::${r.batchId}`;
    const prev = priorMap.get(key) || { qty: 0, amountPaise: 0 };
    priorMap.set(key, {
      qty: prev.qty + r.quantity,
      amountPaise: prev.amountPaise + r.lineTotalPaise,
    });
  }

  const result: Record<string, ReturnableLineAllowance> = {};
  for (const s of saleLines) {
    const key = `${s.productId}::${s.batchId}`;
    const prior = priorMap.get(key) || { qty: 0, amountPaise: 0 };
    result[key] = {
      key,
      soldQty: s.quantity,
      priorReturnedQty: prior.qty,
      remainingQty: Math.max(0, s.quantity - prior.qty),
      priorReturnedAmountPaise: prior.amountPaise,
    };
  }
  return result;
}

export interface RequestedSalesReturnLine {
  productId: string;
  batchId: string;
  quantity: number;
  disposition?: 'restockable' | 'quarantined' | 'written_off';
}

export interface ProratedReturnLineResult {
  productId: string;
  productNameSnapshot: string;
  batchId: string;
  batchNumberSnapshot: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  gstPercent: number;
  taxAdjustedPaise: number;
  discountAdjustedPaise: number;
  disposition: 'restockable' | 'quarantined' | 'written_off';
}

export function prorateSalesReturnLines(
  saleLines: OriginalSaleLineForReturn[],
  requestedLines: RequestedSalesReturnLine[],
  priorReturnLines: PriorReturnLineSummary[]
): {
  lines: ProratedReturnLineResult[];
  totalPaise: number;
  taxAdjustedPaise: number;
  discountAdjustedPaise: number;
} {
  if (requestedLines.length === 0) {
    throw new Error('At least one return line is required');
  }

  const allowances = computeReturnableQuantities(saleLines, priorReturnLines);
  const saleLineByKey = new Map<string, OriginalSaleLineForReturn>();
  for (const s of saleLines) {
    saleLineByKey.set(`${s.productId}::${s.batchId}`, s);
  }

  const seenKeys = new Set<string>();
  const lines: ProratedReturnLineResult[] = [];

  for (const req of requestedLines) {
    if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
      throw new Error('Return quantity must be a positive whole number');
    }
    const key = `${req.productId}::${req.batchId}`;
    if (seenKeys.has(key)) {
      throw new Error('Duplicate product/batch line in return request');
    }
    seenKeys.add(key);

    const soldLine = saleLineByKey.get(key);
    const allowance = allowances[key];
    if (!soldLine || !allowance) {
      throw new Error('Returned item does not match the original invoice');
    }
    if (req.quantity > allowance.remainingQty) {
      throw new Error(
        `Cannot return ${req.quantity} units of ${soldLine.productNameSnapshot}; only ${allowance.remainingQty} unit(s) remain returnable`
      );
    }

    const remainingAmountCap = Math.max(
      0,
      soldLine.lineTotalPaise - allowance.priorReturnedAmountPaise
    );
    const rawProrated = roundHalfUp((soldLine.lineTotalPaise * req.quantity) / soldLine.quantity);
    const lineTotalPaise =
      req.quantity === allowance.remainingQty
        ? remainingAmountCap
        : Math.min(remainingAmountCap, rawProrated);

    const taxAdjustedPaise = computeGst(lineTotalPaise, soldLine.gstPercent).gstPaise;
    const grossLinePaise = soldLine.unitPricePaise * req.quantity;
    const discountAdjustedPaise = Math.max(0, grossLinePaise - lineTotalPaise);

    lines.push({
      productId: soldLine.productId,
      productNameSnapshot: soldLine.productNameSnapshot,
      batchId: soldLine.batchId,
      batchNumberSnapshot: soldLine.batchNumberSnapshot,
      quantity: req.quantity,
      unitPricePaise: soldLine.unitPricePaise,
      lineTotalPaise,
      gstPercent: soldLine.gstPercent,
      taxAdjustedPaise,
      discountAdjustedPaise,
      disposition: req.disposition ?? 'restockable',
    });
  }

  const totalPaise = lines.reduce((acc, l) => acc + l.lineTotalPaise, 0);
  const taxAdjustedPaise = lines.reduce((acc, l) => acc + l.taxAdjustedPaise, 0);
  const discountAdjustedPaise = lines.reduce((acc, l) => acc + l.discountAdjustedPaise, 0);

  return {
    lines,
    totalPaise,
    taxAdjustedPaise,
    discountAdjustedPaise,
  };
}

// Domain Rule 16: Minimal Customer PII Masking for Public Invoice Links
export function maskCustomerPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 4) return 'XXXX';
  return `XXXXXX${digits.slice(-4)}`;
}

// Domain Rule 17: Keyboard-Wedge Barcode Scanner Burst Detection
export interface WedgeScannerState {
  buffer: string;
  lastKeyAtMs: number;
}

function preserveUniversalWedgeCandidate(rawBuffer: string): string {
  const trimmed = rawBuffer.trim();
  if (!trimmed) return '';
  if (
    /^](d2|Q3|C1|e0|E0)/i.test(trimmed) ||
    trimmed.includes('\u001d') ||
    trimmed.includes('<GS>') ||
    /\(\d{2,4}\)/.test(trimmed) ||
    /^01\d{14}/.test(trimmed) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ||
    /[:\/?=&#\s]/.test(trimmed)
  ) {
    return trimmed;
  }
  return normaliseBarcode(trimmed);
}

export function stepBarcodeWedgeBuffer(
  state: WedgeScannerState,
  key: string,
  nowMs: number,
  maxIntervalMs: number = 80
): { nextState: WedgeScannerState; scannedBarcode: string | null } {
  if (key === 'Enter') {
    const candidate = preserveUniversalWedgeCandidate(state.buffer);
    const isFresh = nowMs - state.lastKeyAtMs <= maxIntervalMs * 2;
    return {
      nextState: { buffer: '', lastKeyAtMs: 0 },
      scannedBarcode: isFresh && candidate.length >= 6 ? candidate : null,
    };
  }

  if (key.length !== 1) {
    return { nextState: state, scannedBarcode: null };
  }

  const withinBurst = state.lastKeyAtMs > 0 && nowMs - state.lastKeyAtMs <= maxIntervalMs;
  return {
    nextState: {
      buffer: withinBurst ? state.buffer + key : key,
      lastKeyAtMs: nowMs,
    },
    scannedBarcode: null,
  };
}

// ============================================================================
// Domain Rule 18: Supplier Normalization, Deduplication & Payment Term Due Dates
// ============================================================================

const SUPPLIER_LEGAL_SUFFIX_RE =
  /(?:\b(?:pvt|private|ltd|limited|llp|inc|co|company|corp|corporation)\b)+$/i;

export function normaliseSupplierNameKey(name: string): string {
  let cleaned = name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let prev = '';
  while (cleaned && cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned.replace(SUPPLIER_LEGAL_SUFFIX_RE, '').trim();
  }
  return cleaned;
}

export function normaliseSupplierCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const cleaned = code.trim().toUpperCase().replace(/\s+/g, '');
  return cleaned || null;
}

export function normaliseSupplierPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const indian = normaliseIndianPhone(phone);
  if (indian) return indian;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 ? digits : null;
}

export interface DuplicateSupplierCandidate {
  supplierId?: string;
  name: string;
  phone?: string | null;
  gstin?: string | null;
  supplierCode?: string | null;
}

export interface DuplicateSupplierMatch<T extends DuplicateSupplierCandidate> {
  matchedSupplier: T;
  reason: 'phone' | 'gstin' | 'supplierCode' | 'name';
}

export function findPotentialDuplicateSupplier<
  T extends DuplicateSupplierCandidate & { canonicalNameKey?: string },
>(
  suppliers: T[],
  candidate: DuplicateSupplierCandidate,
  excludeSupplierId?: string
): DuplicateSupplierMatch<T> | null {
  const candPhone = normaliseSupplierPhone(candidate.phone);
  const candGstin = candidate.gstin?.trim().toUpperCase() || null;
  const candCode = normaliseSupplierCode(candidate.supplierCode);
  const candNameKey = normaliseSupplierNameKey(candidate.name || '');

  for (const s of suppliers) {
    if (excludeSupplierId && s.supplierId === excludeSupplierId) continue;

    if (candCode) {
      const sCode = normaliseSupplierCode(s.supplierCode);
      if (sCode && sCode === candCode) {
        return { matchedSupplier: s, reason: 'supplierCode' };
      }
    }

    if (candGstin) {
      const sGstin = s.gstin?.trim().toUpperCase() || null;
      if (sGstin && sGstin === candGstin) {
        return { matchedSupplier: s, reason: 'gstin' };
      }
    }

    if (candPhone) {
      const sPhone = normaliseSupplierPhone(s.phone);
      if (sPhone && sPhone === candPhone) {
        return { matchedSupplier: s, reason: 'phone' };
      }
    }

    if (candNameKey) {
      const sNameKey = s.canonicalNameKey || normaliseSupplierNameKey(s.name || '');
      if (sNameKey && sNameKey === candNameKey) {
        return { matchedSupplier: s, reason: 'name' };
      }
    }
  }

  return null;
}

export function computeKolkataDueDate(
  invoiceDate: string,
  paymentTermsDays: number = 0
): string {
  const parts = parseStrictIsoDateParts(invoiceDate);
  const safeDays = Number.isFinite(paymentTermsDays)
    ? Math.max(0, Math.round(paymentTermsDays))
    : 0;

  if (!parts) {
    const todayStr = getKolkataDateString();
    const todayParts = parseStrictIsoDateParts(todayStr)!;
    const d = new Date(Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day + safeDays));
    return d.toISOString().slice(0, 10);
  }

  const due = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + safeDays));
  const y = due.getUTCFullYear();
  const m = (due.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = due.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// ============================================================================
// Domain Rule 19: Purchase Line & Invoice Math (Bonus Qty, Discounts, GST, ITC)
// ============================================================================

export interface PurchaseLineCalcInput {
  id?: string;
  quantity: number;
  freeQuantity?: number;
  purchasePricePaise: number;
  discountPaise?: number;
  gstPercent?: number;
  taxMode?: 'exclusive' | 'inclusive';
  supplyType?: 'intra_state' | 'inter_state';
}

export interface PurchaseLineCalcResult {
  quantity: number;
  freeQuantity: number;
  physicalUnits: number;
  grossAmountPaise: number;
  discountPaise: number;
  invoiceDiscountAllocatedPaise: number;
  taxablePaise: number;
  gstPercent: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  lineTotalPaise: number;
  effectiveUnitCostPaise: number;
}

function splitGstBySupplyType(
  gstPaise: number,
  supplyType: 'intra_state' | 'inter_state'
): { cgstPaise: number; sgstPaise: number; igstPaise: number } {
  if (gstPaise <= 0) {
    return { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  }
  if (supplyType === 'inter_state') {
    return { cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise };
  }
  const cgstPaise = Math.floor(gstPaise / 2);
  const sgstPaise = gstPaise - cgstPaise;
  return { cgstPaise, sgstPaise, igstPaise: 0 };
}

export function computePurchaseLineTotals(
  input: PurchaseLineCalcInput
): PurchaseLineCalcResult {
  const quantity = Math.max(0, Math.round(input.quantity));
  const freeQuantity = Math.max(0, Math.round(input.freeQuantity ?? 0));
  const rate = Math.max(0, Math.round(input.purchasePricePaise));
  const grossAmountPaise = quantity * rate;
  const lineDiscount = Math.max(0, Math.round(input.discountPaise ?? 0));
  if (lineDiscount > grossAmountPaise) {
    throw new Error('Line discount cannot exceed line gross amount');
  }

  const gstPercent = Math.max(0, Math.round(input.gstPercent ?? 0));
  const taxMode = input.taxMode ?? 'exclusive';
  const supplyType = input.supplyType ?? 'intra_state';
  const netAfterLineDiscount = grossAmountPaise - lineDiscount;

  let taxablePaise: number;
  let gstPaise: number;
  let lineTotalPaise: number;

  if (taxMode === 'inclusive') {
    lineTotalPaise = netAfterLineDiscount;
    const tax = computeGst(lineTotalPaise, gstPercent);
    taxablePaise = tax.taxablePaise;
    gstPaise = tax.gstPaise;
  } else {
    taxablePaise = netAfterLineDiscount;
    gstPaise = gstPercent > 0 ? roundHalfUp((taxablePaise * gstPercent) / 100) : 0;
    lineTotalPaise = taxablePaise + gstPaise;
  }

  const { cgstPaise, sgstPaise, igstPaise } = splitGstBySupplyType(gstPaise, supplyType);
  const physicalUnits = quantity + freeQuantity;
  const effectiveUnitCostPaise =
    physicalUnits > 0 ? roundHalfUp(taxablePaise / physicalUnits) : rate;

  return {
    quantity,
    freeQuantity,
    physicalUnits,
    grossAmountPaise,
    discountPaise: lineDiscount,
    invoiceDiscountAllocatedPaise: 0,
    taxablePaise,
    gstPercent,
    gstPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    lineTotalPaise,
    effectiveUnitCostPaise,
  };
}

export interface PurchaseInvoiceSummaryResult {
  lines: PurchaseLineCalcResult[];
  grossSubtotalPaise: number;
  lineDiscountTotalPaise: number;
  invoiceDiscountPaise: number;
  totalDiscountPaise: number;
  taxablePaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  itcEligibilityEffective: 'eligible' | 'ineligible' | 'blocked_17_5' | 'pending_gstr2b';
  itcEligiblePaise: number;
  totalPaise: number;
}

export function computePurchaseSummary(params: {
  lines: PurchaseLineCalcInput[];
  invoiceDiscountPaise?: number;
  supplyType?: 'intra_state' | 'inter_state';
  itcEligibility?: 'eligible' | 'ineligible' | 'blocked_17_5' | 'pending_gstr2b';
  hasSupplierGstin?: boolean;
}): PurchaseInvoiceSummaryResult {
  const supplyType = params.supplyType ?? 'intra_state';
  const invoiceDiscountPaise = Math.max(0, Math.round(params.invoiceDiscountPaise ?? 0));

  const baseLines = params.lines.map((l) => computePurchaseLineTotals({ ...l, supplyType }));
  const totalBaseAfterLineDisc = baseLines.reduce(
    (sum, l, idx) => sum + ((params.lines[idx].taxMode ?? 'exclusive') === 'inclusive' ? l.lineTotalPaise : l.taxablePaise),
    0
  );

  if (invoiceDiscountPaise > totalBaseAfterLineDisc) {
    throw new Error('Invoice discount cannot exceed net subtotal');
  }

  let invAllocations: number[] = baseLines.map(() => 0);
  if (invoiceDiscountPaise > 0 && totalBaseAfterLineDisc > 0) {
    const quotas = baseLines.map((l, index) => {
      const baseAmt =
        (params.lines[index].taxMode ?? 'exclusive') === 'inclusive'
          ? l.lineTotalPaise
          : l.taxablePaise;
      const exact = (invoiceDiscountPaise * baseAmt) / totalBaseAfterLineDisc;
      const base = Math.floor(exact);
      return { index, base, remainder: exact - base, allocated: base };
    });
    const sumBase = quotas.reduce((s, q) => s + q.base, 0);
    const rem = invoiceDiscountPaise - sumBase;
    quotas.sort((a, b) => (b.remainder !== a.remainder ? b.remainder - a.remainder : a.index - b.index));
    for (let i = 0; i < rem; i++) quotas[i].allocated += 1;
    quotas.sort((a, b) => a.index - b.index);
    invAllocations = quotas.map((q) => q.allocated);
  }

  const finalLines = baseLines.map((baseLine, idx) => {
    const alloc = invAllocations[idx];
    if (alloc === 0) return baseLine;
    const taxMode = params.lines[idx].taxMode ?? 'exclusive';
    const gstPercent = baseLine.gstPercent;
    let taxablePaise: number;
    let gstPaise: number;
    let lineTotalPaise: number;

    if (taxMode === 'inclusive') {
      lineTotalPaise = Math.max(0, baseLine.lineTotalPaise - alloc);
      const tax = computeGst(lineTotalPaise, gstPercent);
      taxablePaise = tax.taxablePaise;
      gstPaise = tax.gstPaise;
    } else {
      taxablePaise = Math.max(0, baseLine.taxablePaise - alloc);
      gstPaise = gstPercent > 0 ? roundHalfUp((taxablePaise * gstPercent) / 100) : 0;
      lineTotalPaise = taxablePaise + gstPaise;
    }

    const { cgstPaise, sgstPaise, igstPaise } = splitGstBySupplyType(gstPaise, supplyType);
    const effectiveUnitCostPaise =
      baseLine.physicalUnits > 0
        ? roundHalfUp(taxablePaise / baseLine.physicalUnits)
        : baseLine.effectiveUnitCostPaise;

    return {
      ...baseLine,
      invoiceDiscountAllocatedPaise: alloc,
      taxablePaise,
      gstPaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
      lineTotalPaise,
      effectiveUnitCostPaise,
    };
  });

  const grossSubtotalPaise = finalLines.reduce((s, l) => s + l.grossAmountPaise, 0);
  const lineDiscountTotalPaise = finalLines.reduce((s, l) => s + l.discountPaise, 0);
  const totalDiscountPaise = lineDiscountTotalPaise + invoiceDiscountPaise;
  const taxablePaise = finalLines.reduce((s, l) => s + l.taxablePaise, 0);
  const gstPaise = finalLines.reduce((s, l) => s + l.gstPaise, 0);
  const cgstPaise = finalLines.reduce((s, l) => s + l.cgstPaise, 0);
  const sgstPaise = finalLines.reduce((s, l) => s + l.sgstPaise, 0);
  const igstPaise = finalLines.reduce((s, l) => s + l.igstPaise, 0);
  const totalPaise = finalLines.reduce((s, l) => s + l.lineTotalPaise, 0);

  const requestedItc = params.itcEligibility ?? (params.hasSupplierGstin ? 'eligible' : 'ineligible');
  const itcEligibilityEffective = !params.hasSupplierGstin ? 'ineligible' : requestedItc;
  const itcEligiblePaise = itcEligibilityEffective === 'eligible' ? gstPaise : 0;

  return {
    lines: finalLines,
    grossSubtotalPaise,
    lineDiscountTotalPaise,
    invoiceDiscountPaise,
    totalDiscountPaise,
    taxablePaise,
    gstPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    itcEligibilityEffective,
    itcEligiblePaise,
    totalPaise,
  };
}

// ============================================================================
// Domain Rule 20: Purchase Return Proration, Tax Adjustment & ITC Reversal
// ============================================================================

export interface OriginalPurchaseLineForReturn {
  productId: string;
  productNameSnapshot: string;
  batchId?: string;
  batchNumber: string;
  quantity: number;
  freeQuantity?: number;
  purchasePricePaise: number;
  effectiveUnitCostPaise?: number;
  gstPercent?: number;
  gstPaise?: number;
  lineTotalPaise: number;
}

export interface RequestedPurchaseReturnLine {
  productId: string;
  batchId: string;
  batchNumber?: string;
  quantity: number;
}

export interface ProratedPurchaseReturnLine {
  productId: string;
  productNameSnapshot: string;
  batchId: string;
  batchNumberSnapshot: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  gstPercent: number;
  taxAdjustedPaise: number;
  itcReversalPaise: number;
}

export function proratePurchaseReturnLines(params: {
  purchaseLines: OriginalPurchaseLineForReturn[];
  requestedLines: RequestedPurchaseReturnLine[];
  priorReturnLines: Array<{
    productId: string;
    batchId: string;
    batchNumberSnapshot?: string;
    quantity: number;
    lineTotalPaise: number;
    taxAdjustedPaise?: number;
    itcReversalPaise?: number;
  }>;
  batchOnHandById?: Record<string, number>;
  itcEligibleOnPurchase?: boolean;
}): {
  lines: ProratedPurchaseReturnLine[];
  totalPaise: number;
  taxAdjustedPaise: number;
  itcReversalPaise: number;
} {
  const {
    purchaseLines,
    requestedLines,
    priorReturnLines,
    batchOnHandById = {},
    itcEligibleOnPurchase = true,
  } = params;

  if (requestedLines.length === 0) {
    throw new Error('At least one return line is required');
  }

  const priorMap = new Map<
    string,
    { qty: number; amountPaise: number; taxPaise: number; itcPaise: number }
  >();
  for (const r of priorReturnLines) {
    const key = `${r.productId}::${(r.batchNumberSnapshot || r.batchId).trim().toUpperCase()}`;
    const prev = priorMap.get(key) || { qty: 0, amountPaise: 0, taxPaise: 0, itcPaise: 0 };
    priorMap.set(key, {
      qty: prev.qty + r.quantity,
      amountPaise: prev.amountPaise + r.lineTotalPaise,
      taxPaise: prev.taxPaise + (r.taxAdjustedPaise ?? 0),
      itcPaise: prev.itcPaise + (r.itcReversalPaise ?? 0),
    });
  }

  // Aggregate original purchase lines per product + normalized batchNumber
  const origMap = new Map<
    string,
    {
      productId: string;
      productNameSnapshot: string;
      batchNumber: string;
      physicalQty: number;
      lineTotalPaise: number;
      gstPaise: number;
      gstPercent: number;
    }
  >();
  for (const pl of purchaseLines) {
    const normBatch = pl.batchNumber.trim().toUpperCase();
    const key = `${pl.productId}::${normBatch}`;
    const phys = pl.quantity + (pl.freeQuantity ?? 0);
    const prev = origMap.get(key);
    if (prev) {
      prev.physicalQty += phys;
      prev.lineTotalPaise += pl.lineTotalPaise;
      prev.gstPaise += pl.gstPaise ?? 0;
    } else {
      origMap.set(key, {
        productId: pl.productId,
        productNameSnapshot: pl.productNameSnapshot,
        batchNumber: pl.batchNumber.trim(),
        physicalQty: phys,
        lineTotalPaise: pl.lineTotalPaise,
        gstPaise: pl.gstPaise ?? 0,
        gstPercent: pl.gstPercent ?? 0,
      });
    }
  }

  const seenBatchIds = new Set<string>();
  const lines: ProratedPurchaseReturnLine[] = [];

  for (const req of requestedLines) {
    if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
      throw new Error('Purchase return quantity must be a positive whole number');
    }
    if (seenBatchIds.has(req.batchId)) {
      throw new Error('Duplicate batch line in purchase return');
    }
    seenBatchIds.add(req.batchId);

    const normBatch = (req.batchNumber || '').trim().toUpperCase();
    const key = `${req.productId}::${normBatch}`;
    const orig = origMap.get(key);
    if (!orig) {
      throw new Error('Returned batch does not match the original purchase invoice');
    }

    const prior = priorMap.get(key) || { qty: 0, amountPaise: 0, taxPaise: 0, itcPaise: 0 };
    const remainingReturnable = Math.max(0, orig.physicalQty - prior.qty);
    if (req.quantity > remainingReturnable) {
      throw new Error(
        `Cannot return ${req.quantity} units of ${orig.productNameSnapshot}; only ${remainingReturnable} remain returnable`
      );
    }

    if (req.batchId in batchOnHandById && req.quantity > batchOnHandById[req.batchId]) {
      throw new Error(
        `Insufficient stock in batch ${orig.batchNumber} (${batchOnHandById[req.batchId]} available)`
      );
    }

    const remainingAmountCap = Math.max(0, orig.lineTotalPaise - prior.amountPaise);
    const remainingTaxCap = Math.max(0, orig.gstPaise - prior.taxPaise);
    const isFinalReturn = req.quantity === remainingReturnable;

    const rawAmount = roundHalfUp((orig.lineTotalPaise * req.quantity) / orig.physicalQty);
    const lineTotalPaise = isFinalReturn
      ? remainingAmountCap
      : Math.min(remainingAmountCap, rawAmount);

    const rawTax = roundHalfUp((orig.gstPaise * req.quantity) / orig.physicalQty);
    const taxAdjustedPaise = isFinalReturn
      ? remainingTaxCap
      : Math.min(remainingTaxCap, rawTax);

    const itcReversalPaise = itcEligibleOnPurchase ? taxAdjustedPaise : 0;
    const unitPricePaise = roundHalfUp(lineTotalPaise / req.quantity);

    lines.push({
      productId: orig.productId,
      productNameSnapshot: orig.productNameSnapshot,
      batchId: req.batchId,
      batchNumberSnapshot: orig.batchNumber,
      quantity: req.quantity,
      unitPricePaise,
      lineTotalPaise,
      gstPercent: orig.gstPercent,
      taxAdjustedPaise,
      itcReversalPaise,
    });
  }

  return {
    lines,
    totalPaise: lines.reduce((s, l) => s + l.lineTotalPaise, 0),
    taxAdjustedPaise: lines.reduce((s, l) => s + l.taxAdjustedPaise, 0),
    itcReversalPaise: lines.reduce((s, l) => s + l.itcReversalPaise, 0),
  };
}

// ============================================================================
// Domain Rule 21: Supplier FIFO Payable Aging & Ledger Reconciliation
// ============================================================================

export interface SupplierPayableAgingResult {
  notDuePaise: number;
  bucket0To30Paise: number;
  bucket31To60Paise: number;
  bucket61To90Paise: number;
  bucket90PlusPaise: number;
  overdueTotalPaise: number;
  totalOutstandingPaise: number;
}

function getIsoDateDayNumber(dateStr: string): number | null {
  const parts = parseStrictIsoDateParts(dateStr);
  if (!parts) return null;
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS);
}

export function computeSupplierPayableAging(params: {
  openingBalancePaise?: number;
  supplierCreatedAt?: string;
  purchases: Array<{
    status: string;
    totalPaise: number;
    purchaseDate: string;
    dueDate?: string | null;
    createdAt?: string;
  }>;
  payments: Array<{ amountPaise: number }>;
  returns?: Array<{ type: string; refundMode: string; totalPaise: number }>;
  referenceDate?: Date;
}): SupplierPayableAgingResult {
  const refDateStr = getKolkataDateString(params.referenceDate ?? new Date());
  const refDayNum = getIsoDateDayNumber(refDateStr)!;

  interface DebitDoc {
    dueDateStr: string;
    sortMs: number;
    amountPaise: number;
  }

  const debits: DebitDoc[] = [];
  const opening = Math.max(0, Math.round(params.openingBalancePaise ?? 0));
  if (opening > 0) {
    const openDate = params.supplierCreatedAt
      ? getKolkataDateString(new Date(params.supplierCreatedAt))
      : refDateStr;
    debits.push({
      dueDateStr: openDate,
      sortMs: params.supplierCreatedAt ? new Date(params.supplierCreatedAt).getTime() || 0 : 0,
      amountPaise: opening,
    });
  }

  for (const p of params.purchases) {
    if (p.status !== 'posted' || p.totalPaise <= 0) continue;
    const dueDateStr = p.dueDate || p.purchaseDate || refDateStr;
    debits.push({
      dueDateStr,
      sortMs: p.createdAt ? new Date(p.createdAt).getTime() : Date.parse(p.purchaseDate) || 0,
      amountPaise: p.totalPaise,
    });
  }

  debits.sort((a, b) => a.sortMs - b.sortMs);

  let remainingCredit =
    params.payments.reduce((s, p) => s + Math.max(0, p.amountPaise), 0) +
    (params.returns ?? [])
      .filter((r) => r.type === 'purchase_return' && r.refundMode === 'credit_adjustment')
      .reduce((s, r) => s + Math.max(0, r.totalPaise), 0);

  let notDuePaise = 0;
  let bucket0To30Paise = 0;
  let bucket31To60Paise = 0;
  let bucket61To90Paise = 0;
  let bucket90PlusPaise = 0;

  for (const d of debits) {
    const settled = Math.min(d.amountPaise, remainingCredit);
    remainingCredit -= settled;
    const unpaid = d.amountPaise - settled;
    if (unpaid <= 0) continue;

    const dueDayNum = getIsoDateDayNumber(d.dueDateStr) ?? refDayNum;
    const daysPastDue = refDayNum - dueDayNum;

    if (daysPastDue <= 0) {
      notDuePaise += unpaid;
    } else if (daysPastDue <= 30) {
      bucket0To30Paise += unpaid;
    } else if (daysPastDue <= 60) {
      bucket31To60Paise += unpaid;
    } else if (daysPastDue <= 90) {
      bucket61To90Paise += unpaid;
    } else {
      bucket90PlusPaise += unpaid;
    }
  }

  const overdueTotalPaise =
    bucket0To30Paise + bucket31To60Paise + bucket61To90Paise + bucket90PlusPaise;
  const totalOutstandingPaise = notDuePaise + overdueTotalPaise;

  return {
    notDuePaise,
    bucket0To30Paise,
    bucket31To60Paise,
    bucket61To90Paise,
    bucket90PlusPaise,
    overdueTotalPaise,
    totalOutstandingPaise,
  };
}

export interface SupplierLedgerReconciliationResult {
  pass: boolean;
  recordedPayablePaise: number;
  ledgerRunningPaise: number;
  discrepancyPaise: number;
  entryCount: number;
}

export function reconcileSupplierLedger(
  recordedPayablePaise: number,
  entries: Array<{ amountDeltaPaise: number; balanceAfterPaise: number; createdAt: string }>
): SupplierLedgerReconciliationResult {
  const sorted = [...entries].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  let running = 0;
  let chainPass = true;
  for (const e of sorted) {
    running += e.amountDeltaPaise;
    if (running !== e.balanceAfterPaise) {
      chainPass = false;
    }
  }
  const discrepancyPaise = recordedPayablePaise - running;
  return {
    pass: chainPass && discrepancyPaise === 0,
    recordedPayablePaise,
    ledgerRunningPaise: running,
    discrepancyPaise,
    entryCount: sorted.length,
  };
}
