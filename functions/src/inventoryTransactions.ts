import { HttpsError } from 'firebase-functions/v2/https';
import * as crypto from 'crypto';
import { z } from 'zod';
import { assertPharmacyOwnerRecord, assertSubscriptionOperational } from './authPolicy';

export interface DocSnapLike {
  id: string;
  exists: boolean;
  data(): Record<string, any> | undefined;
}

export interface QuerySnapLike {
  empty: boolean;
  docs: DocSnapLike[];
}

export interface DocRefLike {
  id: string;
  path: string;
}

export interface QueryLike {
  where(field: string, op: string, value: unknown): QueryLike;
  limit(n: number): QueryLike;
}

export interface CollectionRefLike {
  doc(id?: string): DocRefLike;
  where(field: string, op: string, value: unknown): QueryLike;
}

export interface TxLike {
  getDoc(ref: DocRefLike): Promise<DocSnapLike>;
  getQuery(query: QueryLike): Promise<QuerySnapLike>;
  set(ref: DocRefLike, data: Record<string, any>, options?: { merge?: boolean }): void;
  update(ref: DocRefLike, data: Record<string, any>): void;
  delete?(ref: DocRefLike): void;
}

export interface TxStore {
  collection(name: string): CollectionRefLike;
  runTransaction<T>(fn: (tx: TxLike) => Promise<T>): Promise<T>;
  serverTimestamp(): unknown;
  nowMs(): number;
  randomShareToken(): string;
}

// ============================================================================
// Pure Integer Financial & Compliance Helpers
// ============================================================================

export function assertSafeNonNegInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpsError('failed-precondition', `${label} must be a non-negative integer.`);
  }
  return value;
}

export function roundHalfUpDiv(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new HttpsError('invalid-argument', 'Numerator must be a non-negative integer.');
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new HttpsError('invalid-argument', 'Denominator must be a positive integer.');
  }
  const bigNum = BigInt(numerator);
  const bigDen = BigInt(denominator);
  return Number((2n * bigNum + bigDen) / (2n * bigDen));
}

export function computeGstPaise(lineTotalPaise: number, gstPercent: number): {
  taxablePaise: number;
  gstPaise: number;
} {
  assertSafeNonNegInt(lineTotalPaise, 'lineTotalPaise');
  if (typeof gstPercent !== 'number' || !Number.isSafeInteger(gstPercent) || gstPercent < 0) {
    throw new HttpsError('failed-precondition', 'gstPercent must be a non-negative integer.');
  }
  if (gstPercent === 0) {
    return { taxablePaise: lineTotalPaise, gstPaise: 0 };
  }
  const taxablePaise = roundHalfUpDiv(lineTotalPaise * 100, 100 + gstPercent);
  const gstPaise = lineTotalPaise - taxablePaise;
  return { taxablePaise, gstPaise };
}

export function allocateDiscountLargestRemainder(
  lineSubtotals: number[],
  discountPaise: number
): number[] {
  assertSafeNonNegInt(discountPaise, 'discountPaise');
  const subtotalBig = lineSubtotals.reduce((acc, s) => {
    assertSafeNonNegInt(s, 'lineSubtotal');
    return acc + BigInt(s);
  }, 0n);

  if (BigInt(discountPaise) > subtotalBig) {
    throw new HttpsError('failed-precondition', 'Discount cannot exceed subtotal.');
  }
  if (lineSubtotals.length === 0 || discountPaise === 0 || subtotalBig === 0n) {
    return lineSubtotals.map(() => 0);
  }

  const discBig = BigInt(discountPaise);
  const allocations = lineSubtotals.map((sub, idx) => {
    const product = discBig * BigInt(sub);
    const base = Number(product / subtotalBig);
    const remNumerator = product % subtotalBig;
    return { idx, base, remNumerator, allocated: base };
  });

  const sumBase = allocations.reduce((acc, a) => acc + a.base, 0);
  const rem = discountPaise - sumBase;

  allocations.sort((a, b) => {
    if (b.remNumerator !== a.remNumerator) {
      return b.remNumerator > a.remNumerator ? 1 : -1;
    }
    return a.idx - b.idx;
  });

  for (let i = 0; i < rem; i++) {
    allocations[i].allocated += 1;
  }

  allocations.sort((a, b) => a.idx - b.idx);
  return allocations.map((a) => a.allocated);
}

export function computeRoundOffPaise(
  grandTotalPaise: number,
  roundOffBill: boolean
): { finalTotalPaise: number; roundOffPaise: number } {
  assertSafeNonNegInt(grandTotalPaise, 'grandTotalPaise');
  if (!roundOffBill) {
    return { finalTotalPaise: grandTotalPaise, roundOffPaise: 0 };
  }
  const mod = grandTotalPaise % 100;
  if (mod === 0) {
    return { finalTotalPaise: grandTotalPaise, roundOffPaise: 0 };
  }
  const roundOffPaise = mod >= 50 ? 100 - mod : -mod;
  return {
    finalTotalPaise: grandTotalPaise + roundOffPaise,
    roundOffPaise,
  };
}

export function getIndianFinancialYear(nowMs: number): string {
  const kolkataOffsetMs = 5.5 * 3600 * 1000;
  const nowKolkata = new Date(nowMs + kolkataOffsetMs);
  const yr = nowKolkata.getUTCFullYear();
  const m = nowKolkata.getUTCMonth() + 1;
  return m >= 4
    ? `${yr}-${((yr + 1) % 100).toString().padStart(2, '0')}`
    : `${yr - 1}-${(yr % 100).toString().padStart(2, '0')}`;
}

export function getKolkataDateStr(nowMs: number): string {
  const kolkataOffsetMs = 5.5 * 3600 * 1000;
  const k = new Date(nowMs + kolkataOffsetMs);
  const y = k.getUTCFullYear();
  const m = (k.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = k.getUTCDate().toString().padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeKolkataDueDateServer(
  invoiceDate: string,
  paymentTermsDays: number,
  fallbackNowMs: number
): string {
  const safeDays =
    Number.isFinite(paymentTermsDays) && paymentTermsDays >= 0
      ? Math.round(paymentTermsDays)
      : 0;
  const m = invoiceDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  let year: number;
  let month: number;
  let day: number;
  if (m) {
    year = parseInt(m[1], 10);
    month = parseInt(m[2], 10);
    day = parseInt(m[3], 10);
  } else {
    const fallback = getKolkataDateStr(fallbackNowMs).split('-');
    year = parseInt(fallback[0], 10);
    month = parseInt(fallback[1], 10);
    day = parseInt(fallback[2], 10);
  }
  const due = new Date(Date.UTC(year, month - 1, day + safeDays));
  const dy = due.getUTCFullYear();
  const dm = (due.getUTCMonth() + 1).toString().padStart(2, '0');
  const dd = due.getUTCDate().toString().padStart(2, '0');
  return `${dy}-${dm}-${dd}`;
}

const SUPPLIER_LEGAL_SUFFIX_RE =
  /(?:\b(?:pvt|private|ltd|limited|llp|inc|co|company|corp|corporation)\b)+$/i;

export function normaliseSupplierNameKeyServer(name: string): string {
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

export function normaliseSupplierCodeServer(code: string | null | undefined): string | null {
  if (!code) return null;
  const cleaned = code.trim().toUpperCase().replace(/\s+/g, '');
  return cleaned || null;
}

export function isBatchExpiredAt(expiryDate: unknown, nowMs: number): boolean {
  if (typeof expiryDate !== 'string' || !expiryDate.trim()) {
    return true;
  }
  const trimmed = expiryDate.trim();
  const kolkataOffsetMs = 5.5 * 3600 * 1000;
  let year: number;
  let month: number;

  const mmyyyy = trimmed.match(/^(\d{1,2})\/(\d{4})$/);
  const ymd = trimmed.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);

  if (mmyyyy) {
    month = parseInt(mmyyyy[1], 10);
    year = parseInt(mmyyyy[2], 10);
    if (month < 1 || month > 12) return true;
  } else if (ymd) {
    year = parseInt(ymd[1], 10);
    month = parseInt(ymd[2], 10);
    if (month < 1 || month > 12) return true;
  } else {
    const parsed = new Date(trimmed);
    if (!Number.isFinite(parsed.getTime())) {
      return true;
    }
    year = parsed.getUTCFullYear();
    month = parsed.getUTCMonth() + 1;
  }

  const expEndUtcMs = Date.UTC(year, month, 0, 23, 59, 59, 999) - kolkataOffsetMs;
  return nowMs > expEndUtcMs;
}

export function computeBatchKey(batchNumber: string): string {
  return crypto.createHash('sha256').update(batchNumber.trim().toUpperCase()).digest('hex');
}

function hashKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function assertTxMemberAndSubscription(
  memSnap: DocSnapLike,
  pharmacySnap: DocSnapLike,
  caller: { uid?: string; email?: string | null; emailVerified?: boolean } | boolean | undefined
): {
  member: {
    role: 'owner';
    email?: string;
    allowedBranchIds: null;
    defaultBranchId: string | null;
  };
  pharmacy: Record<string, any>;
} {
  const emailVerified = typeof caller === 'boolean' ? caller : caller?.emailVerified;
  const uid =
    typeof caller === 'object' && caller?.uid
      ? caller.uid
      : String(memSnap.data()?.uid || '');
  const email = typeof caller === 'object' ? caller?.email ?? null : null;

  const { member, pharmacy } = assertPharmacyOwnerRecord({
    uid,
    email,
    emailVerified,
    membershipExists: memSnap.exists,
    membershipData: memSnap.data(),
    pharmacyExists: pharmacySnap.exists,
    pharmacyData: pharmacySnap.data(),
  });

  assertSubscriptionOperational(pharmacy);
  return { member, pharmacy };
}

export function assertTxBranchAccess(
  member: { role: string; allowedBranchIds?: string[] | null },
  _branchId: string | null | undefined
): void {
  if (member.role !== 'owner') {
    throw new HttpsError(
      'permission-denied',
      'Only the verified Pharmacy Owner is authorized for branch operations.'
    );
  }
}

// ============================================================================
// Schemas
// ============================================================================

export const SplitPaymentComponentSchema = z
  .object({
    mode: z.enum(['cash', 'upi', 'card', 'credit']),
    amountPaise: z.number().int().min(0),
    reference: z.string().max(80).nullable().optional(),
  })
  .strict();

export function reconcileSplitTendersServer(
  grandTotalPaise: number,
  rawComponents: Array<{ mode: 'cash' | 'upi' | 'card' | 'credit'; amountPaise: number; reference?: string | null }>
): {
  paymentMode: 'cash' | 'upi' | 'card' | 'credit' | 'split';
  paymentComponents: Array<{ mode: 'cash' | 'upi' | 'card' | 'credit'; amountPaise: number; reference?: string | null }>;
  paymentStatus: 'paid' | 'partial' | 'credit';
  collectedPaise: number;
  creditDuePaise: number;
  amountPaidPaise: number;
  changePaise: number;
} {
  assertSafeNonNegInt(grandTotalPaise, 'grandTotalPaise');

  const byMode = new Map<
    'cash' | 'upi' | 'card' | 'credit',
    { amountPaise: number; reference?: string | null }
  >();
  for (const comp of rawComponents) {
    assertSafeNonNegInt(comp.amountPaise, `tender_${comp.mode}`);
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
    throw new HttpsError('failed-precondition', 'At least one payment tender is required.');
  }

  const cashPaise = byMode.get('cash')?.amountPaise ?? 0;
  const upiPaise = byMode.get('upi')?.amountPaise ?? 0;
  const cardPaise = byMode.get('card')?.amountPaise ?? 0;
  const creditPaise = byMode.get('credit')?.amountPaise ?? 0;

  const nonCashPaise = upiPaise + cardPaise + creditPaise;
  if (nonCashPaise > grandTotalPaise) {
    throw new HttpsError(
      'failed-precondition',
      'Non-cash tenders (UPI, card, credit) cannot exceed the invoice grand total.'
    );
  }

  const totalTenderedPaise = cashPaise + nonCashPaise;
  if (totalTenderedPaise < grandTotalPaise) {
    throw new HttpsError(
      'failed-precondition',
      'Amount paid must be at least grand total for non-credit payment.'
    );
  }

  const changePaise = totalTenderedPaise - grandTotalPaise;
  const collectedPaise = cashPaise - changePaise + upiPaise + cardPaise;
  const creditDuePaise = creditPaise;
  const amountPaidPaise = cashPaise + upiPaise + cardPaise;
  const paymentMode = components.length === 1 ? components[0].mode : 'split';
  const paymentStatus =
    creditDuePaise === 0 ? 'paid' : collectedPaise === 0 ? 'credit' : 'partial';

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

export const PostSaleSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    customerId: z.string().min(1).nullable().optional(),
    idempotencyKey: z.string().uuid(),
    lines: z
      .array(
        z.object({
          productId: z.string().min(1),
          batchId: z.string().min(1),
          quantity: z.number().int().positive(),
          packUnit: z.string().max(30).optional(),
          packQty: z.number().int().positive().optional(),
          hsnCodeSnapshot: z.string().max(12).nullable().optional(),
          taxCategorySnapshot: z.enum(['taxable', 'exempt', 'nil_rated', 'non_gst']).optional(),
        })
      )
      .min(1)
      .max(100),
    customerName: z.string().nullable().optional(),
    customerPhone: z.string().nullable().optional(),
    customerGstin: z
      .string()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
      .nullable()
      .optional(),
    supplyType: z.enum(['intra_state', 'inter_state']).optional(),
    placeOfSupplyState: z.string().max(60).nullable().optional(),
    paymentMode: z.enum(['cash', 'upi', 'card', 'credit', 'split']),
    paymentComponents: z.array(SplitPaymentComponentSchema).min(1).max(6).optional(),
    amountPaidPaise: z.number().int().min(0).optional(),
    discountPaise: z.number().int().min(0).optional(),
    scheduleH: z
      .object({
        prescriberName: z.string(),
        prescriberRegNo: z.string(),
        prescriptionDate: z.string(),
      })
      .nullable()
      .optional(),
  })
  .strict();

export const PostPurchaseSchema = z
  .object({
    purchaseId: z.string().min(1),
    mergeLines: z.boolean().optional(),
    allowExpiredException: z.boolean().optional(),
    expiredExceptionReason: z.string().max(300).optional(),
    receivedDate: z.string().max(20).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export const CancelSaleSchema = z
  .object({
    saleId: z.string().min(1),
    reason: z.string().min(3).max(200),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export const BatchStatusSchema = z
  .object({
    batchId: z.string().min(1),
    action: z.enum(['quarantine', 'return', 'write_off']),
    reason: z.string().max(200).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export const AddFromCatalogueSchema = z
  .object({
    pharmacyId: z.string().min(1),
    catalogueId: z.string().min(1),
    overrides: z
      .object({
        sellingPricePaise: z.number().int().positive().optional(),
        mrpPaise: z.number().int().positive().optional(),
        gstPercent: z
          .union([z.literal(0), z.literal(5), z.literal(12), z.literal(18)])
          .optional(),
        lowStockThreshold: z.number().int().nonnegative().optional(),
        isScheduleH: z.boolean().optional(),
      })
      .strict()
      .optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

// ============================================================================
// 1. executePostSaleTx
// ============================================================================

export async function executePostSaleTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  saleId: string;
  invoiceNumber: string;
  totalPaise: number;
  shareToken: string;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = PostSaleSchema.parse(rawData);
  const saleId = `${parsed.pharmacyId}_${parsed.idempotencyKey}`;

  return await store.runTransaction(async (tx) => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ─────────────────────────────────
    const memRef = store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`);
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const saleRef = store.collection('sales').doc(saleId);

    const uniqueProductIds = Array.from(new Set(parsed.lines.map((l) => l.productId))).sort();
    const uniqueBatchIds = Array.from(new Set(parsed.lines.map((l) => l.batchId))).sort();

    const memSnap = await tx.getDoc(memRef);
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const settingsSnap = await tx.getDoc(store.collection('settings').doc(parsed.pharmacyId));
    const existingSaleSnap = await tx.getDoc(saleRef);
    const customerRef = parsed.customerId
      ? store.collection('customers').doc(parsed.customerId)
      : null;
    const customerSnap = customerRef ? await tx.getDoc(customerRef) : null;

    const productMap = new Map<string, Record<string, any>>();
    for (const productId of uniqueProductIds) {
      const pSnap = await tx.getDoc(store.collection('products').doc(productId));
      if (pSnap.exists && pSnap.data()) {
        productMap.set(productId, pSnap.data()!);
      }
    }

    const batchMap = new Map<string, Record<string, any>>();
    const generalItemMap = new Map<string, Record<string, any>>();
    for (const batchId of uniqueBatchIds) {
      if (batchId.startsWith('GI_')) {
        const giId = batchId.slice(3);
        if (giId) {
          const giSnap = await tx.getDoc(store.collection('generalItems').doc(giId));
          if (giSnap.exists && giSnap.data()) {
            generalItemMap.set(giId, giSnap.data()!);
          }
        }
      } else {
        const bSnap = await tx.getDoc(store.collection('batches').doc(batchId));
        if (bSnap.exists && bSnap.data()) {
          batchMap.set(batchId, bSnap.data()!);
        }
      }
    }

    // ── PHASE 2: VALIDATION & AGGREGATION (NO WRITES) ────────────────────────
    const { member, pharmacy } = assertTxMemberAndSubscription(
      memSnap,
      pharmacySnap,
      caller
    );
    assertTxBranchAccess(member, parsed.branchId || null);
    const settingsDefaultBranchId = settingsSnap.exists ? settingsSnap.data()?.defaultBranchId || null : null;

    if (existingSaleSnap.exists && existingSaleSnap.data()) {
      const existing = existingSaleSnap.data()!;
      return {
        saleId,
        invoiceNumber: existing.invoiceNumber,
        totalPaise: existing.totalPaise,
        shareToken: existing.shareToken,
        idempotentReplay: true,
      };
    }

    if (parsed.discountPaise && parsed.discountPaise > 0 && member.role !== 'owner') {
      throw new HttpsError(
        'permission-denied',
        'Discounts can only be applied by the pharmacy owner.'
      );
    }

    if (customerRef) {
      if (!customerSnap?.exists || !customerSnap.data()) {
        throw new HttpsError('not-found', 'Selected customer not found.');
      }
      if (customerSnap.data()!.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Customer does not belong to this pharmacy.');
      }
      if (customerSnap.data()!.status === 'archived') {
        throw new HttpsError('failed-precondition', 'Cannot bill an archived customer profile.');
      }
    }

    const nowMs = store.nowMs();
    const requestedByBatch = new Map<string, number>();
    let hasScheduleH = false;

    for (const line of parsed.lines) {
      const prod = productMap.get(line.productId);
      if (!prod) {
        throw new HttpsError('not-found', `Product ${line.productId} not found.`);
      }
      if (prod.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError(
          'permission-denied',
          `Product ${prod.name || line.productId} does not belong to this pharmacy.`
        );
      }
      if (prod.status === 'archived') {
        throw new HttpsError('failed-precondition', `Product ${prod.name} is archived.`);
      }
      if (prod.isScheduleH) {
        hasScheduleH = true;
      }

      const batch = batchMap.get(line.batchId);
      if (!batch) {
        throw new HttpsError('not-found', `Batch ${line.batchId} not found.`);
      }
      if (batch.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError(
          'permission-denied',
          `Batch ${batch.batchNumber || line.batchId} does not belong to this pharmacy.`
        );
      }
      if (batch.productId !== line.productId) {
        throw new HttpsError(
          'failed-precondition',
          `Batch ${batch.batchNumber} does not belong to product ${prod.name}.`
        );
      }
      if (parsed.branchId) {
        const effectiveBatchBranch = batch.branchId || settingsDefaultBranchId;
        if (effectiveBatchBranch && effectiveBatchBranch !== parsed.branchId) {
          throw new HttpsError(
            'failed-precondition',
            `Batch ${batch.batchNumber} belongs to another branch and cannot be billed from the selected branch.`
          );
        }
      }
      if (line.packUnit) {
        const cleanUnit = line.packUnit.trim().toLowerCase();
        const baseLabel = String(prod.baseUnit || 'unit').trim().toLowerCase();
        if (cleanUnit !== 'unit' && cleanUnit !== baseLabel) {
          if (prod.packConfigConfirmed !== true) {
            throw new HttpsError(
              'failed-precondition',
              `Pack configuration is unconfirmed for ${prod.name}. Confirm packaging conversions before selling by ${cleanUnit}.`
            );
          }
          const packCfg = Array.isArray(prod.packagingUnits)
            ? prod.packagingUnits.find((u: any) => String(u.unitName || '').toLowerCase() === cleanUnit)
            : null;
          if (!packCfg || typeof packCfg.unitsPerPackaging !== 'number' || packCfg.unitsPerPackaging < 1) {
            throw new HttpsError(
              'failed-precondition',
              `Packaging unit ${cleanUnit} is not configured for ${prod.name}.`
            );
          }
          if (line.packQty && line.quantity !== line.packQty * packCfg.unitsPerPackaging) {
            throw new HttpsError(
              'invalid-argument',
              `Base unit quantity mismatch for ${prod.name} (${line.packQty} ${cleanUnit} != ${line.quantity}).`
            );
          }
        }
      }
      if (batch.status !== 'active') {
        throw new HttpsError(
          'failed-precondition',
          `Batch ${batch.batchNumber} for ${prod.name} is not active (status: ${batch.status}).`
        );
      }
      if (isBatchExpiredAt(batch.expiryDate, nowMs)) {
        throw new HttpsError(
          'failed-precondition',
          `Batch ${batch.batchNumber} for ${prod.name} is expired.`
        );
      }

      assertSafeNonNegInt(batch.sellingPricePaise, `sellingPricePaise for batch ${batch.batchNumber}`);
      assertSafeNonNegInt(batch.purchasePricePaise, `purchasePricePaise for batch ${batch.batchNumber}`);

      requestedByBatch.set(
        line.batchId,
        (requestedByBatch.get(line.batchId) || 0) + line.quantity
      );
    }

    // Validate aggregated requested quantity against available stock for every unique batch
    for (const [batchId, totalRequested] of requestedByBatch.entries()) {
      const batch = batchMap.get(batchId)!;
      const prod = productMap.get(batch.productId)!;
      const onHand = batch.quantityOnHand;
      if (typeof onHand !== 'number' || !Number.isSafeInteger(onHand) || onHand < totalRequested) {
        throw new HttpsError(
          'failed-precondition',
          `Insufficient stock: Only ${onHand} units of ${prod.name} are available in batch ${batch.batchNumber}.`
        );
      }
    }

    if (hasScheduleH && pharmacy.requireScheduleHDetails && !parsed.scheduleH) {
      throw new HttpsError('failed-precondition', 'Schedule H prescription details required.');
    }

    const resolvedSupplyType: 'intra_state' | 'inter_state' =
      parsed.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
    const resolvedCustomerGstin =
      (parsed.customerGstin?.trim().toUpperCase() || customerSnap?.data()?.gstin || null) as
        | string
        | null;
    const resolvedPlaceOfSupplyState =
      (parsed.placeOfSupplyState?.trim() ||
        settingsSnap.data()?.defaultSupplyState ||
        pharmacy.state ||
        null) as string | null;

    let subtotalPaise = 0;
    const rawLines = parsed.lines.map((line) => {
      const prod = productMap.get(line.productId)!;
      const batch = batchMap.get(line.batchId)!;
      const unitPricePaise: number = batch.sellingPricePaise;
      const lineSubtotal = unitPricePaise * line.quantity;
      assertSafeNonNegInt(lineSubtotal, 'lineSubtotal');
      subtotalPaise += lineSubtotal;
      assertSafeNonNegInt(subtotalPaise, 'subtotalPaise');
      const taxCategorySnapshot =
        line.taxCategorySnapshot ||
        prod.taxCategory ||
        (Number(prod.gstPercent) === 0 ? 'exempt' : 'taxable');
      const effectiveGstPercent =
        taxCategorySnapshot !== 'taxable' ? 0 : Number(prod.gstPercent) || 0;
      const hsnCodeSnapshot = (line.hsnCodeSnapshot ?? prod.hsnCode ?? null) || null;

      return {
        productId: line.productId,
        productNameSnapshot: prod.name,
        strengthSnapshot: prod.strength,
        batchId: line.batchId,
        batchNumberSnapshot: batch.batchNumber,
        expiryDateSnapshot: batch.expiryDate,
        quantity: line.quantity,
        unitPricePaise,
        subtotalPaise: lineSubtotal,
        gstPercent: effectiveGstPercent,
        hsnCodeSnapshot,
        taxCategorySnapshot,
        costPricePaiseSnapshot: batch.purchasePricePaise,
      };
    });

    const discountPaise = parsed.discountPaise || 0;
    const allocatedDiscounts = allocateDiscountLargestRemainder(
      rawLines.map((l) => l.subtotalPaise),
      discountPaise
    );

    let totalGstPaise = 0;
    const finalLines = rawLines.map((line, idx) => {
      const discountedLineTotal = line.subtotalPaise - allocatedDiscounts[idx];
      const tax = computeGstPaise(discountedLineTotal, line.gstPercent);
      totalGstPaise += tax.gstPaise;
      const cgstPaise =
        line.taxCategorySnapshot === 'taxable' && resolvedSupplyType === 'intra_state'
          ? Math.floor(tax.gstPaise / 2)
          : 0;
      const sgstPaise =
        line.taxCategorySnapshot === 'taxable' && resolvedSupplyType === 'intra_state'
          ? tax.gstPaise - cgstPaise
          : 0;
      const igstPaise =
        line.taxCategorySnapshot === 'taxable' && resolvedSupplyType === 'inter_state'
          ? tax.gstPaise
          : 0;
      const srcLine = parsed.lines[idx];
      return {
        productId: line.productId,
        productNameSnapshot: line.productNameSnapshot,
        strengthSnapshot: line.strengthSnapshot,
        batchId: line.batchId,
        batchNumberSnapshot: line.batchNumberSnapshot,
        expiryDateSnapshot: line.expiryDateSnapshot,
        quantity: line.quantity,
        ...(srcLine.packUnit ? { packUnit: srcLine.packUnit } : {}),
        ...(typeof srcLine.packQty === 'number' ? { packQty: srcLine.packQty } : {}),
        unitPricePaise: line.unitPricePaise,
        lineTotalPaise: discountedLineTotal,
        gstPercent: line.gstPercent,
        gstPaise: tax.gstPaise,
        hsnCodeSnapshot: line.hsnCodeSnapshot,
        taxCategorySnapshot: line.taxCategorySnapshot,
        cgstPaise,
        sgstPaise,
        igstPaise,
        costPricePaiseSnapshot: line.costPricePaiseSnapshot,
      };
    });

    const rawGrandTotal = subtotalPaise - discountPaise;
    const { finalTotalPaise: grandTotalPaise, roundOffPaise } = computeRoundOffPaise(
      rawGrandTotal,
      Boolean(pharmacy.roundOffBill)
    );

    let rawComponents: Array<{
      mode: 'cash' | 'upi' | 'card' | 'credit';
      amountPaise: number;
      reference?: string | null;
    }>;

    if (parsed.paymentComponents && parsed.paymentComponents.length > 0) {
      rawComponents = parsed.paymentComponents;
    } else if (parsed.paymentMode === 'split') {
      throw new HttpsError('invalid-argument', 'Split payments require paymentComponents.');
    } else if (parsed.paymentMode === 'credit') {
      const upfront = Math.min(grandTotalPaise, parsed.amountPaidPaise ?? 0);
      const creditPart = grandTotalPaise - upfront;
      rawComponents = [
        ...(upfront > 0 ? [{ mode: 'cash' as const, amountPaise: upfront }] : []),
        ...(creditPart > 0 ? [{ mode: 'credit' as const, amountPaise: creditPart }] : []),
      ];
    } else {
      rawComponents = [
        {
          mode: parsed.paymentMode,
          amountPaise: parsed.amountPaidPaise ?? grandTotalPaise,
        },
      ];
    }

    const paymentSummary = reconcileSplitTendersServer(grandTotalPaise, rawComponents);
    const settingsData = settingsSnap.exists ? settingsSnap.data() || {} : {};
    const pharmacyUdhaarEnabled = settingsData.udhaarEnabled !== false;
    const allowNewCreditSales = settingsData.allowNewCreditSales !== false;
    let resolvedCreditDueDate: string | null = null;

    if (paymentSummary.creditDuePaise > 0) {
      if (!pharmacyUdhaarEnabled) {
        throw new HttpsError(
          'failed-precondition',
          'New credit (Udhaar) sales are currently disabled in Pharmacy Settings.'
        );
      }
      if (!allowNewCreditSales) {
        throw new HttpsError(
          'failed-precondition',
          'New credit (Udhaar) sales are currently paused in Pharmacy Settings.'
        );
      }
      if (!customerRef || !customerSnap?.exists || !customerSnap.data()) {
        throw new HttpsError(
          'failed-precondition',
          'An active customer profile must be selected for credit / Udhar sales.'
        );
      }
      const cData = customerSnap.data()!;
      if (cData.udhaarEnabled === false) {
        throw new HttpsError(
          'failed-precondition',
          'Credit (Udhaar) is disabled for this customer.'
        );
      }
      const prevCredit = typeof cData.creditBalancePaise === 'number' ? cData.creditBalancePaise : 0;
      const effectiveCreditLimit =
        typeof cData.creditLimitPaise === 'number' && cData.creditLimitPaise >= 0
          ? cData.creditLimitPaise
          : typeof settingsData.defaultCreditLimitPaise === 'number' && settingsData.defaultCreditLimitPaise >= 0
            ? settingsData.defaultCreditLimitPaise
            : null;
      if (effectiveCreditLimit !== null) {
        if (prevCredit + paymentSummary.creditDuePaise > effectiveCreditLimit) {
          throw new HttpsError(
            'failed-precondition',
            `Credit sale exceeds customer credit limit of ${effectiveCreditLimit} paise.`
          );
        }
      }
      const periodDays =
        typeof cData.creditPeriodDays === 'number' && cData.creditPeriodDays >= 0
          ? cData.creditPeriodDays
          : typeof settingsData.defaultCreditPeriodDays === 'number' && settingsData.defaultCreditPeriodDays >= 0
            ? settingsData.defaultCreditPeriodDays
            : 30;
      resolvedCreditDueDate = computeKolkataDueDateServer(
        getKolkataDateStr(nowMs),
        periodDays,
        nowMs
      );
    }

    const seq = typeof pharmacy.nextInvoiceSeq === 'number' && pharmacy.nextInvoiceSeq >= 1
      ? pharmacy.nextInvoiceSeq
      : 1;
    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    const invoiceNumber = `${prefix}/${finYear}/${seq.toString().padStart(5, '0')}`;
    const shareToken = store.randomShareToken();
    const shareExpiresAtIso = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();

    // ── PHASE 3: ALL WRITES ATOMICALLY ───────────────────────────────────────
    const nowFs = store.serverTimestamp();

    tx.update(pharmacyRef, {
      nextInvoiceSeq: seq + 1,
      updatedAt: nowFs,
    });

    // Deduct stock ONCE per unique batchId
    const runningBatchBalance = new Map<string, number>();
    for (const [batchId, totalRequested] of requestedByBatch.entries()) {
      const batch = batchMap.get(batchId)!;
      const curQ: number = batch.quantityOnHand;
      const finalBalance = curQ - totalRequested;
      runningBatchBalance.set(batchId, curQ);
      tx.update(store.collection('batches').doc(batchId), {
        quantityOnHand: finalBalance,
        updatedAt: nowFs,
      });
    }

    // Write stockMovements per line with sequential balanceAfter
    for (const line of finalLines) {
      const prevBal = runningBatchBalance.get(line.batchId)!;
      const balAfter = prevBal - line.quantity;
      runningBatchBalance.set(line.batchId, balAfter);

      const mRef = store.collection('stockMovements').doc();
      tx.set(mRef, {
        id: mRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: parsed.branchId || null,
        batchId: line.batchId,
        productId: line.productId,
        type: 'sale_out',
        quantityDelta: -line.quantity,
        balanceAfter: balAfter,
        referenceType: 'sale',
        referenceId: saleId,
        createdByUid: caller.uid,
        createdAt: nowFs,
      });
    }

    const resolvedCustomerName =
      parsed.customerName || customerSnap?.data()?.name || null;
    const resolvedCustomerPhone =
      parsed.customerPhone || customerSnap?.data()?.phone || null;

    tx.set(saleRef, {
      saleId,
      idempotencyKey: parsed.idempotencyKey,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      customerId: parsed.customerId || null,
      invoiceNumber,
      financialYear: finYear,
      customerName: resolvedCustomerName,
      customerPhone: resolvedCustomerPhone,
      customerGstin: resolvedCustomerGstin,
      supplyType: resolvedSupplyType,
      placeOfSupplyState: resolvedPlaceOfSupplyState,
      subtotalPaise,
      discountPaise,
      gstPaise: totalGstPaise,
      roundOffPaise,
      totalPaise: grandTotalPaise,
      paymentMode: paymentSummary.paymentMode,
      paymentComponents: paymentSummary.paymentComponents,
      paymentStatus: paymentSummary.paymentStatus,
      collectedPaise: paymentSummary.collectedPaise,
      creditDuePaise: paymentSummary.creditDuePaise,
      creditPaidPaise: 0,
      creditRemainingPaise: paymentSummary.creditDuePaise,
      creditDueDate: resolvedCreditDueDate,
      creditSettledAt: paymentSummary.creditDuePaise === 0 ? nowFs : null,
      amountPaidPaise: paymentSummary.amountPaidPaise,
      changePaise: paymentSummary.changePaise,
      status: 'completed',
      shareToken,
      shareRevoked: false,
      shareExpiresAt: shareExpiresAtIso,
      scheduleH: parsed.scheduleH || null,
      lines: finalLines,
      createdAt: nowFs,
      updatedAt: nowFs,
      createdByUid: caller.uid,
    });

    if (customerRef && customerSnap?.data()) {
      const prevCustomer = customerSnap.data()!;
      const prevSpent =
        typeof prevCustomer.totalSpentPaise === 'number' ? prevCustomer.totalSpentPaise : 0;
      const prevCredit =
        typeof prevCustomer.creditBalancePaise === 'number' ? prevCustomer.creditBalancePaise : 0;
      const prevTotalCreditSales =
        typeof prevCustomer.totalCreditSalesPaise === 'number' ? prevCustomer.totalCreditSalesPaise : 0;
      const prevInvoices =
        typeof prevCustomer.totalInvoicesCount === 'number' ? prevCustomer.totalInvoicesCount : 0;
      const newCredit = prevCredit + paymentSummary.creditDuePaise;

      tx.update(customerRef, {
        totalSpentPaise: prevSpent + grandTotalPaise,
        totalInvoicesCount: prevInvoices + 1,
        lastPurchaseAt: nowFs,
        creditBalancePaise: newCredit,
        totalCreditSalesPaise: prevTotalCreditSales + paymentSummary.creditDuePaise,
        updatedAt: nowFs,
      });

      if (paymentSummary.creditDuePaise > 0) {
        const ledgerRef = store.collection('customerLedger').doc();
        tx.set(ledgerRef, {
          entryId: ledgerRef.id,
          pharmacyId: parsed.pharmacyId,
          branchId: parsed.branchId || null,
          customerId: customerRef.id,
          entryType: 'sale_credit',
          amountDeltaPaise: paymentSummary.creditDuePaise,
          balanceAfterPaise: newCredit,
          referenceType: 'sale',
          referenceId: saleId,
          referenceNumber: invoiceNumber,
          paymentMode: null,
          notes:
            paymentSummary.paymentMode === 'split'
              ? 'Split-tender credit component'
              : 'Credit sale',
          createdAt: nowFs,
          createdByUid: caller.uid,
        });
      }
    }

    const tokenRef = store.collection('shareTokens').doc(shareToken);
    tx.set(tokenRef, {
      saleId,
      pharmacyId: parsed.pharmacyId,
      expiresAt: shareExpiresAtIso,
      createdAt: nowFs,
    });

    const auditRef = store.collection('auditLogs').doc();
    tx.set(auditRef, {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'complete_sale',
      entityType: 'sale',
      entityId: saleId,
      createdAt: nowFs,
    });

    return {
      saleId,
      invoiceNumber,
      totalPaise: grandTotalPaise,
      shareToken,
    };
  });
}

// ============================================================================
// 2. Purchase Summary Math & executePostPurchaseTx (GRN / Stock Inward)
// ============================================================================

export interface PurchaseLineServerInput {
  quantity: number;
  freeQuantity?: number;
  purchasePricePaise: number;
  discountPaise?: number;
  gstPercent?: number;
  taxMode?: 'exclusive' | 'inclusive';
}

export interface ComputedPurchaseLineServer {
  quantity: number;
  freeQuantity: number;
  physicalUnits: number;
  discountPaise: number;
  gstPercent: number;
  taxMode: 'exclusive' | 'inclusive';
  taxablePaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  effectiveUnitCostPaise: number;
  lineTotalPaise: number;
}

function splitGstBySupplyServer(
  gstPaise: number,
  supplyType: 'intra_state' | 'inter_state'
): { cgstPaise: number; sgstPaise: number; igstPaise: number } {
  if (gstPaise <= 0) return { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
  if (supplyType === 'inter_state') {
    return { cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise };
  }
  const cgstPaise = Math.floor(gstPaise / 2);
  return { cgstPaise, sgstPaise: gstPaise - cgstPaise, igstPaise: 0 };
}

export function computePurchaseSummaryServer(params: {
  lines: PurchaseLineServerInput[];
  invoiceDiscountPaise?: number;
  supplyType?: 'intra_state' | 'inter_state';
  itcEligibility?: 'eligible' | 'ineligible' | 'blocked_17_5' | 'pending_gstr2b';
  hasSupplierGstin?: boolean;
}): {
  lines: ComputedPurchaseLineServer[];
  taxablePaise: number;
  discountPaise: number;
  invoiceDiscountPaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  itcEligibility: 'eligible' | 'ineligible' | 'blocked_17_5' | 'pending_gstr2b';
  itcEligiblePaise: number;
  totalPaise: number;
} {
  const supplyType = params.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
  const invoiceDiscountPaise = assertSafeNonNegInt(
    params.invoiceDiscountPaise ?? 0,
    'invoiceDiscountPaise'
  );

  const base = params.lines.map((l) => {
    const qty = l.quantity;
    const freeQty = assertSafeNonNegInt(l.freeQuantity ?? 0, 'freeQuantity');
    const rate = assertSafeNonNegInt(l.purchasePricePaise, 'purchasePricePaise');
    const gross = qty * rate;
    assertSafeNonNegInt(gross, 'lineGrossPaise');
    const lineDisc = assertSafeNonNegInt(l.discountPaise ?? 0, 'lineDiscountPaise');
    if (lineDisc > gross) {
      throw new HttpsError('invalid-argument', 'Line discount cannot exceed line gross amount.');
    }
    const gstPercent = assertSafeNonNegInt(l.gstPercent ?? 0, 'gstPercent');
    const taxMode: 'exclusive' | 'inclusive' = l.taxMode === 'inclusive' ? 'inclusive' : 'exclusive';
    const net = gross - lineDisc;

    let taxablePaise: number;
    let gstPaise: number;
    let lineTotalPaise: number;
    if (taxMode === 'inclusive') {
      lineTotalPaise = net;
      const t = computeGstPaise(lineTotalPaise, gstPercent);
      taxablePaise = t.taxablePaise;
      gstPaise = t.gstPaise;
    } else {
      taxablePaise = net;
      gstPaise = gstPercent > 0 ? roundHalfUpDiv(taxablePaise * gstPercent, 100) : 0;
      lineTotalPaise = taxablePaise + gstPaise;
    }

    return {
      qty,
      freeQty,
      physicalUnits: qty + freeQty,
      rate,
      lineDisc,
      gstPercent,
      taxMode,
      baseForInvDiscount: taxMode === 'inclusive' ? lineTotalPaise : taxablePaise,
      taxablePaise,
      gstPaise,
      lineTotalPaise,
    };
  });

  const totalBase = base.reduce((s, b) => s + b.baseForInvDiscount, 0);
  if (invoiceDiscountPaise > totalBase) {
    throw new HttpsError('failed-precondition', 'Invoice discount cannot exceed net subtotal.');
  }

  const invAllocs = allocateDiscountLargestRemainder(
    base.map((b) => b.baseForInvDiscount),
    invoiceDiscountPaise
  );

  const finalLines: ComputedPurchaseLineServer[] = base.map((b, idx) => {
    const alloc = invAllocs[idx];
    let taxablePaise = b.taxablePaise;
    let gstPaise = b.gstPaise;
    let lineTotalPaise = b.lineTotalPaise;

    if (alloc > 0) {
      if (b.taxMode === 'inclusive') {
        lineTotalPaise = Math.max(0, b.lineTotalPaise - alloc);
        const t = computeGstPaise(lineTotalPaise, b.gstPercent);
        taxablePaise = t.taxablePaise;
        gstPaise = t.gstPaise;
      } else {
        taxablePaise = Math.max(0, b.taxablePaise - alloc);
        gstPaise = b.gstPercent > 0 ? roundHalfUpDiv(taxablePaise * b.gstPercent, 100) : 0;
        lineTotalPaise = taxablePaise + gstPaise;
      }
    }

    const { cgstPaise, sgstPaise, igstPaise } = splitGstBySupplyServer(gstPaise, supplyType);
    const effectiveUnitCostPaise =
      b.physicalUnits > 0 ? roundHalfUpDiv(taxablePaise, b.physicalUnits) : b.rate;

    return {
      quantity: b.qty,
      freeQuantity: b.freeQty,
      physicalUnits: b.physicalUnits,
      discountPaise: b.lineDisc,
      gstPercent: b.gstPercent,
      taxMode: b.taxMode,
      taxablePaise,
      gstPaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
      effectiveUnitCostPaise,
      lineTotalPaise,
    };
  });

  const taxablePaise = finalLines.reduce((s, l) => s + l.taxablePaise, 0);
  const lineDiscountSum = finalLines.reduce((s, l) => s + l.discountPaise, 0);
  const discountPaise = lineDiscountSum + invoiceDiscountPaise;
  const gstPaise = finalLines.reduce((s, l) => s + l.gstPaise, 0);
  const cgstPaise = finalLines.reduce((s, l) => s + l.cgstPaise, 0);
  const sgstPaise = finalLines.reduce((s, l) => s + l.sgstPaise, 0);
  const igstPaise = finalLines.reduce((s, l) => s + l.igstPaise, 0);
  const totalPaise = finalLines.reduce((s, l) => s + l.lineTotalPaise, 0);

  const requestedItc = params.itcEligibility ?? (params.hasSupplierGstin ? 'eligible' : 'ineligible');
  const itcEligibility = !params.hasSupplierGstin ? 'ineligible' : requestedItc;
  const itcEligiblePaise = itcEligibility === 'eligible' ? gstPaise : 0;

  return {
    lines: finalLines,
    taxablePaise,
    discountPaise,
    invoiceDiscountPaise,
    gstPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    itcEligibility,
    itcEligiblePaise,
    totalPaise,
  };
}

export async function executePostPurchaseTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  purchaseId: string;
  grnNumber?: string;
  totalPaise: number;
  alreadyPosted?: boolean;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = PostPurchaseSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ─────────────────────────────────
    const purchaseRef = store.collection('purchases').doc(parsed.purchaseId);
    const pSnap = await tx.getDoc(purchaseRef);
    if (!pSnap.exists || !pSnap.data()) {
      throw new HttpsError('not-found', 'Purchase not found.');
    }
    const purchase = pSnap.data()!;
    const pharmacyId: string = purchase.pharmacyId;
    if (typeof pharmacyId !== 'string' || !pharmacyId) {
      throw new HttpsError('failed-precondition', 'Purchase is missing pharmacyId.');
    }

    const pharmacyRef = store.collection('pharmacies').doc(pharmacyId);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const settingsSnap = await tx.getDoc(store.collection('settings').doc(pharmacyId));
    const supplierId =
      typeof purchase.supplierId === 'string' && purchase.supplierId.trim()
        ? purchase.supplierId.trim()
        : null;
    const supplierRef = supplierId ? store.collection('suppliers').doc(supplierId) : null;
    const supplierSnap = supplierRef ? await tx.getDoc(supplierRef) : null;

    const effectiveIdempKey =
      parsed.idempotencyKey ||
      (typeof purchase.idempotencyKey === 'string' && purchase.idempotencyKey.trim()
        ? purchase.idempotencyKey.trim()
        : '');
    const idempDocId = effectiveIdempKey
      ? `${pharmacyId}_purchase_${hashKey(effectiveIdempKey)}`
      : '';
    const idempRef = idempDocId ? store.collection('idempotencyKeys').doc(idempDocId) : null;
    const idempSnap = idempRef ? await tx.getDoc(idempRef) : null;

    const lines: Array<Record<string, any>> = Array.isArray(purchase.lines)
      ? purchase.lines
      : [];

    const uniqueProductIds = Array.from(
      new Set(lines.map((l) => String(l.productId || '')).filter(Boolean))
    ).sort();

    const purchaseBranchId =
      typeof purchase.branchId === 'string' && purchase.branchId.trim()
        ? purchase.branchId.trim()
        : null;
    const settingsDefaultBranchId =
      settingsSnap.exists && typeof settingsSnap.data()?.defaultBranchId === 'string'
        ? settingsSnap.data()!.defaultBranchId
        : null;
    const effectiveBranchId = purchaseBranchId || settingsDefaultBranchId;

    const candidateBatchIds = new Set<string>();
    const rawLineMeta = lines.map((line) => {
      const batchNumber = String(line.batchNumber || '').trim();
      const batchKey = computeBatchKey(batchNumber);
      const legacyBatchId = `${pharmacyId}_${line.productId}_${batchKey}`;
      const isolatedBatchId = effectiveBranchId
        ? `${pharmacyId}_${effectiveBranchId}_${line.productId}_${batchKey}`
        : legacyBatchId;
      candidateBatchIds.add(legacyBatchId);
      candidateBatchIds.add(isolatedBatchId);
      return { line, batchNumber, batchKey, legacyBatchId, isolatedBatchId };
    });

    const productMap = new Map<string, Record<string, any>>();
    for (const productId of uniqueProductIds) {
      const prodSnap = await tx.getDoc(store.collection('products').doc(productId));
      if (prodSnap.exists && prodSnap.data()) {
        productMap.set(productId, prodSnap.data()!);
      }
    }

    const existingBatchMap = new Map<string, Record<string, any>>();
    for (const batchId of Array.from(candidateBatchIds).sort()) {
      const bSnap = await tx.getDoc(store.collection('batches').doc(batchId));
      if (bSnap.exists && bSnap.data()) {
        existingBatchMap.set(batchId, bSnap.data()!);
      }
    }

    // ── PHASE 2: VALIDATION & AGGREGATION (NO WRITES) ────────────────────────
    const { member, pharmacy } = assertTxMemberAndSubscription(
      memSnap,
      pharmacySnap,
      caller
    );
    assertTxBranchAccess(member, purchaseBranchId);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can post purchases.');
    }

    const lineBatchMeta = rawLineMeta.map((m) => {
      const isolatedExisting = existingBatchMap.get(m.isolatedBatchId);
      const legacyExisting = existingBatchMap.get(m.legacyBatchId);
      const canReuseLegacy =
        !isolatedExisting &&
        Boolean(legacyExisting) &&
        (!legacyExisting!.branchId ||
          !effectiveBranchId ||
          legacyExisting!.branchId === effectiveBranchId);
      const batchId = canReuseLegacy ? m.legacyBatchId : m.isolatedBatchId;
      return {
        line: m.line,
        batchNumber: m.batchNumber,
        batchKey: m.batchKey,
        batchId,
      };
    });
    if (supplierRef) {
      if (!supplierSnap?.exists || !supplierSnap.data()) {
        throw new HttpsError('not-found', 'Linked supplier not found.');
      }
      if (supplierSnap.data()!.pharmacyId !== pharmacyId) {
        throw new HttpsError('permission-denied', 'Supplier does not belong to this pharmacy.');
      }
      if (supplierSnap.data()!.status === 'archived') {
        throw new HttpsError(
          'failed-precondition',
          `Supplier ${supplierSnap.data()!.name} is archived and cannot receive new GRNs.`
        );
      }
    }

    // Idempotency checks
    if (idempSnap?.exists && idempSnap.data()) {
      const recordedPurchaseId = idempSnap.data()!.purchaseId;
      if (recordedPurchaseId === parsed.purchaseId) {
        return {
          success: true,
          purchaseId: parsed.purchaseId,
          grnNumber: purchase.grnNumber || undefined,
          totalPaise: purchase.totalPaise ?? 0,
          alreadyPosted: true,
          idempotentReplay: true,
        };
      }
      throw new HttpsError(
        'failed-precondition',
        `Duplicate purchase idempotencyKey: already posted for purchase ${recordedPurchaseId}.`
      );
    }

    if (purchase.status === 'posted') {
      if (
        parsed.idempotencyKey &&
        purchase.postedIdempotencyKey === parsed.idempotencyKey
      ) {
        return {
          success: true,
          purchaseId: parsed.purchaseId,
          grnNumber: purchase.grnNumber || undefined,
          totalPaise: purchase.totalPaise ?? 0,
          alreadyPosted: true,
          idempotentReplay: true,
        };
      }
      throw new HttpsError('failed-precondition', 'already_posted');
    }

    if (lines.length === 0) {
      throw new HttpsError('failed-precondition', 'Purchase must have at least one line.');
    }

    const nowMs = store.nowMs();
    const expiredBatchNumbers: string[] = [];

    for (const meta of lineBatchMeta) {
      const { line, batchNumber, batchId } = meta;
      if (!batchNumber) {
        throw new HttpsError('invalid-argument', 'Batch number is required for all purchase lines.');
      }
      const prod = productMap.get(line.productId);
      if (!prod) {
        throw new HttpsError('not-found', `Product ${line.productId} not found.`);
      }
      if (prod.pharmacyId !== pharmacyId) {
        throw new HttpsError(
          'permission-denied',
          `Product ${prod.name || line.productId} does not belong to this pharmacy.`
        );
      }
      if (prod.status === 'archived') {
        throw new HttpsError('failed-precondition', `Product ${prod.name} is archived.`);
      }

      const expTime = typeof line.expiryDate === 'string' ? new Date(line.expiryDate).getTime() : NaN;
      if (typeof line.expiryDate !== 'string' || !line.expiryDate.trim() || !Number.isFinite(expTime)) {
        throw new HttpsError('invalid-argument', `Invalid expiryDate for batch ${batchNumber}.`);
      }

      if (isBatchExpiredAt(line.expiryDate, nowMs)) {
        expiredBatchNumbers.push(batchNumber);
      }

      const cleanMfgDate =
        typeof line.mfgDate === 'string' && line.mfgDate.trim() ? line.mfgDate.trim() : null;
      if (cleanMfgDate) {
        const mfgTime = new Date(cleanMfgDate).getTime();
        if (!Number.isFinite(mfgTime)) {
          throw new HttpsError('invalid-argument', `Invalid mfgDate for batch ${batchNumber}.`);
        }
        if (mfgTime > expTime) {
          throw new HttpsError(
            'invalid-argument',
            `mfgDate (${cleanMfgDate}) cannot be after expiryDate (${line.expiryDate}) for batch ${batchNumber}.`
          );
        }
      }

      if (typeof line.quantity !== 'number' || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
        throw new HttpsError('invalid-argument', 'Purchase line quantity must be a positive integer.');
      }
      if (
        line.freeQuantity !== undefined &&
        (typeof line.freeQuantity !== 'number' ||
          !Number.isSafeInteger(line.freeQuantity) ||
          line.freeQuantity < 0)
      ) {
        throw new HttpsError('invalid-argument', 'freeQuantity must be a non-negative integer.');
      }
      assertSafeNonNegInt(line.purchasePricePaise, 'purchasePricePaise');
      assertSafeNonNegInt(line.sellingPricePaise, 'sellingPricePaise');

      const existingBatch = existingBatchMap.get(batchId);
      if (existingBatch) {
        if (existingBatch.pharmacyId !== pharmacyId || existingBatch.productId !== line.productId) {
          throw new HttpsError(
            'permission-denied',
            `Existing batch ${batchNumber} belongs to another product or pharmacy.`
          );
        }
        if (existingBatch.status !== 'active') {
          throw new HttpsError(
            'failed-precondition',
            `Batch ${batchNumber} is ${existingBatch.status} and cannot be merged.`
          );
        }
        if (!parsed.mergeLines) {
          throw new HttpsError('failed-precondition', `batch_exists:${batchNumber}`);
        }
      }
    }

    const resolvedSupplierGstin =
      (typeof purchase.supplierGstin === 'string' && purchase.supplierGstin.trim()) ||
      (typeof supplierSnap?.data()?.gstin === 'string' && supplierSnap.data()!.gstin.trim()) ||
      null;

    const supplyType: 'intra_state' | 'inter_state' =
      purchase.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';
    const headerTaxMode: 'exclusive' | 'inclusive' =
      purchase.taxMode === 'inclusive' ? 'inclusive' : 'exclusive';

    const summary = computePurchaseSummaryServer({
      lines: lines.map((l) => ({
        quantity: l.quantity,
        freeQuantity: typeof l.freeQuantity === 'number' ? l.freeQuantity : 0,
        purchasePricePaise: l.purchasePricePaise,
        discountPaise: typeof l.discountPaise === 'number' ? l.discountPaise : 0,
        gstPercent: typeof l.gstPercent === 'number' ? l.gstPercent : 0,
        taxMode: l.taxMode === 'inclusive' || l.taxMode === 'exclusive' ? l.taxMode : headerTaxMode,
      })),
      invoiceDiscountPaise:
        typeof purchase.invoiceDiscountPaise === 'number' ? purchase.invoiceDiscountPaise : 0,
      supplyType,
      itcEligibility: purchase.itcEligibility,
      hasSupplierGstin: Boolean(resolvedSupplierGstin),
    });

    // Preserve strict validation when a legacy test provides an inconsistent precomputed lineTotalPaise
    // without invoice-level discount or modern GST/discount fields.
    if (
      (purchase.invoiceDiscountPaise ?? 0) === 0 &&
      lines.every((l) => (l.gstPercent ?? 0) === 0 && (l.discountPaise ?? 0) === 0)
    ) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const expectedLineTotal = line.quantity * line.purchasePricePaise;
        if (line.lineTotalPaise !== undefined && line.lineTotalPaise !== expectedLineTotal) {
          throw new HttpsError(
            'invalid-argument',
            `lineTotalPaise (${line.lineTotalPaise}) does not match quantity * purchasePricePaise (${expectedLineTotal}).`
          );
        }
      }
    }

    const totalPaise = summary.totalPaise;
    const computedLines = lines.map((l, idx) => {
      const c = summary.lines[idx];
      const prod = productMap.get(l.productId);
      return {
        ...l,
        productNameSnapshot: l.productNameSnapshot || prod?.name || '',
        batchNumber: String(l.batchNumber).trim(),
        hsnCodeSnapshot: (l.hsnCodeSnapshot ?? prod?.hsnCode ?? null) || null,
        taxCategorySnapshot:
          l.taxCategorySnapshot ??
          prod?.taxCategory ??
          (c.gstPercent === 0 ? 'exempt' : 'taxable'),
        quantity: c.quantity,
        freeQuantity: c.freeQuantity,
        discountPaise: c.discountPaise,
        gstPercent: c.gstPercent,
        taxMode: c.taxMode,
        taxablePaise: c.taxablePaise,
        gstPaise: c.gstPaise,
        cgstPaise: c.cgstPaise,
        sgstPaise: c.sgstPaise,
        igstPaise: c.igstPaise,
        effectiveUnitCostPaise: c.effectiveUnitCostPaise,
        lineTotalPaise: c.lineTotalPaise,
      };
    });

    const groupedBatches = new Map<
      string,
      {
        batchId: string;
        batchKey: string;
        productId: string;
        batchNumber: string;
        mfgDate: string | null;
        expiryDate: string;
        sellingPricePaise: number;
        addedPhysicalQuantity: number;
        addedNetCostPaise: number;
        lines: Array<{ physicalQuantity: number; lineTotalPaise: number }>;
      }
    >();

    for (let i = 0; i < lineBatchMeta.length; i++) {
      const meta = lineBatchMeta[i];
      const comp = computedLines[i];
      const physicalQty = comp.quantity + comp.freeQuantity;
      const cleanMfgDate =
        typeof meta.line.mfgDate === 'string' && meta.line.mfgDate.trim()
          ? meta.line.mfgDate.trim()
          : null;

      const existingGroup = groupedBatches.get(meta.batchId);
      if (existingGroup) {
        existingGroup.addedPhysicalQuantity += physicalQty;
        existingGroup.addedNetCostPaise += comp.taxablePaise;
        if (cleanMfgDate) existingGroup.mfgDate = cleanMfgDate;
        existingGroup.expiryDate = meta.line.expiryDate;
        existingGroup.sellingPricePaise = meta.line.sellingPricePaise;
        existingGroup.lines.push({
          physicalQuantity: physicalQty,
          lineTotalPaise: comp.lineTotalPaise,
        });
      } else {
        groupedBatches.set(meta.batchId, {
          batchId: meta.batchId,
          batchKey: meta.batchKey,
          productId: meta.line.productId,
          batchNumber: meta.batchNumber,
          mfgDate: cleanMfgDate,
          expiryDate: meta.line.expiryDate,
          sellingPricePaise: meta.line.sellingPricePaise,
          addedPhysicalQuantity: physicalQty,
          addedNetCostPaise: comp.taxablePaise,
          lines: [{ physicalQuantity: physicalQty, lineTotalPaise: comp.lineTotalPaise }],
        });
      }
    }

    const cleanExpiredReason = (parsed.expiredExceptionReason || '').trim();
    if (expiredBatchNumbers.length > 0) {
      if (!parsed.allowExpiredException || cleanExpiredReason.length < 5) {
        throw new HttpsError(
          'failed-precondition',
          `expired_batch_not_allowed: Batch ${expiredBatchNumbers.join(', ')} is already expired. Explicit Pharmacy Owner authorization and a reason (minimum 5 characters) are required to inward expired stock.`
        );
      }
    }

    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    const grnSeq =
      typeof pharmacy.nextGrnSeq === 'number' && pharmacy.nextGrnSeq >= 1
        ? pharmacy.nextGrnSeq
        : 1;
    const grnNumber = `${prefix}/GRN/${finYear}/${grnSeq.toString().padStart(5, '0')}`;
    const receivedDate = parsed.receivedDate?.trim() || purchase.receivedDate || getKolkataDateStr(nowMs);
    const purchaseDate = purchase.purchaseDate || receivedDate;
    const paymentTermsDays =
      typeof purchase.paymentTermsDays === 'number'
        ? purchase.paymentTermsDays
        : (typeof supplierSnap?.data()?.paymentTermsDays === 'number'
            ? supplierSnap.data()!.paymentTermsDays
            : 0);
    const dueDate =
      purchase.dueDate || computeKolkataDueDateServer(purchaseDate, paymentTermsDays, nowMs);

    // ── PHASE 3: ALL WRITES ATOMICALLY ───────────────────────────────────────
    const nowFs = store.serverTimestamp();

    tx.update(pharmacyRef, {
      nextGrnSeq: grnSeq + 1,
      updatedAt: nowFs,
    });

    for (const group of groupedBatches.values()) {
      const existingBatch = existingBatchMap.get(group.batchId);
      const startingQty: number =
        existingBatch && typeof existingBatch.quantityOnHand === 'number'
          ? existingBatch.quantityOnHand
          : 0;
      const finalQty = startingQty + group.addedPhysicalQuantity;
      const existingValuation =
        existingBatch && typeof existingBatch.purchasePricePaise === 'number' && startingQty > 0
          ? startingQty * existingBatch.purchasePricePaise
          : 0;
      const weightedPurchasePricePaise =
        finalQty > 0
          ? roundHalfUpDiv(existingValuation + group.addedNetCostPaise, finalQty)
          : 0;

      const batchRef = store.collection('batches').doc(group.batchId);
      tx.set(batchRef, {
        batchId: group.batchId,
        batchKey: group.batchKey,
        pharmacyId,
        branchId: effectiveBranchId || existingBatch?.branchId || null,
        productId: group.productId,
        batchNumber: group.batchNumber,
        mfgDate: group.mfgDate || existingBatch?.mfgDate || null,
        expiryDate: group.expiryDate,
        quantityOnHand: finalQty,
        purchasePricePaise: weightedPurchasePricePaise,
        sellingPricePaise: group.sellingPricePaise,
        supplierName: purchase.supplierName || supplierSnap?.data()?.name || '',
        supplierId: supplierId || existingBatch?.supplierId || null,
        purchaseId: purchaseRef.id,
        status: 'active',
        createdAt: existingBatch ? existingBatch.createdAt : nowFs,
        updatedAt: nowFs,
      });

      let runningBalance = startingQty;
      for (const l of group.lines) {
        runningBalance += l.physicalQuantity;
        const movementRef = store.collection('stockMovements').doc();
        tx.set(movementRef, {
          id: movementRef.id,
          pharmacyId,
          branchId: effectiveBranchId || null,
          batchId: group.batchId,
          productId: group.productId,
          type: 'purchase_in',
          quantityDelta: l.physicalQuantity,
          balanceAfter: runningBalance,
          referenceType: 'purchase',
          referenceId: purchaseRef.id,
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      }
    }

    tx.update(purchaseRef, {
      status: 'posted',
      grnNumber,
      receivedDate,
      purchaseDate,
      dueDate,
      paymentTermsDays,
      supplierGstin: resolvedSupplierGstin,
      supplyType,
      taxMode: headerTaxMode,
      taxablePaise: summary.taxablePaise,
      discountPaise: summary.discountPaise,
      invoiceDiscountPaise: summary.invoiceDiscountPaise,
      gstPaise: summary.gstPaise,
      cgstPaise: summary.cgstPaise,
      sgstPaise: summary.sgstPaise,
      igstPaise: summary.igstPaise,
      itcEligibility: summary.itcEligibility,
      itcEligiblePaise: summary.itcEligiblePaise,
      totalPaise,
      lines: computedLines,
      postedIdempotencyKey: effectiveIdempKey || null,
      expiredExceptionReason: expiredBatchNumbers.length > 0 ? cleanExpiredReason : null,
      postedAt: nowFs,
      updatedAt: nowFs,
    });

    if (supplierRef && supplierSnap?.data()) {
      const prevSup = supplierSnap.data()!;
      const prevPurchased =
        typeof prevSup.totalPurchasedPaise === 'number' ? prevSup.totalPurchasedPaise : 0;
      const prevPayable =
        typeof prevSup.payableBalancePaise === 'number' ? prevSup.payableBalancePaise : 0;
      const nextPayable = prevPayable + totalPaise;

      tx.update(supplierRef, {
        totalPurchasedPaise: prevPurchased + totalPaise,
        payableBalancePaise: nextPayable,
        lastPurchaseAt: nowFs,
        updatedAt: nowFs,
      });

      const ledgerRef = store.collection('supplierLedger').doc();
      tx.set(ledgerRef, {
        entryId: ledgerRef.id,
        pharmacyId,
        branchId: purchase.branchId || null,
        supplierId: supplierRef.id,
        entryType: 'purchase_invoice',
        amountDeltaPaise: totalPaise,
        balanceAfterPaise: nextPayable,
        referenceType: 'purchase',
        referenceId: purchaseRef.id,
        referenceNumber: grnNumber,
        invoiceNumber: purchase.supplierInvoiceNo || null,
        dueDate,
        paymentMode: null,
        notes: `GRN ${grnNumber} (${purchase.supplierInvoiceNo || 'Invoice'})`,
        createdAt: nowFs,
        createdByUid: caller.uid,
      });
    }

    if (idempRef) {
      tx.set(idempRef, {
        id: idempDocId,
        pharmacyId,
        kind: 'purchase_post',
        purchaseId: parsed.purchaseId,
        grnNumber,
        idempotencyKey: effectiveIdempKey,
        createdAt: nowFs,
      });
    }

    const auditRef = store.collection('auditLogs').doc();
    tx.set(auditRef, {
      pharmacyId,
      actorUid: caller.uid,
      action: expiredBatchNumbers.length > 0 ? 'post_purchase_expired_exception' : 'post_purchase',
      entityType: 'purchase',
      entityId: purchaseRef.id,
      reason: expiredBatchNumbers.length > 0 ? cleanExpiredReason : null,
      after: {
        grnNumber,
        totalPaise,
        ...(expiredBatchNumbers.length > 0 ? { expiredBatches: expiredBatchNumbers } : {}),
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      purchaseId: parsed.purchaseId,
      grnNumber,
      totalPaise,
    };
  });
}

// ============================================================================
// 3. executeCancelSaleTx
// ============================================================================

export async function executeCancelSaleTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  saleId: string;
  shareRevoked: boolean;
  alreadyCancelled?: boolean;
  idempotentReplay?: boolean;
  restoredBatches: string[];
  skippedBatches: Array<{ batchId: string; reason: string }>;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = CancelSaleSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ─────────────────────────────────
    const saleRef = store.collection('sales').doc(parsed.saleId);
    const sSnap = await tx.getDoc(saleRef);
    if (!sSnap.exists || !sSnap.data()) {
      throw new HttpsError('not-found', 'Sale not found.');
    }
    const sale = sSnap.data()!;
    const pharmacyId: string = sale.pharmacyId;
    if (typeof pharmacyId !== 'string' || !pharmacyId) {
      throw new HttpsError('failed-precondition', 'Sale is missing pharmacyId.');
    }

    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(pharmacyId));
    const saleCustomerId =
      typeof sale.customerId === 'string' && sale.customerId.trim()
        ? sale.customerId.trim()
        : null;
    const customerRef = saleCustomerId
      ? store.collection('customers').doc(saleCustomerId)
      : null;
    const customerSnap = customerRef ? await tx.getDoc(customerRef) : null;

    const idempDocId = parsed.idempotencyKey
      ? `${pharmacyId}_cancel_${hashKey(parsed.idempotencyKey)}`
      : '';
    const idempRef = idempDocId ? store.collection('idempotencyKeys').doc(idempDocId) : null;
    const idempSnap = idempRef ? await tx.getDoc(idempRef) : null;

    const saleLines: Array<Record<string, any>> = Array.isArray(sale.lines) ? sale.lines : [];
    const uniqueBatchIds = Array.from(
      new Set(saleLines.map((l) => String(l.batchId || '')).filter(Boolean))
    ).sort();

    const batchMap = new Map<string, Record<string, any>>();
    const generalItemMap = new Map<string, Record<string, any>>();
    for (const batchId of uniqueBatchIds) {
      if (batchId.startsWith('GI_')) {
        const giId = batchId.slice(3);
        if (giId) {
          const giSnap = await tx.getDoc(store.collection('generalItems').doc(giId));
          if (giSnap.exists && giSnap.data()) {
            generalItemMap.set(giId, giSnap.data()!);
          }
        }
      } else {
        const bSnap = await tx.getDoc(store.collection('batches').doc(batchId));
        if (bSnap.exists && bSnap.data()) {
          batchMap.set(batchId, bSnap.data()!);
        }
      }
    }

    // ── PHASE 2: VALIDATION & AGGREGATION (NO WRITES) ────────────────────────
    const { member } = assertTxMemberAndSubscription(
      memSnap,
      pharmacySnap,
      caller
    );
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only owners can cancel sales.');
    }

    if (idempSnap?.exists && idempSnap.data()) {
      const recordedSaleId = idempSnap.data()!.saleId;
      if (recordedSaleId === parsed.saleId) {
        return {
          success: true,
          saleId: parsed.saleId,
          shareRevoked: Boolean(sale.shareRevoked ?? true),
          alreadyCancelled: true,
          idempotentReplay: true,
          restoredBatches: Array.isArray(sale.cancelRestoredBatches)
            ? sale.cancelRestoredBatches
            : [],
          skippedBatches: Array.isArray(sale.cancelSkippedBatches)
            ? sale.cancelSkippedBatches
            : [],
        };
      }
      throw new HttpsError(
        'failed-precondition',
        `Duplicate cancellation idempotencyKey: already used for sale ${recordedSaleId}.`
      );
    }

    if (sale.status === 'cancelled') {
      if (
        parsed.idempotencyKey &&
        sale.cancelIdempotencyKey === parsed.idempotencyKey
      ) {
        return {
          success: true,
          saleId: parsed.saleId,
          shareRevoked: Boolean(sale.shareRevoked ?? true),
          alreadyCancelled: true,
          idempotentReplay: true,
          restoredBatches: Array.isArray(sale.cancelRestoredBatches)
            ? sale.cancelRestoredBatches
            : [],
          skippedBatches: Array.isArray(sale.cancelSkippedBatches)
            ? sale.cancelSkippedBatches
            : [],
        };
      }
      throw new HttpsError('failed-precondition', 'Sale is already cancelled.');
    }

    if (sale.hasReturns === true) {
      throw new HttpsError('failed-precondition', 'This invoice has a return. Review Sales Returns instead of cancelling the whole invoice.');
    }

    // Read in this transaction so a conflicting return triggers a retry.
    const relatedReturns = await tx.getQuery(
      store.collection('returns')
        .where('pharmacyId', '==', pharmacyId)
        .where('referenceId', '==', parsed.saleId)
        .where('type', '==', 'sales_return')
        .limit(1)
    );
    if (!relatedReturns.empty) {
      throw new HttpsError('failed-precondition', 'This invoice has a return. Review Sales Returns instead of cancelling the whole invoice.');
    }

    // Aggregate restoration quantities by batchId / generalItemId and check eligibility
    const restoreQtyByBatch = new Map<string, number>();
    const eligibleLinesByBatch = new Map<string, Array<Record<string, any>>>();
    const restoreQtyByGi = new Map<string, number>();
    const eligibleLinesByGi = new Map<string, Array<Record<string, any>>>();
    const skippedBatches: Array<{ batchId: string; reason: string }> = [];
    const skippedSet = new Set<string>();

    for (const line of saleLines) {
      const batchId = String(line.batchId || '');
      if (batchId.startsWith('GI_')) {
        const giId = batchId.slice(3);
        const gi = giId ? generalItemMap.get(giId) : undefined;
        if (!gi || !giId) {
          if (!skippedSet.has(batchId)) {
            skippedSet.add(batchId);
            skippedBatches.push({ batchId, reason: 'general_item_not_found' });
          }
          continue;
        }
        if (gi.pharmacyId !== pharmacyId) {
          if (!skippedSet.has(batchId)) {
            skippedSet.add(batchId);
            skippedBatches.push({ batchId, reason: 'pharmacy_mismatch' });
          }
          continue;
        }
        if (gi.status !== 'active') {
          if (!skippedSet.has(batchId)) {
            skippedSet.add(batchId);
            skippedBatches.push({ batchId, reason: `general_item_${gi.status}` });
          }
          continue;
        }
        restoreQtyByGi.set(giId, (restoreQtyByGi.get(giId) || 0) + Number(line.quantity || 0));
        const giList = eligibleLinesByGi.get(giId) || [];
        giList.push(line);
        eligibleLinesByGi.set(giId, giList);
        continue;
      }

      const batch = batchMap.get(batchId);
      if (!batch) {
        if (!skippedSet.has(batchId)) {
          skippedSet.add(batchId);
          skippedBatches.push({ batchId, reason: 'batch_not_found' });
        }
        continue;
      }
      if (batch.pharmacyId !== pharmacyId) {
        if (!skippedSet.has(batchId)) {
          skippedSet.add(batchId);
          skippedBatches.push({ batchId, reason: 'pharmacy_mismatch' });
        }
        continue;
      }
      if (batch.status !== 'active') {
        if (!skippedSet.has(batchId)) {
          skippedSet.add(batchId);
          skippedBatches.push({ batchId, reason: `batch_${batch.status}` });
        }
        continue;
      }

      restoreQtyByBatch.set(
        batchId,
        (restoreQtyByBatch.get(batchId) || 0) + Number(line.quantity || 0)
      );
      const list = eligibleLinesByBatch.get(batchId) || [];
      list.push(line);
      eligibleLinesByBatch.set(batchId, list);
    }

    // ── PHASE 3: ALL WRITES ATOMICALLY ───────────────────────────────────────
    const nowFs = store.serverTimestamp();
    const restoredBatches: string[] = [];

    for (const [batchId, totalRestoreQty] of restoreQtyByBatch.entries()) {
      const batch = batchMap.get(batchId)!;
      const startQ = typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0;
      const finalQ = startQ + totalRestoreQty;

      tx.update(store.collection('batches').doc(batchId), {
        quantityOnHand: finalQ,
        updatedAt: nowFs,
      });
      restoredBatches.push(batchId);

      let runningBalance = startQ;
      const linesForBatch = eligibleLinesByBatch.get(batchId) || [];
      for (const line of linesForBatch) {
        runningBalance += Number(line.quantity || 0);
        const mRef = store.collection('stockMovements').doc();
        tx.set(mRef, {
          id: mRef.id,
          pharmacyId,
          branchId: sale.branchId || null,
          batchId,
          productId: line.productId,
          type: 'sale_cancel_in',
          quantityDelta: Number(line.quantity || 0),
          balanceAfter: runningBalance,
          referenceType: 'sale_cancel',
          referenceId: sale.saleId || parsed.saleId,
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      }
    }

    for (const [giId, totalRestoreQty] of restoreQtyByGi.entries()) {
      const gi = generalItemMap.get(giId)!;
      const startQ = typeof gi.currentStockQty === 'number' ? Math.max(0, gi.currentStockQty) : 0;
      const finalQ = Math.min(1000000, startQ + totalRestoreQty);

      tx.update(store.collection('generalItems').doc(giId), {
        currentStockQty: finalQ,
        updatedAt: nowFs,
      });
      restoredBatches.push(`GI_${giId}`);

      let runningBalance = startQ;
      const linesForGi = eligibleLinesByGi.get(giId) || [];
      for (const line of linesForGi) {
        runningBalance = Math.min(1000000, runningBalance + Number(line.quantity || 0));
        const giMvRef = store.collection('generalItemMovements').doc();
        tx.set(giMvRef, {
          movementId: giMvRef.id,
          pharmacyId,
          branchId: gi.branchId || sale.branchId || null,
          itemId: giId,
          itemNameSnapshot: String(gi.name || '').slice(0, 160),
          type: 'sale_cancel_in',
          quantityDelta: Number(line.quantity || 0),
          balanceAfter: runningBalance,
          referenceId: sale.saleId || parsed.saleId,
          reason: parsed.reason,
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      }
    }

    tx.update(saleRef, {
      status: 'cancelled',
      paymentStatus: 'cancelled',
      creditRemainingPaise: 0,
      cancelReason: parsed.reason,
      cancelIdempotencyKey: parsed.idempotencyKey || null,
      cancelRestoredBatches: restoredBatches,
      cancelSkippedBatches: skippedBatches,
      cancelledAt: nowFs,
      cancelledByUid: caller.uid,
      shareRevoked: true,
      updatedAt: nowFs,
    });

    if (customerRef && customerSnap?.exists && customerSnap.data()?.pharmacyId === pharmacyId) {
      const cData = customerSnap.data()!;
      const prevSpent = typeof cData.totalSpentPaise === 'number' ? cData.totalSpentPaise : 0;
      const prevCredit = typeof cData.creditBalancePaise === 'number' ? cData.creditBalancePaise : 0;
      const saleTotal = typeof sale.totalPaise === 'number' ? sale.totalPaise : 0;
      const salePaid = typeof sale.amountPaidPaise === 'number' ? sale.amountPaidPaise : 0;
      const saleCreditAdded =
        typeof sale.creditRemainingPaise === 'number'
          ? sale.creditRemainingPaise
          : typeof sale.creditDuePaise === 'number'
            ? sale.creditDuePaise
            : sale.paymentMode === 'credit'
              ? Math.max(0, saleTotal - Math.min(saleTotal, salePaid))
              : 0;
      const creditReversal = Math.min(prevCredit, saleCreditAdded);
      const nextCreditBalance = Math.max(0, prevCredit - saleCreditAdded);

      tx.update(customerRef, {
        totalSpentPaise: Math.max(0, prevSpent - saleTotal),
        creditBalancePaise: nextCreditBalance,
        updatedAt: nowFs,
      });

      if (creditReversal > 0) {
        const ledgerRef = store.collection('customerLedger').doc();
        tx.set(ledgerRef, {
          entryId: ledgerRef.id,
          pharmacyId,
          branchId: sale.branchId || null,
          customerId: customerRef.id,
          entryType: 'sale_cancel_reversal',
          amountDeltaPaise: -creditReversal,
          balanceAfterPaise: nextCreditBalance,
          referenceType: 'sale_cancel',
          referenceId: sale.saleId || parsed.saleId,
          referenceNumber: sale.invoiceNumber || null,
          paymentMode: null,
          notes: `Invoice cancelled: ${parsed.reason}`,
          createdAt: nowFs,
          createdByUid: caller.uid,
        });
      }
    }

    if (idempRef) {
      tx.set(idempRef, {
        id: idempDocId,
        pharmacyId,
        kind: 'sale_cancel',
        saleId: parsed.saleId,
        idempotencyKey: parsed.idempotencyKey,
        createdAt: nowFs,
      });
    }

    const auditRef = store.collection('auditLogs').doc();
    tx.set(auditRef, {
      pharmacyId,
      actorUid: caller.uid,
      action: 'cancel_sale',
      entityType: 'sale',
      entityId: sale.saleId || parsed.saleId,
      reason: parsed.reason,
      restoredBatches,
      skippedRestorations: skippedBatches,
      createdAt: nowFs,
    });

    return {
      success: true,
      saleId: parsed.saleId,
      shareRevoked: true,
      restoredBatches,
      skippedBatches,
    };
  });
}

// ============================================================================
// 4. executeAddFromCatalogueTx
// ============================================================================

export async function executeAddFromCatalogueTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  productId: string;
  alreadyExisted: boolean;
  success?: boolean;
  message?: string;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = AddFromCatalogueSchema.parse(rawData);
  const { pharmacyId, catalogueId, overrides } = parsed;

  return await store.runTransaction(async (tx) => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ─────────────────────────────────
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(pharmacyId));
    const linkRef = store
      .collection('pharmacyCatalogueLinks')
      .doc(`${pharmacyId}_${catalogueId}`);
    const linkSnap = await tx.getDoc(linkRef);

    const existingProdQuery = store
      .collection('products')
      .where('pharmacyId', '==', pharmacyId)
      .where('catalogueId', '==', catalogueId)
      .where('status', '==', 'active')
      .limit(1);
    const existingProdSnap = await tx.getQuery(existingProdQuery);

    let linkedProdSnap: DocSnapLike | null = null;
    if (linkSnap.exists && linkSnap.data()?.productId) {
      linkedProdSnap = await tx.getDoc(
        store.collection('products').doc(String(linkSnap.data()!.productId))
      );
    }

    const catSnap = await tx.getDoc(store.collection('medicineCatalogue').doc(catalogueId));
    const catBarcodes: string[] =
      catSnap.exists && Array.isArray(catSnap.data()?.barcodes)
        ? Array.from(
            new Set(
              (catSnap.data()!.barcodes as unknown[])
                .map((b) => String(b || '').replace(/[\s-]/g, '').trim())
                .filter((b) => /^\d{8,14}$/.test(b))
            )
          )
        : [];
    const availableBarcodeLinks: Array<{ barcode: string; ref: ReturnType<TxStore['collection']>['doc'] extends (...a: any[]) => infer R ? R : any }> = [];
    for (const barcode of catBarcodes) {
      const bRef = store.collection('productBarcodes').doc(`${pharmacyId}_${barcode}`);
      const bSnap = await tx.getDoc(bRef);
      if (!bSnap.exists) {
        availableBarcodeLinks.push({ barcode, ref: bRef });
      }
    }

    // ── PHASE 2: VALIDATION ──────────────────────────────────────────────────
    const { member } = assertTxMemberAndSubscription(
      memSnap,
      pharmacySnap,
      caller
    );
    if (member.role !== 'owner') {
      throw new HttpsError(
        'permission-denied',
        'Only the pharmacy owner can configure selling price and MRP when adding medicines from the catalogue.'
      );
    }

    if (
      linkedProdSnap?.exists &&
      linkedProdSnap.data()?.pharmacyId === pharmacyId &&
      linkedProdSnap.data()?.status === 'active'
    ) {
      return {
        productId: linkedProdSnap.id,
        alreadyExisted: true,
        message: 'Product already exists in your catalogue',
      };
    }

    if (!existingProdSnap.empty) {
      return {
        productId: existingProdSnap.docs[0].id,
        alreadyExisted: true,
        message: 'Product already exists in your catalogue',
      };
    }

    if (!catSnap.exists || !catSnap.data()) {
      throw new HttpsError('not-found', 'Medicine not found in catalogue');
    }
    const catData = catSnap.data()!;

    // Strict separation: NEVER import or fallback to catData.mrpPaise from the master catalogue.
    const mrpPaise = overrides?.mrpPaise;
    if (typeof mrpPaise !== 'number' || !Number.isSafeInteger(mrpPaise) || mrpPaise <= 0) {
      throw new HttpsError('failed-precondition', 'mrp_required');
    }
    const sellingPricePaise = overrides?.sellingPricePaise;
    if (
      sellingPricePaise !== undefined &&
      (!Number.isSafeInteger(sellingPricePaise) ||
        sellingPricePaise <= 0 ||
        sellingPricePaise > mrpPaise)
    ) {
      throw new HttpsError(
        'invalid-argument',
        'Selling price must be positive and cannot exceed MRP.'
      );
    }

    // ── PHASE 3: ALL WRITES ATOMICALLY ───────────────────────────────────────
    const nowFs = store.serverTimestamp();
    const newProdRef = store.collection('products').doc();
    const auditRef = store.collection('auditLogs').doc();

    tx.set(newProdRef, {
      productId: newProdRef.id,
      pharmacyId,
      catalogueId,
      name: catData.name,
      nameLower: String(catData.name || '').toLowerCase(),
      genericName: catData.genericName || '',
      genericNameLower: String(catData.genericName || '').toLowerCase(),
      composition: catData.composition || catData.genericName || '',
      strength: catData.strength || '',
      dosageForm: catData.dosageForm || 'other',
      manufacturer: catData.manufacturer || '',
      packSize: catData.packSize || '',
      unitsPerPack: catData.unitsPerPack || 1,
      baseUnit: 'unit',
      packagingUnits: [],
      packConfigConfirmed: false,
      ...(sellingPricePaise !== undefined ? { sellingPricePaise } : {}),
      mrpPaise,
      gstPercent: overrides?.gstPercent ?? 12,
      lowStockThreshold: overrides?.lowStockThreshold ?? 10,
      isScheduleH: overrides?.isScheduleH ?? false,
      barcodes: availableBarcodeLinks.map((entry) => entry.barcode),
      source: 'catalogue',
      verified: catData.verified === true,
      status: 'active',
      createdByUid: caller.uid,
      createdAt: nowFs,
      updatedAt: nowFs,
    });

    for (const entry of availableBarcodeLinks) {
      tx.set(entry.ref, {
        id: `${pharmacyId}_${entry.barcode}`,
        pharmacyId,
        productId: newProdRef.id,
        barcode: entry.barcode,
        symbology: entry.barcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13',
        source: 'catalogue',
        verified: true,
        verifiedByUid: caller.uid,
        verifiedAt: nowFs,
      });
    }

    tx.set(linkRef, {
      pharmacyId,
      catalogueId,
      productId: newProdRef.id,
      createdAt: nowFs,
      updatedAt: nowFs,
    });

    tx.set(auditRef, {
      pharmacyId,
      actorUid: caller.uid,
      userId: caller.uid,
      action: 'product_added_from_catalogue',
      entityType: 'product',
      entityId: newProdRef.id,
      details: {
        catalogueId,
        productId: newProdRef.id,
        name: catData.name,
        mrpPaise,
      },
      createdAt: nowFs,
    });

    return {
      productId: newProdRef.id,
      alreadyExisted: false,
      success: true,
    };
  });
}

// ============================================================================
// 5. executeChangeBatchStatusTx
// ============================================================================

export async function executeChangeBatchStatusTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  batchId: string;
  status: 'quarantined' | 'returned' | 'written_off';
  newStatus: 'quarantined' | 'returned' | 'written_off';
  quantityRemoved: number;
  removedQuantity: number;
  balanceAfter: number;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = BatchStatusSchema.parse(rawData);

  const targetStatus: 'quarantined' | 'returned' | 'written_off' =
    parsed.action === 'write_off'
      ? 'written_off'
      : parsed.action === 'return'
      ? 'returned'
      : 'quarantined';

  const movementType: 'write_off' | 'return_out' | 'quarantine' =
    parsed.action === 'write_off'
      ? 'write_off'
      : parsed.action === 'return'
      ? 'return_out'
      : 'quarantine';

  return await store.runTransaction(async (tx) => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ─────────────────────────────────
    const batchRef = store.collection('batches').doc(parsed.batchId);
    const bSnap = await tx.getDoc(batchRef);
    if (!bSnap.exists || !bSnap.data()) {
      throw new HttpsError('not-found', 'Batch not found.');
    }
    const batch = bSnap.data()!;
    const pharmacyId: string = batch.pharmacyId;

    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(pharmacyId));

    const idempDocId = parsed.idempotencyKey
      ? `${pharmacyId}_batch_${hashKey(parsed.idempotencyKey)}`
      : '';
    const idempRef = idempDocId ? store.collection('idempotencyKeys').doc(idempDocId) : null;
    const idempSnap = idempRef ? await tx.getDoc(idempRef) : null;

    // ── PHASE 2: VALIDATION ──────────────────────────────────────────────────
    const { member } = assertTxMemberAndSubscription(
      memSnap,
      pharmacySnap,
      caller
    );
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can modify batch status.');
    }

    if (idempSnap?.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      if (rec.batchId === parsed.batchId && rec.action === parsed.action) {
        return {
          success: true,
          batchId: parsed.batchId,
          status: batch.status,
          newStatus: batch.status,
          quantityRemoved: 0,
          removedQuantity: 0,
          balanceAfter: typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0,
          idempotentReplay: true,
        };
      }
      throw new HttpsError(
        'failed-precondition',
        'Idempotency key already used for a different batch status transition.'
      );
    }

    if (batch.status === targetStatus) {
      if (
        parsed.idempotencyKey &&
        batch.lastStatusIdempotencyKey === parsed.idempotencyKey
      ) {
        return {
          success: true,
          batchId: parsed.batchId,
          status: targetStatus,
          newStatus: targetStatus,
          quantityRemoved: 0,
          removedQuantity: 0,
          balanceAfter: typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0,
          idempotentReplay: true,
        };
      }
      throw new HttpsError('failed-precondition', `Batch is already ${targetStatus}.`);
    }

    if (batch.status === 'written_off' || batch.status === 'returned') {
      throw new HttpsError(
        'failed-precondition',
        `Cannot transition batch from terminal status ${batch.status}.`
      );
    }

    const priorQty =
      typeof batch.quantityOnHand === 'number' && Number.isSafeInteger(batch.quantityOnHand)
        ? batch.quantityOnHand
        : 0;

    // ── PHASE 3: ALL WRITES ATOMICALLY ───────────────────────────────────────
    const nowFs = store.serverTimestamp();
    const defaultReason =
      parsed.action === 'write_off'
        ? 'Batch written off'
        : parsed.action === 'return'
        ? 'Returned to supplier'
        : 'Batch quarantined';

    tx.update(batchRef, {
      status: targetStatus,
      quantityOnHand: 0,
      quarantinedQuantity:
        parsed.action === 'quarantine' ? priorQty : batch.quarantinedQuantity || 0,
      lastStatusAction: parsed.action,
      lastStatusIdempotencyKey: parsed.idempotencyKey || null,
      updatedAt: nowFs,
    });

    if (priorQty > 0) {
      const movementRef = store.collection('stockMovements').doc();
      tx.set(movementRef, {
        id: movementRef.id,
        pharmacyId,
        branchId: batch.branchId || null,
        batchId: parsed.batchId,
        productId: batch.productId,
        type: movementType,
        quantityDelta: -priorQty,
        balanceAfter: 0,
        referenceType: 'manual',
        referenceId: parsed.batchId,
        reason: parsed.reason || defaultReason,
        createdByUid: caller.uid,
        createdAt: nowFs,
      });
    }

    if (idempRef) {
      tx.set(idempRef, {
        id: idempDocId,
        pharmacyId,
        kind: 'batch_status',
        batchId: parsed.batchId,
        action: parsed.action,
        idempotencyKey: parsed.idempotencyKey,
        createdAt: nowFs,
      });
    }

    const auditRef = store.collection('auditLogs').doc();
    tx.set(auditRef, {
      pharmacyId,
      actorUid: caller.uid,
      action: 'change_batch_status',
      entityType: 'batch',
      entityId: parsed.batchId,
      before: { status: batch.status, quantityOnHand: priorQty },
      after: { status: targetStatus, quantityOnHand: 0 },
      reason: parsed.reason || defaultReason,
      createdAt: nowFs,
    });

    return {
      success: true,
      batchId: parsed.batchId,
      status: targetStatus,
      newStatus: targetStatus,
      quantityRemoved: priorQty,
      removedQuantity: priorQty,
      balanceAfter: 0,
    };
  });
}
