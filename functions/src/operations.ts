import { onCall, HttpsError } from 'firebase-functions/v2/https';
import * as crypto from 'crypto';
import { z } from 'zod';
import { db, txStore } from './firebaseAdmin';
import {
  assertSafeNonNegInt,
  assertTxBranchAccess,
  computeGstPaise,
  computeKolkataDueDateServer,
  computePurchaseSummaryServer,
  getIndianFinancialYear,
  getKolkataDateStr,
  isBatchExpiredAt,
  normaliseSupplierCodeServer,
  normaliseSupplierNameKeyServer,
  roundHalfUpDiv,
  type TxStore,
  type DocSnapLike,
} from './inventoryTransactions';
import { assertSubscriptionOperational } from './platformAdmin';
import { assertPharmacyOwnerRecord } from './authPolicy';

function normaliseIndianPhoneServer(phone: string): string | null {
  const digits = String(phone || '').replace(/\D/g, '');
  let tenDigit: string | null = null;
  if (digits.length === 10) tenDigit = digits;
  else if (digits.length === 12 && digits.startsWith('91')) tenDigit = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) tenDigit = digits.slice(1);
  if (tenDigit && /^[6-9]\d{9}$/.test(tenDigit)) {
    return `+91${tenDigit}`;
  }
  return null;
}

const FUNCTIONS_REGION = 'asia-northeast1';
const ENFORCE_APP_CHECK = process.env.FUNCTIONS_ENFORCE_APPCHECK === 'true';

function hashKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

async function checkRateLimit(uid: string, funcName: string, isWrite: boolean) {
  const limit = isWrite ? 30 : 60;
  const now = Date.now();
  const windowKey = `${uid}_${funcName}_${Math.floor(now / 60000)}`;
  const ref = db.collection('rateLimits').doc(windowKey);

  await db.runTransaction(async (t) => {
    const doc = await t.get(ref);
    const count = doc.exists ? (doc.data()?.count || 0) : 0;
    if (count >= limit) {
      throw new HttpsError('resource-exhausted', 'Rate limit exceeded. Try again in a minute.');
    }
    t.set(ref, { count: count + 1, windowStart: Math.floor(now / 60000) * 60000 }, { merge: true });
  });
}

function assertTxMemberAndSub(
  memSnap: DocSnapLike,
  pharmacySnap: DocSnapLike,
  caller: { uid?: string; email?: string | null; emailVerified?: boolean } | boolean | undefined
): {
  member: { role: 'owner'; email?: string; allowedBranchIds: null };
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
  return {
    member: { role: member.role, email: member.email, allowedBranchIds: null },
    pharmacy,
  };
}

// ============================================================================
// Schemas
// ============================================================================

export const SavePurchaseDraftSchema = z
  .object({
    pharmacyId: z.string().min(1),
    purchaseId: z.string().min(1).optional(),
    branchId: z.string().min(1).nullable().optional(),
    supplierId: z.string().min(1).nullable().optional(),
    supplierName: z.string().min(1).max(150),
    supplierGstin: z
      .string()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
      .nullable()
      .optional(),
    supplierInvoiceNo: z.string().min(1).max(80),
    purchaseDate: z.string().min(8).max(20),
    dueDate: z.string().max(20).nullable().optional(),
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    supplyType: z.enum(['intra_state', 'inter_state']).optional(),
    itcEligibility: z.enum(['eligible', 'ineligible', 'blocked_17_5', 'pending_gstr2b']).optional(),
    taxMode: z.enum(['exclusive', 'inclusive']).optional(),
    invoiceDiscountPaise: z.number().int().min(0).optional(),
    notes: z.string().max(500).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
    lines: z
      .array(
        z.object({
          productId: z.string().min(1),
          productNameSnapshot: z.string().max(200).optional(),
          batchNumber: z.string().min(1).max(64),
          mfgDate: z.string().max(32).nullable().optional(),
          expiryDate: z.string().min(8).max(32),
          quantity: z.number().int().positive(),
          freeQuantity: z.number().int().min(0).optional(),
          purchasePricePaise: z.number().int().nonnegative(),
          sellingPricePaise: z.number().int().nonnegative(),
          discountPaise: z.number().int().min(0).optional(),
          gstPercent: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18)]).optional(),
          taxMode: z.enum(['exclusive', 'inclusive']).optional(),
          packUnit: z.string().max(30).optional(),
          packQty: z.number().int().positive().optional(),
          unitsPerPackSnapshot: z.number().int().min(1).optional(),
          hsnCodeSnapshot: z.string().max(12).nullable().optional(),
          taxCategorySnapshot: z.enum(['taxable', 'exempt', 'nil_rated', 'non_gst']).optional(),
        })
      )
      .min(1)
      .max(200),
  })
  .strict();

export const UpsertBranchSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).optional(),
    name: z.string().min(2).max(100),
    code: z.string().min(2).max(16).regex(/^[A-Z0-9-]+$/i),
    addressLine: z.string().min(3).max(200),
    city: z.string().min(2).max(60),
    state: z.string().min(2).max(60),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Invalid 6-digit pincode'),
    phone: z.string().min(10).max(15),
    drugLicenceNo: z.string().max(60).nullable().optional(),
    gstin: z
      .string()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
      .nullable()
      .optional(),
    isDefault: z.boolean().default(false),
    status: z.enum(['active', 'inactive']).default('active'),
  })
  .strict();

export const InvoiceBrandingSchema = z
  .object({
    tagline: z.string().max(120).optional(),
    headerNote: z.string().max(240).optional(),
    footerNote: z.string().max(240).optional(),
    termsAndConditions: z.string().max(500).optional(),
    showGstin: z.boolean().optional(),
    showDrugLicence: z.boolean().optional(),
    defaultPrintFormat: z.enum(['a4', 'thermal80']).optional(),
  })
  .strict();

export const TaxClassificationRuleSchema = z
  .object({
    ruleId: z.string().min(1).max(64),
    name: z.string().min(2).max(120),
    hsnCode: z.string().regex(/^[0-9]{4,8}$/, 'HSN code must be 4 to 8 digits'),
    taxCategory: z.enum(['taxable', 'exempt', 'nil_rated', 'non_gst']),
    gstPercent: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18)]),
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    effectiveTo: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional(),
    isDefault: z.boolean().optional(),
    notes: z.string().max(240).nullable().optional(),
  })
  .strict()
  .refine((val) => val.taxCategory === 'taxable' || val.gstPercent === 0, {
    message: 'Exempt, nil-rated, or non-GST rules must have a 0% GST rate.',
  })
  .refine((val) => !val.effectiveTo || val.effectiveTo >= val.effectiveFrom, {
    message: 'Effective To date cannot precede Effective From date.',
  });

export const UpdatePharmacySettingsSchema = z
  .object({
    pharmacyId: z.string().min(1),
    invoicePrefix: z.string().regex(/^[A-Z]{2,6}$/).optional(),
    roundOffBill: z.boolean().optional(),
    requireScheduleHDetails: z.boolean().optional(),
    lowStockDefaultThreshold: z.number().int().min(0).max(10000).optional(),
    expiryAlertDays: z.number().int().min(7).max(365).optional(),
    enableBranches: z.boolean().optional(),
    defaultBranchId: z.string().min(1).nullable().optional(),
    retentionNote: z.string().max(500).optional(),
    invoiceBranding: InvoiceBrandingSchema.optional(),
    taxClassificationRules: z.array(TaxClassificationRuleSchema).max(50).optional(),
    defaultSupplyState: z.string().max(60).nullable().optional(),
    udhaarEnabled: z.boolean().optional(),
    allowNewCreditSales: z.boolean().optional(),
    defaultCreditLimitPaise: z.number().int().min(0).nullable().optional(),
    defaultCreditPeriodDays: z.number().int().min(0).max(365).nullable().optional(),
  })
  .strict();

export const UpsertCustomerSchema = z
  .object({
    pharmacyId: z.string().min(1),
    customerId: z.string().min(1).optional(),
    name: z.string().min(2).max(120),
    phone: z.string().min(7).max(20),
    email: z.string().email().nullable().optional(),
    address: z.string().max(250).nullable().optional(),
    gstin: z
      .string()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
      .nullable()
      .optional(),
    creditLimitPaise: z.number().int().min(0).nullable().optional(),
    udhaarEnabled: z.boolean().optional(),
    creditPeriodDays: z.number().int().min(0).max(365).nullable().optional(),
    notes: z.string().max(500).nullable().optional(),
    status: z.enum(['active', 'archived']).default('active'),
  })
  .strict();

export const RecordCustomerPaymentSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    customerId: z.string().min(1),
    saleId: z.string().min(1).nullable().optional(),
    selectedSaleIds: z.array(z.string().min(1)).max(100).optional(),
    allocationStrategy: z.enum(['fifo', 'selected_invoices']).optional(),
    paymentDate: z.string().max(20).nullable().optional(),
    amountPaise: z.number().int().positive(),
    paymentMode: z.enum(['cash', 'upi', 'card', 'bank_transfer']),
    referenceNo: z.string().max(80).nullable().optional(),
    notes: z.string().max(300).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const AdjustCustomerUdhaarSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    customerId: z.string().min(1),
    saleId: z.string().min(1).nullable().optional(),
    direction: z.enum(['debit', 'credit', 'reversal']),
    amountPaise: z.number().int().positive(),
    reason: z.string().min(3).max(300),
    referenceNumber: z.string().max(80).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const UpsertSupplierSchema = z
  .object({
    pharmacyId: z.string().min(1),
    supplierId: z.string().min(1).optional(),
    supplierCode: z.string().max(32).nullable().optional(),
    name: z.string().min(2).max(150),
    contactPerson: z.string().max(120).nullable().optional(),
    phone: z.string().max(20).nullable().optional(),
    email: z.string().email().nullable().optional(),
    address: z.string().max(250).nullable().optional(),
    gstin: z
      .string()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/)
      .nullable()
      .optional(),
    drugLicenceNo: z.string().max(60).nullable().optional(),
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
    leadTimeDays: z.number().int().min(1).max(180).optional(),
    openingBalancePaise: z.number().int().min(0).optional(),
    notes: z.string().max(500).nullable().optional(),
    status: z.enum(['active', 'archived']).default('active'),
  })
  .strict();

export const RecordSupplierPaymentSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    supplierId: z.string().min(1),
    purchaseId: z.string().min(1).nullable().optional(),
    paymentDate: z.string().max(20).nullable().optional(),
    amountPaise: z.number().int().positive(),
    paymentMode: z.enum(['cash', 'upi', 'card', 'bank_transfer']),
    referenceNo: z.string().max(80).nullable().optional(),
    notes: z.string().max(300).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const CreateReturnSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    type: z.enum(['sales_return', 'purchase_return']),
    referenceId: z.string().min(1),
    reason: z.string().min(3).max(240),
    refundMode: z.enum(['cash', 'upi', 'card', 'credit_adjustment']),
    idempotencyKey: z.string().min(8).max(128),
    lines: z
      .array(
        z.object({
          productId: z.string().min(1),
          batchId: z.string().min(1),
          quantity: z.number().int().positive(),
          unitPricePaise: z.number().int().nonnegative().optional(),
          disposition: z.enum(['restockable', 'quarantined', 'written_off']).optional(),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export const InspectSalesReturnSchema = z
  .object({
    pharmacyId: z.string().min(1),
    returnId: z.string().min(1),
    inspectionNotes: z.string().max(300).optional(),
    idempotencyKey: z.string().min(8).max(128),
    lineOutcomes: z
      .array(
        z.object({
          productId: z.string().min(1),
          batchId: z.string().min(1),
          outcome: z.enum(['restocked', 'quarantined', 'written_off']),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export const ParkHeldBillSchema = z
  .object({
    pharmacyId: z.string().min(1),
    heldBillId: z.string().min(1).optional(),
    branchId: z.string().min(1).nullable().optional(),
    label: z.string().min(1).max(80),
    customerId: z.string().min(1).nullable().optional(),
    customerName: z.string().max(120).nullable().optional(),
    customerPhone: z.string().max(20).nullable().optional(),
    discountPaise: z.number().int().min(0).default(0),
    notes: z.string().max(240).nullable().optional(),
    lines: z
      .array(
        z.object({
          productId: z.string().min(1),
          batchId: z.string().min(1),
          quantity: z.number().int().positive(),
          packUnit: z.string().max(30).optional(),
          packQty: z.number().int().positive().optional(),
        })
      )
      .min(1)
      .max(100),
  })
  .strict();

export const DeleteHeldBillSchema = z
  .object({
    pharmacyId: z.string().min(1),
    heldBillId: z.string().min(1),
  })
  .strict();

export const RecordOperatingExpenseSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expense date must be YYYY-MM-DD (IST)'),
    category: z.enum([
      'rent',
      'salaries',
      'utilities',
      'logistics',
      'maintenance',
      'software',
      'marketing',
      'misc',
    ]),
    description: z.string().min(2).max(200),
    vendorName: z.string().max(120).nullable().optional(),
    amountPaise: z.number().int().positive(),
    paymentMode: z.enum(['cash', 'upi', 'card', 'bank_transfer']),
    referenceNo: z.string().max(80).nullable().optional(),
    idempotencyKey: z.string().min(8).max(128),
  })
  .strict();

export const VoidOperatingExpenseSchema = z
  .object({
    pharmacyId: z.string().min(1),
    expenseId: z.string().min(1),
    voidReason: z.string().min(3).max(200),
  })
  .strict();

export const LogScanAuditEventSchema = z
  .object({
    pharmacyId: z.string().min(1),
    branchId: z.string().min(1).nullable().optional(),
    captureMethod: z.enum(['camera', 'image_upload', 'manual', 'wedge']),
    symbology: z.string().max(40).nullable().optional(),
    classification: z.enum([
      'traditional_barcode',
      'qr_text',
      'qr_url',
      'gs1_datamatrix',
      'gs1_digital_link',
      'unknown',
    ]),
    parserVersion: z.string().min(1).max(20),
    payloadHashSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i, 'Invalid SHA-256 payload digest'),
    sanitizedPreview: z.string().max(120),
    gtin: z.string().max(24).nullable().optional(),
    batchNumber: z.string().max(64).nullable().optional(),
    verificationStatus: z.enum([
      'decoded',
      'parsed',
      'catalogue_matched',
      'verification_unavailable',
      'verified_by_source',
      'mismatch',
      'invalid_or_unsupported',
    ]),
    verificationProvider: z.string().min(1).max(80),
    catalogueMatchOutcome: z.enum([
      'pharmacy_product',
      'starter_catalogue',
      'reference_250k',
      'external_db',
      'ocr_strip',
      'unmatched',
      'url_or_text',
    ]),
    staffDecision: z.enum([
      'confirmed',
      'linked_product',
      'linked_batch',
      'created_draft_purchase',
      'pos_added',
      'opened_url_external',
      'opened_url_blocked',
      'cancelled',
      'rejected',
    ]),
    productId: z.string().max(128).nullable().optional(),
    batchId: z.string().max(128).nullable().optional(),
    purchaseId: z.string().max(128).nullable().optional(),
    notes: z.string().max(240).nullable().optional(),
  })
  .strict();

// ============================================================================
// Pure Transaction Executors
// ============================================================================

export async function executeSavePurchaseDraftTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; purchaseId: string; poNumber: string; totalPaise: number }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = SavePurchaseDraftSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const purchaseRef = parsed.purchaseId
      ? store.collection('purchases').doc(parsed.purchaseId)
      : store.collection('purchases').doc();
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);

    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const existingPurSnap = parsed.purchaseId ? await tx.getDoc(purchaseRef) : null;
    const supplierSnap = parsed.supplierId
      ? await tx.getDoc(store.collection('suppliers').doc(parsed.supplierId))
      : null;

    const uniqueProductIds = Array.from(new Set(parsed.lines.map((l) => l.productId))).sort();
    const productMap = new Map<string, Record<string, any>>();
    for (const productId of uniqueProductIds) {
      const pSnap = await tx.getDoc(store.collection('products').doc(productId));
      if (pSnap.exists && pSnap.data()) {
        productMap.set(productId, pSnap.data()!);
      }
    }

    const { member, pharmacy } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    assertTxBranchAccess(member, parsed.branchId || null);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can manage purchases.');
    }

    const existingPur = existingPurSnap?.exists ? existingPurSnap.data()! : null;
    if (existingPur) {
      if (existingPur.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Purchase does not belong to this pharmacy.');
      }
      if (existingPur.status === 'posted') {
        throw new HttpsError('failed-precondition', 'Cannot edit an already posted purchase.');
      }
    }

    if (parsed.supplierId) {
      if (!supplierSnap?.exists || !supplierSnap.data()) {
        throw new HttpsError('not-found', 'Selected supplier not found.');
      }
      if (supplierSnap.data()!.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Supplier does not belong to this pharmacy.');
      }
      if (supplierSnap.data()!.status === 'archived') {
        throw new HttpsError(
          'failed-precondition',
          `Supplier ${supplierSnap.data()!.name} is archived.`
        );
      }
    }

    for (const line of parsed.lines) {
      const prod = productMap.get(line.productId);
      if (!prod) {
        throw new HttpsError('not-found', `Product ${line.productId} not found.`);
      }
      if (prod.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
      }
      if (prod.status === 'archived') {
        throw new HttpsError('failed-precondition', `Product ${prod.name} is archived.`);
      }
      const expTime = new Date(line.expiryDate).getTime();
      if (!Number.isFinite(expTime)) {
        throw new HttpsError('invalid-argument', `Invalid expiry date for batch ${line.batchNumber}.`);
      }
      const cleanMfg = line.mfgDate ? line.mfgDate.trim() : null;
      if (cleanMfg) {
        const mfgTime = new Date(cleanMfg).getTime();
        if (!Number.isFinite(mfgTime)) {
          throw new HttpsError('invalid-argument', `Invalid manufacturing date for batch ${line.batchNumber}.`);
        }
        if (mfgTime > expTime) {
          throw new HttpsError(
            'invalid-argument',
            `Manufacturing date cannot be after expiry date for batch ${line.batchNumber}.`
          );
        }
      }
    }

    const resolvedSupplierGstin =
      parsed.supplierGstin ?? (supplierSnap?.data()?.gstin || null);
    const supplyType: 'intra_state' | 'inter_state' = parsed.supplyType ?? 'intra_state';
    const headerTaxMode: 'exclusive' | 'inclusive' = parsed.taxMode ?? 'exclusive';

    const summary = computePurchaseSummaryServer({
      lines: parsed.lines.map((line) => ({
        quantity: line.quantity,
        freeQuantity: line.freeQuantity ?? 0,
        purchasePricePaise: line.purchasePricePaise,
        discountPaise: line.discountPaise ?? 0,
        gstPercent: line.gstPercent ?? 0,
        taxMode: line.taxMode ?? headerTaxMode,
      })),
      invoiceDiscountPaise: parsed.invoiceDiscountPaise ?? 0,
      supplyType,
      itcEligibility: parsed.itcEligibility,
      hasSupplierGstin: Boolean(resolvedSupplierGstin),
    });

    const sanitizedLines = parsed.lines.map((line, idx) => {
      const prod = productMap.get(line.productId)!;
      const calc = summary.lines[idx];
      return {
        productId: line.productId,
        productNameSnapshot: line.productNameSnapshot?.trim() || prod.name,
        batchNumber: line.batchNumber.trim(),
        mfgDate: line.mfgDate ? line.mfgDate.trim() : null,
        expiryDate: line.expiryDate,
        quantity: line.quantity,
        freeQuantity: calc.freeQuantity,
        purchasePricePaise: line.purchasePricePaise,
        sellingPricePaise: line.sellingPricePaise,
        discountPaise: calc.discountPaise,
        gstPercent: calc.gstPercent,
        taxMode: calc.taxMode,
        taxablePaise: calc.taxablePaise,
        gstPaise: calc.gstPaise,
        cgstPaise: calc.cgstPaise,
        sgstPaise: calc.sgstPaise,
        igstPaise: calc.igstPaise,
        effectiveUnitCostPaise: calc.effectiveUnitCostPaise,
        lineTotalPaise: calc.lineTotalPaise,
        ...(line.packUnit ? { packUnit: line.packUnit } : {}),
        ...(typeof line.packQty === 'number' ? { packQty: line.packQty } : {}),
        ...(typeof line.unitsPerPackSnapshot === 'number'
          ? { unitsPerPackSnapshot: line.unitsPerPackSnapshot }
          : {}),
        hsnCodeSnapshot: (line.hsnCodeSnapshot ?? prod.hsnCode ?? null) || null,
        taxCategorySnapshot:
          line.taxCategorySnapshot ??
          prod.taxCategory ??
          (calc.gstPercent === 0 ? 'exempt' : 'taxable'),
      };
    });

    const nowMs = store.nowMs();
    const nowFs = store.serverTimestamp();
    const idempotencyKey =
      parsed.idempotencyKey || existingPur?.idempotencyKey || crypto.randomUUID();

    let poNumber: string = existingPur?.poNumber || '';
    if (!poNumber) {
      const prefix = pharmacy.invoicePrefix || 'MZ';
      const finYear = getIndianFinancialYear(nowMs);
      const poSeq =
        typeof pharmacy.nextPurchaseOrderSeq === 'number' && pharmacy.nextPurchaseOrderSeq >= 1
          ? pharmacy.nextPurchaseOrderSeq
          : 1;
      poNumber = `${prefix}/PO/${finYear}/${poSeq.toString().padStart(5, '0')}`;
      tx.update(pharmacyRef, {
        nextPurchaseOrderSeq: poSeq + 1,
        updatedAt: nowFs,
      });
    }

    const resolvedTermsDays =
      parsed.paymentTermsDays ??
      (typeof supplierSnap?.data()?.paymentTermsDays === 'number'
        ? supplierSnap.data()!.paymentTermsDays
        : 0);
    const resolvedDueDate =
      parsed.dueDate?.trim() ||
      computeKolkataDueDateServer(parsed.purchaseDate, resolvedTermsDays, nowMs);

    tx.set(
      purchaseRef,
      {
        purchaseId: purchaseRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: parsed.branchId || null,
        supplierId: parsed.supplierId || null,
        supplierName: supplierSnap?.data()?.name || parsed.supplierName.trim(),
        supplierGstin: resolvedSupplierGstin,
        poNumber,
        grnNumber: null,
        supplierInvoiceNo: parsed.supplierInvoiceNo.trim(),
        purchaseDate: parsed.purchaseDate,
        dueDate: resolvedDueDate,
        paymentTermsDays: resolvedTermsDays,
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
        notes: parsed.notes?.trim() || null,
        status: 'draft',
        idempotencyKey,
        totalPaise: summary.totalPaise,
        lines: sanitizedLines,
        createdAt: existingPur ? existingPur.createdAt : nowFs,
        updatedAt: nowFs,
        createdByUid: existingPur ? existingPur.createdByUid : caller.uid,
      },
      { merge: true }
    );

    return {
      success: true,
      purchaseId: purchaseRef.id,
      poNumber,
      totalPaise: summary.totalPaise,
    };
  });
}

export async function executeUpsertBranchTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; branchId: string }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = UpsertBranchSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const branchRef = parsed.branchId
      ? store.collection('branches').doc(parsed.branchId)
      : store.collection('branches').doc();
    const existingBranchSnap = parsed.branchId ? await tx.getDoc(branchRef) : null;
    const otherBranchesSnap = parsed.isDefault
      ? await tx.getQuery(
          store.collection('branches').where('pharmacyId', '==', parsed.pharmacyId).limit(50)
        )
      : null;

    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only pharmacy owners can manage branches.');
    }

    if (existingBranchSnap?.exists && existingBranchSnap.data()) {
      if (existingBranchSnap.data()!.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Branch does not belong to this pharmacy.');
      }
    }

    const nowFs = store.serverTimestamp();
    if (parsed.isDefault && otherBranchesSnap) {
      for (const bDoc of otherBranchesSnap.docs) {
        if (bDoc.id !== branchRef.id && bDoc.data()?.isDefault) {
          tx.update(store.collection('branches').doc(bDoc.id), {
            isDefault: false,
            updatedAt: nowFs,
          });
        }
      }
    }

    tx.set(
      branchRef,
      {
        branchId: branchRef.id,
        pharmacyId: parsed.pharmacyId,
        name: parsed.name.trim(),
        code: parsed.code.trim().toUpperCase(),
        addressLine: parsed.addressLine.trim(),
        city: parsed.city.trim(),
        state: parsed.state.trim(),
        pincode: parsed.pincode,
        phone: parsed.phone.trim(),
        drugLicenceNo: parsed.drugLicenceNo || null,
        gstin: parsed.gstin || null,
        isDefault: parsed.isDefault,
        status: parsed.status,
        createdAt: existingBranchSnap?.exists ? existingBranchSnap.data()!.createdAt : nowFs,
        updatedAt: nowFs,
        createdByUid: existingBranchSnap?.exists
          ? existingBranchSnap.data()!.createdByUid
          : caller.uid,
      },
      { merge: true }
    );

    if (parsed.isDefault) {
      tx.set(
        store.collection('settings').doc(parsed.pharmacyId),
        {
          pharmacyId: parsed.pharmacyId,
          defaultBranchId: branchRef.id,
          enableBranches: true,
          updatedAt: nowFs,
          updatedByUid: caller.uid,
        },
        { merge: true }
      );
    }

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: parsed.branchId ? 'update_branch' : 'create_branch',
      entityType: 'branch',
      entityId: branchRef.id,
      createdAt: nowFs,
    });

    return { success: true, branchId: branchRef.id };
  });
}

export async function executeUpdatePharmacySettingsTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = UpdatePharmacySettingsSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const settingsRef = store.collection('settings').doc(parsed.pharmacyId);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const settingsSnap = await tx.getDoc(settingsRef);

    const { member, pharmacy } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only owners can update settings.');
    }

    const existingSettings = settingsSnap.exists ? settingsSnap.data() || {} : {};
    const nowFs = store.serverTimestamp();
    const nextUdhaarEnabled =
      parsed.udhaarEnabled ?? existingSettings.udhaarEnabled ?? pharmacy.udhaarEnabled ?? true;
    const nextAllowNewCreditSales =
      parsed.allowNewCreditSales ??
      existingSettings.allowNewCreditSales ??
      pharmacy.allowNewCreditSales ??
      true;

    const nextSettings = {
      pharmacyId: parsed.pharmacyId,
      invoicePrefix: parsed.invoicePrefix ?? existingSettings.invoicePrefix ?? pharmacy.invoicePrefix ?? 'MZ',
      roundOffBill: parsed.roundOffBill ?? existingSettings.roundOffBill ?? Boolean(pharmacy.roundOffBill),
      requireScheduleHDetails:
        parsed.requireScheduleHDetails ??
        existingSettings.requireScheduleHDetails ??
        Boolean(pharmacy.requireScheduleHDetails ?? true),
      lowStockDefaultThreshold:
        parsed.lowStockDefaultThreshold ?? existingSettings.lowStockDefaultThreshold ?? 10,
      expiryAlertDays: parsed.expiryAlertDays ?? existingSettings.expiryAlertDays ?? 90,
      enableBranches: parsed.enableBranches ?? existingSettings.enableBranches ?? false,
      defaultBranchId:
        parsed.defaultBranchId !== undefined
          ? parsed.defaultBranchId
          : (existingSettings.defaultBranchId ?? null),
      retentionNote: parsed.retentionNote ?? existingSettings.retentionNote ?? pharmacy.retentionNote ?? '',
      invoiceBranding: parsed.invoiceBranding
        ? { ...(existingSettings.invoiceBranding || pharmacy.invoiceBranding || {}), ...parsed.invoiceBranding }
        : (existingSettings.invoiceBranding ?? pharmacy.invoiceBranding ?? {}),
      taxClassificationRules:
        parsed.taxClassificationRules !== undefined
          ? parsed.taxClassificationRules
          : (existingSettings.taxClassificationRules ?? null),
      defaultSupplyState:
        parsed.defaultSupplyState !== undefined
          ? (parsed.defaultSupplyState?.trim() || null)
          : (existingSettings.defaultSupplyState ?? pharmacy.state ?? null),
      udhaarEnabled: nextUdhaarEnabled,
      allowNewCreditSales: nextUdhaarEnabled ? nextAllowNewCreditSales : false,
      defaultCreditLimitPaise:
        parsed.defaultCreditLimitPaise !== undefined
          ? parsed.defaultCreditLimitPaise
          : (existingSettings.defaultCreditLimitPaise ?? null),
      defaultCreditPeriodDays:
        parsed.defaultCreditPeriodDays !== undefined
          ? parsed.defaultCreditPeriodDays
          : (existingSettings.defaultCreditPeriodDays ?? 30),
      updatedAt: nowFs,
      updatedByUid: caller.uid,
    };

    tx.set(settingsRef, nextSettings, { merge: true });
    tx.update(pharmacyRef, {
      invoicePrefix: nextSettings.invoicePrefix,
      roundOffBill: nextSettings.roundOffBill,
      requireScheduleHDetails: nextSettings.requireScheduleHDetails,
      retentionNote: nextSettings.retentionNote,
      invoiceBranding: nextSettings.invoiceBranding,
      udhaarEnabled: nextSettings.udhaarEnabled,
      allowNewCreditSales: nextSettings.allowNewCreditSales,
      defaultCreditLimitPaise: nextSettings.defaultCreditLimitPaise,
      defaultCreditPeriodDays: nextSettings.defaultCreditPeriodDays,
      updatedAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'update_settings',
      entityType: 'settings',
      entityId: parsed.pharmacyId,
      createdAt: nowFs,
    });

    return { success: true };
  });
}

export async function executeUpsertCustomerTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; customerId: string; deduplicated?: boolean }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = UpsertCustomerSchema.parse(rawData);
  const normalisedPhone = normaliseIndianPhoneServer(parsed.phone);
  if (!normalisedPhone) {
    throw new HttpsError('invalid-argument', 'Enter a valid 10-digit Indian mobile number.');
  }

  return await store.runTransaction(async (tx) => {
    const customerRef = parsed.customerId
      ? store.collection('customers').doc(parsed.customerId)
      : store.collection('customers').doc();
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const existingSnap = parsed.customerId ? await tx.getDoc(customerRef) : null;
    const duplicatePhoneSnap = await tx.getQuery(
      store
        .collection('customers')
        .where('pharmacyId', '==', parsed.pharmacyId)
        .where('phone', '==', normalisedPhone)
        .limit(2)
    );

    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can manage customers.');
    }

    if (existingSnap?.exists && existingSnap.data()) {
      if (existingSnap.data()!.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Customer does not belong to this pharmacy.');
      }
    }

    const existing = existingSnap?.exists ? existingSnap.data()! : null;

    const matchingOther = duplicatePhoneSnap.docs.find((d) => d.id !== parsed.customerId);
    if (matchingOther) {
      if (!parsed.customerId) {
        return {
          success: true,
          customerId: matchingOther.id,
          deduplicated: true,
        };
      }
      throw new HttpsError(
        'failed-precondition',
        `Another customer (${matchingOther.data()?.name || normalisedPhone}) already uses this mobile number.`
      );
    }

    const nowFs = store.serverTimestamp();

    tx.set(
      customerRef,
      {
        customerId: customerRef.id,
        pharmacyId: parsed.pharmacyId,
        name: parsed.name.trim(),
        phone: normalisedPhone,
        email: parsed.email || null,
        address: parsed.address || null,
        gstin: parsed.gstin || null,
        creditLimitPaise:
          parsed.creditLimitPaise !== undefined
            ? parsed.creditLimitPaise
            : (existing?.creditLimitPaise ?? null),
        udhaarEnabled:
          parsed.udhaarEnabled !== undefined
            ? parsed.udhaarEnabled
            : (existing?.udhaarEnabled ?? true),
        creditPeriodDays:
          parsed.creditPeriodDays !== undefined
            ? parsed.creditPeriodDays
            : (existing?.creditPeriodDays ?? null),
        notes: parsed.notes || null,
        status: parsed.status,
        creditBalancePaise:
          typeof existing?.creditBalancePaise === 'number' ? existing.creditBalancePaise : 0,
        totalSpentPaise:
          typeof existing?.totalSpentPaise === 'number' ? existing.totalSpentPaise : 0,
        totalCreditSalesPaise:
          typeof existing?.totalCreditSalesPaise === 'number' ? existing.totalCreditSalesPaise : 0,
        totalRepaymentsPaise:
          typeof existing?.totalRepaymentsPaise === 'number' ? existing.totalRepaymentsPaise : 0,
        lastPaymentAt: existing?.lastPaymentAt ?? null,
        totalInvoicesCount:
          typeof existing?.totalInvoicesCount === 'number' ? existing.totalInvoicesCount : 0,
        lastPurchaseAt: existing?.lastPurchaseAt ?? null,
        createdAt: existing ? existing.createdAt : nowFs,
        updatedAt: nowFs,
        createdByUid: existing ? existing.createdByUid : caller.uid,
      },
      { merge: true }
    );

    return { success: true, customerId: customerRef.id };
  });
}

function getDocMillis(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val?.toMillis === 'function') {
    return val.toMillis();
  }
  if (typeof val?.seconds === 'number') {
    return val.seconds * 1000;
  }
  return 0;
}

export async function executeRecordCustomerPaymentTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  paymentId: string;
  receiptNumber: string;
  newCreditBalancePaise: number;
  allocations?: Array<{
    saleId: string;
    invoiceNumber: string;
    appliedPaise: number;
    remainingAfterPaise: number;
  }>;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = RecordCustomerPaymentSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_custpay_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const customerRef = store.collection('customers').doc(parsed.customerId);
    const customerSnap = await tx.getDoc(customerRef);
    const customerSalesSnap = await tx.getQuery(
      store
        .collection('sales')
        .where('pharmacyId', '==', parsed.pharmacyId)
        .where('customerId', '==', parsed.customerId)
        .limit(450)
    );
    if (customerSalesSnap.docs.length >= 450 && !parsed.saleId && (!parsed.selectedSaleIds || parsed.selectedSaleIds.length === 0)) {
      throw new HttpsError(
        'failed-precondition',
        'Customer has more than 450 invoices. Select specific invoices to allocate this payment safely.'
      );
    }
    const explicitSaleSnap =
      parsed.saleId &&
      !customerSalesSnap.docs.some((d) => d.id === parsed.saleId)
        ? await tx.getDoc(store.collection('sales').doc(parsed.saleId))
        : null;
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const { member, pharmacy } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can record customer payments.');
    }

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        paymentId: rec.paymentId,
        receiptNumber: rec.receiptNumber || '',
        newCreditBalancePaise: rec.newCreditBalancePaise ?? 0,
        allocations: Array.isArray(rec.allocations) ? rec.allocations : undefined,
        idempotentReplay: true,
      };
    }

    if (!customerSnap.exists || !customerSnap.data()) {
      throw new HttpsError('not-found', 'Customer not found.');
    }
    const customer = customerSnap.data()!;
    if (customer.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Customer does not belong to this pharmacy.');
    }

    const currentCredit =
      typeof customer.creditBalancePaise === 'number' ? customer.creditBalancePaise : 0;
    if (parsed.amountPaise > currentCredit) {
      throw new HttpsError(
        'failed-precondition',
        `Payment exceeds outstanding credit balance (${currentCredit} paise).`
      );
    }

    const candidateSalesMap = new Map<string, Record<string, any>>();
    for (const sDoc of customerSalesSnap.docs) {
      const d = sDoc.data();
      if (d) candidateSalesMap.set(sDoc.id, { ...d, _docId: sDoc.id });
    }
    if (explicitSaleSnap?.exists && explicitSaleSnap.data()) {
      const d = explicitSaleSnap.data()!;
      if (d.pharmacyId === parsed.pharmacyId && d.customerId === parsed.customerId) {
        candidateSalesMap.set(explicitSaleSnap.id, { ...d, _docId: explicitSaleSnap.id });
      }
    }

    const openCreditSales = Array.from(candidateSalesMap.values())
      .map((s) => {
        const creditDue = typeof s.creditDuePaise === 'number' ? s.creditDuePaise : 0;
        const creditPaid = typeof s.creditPaidPaise === 'number' ? s.creditPaidPaise : 0;
        const rem =
          typeof s.creditRemainingPaise === 'number'
            ? s.creditRemainingPaise
            : Math.max(0, creditDue - creditPaid);
        return { raw: s, saleId: String(s.saleId || s._docId), remaining: rem, paid: creditPaid, creditDue };
      })
      .filter((entry) => entry.raw.status !== 'cancelled' && entry.remaining > 0)
      .sort((a, b) => getDocMillis(a.raw.createdAt) - getDocMillis(b.raw.createdAt));

    const prioritySet = new Set<string>(
      [
        ...(Array.isArray(parsed.selectedSaleIds) ? parsed.selectedSaleIds : []),
        ...(parsed.saleId ? [parsed.saleId] : []),
      ].filter(Boolean)
    );
    const orderedCandidates =
      prioritySet.size > 0
        ? [
            ...openCreditSales.filter((e) => prioritySet.has(e.saleId) || prioritySet.has(String(e.raw._docId))),
            ...openCreditSales.filter((e) => !prioritySet.has(e.saleId) && !prioritySet.has(String(e.raw._docId))),
          ]
        : openCreditSales;

    let remainingToAllocate = parsed.amountPaise;
    const allocations: Array<{
      saleId: string;
      invoiceNumber: string;
      appliedPaise: number;
      remainingAfterPaise: number;
    }> = [];
    const salePatches: Array<{
      ref: ReturnType<TxStore['collection']>['doc'] extends (...a: any[]) => infer R ? R : any;
      nextCreditPaid: number;
      nextCreditRemaining: number;
      nextPaymentStatus: 'paid' | 'partial';
    }> = [];

    for (const candidate of orderedCandidates) {
      if (remainingToAllocate <= 0) break;
      const applied = Math.min(candidate.remaining, remainingToAllocate);
      if (applied <= 0) continue;
      const nextRemaining = candidate.remaining - applied;
      const nextPaid = candidate.paid + applied;
      allocations.push({
        saleId: candidate.saleId,
        invoiceNumber: String(candidate.raw.invoiceNumber || candidate.saleId),
        appliedPaise: applied,
        remainingAfterPaise: nextRemaining,
      });
      salePatches.push({
        ref: store.collection('sales').doc(String(candidate.raw._docId || candidate.saleId)),
        nextCreditPaid: nextPaid,
        nextCreditRemaining: nextRemaining,
        nextPaymentStatus: nextRemaining === 0 ? 'paid' : 'partial',
      });
      remainingToAllocate -= applied;
    }

    const newCreditBalancePaise = currentCredit - parsed.amountPaise;
    const prevTotalRepayments =
      typeof customer.totalRepaymentsPaise === 'number' ? customer.totalRepaymentsPaise : 0;
    const nowFs = store.serverTimestamp();
    const nowMs = store.nowMs();
    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    const seq = typeof pharmacy.nextReceiptSeq === 'number' && pharmacy.nextReceiptSeq >= 1
      ? pharmacy.nextReceiptSeq
      : 1;
    const receiptNumber = `${prefix}/RCPT/${finYear}/${seq.toString().padStart(5, '0')}`;
    const paymentDate = parsed.paymentDate?.trim() || getKolkataDateStr(nowMs);

    const paymentRef = store.collection('customerPayments').doc();
    const ledgerRef = store.collection('customerLedger').doc();

    tx.update(pharmacyRef, {
      nextReceiptSeq: seq + 1,
      updatedAt: nowFs,
    });

    for (const patch of salePatches) {
      tx.update(patch.ref, {
        creditPaidPaise: patch.nextCreditPaid,
        creditRemainingPaise: patch.nextCreditRemaining,
        paymentStatus: patch.nextPaymentStatus,
        ...(patch.nextCreditRemaining === 0 ? { creditSettledAt: nowFs } : {}),
        updatedAt: nowFs,
      });
    }

    tx.set(paymentRef, {
      paymentId: paymentRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      customerId: parsed.customerId,
      customerNameSnapshot: customer.name,
      saleId: parsed.saleId || (allocations[0]?.saleId ?? null),
      receiptNumber,
      paymentDate,
      amountPaise: parsed.amountPaise,
      paymentMode: parsed.paymentMode,
      referenceNo: parsed.referenceNo || null,
      notes: parsed.notes || null,
      allocations,
      settledFullDues: newCreditBalancePaise === 0,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.set(ledgerRef, {
      entryId: ledgerRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      customerId: parsed.customerId,
      entryType: 'payment',
      amountDeltaPaise: -parsed.amountPaise,
      balanceAfterPaise: newCreditBalancePaise,
      referenceType: 'customer_payment',
      referenceId: paymentRef.id,
      referenceNumber: receiptNumber,
      paymentMode: parsed.paymentMode,
      notes:
        parsed.notes ||
        (allocations.length > 0
          ? `Allocated to ${allocations.map((a) => a.invoiceNumber).join(', ')}`
          : parsed.referenceNo
            ? `Ref: ${parsed.referenceNo}`
            : null),
      createdAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.update(customerRef, {
      creditBalancePaise: newCreditBalancePaise,
      totalRepaymentsPaise: prevTotalRepayments + parsed.amountPaise,
      lastPaymentAt: nowFs,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'customer_payment',
      paymentId: paymentRef.id,
      receiptNumber,
      newCreditBalancePaise,
      allocations,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: newCreditBalancePaise === 0 ? 'clear_customer_udhaar_dues' : 'record_customer_payment',
      entityType: 'customerPayment',
      entityId: paymentRef.id,
      after: {
        receiptNumber,
        amountPaise: parsed.amountPaise,
        newCreditBalancePaise,
        allocations,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      paymentId: paymentRef.id,
      receiptNumber,
      newCreditBalancePaise,
      allocations,
    };
  });
}

export async function executeAdjustCustomerUdhaarTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  entryId: string;
  newCreditBalancePaise: number;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = AdjustCustomerUdhaarSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_udhaaradj_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const customerRef = store.collection('customers').doc(parsed.customerId);
    const customerSnap = await tx.getDoc(customerRef);
    const saleRef = parsed.saleId ? store.collection('sales').doc(parsed.saleId) : null;
    const saleSnap = saleRef ? await tx.getDoc(saleRef) : null;
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can adjust Udhaar balances.');
    }

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        entryId: rec.entryId,
        newCreditBalancePaise: rec.newCreditBalancePaise ?? 0,
        idempotentReplay: true,
      };
    }

    if (!customerSnap.exists || !customerSnap.data()) {
      throw new HttpsError('not-found', 'Customer not found.');
    }
    const customer = customerSnap.data()!;
    if (customer.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Customer does not belong to this pharmacy.');
    }

    const currentCredit =
      typeof customer.creditBalancePaise === 'number' ? customer.creditBalancePaise : 0;
    const increasesDebt = parsed.direction === 'debit' || parsed.direction === 'reversal';
    if (!increasesDebt && parsed.amountPaise > currentCredit) {
      throw new HttpsError(
        'failed-precondition',
        `Credit/waiver adjustment (${parsed.amountPaise} paise) cannot exceed outstanding Udhaar balance (${currentCredit} paise).`
      );
    }

    const amountDeltaPaise = increasesDebt ? parsed.amountPaise : -parsed.amountPaise;
    const newCreditBalancePaise = currentCredit + amountDeltaPaise;
    const nowFs = store.serverTimestamp();
    const ledgerRef = store.collection('customerLedger').doc();

    const entryType =
      parsed.direction === 'debit'
        ? 'adjustment_debit'
        : parsed.direction === 'reversal'
          ? 'payment_reversal'
          : 'adjustment_credit';

    if (saleRef && saleSnap?.exists && saleSnap.data()?.pharmacyId === parsed.pharmacyId) {
      const sData = saleSnap.data()!;
      const curSaleRem =
        typeof sData.creditRemainingPaise === 'number'
          ? sData.creditRemainingPaise
          : Math.max(0, (sData.creditDuePaise || 0) - (sData.creditPaidPaise || 0));
      const nextSaleRem = increasesDebt
        ? curSaleRem + parsed.amountPaise
        : Math.max(0, curSaleRem - parsed.amountPaise);
      tx.update(saleRef, {
        creditRemainingPaise: nextSaleRem,
        paymentStatus: nextSaleRem === 0 ? 'paid' : 'partial',
        ...(nextSaleRem === 0 ? { creditSettledAt: nowFs } : {}),
        updatedAt: nowFs,
      });
    }

    tx.set(ledgerRef, {
      entryId: ledgerRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      customerId: parsed.customerId,
      entryType,
      amountDeltaPaise,
      balanceAfterPaise: newCreditBalancePaise,
      referenceType: 'owner_adjustment',
      referenceId: parsed.saleId || ledgerRef.id,
      referenceNumber: parsed.referenceNumber?.trim() || 'UDHAAR-ADJ',
      paymentMode: null,
      notes: parsed.reason.trim(),
      createdAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.update(customerRef, {
      creditBalancePaise: newCreditBalancePaise,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'customer_udhaar_adjustment',
      entryId: ledgerRef.id,
      newCreditBalancePaise,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'adjust_customer_udhaar',
      entityType: 'customer',
      entityId: parsed.customerId,
      before: { creditBalancePaise: currentCredit },
      after: { creditBalancePaise: newCreditBalancePaise, entryType, amountDeltaPaise },
      reason: parsed.reason.trim(),
      createdAt: nowFs,
    });

    return {
      success: true,
      entryId: ledgerRef.id,
      newCreditBalancePaise,
    };
  });
}

function normaliseSupplierPhoneServer(phone: string | null | undefined): string | null {
  if (!phone || !phone.trim()) return null;
  const indian = normaliseIndianPhoneServer(phone);
  if (indian) return indian;
  const digits = phone.replace(/\D/g, '');
  if (digits.length >= 8 && digits.length <= 15) {
    return digits;
  }
  throw new HttpsError('invalid-argument', 'Enter a valid 10-digit Indian mobile or STD phone number.');
}

export async function executeUpsertSupplierTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; supplierId: string }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = UpsertSupplierSchema.parse(rawData);
  const normalisedPhone = normaliseSupplierPhoneServer(parsed.phone);
  const normalisedCode = normaliseSupplierCodeServer(parsed.supplierCode);
  const normalisedGstin = parsed.gstin ? parsed.gstin.trim().toUpperCase() : null;
  const canonicalNameKey = normaliseSupplierNameKeyServer(parsed.name);

  return await store.runTransaction(async (tx) => {
    const supplierRef = parsed.supplierId
      ? store.collection('suppliers').doc(parsed.supplierId)
      : store.collection('suppliers').doc();
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const existingSnap = parsed.supplierId ? await tx.getDoc(supplierRef) : null;
    const pharmacySuppliersSnap = await tx.getQuery(
      store.collection('suppliers').where('pharmacyId', '==', parsed.pharmacyId).limit(300)
    );

    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can manage suppliers.');
    }

    if (existingSnap?.exists && existingSnap.data()) {
      if (existingSnap.data()!.pharmacyId !== parsed.pharmacyId) {
        throw new HttpsError('permission-denied', 'Supplier does not belong to this pharmacy.');
      }
    }

    // Prevent duplicates & spelling-based fragmentation across code, GSTIN, phone, and canonical name
    for (const sDoc of pharmacySuppliersSnap.docs) {
      if (sDoc.id === supplierRef.id) continue;
      const other = sDoc.data();
      if (!other) continue;

      if (normalisedCode) {
        const otherCode = normaliseSupplierCodeServer(other.supplierCode);
        if (otherCode && otherCode === normalisedCode) {
          throw new HttpsError(
            'failed-precondition',
            `Duplicate supplier code "${normalisedCode}" already belongs to ${other.name}.`
          );
        }
      }
      if (normalisedGstin) {
        const otherGstin = typeof other.gstin === 'string' ? other.gstin.trim().toUpperCase() : null;
        if (otherGstin && otherGstin === normalisedGstin) {
          throw new HttpsError(
            'failed-precondition',
            `Duplicate GSTIN "${normalisedGstin}" is already registered for ${other.name}.`
          );
        }
      }
      if (normalisedPhone) {
        const otherPhone = other.phone ? normaliseIndianPhoneServer(other.phone) || String(other.phone).replace(/\D/g, '') : null;
        if (otherPhone && otherPhone === normalisedPhone) {
          throw new HttpsError(
            'failed-precondition',
            `Duplicate phone "${normalisedPhone}" already belongs to ${other.name}.`
          );
        }
      }
      if (canonicalNameKey) {
        const otherKey =
          typeof other.canonicalNameKey === 'string' && other.canonicalNameKey
            ? other.canonicalNameKey
            : normaliseSupplierNameKeyServer(String(other.name || ''));
        if (otherKey && otherKey === canonicalNameKey) {
          throw new HttpsError(
            'failed-precondition',
            `Supplier "${other.name}" already exists (normalized name match). Edit the existing supplier instead of creating a duplicate.`
          );
        }
      }
    }

    const existing = existingSnap?.exists ? existingSnap.data()! : null;
    const nowFs = store.serverTimestamp();
    const openingBalancePaise = existing
      ? (typeof existing.openingBalancePaise === 'number' ? existing.openingBalancePaise : 0)
      : (parsed.openingBalancePaise ?? 0);
    const initialPayablePaise = existing
      ? (typeof existing.payableBalancePaise === 'number' ? existing.payableBalancePaise : 0)
      : openingBalancePaise;

    tx.set(
      supplierRef,
      {
        supplierId: supplierRef.id,
        pharmacyId: parsed.pharmacyId,
        supplierCode: normalisedCode,
        name: parsed.name.trim(),
        canonicalNameKey,
        contactPerson: parsed.contactPerson?.trim() || null,
        phone: normalisedPhone,
        email: parsed.email || null,
        address: parsed.address?.trim() || null,
        gstin: normalisedGstin,
        drugLicenceNo: parsed.drugLicenceNo?.trim() || null,
        paymentTermsDays:
          parsed.paymentTermsDays !== undefined
            ? parsed.paymentTermsDays
            : (typeof existing?.paymentTermsDays === 'number' ? existing.paymentTermsDays : 30),
        leadTimeDays:
          parsed.leadTimeDays !== undefined
            ? parsed.leadTimeDays
            : (typeof existing?.leadTimeDays === 'number' ? existing.leadTimeDays : null),
        openingBalancePaise,
        notes: parsed.notes?.trim() || null,
        status: parsed.status,
        payableBalancePaise: initialPayablePaise,
        totalPurchasedPaise:
          typeof existing?.totalPurchasedPaise === 'number' ? existing.totalPurchasedPaise : 0,
        totalReturnedPaise:
          typeof existing?.totalReturnedPaise === 'number' ? existing.totalReturnedPaise : 0,
        totalPaidPaise:
          typeof existing?.totalPaidPaise === 'number' ? existing.totalPaidPaise : 0,
        lastPurchaseAt: existing?.lastPurchaseAt ?? null,
        createdAt: existing ? existing.createdAt : nowFs,
        updatedAt: nowFs,
        createdByUid: existing ? existing.createdByUid : caller.uid,
      },
      { merge: true }
    );

    if (!existing && openingBalancePaise > 0) {
      const ledgerRef = store.collection('supplierLedger').doc();
      tx.set(ledgerRef, {
        entryId: ledgerRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: null,
        supplierId: supplierRef.id,
        entryType: 'opening_balance',
        amountDeltaPaise: openingBalancePaise,
        balanceAfterPaise: openingBalancePaise,
        referenceType: 'supplier_opening',
        referenceId: supplierRef.id,
        referenceNumber: normalisedCode || supplierRef.id,
        invoiceNumber: null,
        dueDate: null,
        paymentMode: null,
        notes: 'Opening payable balance',
        createdAt: nowFs,
        createdByUid: caller.uid,
      });
    }

    return { success: true, supplierId: supplierRef.id };
  });
}

export async function executeRecordSupplierPaymentTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  paymentId: string;
  voucherNumber: string;
  newPayableBalancePaise: number;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = RecordSupplierPaymentSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_suppay_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const supplierRef = store.collection('suppliers').doc(parsed.supplierId);
    const supplierSnap = await tx.getDoc(supplierRef);
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const { member, pharmacy } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can record supplier payments.');
    }

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        paymentId: rec.paymentId,
        voucherNumber: rec.voucherNumber || '',
        newPayableBalancePaise: rec.newPayableBalancePaise ?? 0,
        idempotentReplay: true,
      };
    }

    if (!supplierSnap.exists || !supplierSnap.data()) {
      throw new HttpsError('not-found', 'Supplier not found.');
    }
    const supplier = supplierSnap.data()!;
    if (supplier.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Supplier does not belong to this pharmacy.');
    }

    const currentPayable =
      typeof supplier.payableBalancePaise === 'number' ? supplier.payableBalancePaise : 0;
    if (parsed.amountPaise > currentPayable) {
      throw new HttpsError(
        'failed-precondition',
        `Payment exceeds outstanding supplier payable (${currentPayable} paise).`
      );
    }

    const newPayableBalancePaise = currentPayable - parsed.amountPaise;
    const prevTotalPaid = typeof supplier.totalPaidPaise === 'number' ? supplier.totalPaidPaise : 0;
    const nowFs = store.serverTimestamp();
    const nowMs = store.nowMs();
    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    const paySeq =
      typeof pharmacy.nextSupplierPaymentSeq === 'number' && pharmacy.nextSupplierPaymentSeq >= 1
        ? pharmacy.nextSupplierPaymentSeq
        : 1;
    const voucherNumber = `${prefix}/PAY/${finYear}/${paySeq.toString().padStart(5, '0')}`;
    const paymentDate = parsed.paymentDate?.trim() || getKolkataDateStr(nowMs);

    const paymentRef = store.collection('supplierPayments').doc();
    const ledgerRef = store.collection('supplierLedger').doc();

    tx.update(pharmacyRef, {
      nextSupplierPaymentSeq: paySeq + 1,
      updatedAt: nowFs,
    });

    tx.set(paymentRef, {
      paymentId: paymentRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      supplierId: parsed.supplierId,
      supplierNameSnapshot: supplier.name,
      purchaseId: parsed.purchaseId || null,
      voucherNumber,
      paymentDate,
      amountPaise: parsed.amountPaise,
      paymentMode: parsed.paymentMode,
      referenceNo: parsed.referenceNo || null,
      notes: parsed.notes || null,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.set(ledgerRef, {
      entryId: ledgerRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      supplierId: parsed.supplierId,
      entryType: 'payment',
      amountDeltaPaise: -parsed.amountPaise,
      balanceAfterPaise: newPayableBalancePaise,
      referenceType: 'supplier_payment',
      referenceId: paymentRef.id,
      referenceNumber: voucherNumber,
      invoiceNumber: null,
      dueDate: null,
      paymentMode: parsed.paymentMode,
      notes: parsed.notes || (parsed.referenceNo ? `Ref: ${parsed.referenceNo}` : null),
      createdAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.update(supplierRef, {
      payableBalancePaise: newPayableBalancePaise,
      totalPaidPaise: prevTotalPaid + parsed.amountPaise,
      updatedAt: nowFs,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'supplier_payment',
      paymentId: paymentRef.id,
      voucherNumber,
      newPayableBalancePaise,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'record_supplier_payment',
      entityType: 'supplierPayment',
      entityId: paymentRef.id,
      after: { voucherNumber, amountPaise: parsed.amountPaise },
      createdAt: nowFs,
    });

    return {
      success: true,
      paymentId: paymentRef.id,
      voucherNumber,
      newPayableBalancePaise,
    };
  });
}

export async function executeCreateReturnTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  returnId: string;
  creditNoteNumber?: string | null;
  debitNoteNumber?: string | null;
  totalPaise: number;
  inspectionStatus?: 'pending' | 'inspected';
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = CreateReturnSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_return_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    // ── PHASE 1: ALL READS BEFORE ANY WRITES ─────────────────────────────────
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const refCol = parsed.type === 'sales_return' ? 'sales' : 'purchases';
    const refDocSnap = await tx.getDoc(store.collection(refCol).doc(parsed.referenceId));
    const refData = refDocSnap.exists ? refDocSnap.data() : null;

    const priorReturnsSnap = await tx.getQuery(
      store
        .collection('returns')
        .where('pharmacyId', '==', parsed.pharmacyId)
        .where('referenceId', '==', parsed.referenceId)
        .limit(450)
    );
    if (priorReturnsSnap.docs.length >= 450) {
      throw new HttpsError(
        'failed-precondition',
        'Return history limit reached for this invoice. Contact support before creating another return.'
      );
    }

    const partyCol = parsed.type === 'sales_return' ? 'customers' : 'suppliers';
    const partyId =
      parsed.type === 'sales_return'
        ? (typeof refData?.customerId === 'string' && refData.customerId ? refData.customerId : null)
        : (typeof refData?.supplierId === 'string' && refData.supplierId ? refData.supplierId : null);
    const partyRef = partyId ? store.collection(partyCol).doc(partyId) : null;
    const partySnap = partyRef ? await tx.getDoc(partyRef) : null;

    const uniqueProductIds = Array.from(new Set(parsed.lines.map((l) => l.productId))).sort();
    const uniqueBatchIds = Array.from(new Set(parsed.lines.map((l) => l.batchId))).sort();

    const productMap = new Map<string, Record<string, any>>();
    for (const pId of uniqueProductIds) {
      const pSnap = await tx.getDoc(store.collection('products').doc(pId));
      if (pSnap.exists && pSnap.data()) {
        productMap.set(pId, pSnap.data()!);
      } else {
        const giSnap = await tx.getDoc(store.collection('generalItems').doc(pId));
        if (giSnap.exists && giSnap.data()) {
          const giData = giSnap.data()!;
          productMap.set(pId, {
            ...giData,
            name: giData.name,
            gstPercent: giData.gstPercent ?? 0,
            isGeneralItem: true,
          });
        }
      }
    }

    const batchMap = new Map<string, Record<string, any>>();
    for (const bId of uniqueBatchIds) {
      if (bId.startsWith('GI_')) {
        const giId = bId.slice(3);
        const giSnap = await tx.getDoc(store.collection('generalItems').doc(giId));
        if (giSnap.exists && giSnap.data()) {
          const giData = giSnap.data()!;
          batchMap.set(bId, {
            batchId: bId,
            pharmacyId: giData.pharmacyId,
            productId: giId,
            batchNumber: 'GENERAL',
            quantityOnHand: typeof giData.currentStockQty === 'number' ? giData.currentStockQty : 0,
            status: giData.status || 'active',
            isGeneralItem: true,
          });
        }
      } else {
        const bSnap = await tx.getDoc(store.collection('batches').doc(bId));
        if (bSnap.exists && bSnap.data()) {
          batchMap.set(bId, bSnap.data()!);
        }
      }
    }

    // ── PHASE 2: VALIDATION & AGGREGATION ────────────────────────────────────
    const { member, pharmacy } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only the Pharmacy Owner can process returns.');
    }

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        returnId: rec.returnId,
        creditNoteNumber: rec.creditNoteNumber || null,
        debitNoteNumber: rec.debitNoteNumber || null,
        totalPaise: rec.totalPaise ?? 0,
        inspectionStatus: rec.inspectionStatus || 'pending',
        idempotentReplay: true,
      };
    }

    if (!refDocSnap.exists || !refData) {
      throw new HttpsError(
        'not-found',
        parsed.type === 'sales_return' ? 'Referenced sale not found.' : 'Referenced purchase not found.'
      );
    }
    if (refData.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Referenced document does not belong to this pharmacy.');
    }
    if (parsed.type === 'sales_return' && refData.status !== 'completed') {
      throw new HttpsError('failed-precondition', 'Returns can only be recorded against completed sales.');
    }
    if (parsed.type === 'purchase_return' && refData.status !== 'posted') {
      throw new HttpsError('failed-precondition', 'Returns can only be recorded against posted purchases.');
    }

    const priorReturnedByKey = new Map<
      string,
      { qty: number; amountPaise: number; taxPaise: number; itcPaise: number }
    >();
    const priorPurchaseReturnByBatch = new Map<
      string,
      { qty: number; amountPaise: number; taxPaise: number; itcPaise: number }
    >();
    for (const doc of priorReturnsSnap.docs) {
      const rData = doc.data();
      if (!rData || rData.type !== parsed.type) continue;
      const lines = Array.isArray(rData.lines) ? rData.lines : [];
      for (const rl of lines) {
        const key = `${rl.productId}::${rl.batchId}`;
        const prev = priorReturnedByKey.get(key) || {
          qty: 0,
          amountPaise: 0,
          taxPaise: 0,
          itcPaise: 0,
        };
        priorReturnedByKey.set(key, {
          qty: prev.qty + (Number(rl.quantity) || 0),
          amountPaise: prev.amountPaise + (Number(rl.lineTotalPaise) || 0),
          taxPaise: prev.taxPaise + (Number(rl.taxAdjustedPaise) || 0),
          itcPaise: prev.itcPaise + (Number(rl.itcReversalPaise) || 0),
        });

        const normBatch = String(rl.batchNumberSnapshot || rl.batchId || '').trim().toUpperCase();
        const bKey = `${rl.productId}::${normBatch}`;
        const prevB = priorPurchaseReturnByBatch.get(bKey) || {
          qty: 0,
          amountPaise: 0,
          taxPaise: 0,
          itcPaise: 0,
        };
        priorPurchaseReturnByBatch.set(bKey, {
          qty: prevB.qty + (Number(rl.quantity) || 0),
          amountPaise: prevB.amountPaise + (Number(rl.lineTotalPaise) || 0),
          taxPaise: prevB.taxPaise + (Number(rl.taxAdjustedPaise) || 0),
          itcPaise: prevB.itcPaise + (Number(rl.itcReversalPaise) || 0),
        });
      }
    }

    const nowMs = store.nowMs();
    const nowFs = store.serverTimestamp();
    const qtyByBatch = new Map<string, number>();
    let totalPaise = 0;
    let totalTaxAdjustedPaise = 0;
    let totalItcReversalPaise = 0;
    let totalDiscountAdjustedPaise = 0;

    let finalLines: Array<Record<string, any>>;

    if (parsed.type === 'sales_return') {
      const saleLines: Array<Record<string, any>> = Array.isArray(refData.lines) ? refData.lines : [];
      if (saleLines.length === 0) {
        throw new HttpsError('failed-precondition', 'Original invoice has no line items.');
      }
      const saleLineByKey = new Map<string, Record<string, any>>();
      for (const sl of saleLines) {
        saleLineByKey.set(`${sl.productId}::${sl.batchId}`, sl);
      }

      const seenLineKeys = new Set<string>();
      finalLines = parsed.lines.map((line) => {
        const key = `${line.productId}::${line.batchId}`;
        if (seenLineKeys.has(key)) {
          throw new HttpsError('invalid-argument', 'Duplicate product/batch line in return.');
        }
        seenLineKeys.add(key);

        const prod = productMap.get(line.productId);
        if (!prod) throw new HttpsError('not-found', `Product ${line.productId} not found.`);
        if (prod.pharmacyId !== parsed.pharmacyId) {
          throw new HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
        }

        const batch = batchMap.get(line.batchId);
        if (!batch) throw new HttpsError('not-found', `Batch ${line.batchId} not found.`);
        if (batch.pharmacyId !== parsed.pharmacyId || batch.productId !== line.productId) {
          throw new HttpsError('permission-denied', 'Batch does not match product or pharmacy.');
        }

        const soldLine = saleLineByKey.get(key);
        if (!soldLine) {
          throw new HttpsError(
            'failed-precondition',
            `${prod.name} (batch ${batch.batchNumber}) was not part of this invoice.`
          );
        }

        const soldQty = Number(soldLine.quantity || 0);
        const prior = priorReturnedByKey.get(key) || {
          qty: 0,
          amountPaise: 0,
          taxPaise: 0,
          itcPaise: 0,
        };
        const remainingQty = Math.max(0, soldQty - prior.qty);
        if (line.quantity > remainingQty) {
          throw new HttpsError(
            'failed-precondition',
            `Cannot return ${line.quantity} unit(s) of ${prod.name}; only ${remainingQty} remain returnable.`
          );
        }

        const soldLineTotal = assertSafeNonNegInt(
          soldLine.lineTotalPaise,
          `soldLine.lineTotalPaise for ${prod.name}`
        );
        const soldUnitPrice = assertSafeNonNegInt(
          soldLine.unitPricePaise,
          `soldLine.unitPricePaise for ${prod.name}`
        );
        const remainingAmountCap = Math.max(0, soldLineTotal - prior.amountPaise);
        const rawProrated = roundHalfUpDiv(soldLineTotal * line.quantity, soldQty);
        const lineTotalPaise =
          line.quantity === remainingQty
            ? remainingAmountCap
            : Math.min(remainingAmountCap, rawProrated);

        const gstPercent =
          typeof soldLine.gstPercent === 'number' ? soldLine.gstPercent : Number(prod.gstPercent || 0);
        const taxAdjustedPaise = computeGstPaise(lineTotalPaise, gstPercent).gstPaise;
        const discountAdjustedPaise = Math.max(0, soldUnitPrice * line.quantity - lineTotalPaise);

        totalPaise += lineTotalPaise;
        totalTaxAdjustedPaise += taxAdjustedPaise;
        totalDiscountAdjustedPaise += discountAdjustedPaise;

        return {
          productId: line.productId,
          productNameSnapshot: prod.name,
          batchId: line.batchId,
          batchNumberSnapshot: batch.batchNumber,
          quantity: line.quantity,
          unitPricePaise: soldUnitPrice,
          lineTotalPaise,
          gstPercent,
          taxAdjustedPaise,
          discountAdjustedPaise,
          disposition: line.disposition ?? 'restockable',
          inspectionOutcome: 'pending',
        };
      });

      if (parsed.refundMode === 'credit_adjustment') {
        if (!partyRef || !partySnap?.exists || partySnap.data()?.pharmacyId !== parsed.pharmacyId) {
          throw new HttpsError(
            'failed-precondition',
            'Credit adjustment refund requires a linked active customer.'
          );
        }
        const curCredit =
          typeof partySnap.data()!.creditBalancePaise === 'number'
            ? partySnap.data()!.creditBalancePaise
            : 0;
        const invoiceRemaining = typeof refData.creditRemainingPaise === 'number'
          ? refData.creditRemainingPaise
          : refData.paymentStatus === 'paid' ? 0
            : Math.max(0, Number(refData.creditDuePaise ?? 0) - Number(refData.creditPaidPaise ?? 0));
        if (!Number.isSafeInteger(invoiceRemaining) || totalPaise > invoiceRemaining) {
          throw new HttpsError('failed-precondition', 'Credit adjustment exceeds this invoice’s outstanding balance. Review the refund method.');
        }
        if (totalPaise > curCredit) {
          throw new HttpsError(
            'failed-precondition',
            `Credit adjustment (${totalPaise} paise) exceeds customer outstanding credit (${curCredit} paise).`
          );
        }
      }
    } else {
      // Purchase Return & Debit Note
      const purchaseLines: Array<Record<string, any>> = Array.isArray(refData.lines)
        ? refData.lines
        : [];
      const origByProdBatch = new Map<
        string,
        {
          physicalQty: number;
          lineTotalPaise: number;
          gstPaise: number;
          gstPercent: number;
        }
      >();
      for (const pl of purchaseLines) {
        const normBatch = String(pl.batchNumber || '').trim().toUpperCase();
        const k = `${pl.productId}::${normBatch}`;
        const phys = Number(pl.quantity || 0) + Number(pl.freeQuantity || 0);
        const lineTot = Number(pl.lineTotalPaise || 0);
        const lineGst = Number(pl.gstPaise || 0);
        const prev = origByProdBatch.get(k);
        if (prev) {
          prev.physicalQty += phys;
          prev.lineTotalPaise += lineTot;
          prev.gstPaise += lineGst;
        } else {
          origByProdBatch.set(k, {
            physicalQty: phys,
            lineTotalPaise: lineTot,
            gstPaise: lineGst,
            gstPercent: Number(pl.gstPercent || 0),
          });
        }
      }

      const itcEligibleOnPurchase = refData.itcEligibility === 'eligible';
      const seenBatchIds = new Set<string>();

      finalLines = parsed.lines.map((line) => {
        if (seenBatchIds.has(line.batchId)) {
          throw new HttpsError('invalid-argument', 'Duplicate batch line in purchase return.');
        }
        seenBatchIds.add(line.batchId);

        const prod = productMap.get(line.productId);
        if (!prod) {
          throw new HttpsError('not-found', `Product ${line.productId} not found.`);
        }
        if (prod.pharmacyId !== parsed.pharmacyId) {
          throw new HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
        }

        const batch = batchMap.get(line.batchId);
        if (!batch) {
          throw new HttpsError('not-found', `Batch ${line.batchId} not found.`);
        }
        if (batch.pharmacyId !== parsed.pharmacyId || batch.productId !== line.productId) {
          throw new HttpsError('permission-denied', 'Batch does not match product or pharmacy.');
        }
        if (batch.status !== 'active') {
          throw new HttpsError(
            'failed-precondition',
            `Batch ${batch.batchNumber} is ${batch.status} and cannot accept return movement.`
          );
        }

        qtyByBatch.set(line.batchId, (qtyByBatch.get(line.batchId) || 0) + line.quantity);

        const normBatch = String(batch.batchNumber || '').trim().toUpperCase();
        const k = `${line.productId}::${normBatch}`;

        let unitPrice: number;
        let lineTotalPaise: number;
        let gstPercent = Number(prod.gstPercent || 0);
        let taxAdjustedPaise = 0;
        let itcReversalPaise = 0;

        if (purchaseLines.length > 0) {
          const orig = origByProdBatch.get(k);
          if (!orig) {
            throw new HttpsError(
              'failed-precondition',
              `${prod.name} (batch ${batch.batchNumber}) was not part of this purchase invoice.`
            );
          }
          const prior = priorPurchaseReturnByBatch.get(k) || {
            qty: 0,
            amountPaise: 0,
            taxPaise: 0,
            itcPaise: 0,
          };
          const remainingReturnable = Math.max(0, orig.physicalQty - prior.qty);
          if (line.quantity > remainingReturnable) {
            throw new HttpsError(
              'failed-precondition',
              `Cannot return ${line.quantity} unit(s) of ${prod.name}; only ${remainingReturnable} remain returnable.`
            );
          }
          gstPercent = orig.gstPercent;
          const remainingAmountCap = Math.max(0, orig.lineTotalPaise - prior.amountPaise);
          const remainingTaxCap = Math.max(0, orig.gstPaise - prior.taxPaise);
          const isFinalReturn = line.quantity === remainingReturnable;

          if (line.unitPricePaise !== undefined) {
            unitPrice = assertSafeNonNegInt(line.unitPricePaise, 'unitPricePaise');
            lineTotalPaise = Math.min(remainingAmountCap, line.quantity * unitPrice);
          } else {
            const rawAmt = roundHalfUpDiv(orig.lineTotalPaise * line.quantity, orig.physicalQty);
            lineTotalPaise = isFinalReturn ? remainingAmountCap : Math.min(remainingAmountCap, rawAmt);
            unitPrice = roundHalfUpDiv(lineTotalPaise, line.quantity);
          }

          const rawTax = roundHalfUpDiv(orig.gstPaise * line.quantity, orig.physicalQty);
          taxAdjustedPaise = isFinalReturn ? remainingTaxCap : Math.min(remainingTaxCap, rawTax);
          itcReversalPaise = itcEligibleOnPurchase ? taxAdjustedPaise : 0;
        } else {
          unitPrice = line.unitPricePaise ?? batch.purchasePricePaise;
          assertSafeNonNegInt(unitPrice, 'unitPricePaise');
          lineTotalPaise = line.quantity * unitPrice;
        }

        assertSafeNonNegInt(lineTotalPaise, 'return lineTotalPaise');
        totalPaise += lineTotalPaise;
        totalTaxAdjustedPaise += taxAdjustedPaise;
        totalItcReversalPaise += itcReversalPaise;
        assertSafeNonNegInt(totalPaise, 'return totalPaise');

        return {
          productId: line.productId,
          productNameSnapshot: prod.name,
          batchId: line.batchId,
          batchNumberSnapshot: batch.batchNumber,
          quantity: line.quantity,
          unitPricePaise: unitPrice,
          lineTotalPaise,
          gstPercent,
          taxAdjustedPaise,
          itcReversalPaise,
        };
      });

      for (const [batchId, qtyOut] of qtyByBatch.entries()) {
        const batch = batchMap.get(batchId)!;
        const onHand = typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0;
        if (onHand < qtyOut) {
          throw new HttpsError(
            'failed-precondition',
            `Insufficient stock in batch ${batch.batchNumber} for purchase return (${onHand} available).`
          );
        }
      }

      if (parsed.refundMode === 'credit_adjustment' && partyRef && partySnap?.exists) {
        const curPayable =
          typeof partySnap.data()!.payableBalancePaise === 'number'
            ? partySnap.data()!.payableBalancePaise
            : 0;
        if (totalPaise > curPayable) {
          throw new HttpsError(
            'failed-precondition',
            `Debit note (${totalPaise} paise) exceeds outstanding supplier payable (${curPayable} paise). Choose Cash/UPI/Card refund for an already settled invoice.`
          );
        }
      }
    }

    // ── PHASE 3: ATOMIC WRITES ───────────────────────────────────────────────
    const returnRef = store.collection('returns').doc();
    let creditNoteNumber: string | null = null;
    let debitNoteNumber: string | null = null;

    if (parsed.type === 'sales_return') {
      const prefix = pharmacy.invoicePrefix || 'MZ';
      const finYear = getIndianFinancialYear(nowMs);
      const cnSeq =
        typeof pharmacy.nextCreditNoteSeq === 'number' && pharmacy.nextCreditNoteSeq >= 1
          ? pharmacy.nextCreditNoteSeq
          : 1;
      creditNoteNumber = `${prefix}/CN/${finYear}/${cnSeq.toString().padStart(5, '0')}`;
      tx.update(pharmacyRef, {
        nextCreditNoteSeq: cnSeq + 1,
        updatedAt: nowFs,
      });

      // CRITICAL COMPLIANCE GUARDRAIL:
      // Returned items from sales NEVER immediately re-enter saleable batch.quantityOnHand.
      // They await explicit owner/pharmacist inspection in executeInspectSalesReturnTx.
    } else {
      const prefix = pharmacy.invoicePrefix || 'MZ';
      const finYear = getIndianFinancialYear(nowMs);
      const dnSeq =
        typeof pharmacy.nextDebitNoteSeq === 'number' && pharmacy.nextDebitNoteSeq >= 1
          ? pharmacy.nextDebitNoteSeq
          : 1;
      debitNoteNumber = `${prefix}/DN/${finYear}/${dnSeq.toString().padStart(5, '0')}`;
      tx.update(pharmacyRef, {
        nextDebitNoteSeq: dnSeq + 1,
        updatedAt: nowFs,
      });

      const runningBalances = new Map<string, number>();
      for (const [batchId, deltaMag] of qtyByBatch.entries()) {
        const batch = batchMap.get(batchId)!;
        const startQ = typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0;
        runningBalances.set(batchId, startQ);
        tx.update(store.collection('batches').doc(batchId), {
          quantityOnHand: startQ - deltaMag,
          updatedAt: nowFs,
        });
      }

      for (const line of finalLines) {
        const prevBal = runningBalances.get(line.batchId)!;
        const balAfter = prevBal - line.quantity;
        runningBalances.set(line.batchId, balAfter);

        const mRef = store.collection('stockMovements').doc();
        tx.set(mRef, {
          id: mRef.id,
          pharmacyId: parsed.pharmacyId,
          branchId: parsed.branchId || refData.branchId || null,
          batchId: line.batchId,
          productId: line.productId,
          type: 'purchase_return_out',
          quantityDelta: -line.quantity,
          balanceAfter: balAfter,
          referenceType: parsed.type,
          referenceId: returnRef.id,
          reason: parsed.reason.trim(),
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      }
    }

    let saleUpdatedForReturn = false;
    if (
      partyRef &&
      partySnap?.exists &&
      partySnap.data()?.pharmacyId === parsed.pharmacyId
    ) {
      const pData = partySnap.data()!;
      if (parsed.type === 'sales_return' && parsed.refundMode === 'credit_adjustment') {
        const curCredit = typeof pData.creditBalancePaise === 'number' ? pData.creditBalancePaise : 0;
        const nextCredit = Math.max(0, curCredit - totalPaise);
        tx.update(partyRef, {
          creditBalancePaise: nextCredit,
          updatedAt: nowFs,
        });

        const curSaleRem =
          typeof refData.creditRemainingPaise === 'number'
            ? refData.creditRemainingPaise
            : Math.max(0, (refData.creditDuePaise || 0) - (refData.creditPaidPaise || 0));
        if (curSaleRem > 0) {
          const appliedToSale = Math.min(curSaleRem, totalPaise);
          const nextSaleRem = curSaleRem - appliedToSale;
          tx.update(store.collection('sales').doc(parsed.referenceId), {
            hasReturns: true,
            lastReturnId: returnRef.id,
            creditRemainingPaise: nextSaleRem,
            paymentStatus: nextSaleRem === 0 ? 'paid' : 'partial',
            ...(nextSaleRem === 0 ? { creditSettledAt: nowFs } : {}),
            updatedAt: nowFs,
          });
          saleUpdatedForReturn = true;
        }

        const ledgerRef = store.collection('customerLedger').doc();
        tx.set(ledgerRef, {
          entryId: ledgerRef.id,
          pharmacyId: parsed.pharmacyId,
          branchId: parsed.branchId || refData.branchId || null,
          customerId: partyRef.id,
          entryType: 'return_credit_adjustment',
          amountDeltaPaise: -totalPaise,
          balanceAfterPaise: nextCredit,
          referenceType: 'sales_return',
          referenceId: returnRef.id,
          referenceNumber: creditNoteNumber,
          paymentMode: null,
          notes: `Sales return credit adjustment (${refData.invoiceNumber || parsed.referenceId})`,
          createdAt: nowFs,
          createdByUid: caller.uid,
        });
      } else if (parsed.type === 'purchase_return') {
        const curReturned =
          typeof pData.totalReturnedPaise === 'number' ? pData.totalReturnedPaise : 0;
        if (parsed.refundMode === 'credit_adjustment') {
          const curPayable =
            typeof pData.payableBalancePaise === 'number' ? pData.payableBalancePaise : 0;
          const nextPayable = Math.max(0, curPayable - totalPaise);
          tx.update(partyRef, {
            payableBalancePaise: nextPayable,
            totalReturnedPaise: curReturned + totalPaise,
            updatedAt: nowFs,
          });

          const ledgerRef = store.collection('supplierLedger').doc();
          tx.set(ledgerRef, {
            entryId: ledgerRef.id,
            pharmacyId: parsed.pharmacyId,
            branchId: parsed.branchId || refData.branchId || null,
            supplierId: partyRef.id,
            entryType: 'debit_note',
            amountDeltaPaise: -totalPaise,
            balanceAfterPaise: nextPayable,
            referenceType: 'purchase_return',
            referenceId: returnRef.id,
            referenceNumber: debitNoteNumber,
            invoiceNumber: refData.supplierInvoiceNo || null,
            dueDate: null,
            paymentMode: null,
            notes: `Debit Note ${debitNoteNumber} (${refData.grnNumber || refData.supplierInvoiceNo || parsed.referenceId})`,
            createdAt: nowFs,
            createdByUid: caller.uid,
          });
        } else {
          tx.update(partyRef, {
            totalReturnedPaise: curReturned + totalPaise,
            updatedAt: nowFs,
          });
        }
      }
    }

    if (parsed.type === 'sales_return' && !saleUpdatedForReturn) {
      tx.update(store.collection('sales').doc(parsed.referenceId), {
        hasReturns: true,
        lastReturnId: returnRef.id,
        updatedAt: nowFs,
      });
    }

    tx.set(returnRef, {
      returnId: returnRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || refData.branchId || null,
      type: parsed.type,
      referenceId: parsed.referenceId,
      referenceNumber:
        parsed.type === 'sales_return'
          ? refData.invoiceNumber || parsed.referenceId
          : refData.supplierInvoiceNo || parsed.referenceId,
      creditNoteNumber,
      debitNoteNumber,
      customerId: parsed.type === 'sales_return' ? partyId : null,
      supplierId: parsed.type === 'purchase_return' ? partyId : null,
      partyName:
        parsed.type === 'sales_return'
          ? refData.customerName || partySnap?.data()?.name || null
          : refData.supplierName || partySnap?.data()?.name || null,
      reason: parsed.reason.trim(),
      totalPaise,
      taxAdjustedPaise: totalTaxAdjustedPaise,
      itcReversalPaise: totalItcReversalPaise,
      discountAdjustedPaise: totalDiscountAdjustedPaise,
      refundMode: parsed.refundMode,
      inspectionStatus: parsed.type === 'sales_return' ? 'pending' : 'inspected',
      inspectedAt: parsed.type === 'sales_return' ? null : nowFs,
      inspectedByUid: parsed.type === 'sales_return' ? null : caller.uid,
      inspectionNotes: null,
      lines: finalLines,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'return_create',
      returnId: returnRef.id,
      creditNoteNumber,
      debitNoteNumber,
      totalPaise,
      inspectionStatus: parsed.type === 'sales_return' ? 'pending' : 'inspected',
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: parsed.type,
      entityType: 'return',
      entityId: returnRef.id,
      reason: parsed.reason.trim(),
      after: {
        creditNoteNumber,
        debitNoteNumber,
        totalPaise,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      returnId: returnRef.id,
      creditNoteNumber,
      debitNoteNumber,
      totalPaise,
      inspectionStatus: parsed.type === 'sales_return' ? 'pending' : 'inspected',
    };
  });
}

export async function executeInspectSalesReturnTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  returnId: string;
  restockedCount: number;
  quarantinedCount: number;
  writtenOffCount: number;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = InspectSalesReturnSchema.parse(rawData);
  const idempDocId = `${parsed.pharmacyId}_inspect_${hashKey(parsed.idempotencyKey)}`;

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const returnRef = store.collection('returns').doc(parsed.returnId);
    const returnSnap = await tx.getDoc(returnRef);
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const idempSnap = await tx.getDoc(idempRef);

    const ret = returnSnap.exists ? returnSnap.data()! : null;
    const lines: Array<Record<string, any>> = Array.isArray(ret?.lines) ? ret!.lines : [];
    const uniqueBatchIds = Array.from(new Set(lines.map((l) => String(l.batchId || '')))).filter(Boolean).sort();
    const batchMap = new Map<string, Record<string, any>>();
    for (const bId of uniqueBatchIds) {
      if (bId.startsWith('GI_')) {
        const giId = bId.slice(3);
        const giSnap = await tx.getDoc(store.collection('generalItems').doc(giId));
        if (giSnap.exists && giSnap.data()) {
          const giData = giSnap.data()!;
          batchMap.set(bId, {
            batchId: bId,
            pharmacyId: giData.pharmacyId,
            productId: giId,
            batchNumber: 'GENERAL',
            quantityOnHand: typeof giData.currentStockQty === 'number' ? giData.currentStockQty : 0,
            status: giData.status || 'active',
            isGeneralItem: true,
          });
        }
      } else {
        const bSnap = await tx.getDoc(store.collection('batches').doc(bId));
        if (bSnap.exists && bSnap.data()) {
          batchMap.set(bId, bSnap.data()!);
        }
      }
    }

    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError(
        'permission-denied',
        'Only the Pharmacy Owner can inspect and restock returned items.'
      );
    }

    if (idempSnap.exists && idempSnap.data()) {
      const rec = idempSnap.data()!;
      return {
        success: true,
        returnId: parsed.returnId,
        restockedCount: rec.restockedCount ?? 0,
        quarantinedCount: rec.quarantinedCount ?? 0,
        writtenOffCount: rec.writtenOffCount ?? 0,
        idempotentReplay: true,
      };
    }

    if (!returnSnap.exists || !ret) {
      throw new HttpsError('not-found', 'Return record not found.');
    }
    if (ret.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Return does not belong to this pharmacy.');
    }
    if (ret.type !== 'sales_return') {
      throw new HttpsError('failed-precondition', 'Only sales returns require inspection.');
    }
    if (ret.inspectionStatus === 'inspected') {
      throw new HttpsError('failed-precondition', 'Sales return has already been inspected.');
    }

    const outcomeByKey = new Map<string, 'restocked' | 'quarantined' | 'written_off'>();
    for (const o of parsed.lineOutcomes) {
      outcomeByKey.set(`${o.productId}::${o.batchId}`, o.outcome);
    }

    const nowMs = store.nowMs();
    const nowFs = store.serverTimestamp();
    const runningOnHand = new Map<string, number>();
    const deltaQuarantinedByBatch = new Map<string, number>();
    const restockLines: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      productNameSnapshot?: string;
    }> = [];

    let restockedCount = 0;
    let quarantinedCount = 0;
    let writtenOffCount = 0;

    const updatedLines = lines.map((line) => {
      const key = `${line.productId}::${line.batchId}`;
      const outcome = outcomeByKey.get(key);
      if (!outcome) {
        throw new HttpsError(
          'invalid-argument',
          `Inspection outcome is required for ${line.productNameSnapshot || line.productId}.`
        );
      }

      const batch = batchMap.get(line.batchId);
      if (!batch) {
        throw new HttpsError('not-found', `Batch ${line.batchId} not found.`);
      }

      if (outcome === 'restocked') {
        if (batch.status !== 'active') {
          throw new HttpsError(
            'failed-precondition',
            `Batch ${batch.batchNumber} has status "${batch.status}" and cannot be restocked.`
          );
        }
        if (isBatchExpiredAt(batch.expiryDate, nowMs)) {
          throw new HttpsError(
            'failed-precondition',
            `Batch ${batch.batchNumber} is expired and must be quarantined or written off instead of restocked.`
          );
        }
        const qty = Number(line.quantity || 0);
        const startQ = runningOnHand.has(line.batchId)
          ? runningOnHand.get(line.batchId)!
          : (typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0);
        runningOnHand.set(line.batchId, startQ + qty);
        restockLines.push({
          productId: line.productId,
          batchId: line.batchId,
          quantity: qty,
          productNameSnapshot: line.productNameSnapshot,
        });
        restockedCount += qty;
      } else if (outcome === 'quarantined') {
        const qty = Number(line.quantity || 0);
        deltaQuarantinedByBatch.set(
          line.batchId,
          (deltaQuarantinedByBatch.get(line.batchId) || 0) + qty
        );
        quarantinedCount += qty;
      } else {
        writtenOffCount += Number(line.quantity || 0);
      }

      return {
        ...line,
        disposition:
          outcome === 'restocked'
            ? 'restockable'
            : outcome === 'quarantined'
              ? 'quarantined'
              : 'written_off',
        inspectionOutcome: outcome,
      };
    });

    // Apply batch updates
    const touchedBatchIds = new Set<string>([
      ...Array.from(runningOnHand.keys()),
      ...Array.from(deltaQuarantinedByBatch.keys()),
    ]);
    for (const batchId of touchedBatchIds) {
      const batch = batchMap.get(batchId)!;
      if (batchId.startsWith('GI_')) {
        const giId = batchId.slice(3);
        const updatePayload: Record<string, any> = { updatedAt: nowFs };
        if (runningOnHand.has(batchId)) {
          updatePayload.currentStockQty = runningOnHand.get(batchId)!;
        }
        tx.update(store.collection('generalItems').doc(giId), updatePayload);
      } else {
        const updatePayload: Record<string, any> = { updatedAt: nowFs };
        if (runningOnHand.has(batchId)) {
          updatePayload.quantityOnHand = runningOnHand.get(batchId)!;
        }
        if (deltaQuarantinedByBatch.has(batchId)) {
          const prevQuarantined =
            typeof batch.quarantinedQuantity === 'number' ? batch.quarantinedQuantity : 0;
          updatePayload.quarantinedQuantity =
            prevQuarantined + deltaQuarantinedByBatch.get(batchId)!;
        }
        tx.update(store.collection('batches').doc(batchId), updatePayload);
      }
    }

    // Write stockMovements / generalItemMovements ONLY for approved restocked items
    const runningBalForMov = new Map<string, number>();
    for (const rl of restockLines) {
      const batch = batchMap.get(rl.batchId)!;
      const startBal = runningBalForMov.has(rl.batchId)
        ? runningBalForMov.get(rl.batchId)!
        : (typeof batch.quantityOnHand === 'number' ? batch.quantityOnHand : 0);
      const nextBal = startBal + rl.quantity;
      runningBalForMov.set(rl.batchId, nextBal);

      if (rl.batchId.startsWith('GI_')) {
        const giId = rl.batchId.slice(3);
        const mRef = store.collection('generalItemMovements').doc();
        tx.set(mRef, {
          movementId: mRef.id,
          pharmacyId: parsed.pharmacyId,
          branchId: ret.branchId || null,
          itemId: giId,
          itemNameSnapshot: rl.productNameSnapshot || 'General Item',
          type: 'sales_return_restock',
          quantityDelta: rl.quantity,
          balanceAfter: nextBal,
          referenceType: 'sales_return',
          referenceId: parsed.returnId,
          reason: `Approved return inspection (${ret.creditNoteNumber || parsed.returnId})`,
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      } else {
        const mRef = store.collection('stockMovements').doc();
        tx.set(mRef, {
          id: mRef.id,
          pharmacyId: parsed.pharmacyId,
          branchId: ret.branchId || null,
          batchId: rl.batchId,
          productId: rl.productId,
          type: 'sales_return_in',
          quantityDelta: rl.quantity,
          balanceAfter: nextBal,
          referenceType: 'sales_return',
          referenceId: parsed.returnId,
          reason: `Approved return inspection (${ret.creditNoteNumber || parsed.returnId})`,
          createdByUid: caller.uid,
          createdAt: nowFs,
        });
      }
    }

    tx.update(returnRef, {
      inspectionStatus: 'inspected',
      inspectedAt: nowFs,
      inspectedByUid: caller.uid,
      inspectionNotes: parsed.inspectionNotes?.trim() || null,
      lines: updatedLines,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'return_inspect',
      returnId: parsed.returnId,
      restockedCount,
      quarantinedCount,
      writtenOffCount,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'inspect_sales_return',
      entityType: 'return',
      entityId: parsed.returnId,
      after: {
        restockedCount,
        quarantinedCount,
        writtenOffCount,
      },
      reason: parsed.inspectionNotes?.trim() || null,
      createdAt: nowFs,
    });

    return {
      success: true,
      returnId: parsed.returnId,
      restockedCount,
      quarantinedCount,
      writtenOffCount,
    };
  });
}

export async function executeParkHeldBillTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; heldBillId: string }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = ParkHeldBillSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const billRef = parsed.heldBillId
      ? store.collection('heldBills').doc(parsed.heldBillId)
      : store.collection('heldBills').doc();
    const existingSnap = parsed.heldBillId ? await tx.getDoc(billRef) : null;

    assertTxMemberAndSub(memSnap, pharmacySnap, caller);

    if (existingSnap?.exists && existingSnap.data()?.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Held bill does not belong to this pharmacy.');
    }

    const nowFs = store.serverTimestamp();
    tx.set(
      billRef,
      {
        heldBillId: billRef.id,
        pharmacyId: parsed.pharmacyId,
        branchId: parsed.branchId || null,
        label: parsed.label.trim(),
        customerId: parsed.customerId || null,
        customerName: parsed.customerName?.trim() || null,
        customerPhone: parsed.customerPhone?.trim() || null,
        discountPaise: parsed.discountPaise,
        notes: parsed.notes?.trim() || null,
        lines: parsed.lines,
        createdAt: existingSnap?.exists ? existingSnap.data()!.createdAt : nowFs,
        updatedAt: nowFs,
        createdByUid: existingSnap?.exists ? existingSnap.data()!.createdByUid : caller.uid,
      },
      { merge: true }
    );

    return { success: true, heldBillId: billRef.id };
  });
}

export async function executeDeleteHeldBillTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; heldBillId: string }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = DeleteHeldBillSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const billRef = store.collection('heldBills').doc(parsed.heldBillId);
    const billSnap = await tx.getDoc(billRef);

    assertTxMemberAndSub(memSnap, pharmacySnap, caller);

    if (!billSnap.exists || !billSnap.data()) {
      return { success: true, heldBillId: parsed.heldBillId };
    }
    if (billSnap.data()!.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Held bill does not belong to this pharmacy.');
    }

    if (tx.delete) {
      tx.delete(billRef);
    }
    return { success: true, heldBillId: parsed.heldBillId };
  });
}

export async function executeRecordOperatingExpenseTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{
  success: true;
  expenseId: string;
  voucherNumber: string;
  amountPaise: number;
  idempotentReplay?: boolean;
}> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = RecordOperatingExpenseSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const idempDocId = hashKey(`${parsed.pharmacyId}:operating_expense:${parsed.idempotencyKey}`);
    const idempRef = store.collection('idempotencyKeys').doc(idempDocId);
    const pharmacyRef = store.collection('pharmacies').doc(parsed.pharmacyId);
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(pharmacyRef);
    const idempSnap = await tx.getDoc(idempRef);

    const { member, pharmacy } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    assertTxBranchAccess(member, parsed.branchId || null);
    if (member.role !== 'owner') {
      throw new HttpsError(
        'permission-denied',
        'Only the Pharmacy Owner can record operating expenses.'
      );
    }

    if (idempSnap.exists && idempSnap.data()) {
      const prev = idempSnap.data()!;
      return {
        success: true,
        expenseId: prev.expenseId,
        voucherNumber: prev.voucherNumber,
        amountPaise: prev.amountPaise,
        idempotentReplay: true,
      };
    }

    const nowMs = store.nowMs();
    const nowFs = store.serverTimestamp();
    const prefix = pharmacy.invoicePrefix || 'MZ';
    const finYear = getIndianFinancialYear(nowMs);
    const expSeq =
      typeof pharmacy.nextExpenseSeq === 'number' && pharmacy.nextExpenseSeq >= 1
        ? pharmacy.nextExpenseSeq
        : 1;
    const voucherNumber = `${prefix}/EXP/${finYear}/${expSeq.toString().padStart(5, '0')}`;
    const expenseRef = store.collection('operatingExpenses').doc();

    tx.update(pharmacyRef, {
      nextExpenseSeq: expSeq + 1,
      updatedAt: nowFs,
    });

    tx.set(expenseRef, {
      expenseId: expenseRef.id,
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      expenseDate: parsed.expenseDate,
      category: parsed.category,
      description: parsed.description.trim(),
      vendorName: parsed.vendorName?.trim() || null,
      amountPaise: parsed.amountPaise,
      paymentMode: parsed.paymentMode,
      referenceNo: parsed.referenceNo?.trim() || null,
      voucherNumber,
      status: 'active',
      voidReason: null,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
      updatedAt: nowFs,
      createdByUid: caller.uid,
    });

    tx.set(idempRef, {
      id: idempDocId,
      pharmacyId: parsed.pharmacyId,
      kind: 'operating_expense',
      expenseId: expenseRef.id,
      voucherNumber,
      amountPaise: parsed.amountPaise,
      idempotencyKey: parsed.idempotencyKey,
      createdAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'record_operating_expense',
      entityType: 'operating_expense',
      entityId: expenseRef.id,
      after: {
        voucherNumber,
        category: parsed.category,
        amountPaise: parsed.amountPaise,
        paymentMode: parsed.paymentMode,
        expenseDate: parsed.expenseDate,
      },
      createdAt: nowFs,
    });

    return {
      success: true,
      expenseId: expenseRef.id,
      voucherNumber,
      amountPaise: parsed.amountPaise,
    };
  });
}

export async function executeVoidOperatingExpenseTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; expenseId: string; status: 'voided' }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = VoidOperatingExpenseSchema.parse(rawData);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const expenseRef = store.collection('operatingExpenses').doc(parsed.expenseId);
    const expenseSnap = await tx.getDoc(expenseRef);

    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    if (member.role !== 'owner') {
      throw new HttpsError('permission-denied', 'Only pharmacy owners can void operating expenses.');
    }
    if (!expenseSnap.exists || !expenseSnap.data()) {
      throw new HttpsError('not-found', 'Operating expense not found.');
    }
    const exp = expenseSnap.data()!;
    if (exp.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Operating expense belongs to another pharmacy.');
    }
    if (exp.status === 'voided') {
      return { success: true, expenseId: parsed.expenseId, status: 'voided' };
    }

    const nowFs = store.serverTimestamp();
    tx.update(expenseRef, {
      status: 'voided',
      voidReason: parsed.voidReason.trim(),
      updatedAt: nowFs,
    });

    tx.set(store.collection('auditLogs').doc(), {
      pharmacyId: parsed.pharmacyId,
      actorUid: caller.uid,
      action: 'void_operating_expense',
      entityType: 'operating_expense',
      entityId: parsed.expenseId,
      reason: parsed.voidReason.trim(),
      before: { status: exp.status, amountPaise: exp.amountPaise, voucherNumber: exp.voucherNumber },
      after: { status: 'voided' },
      createdAt: nowFs,
    });

    return { success: true, expenseId: parsed.expenseId, status: 'voided' };
  });
}

export async function executeLogScanAuditEventTx(
  store: TxStore,
  caller: { uid: string; email?: string | null; emailVerified?: boolean },
  rawData: unknown
): Promise<{ success: true; auditLogId: string }> {
  if (!caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const parsed = LogScanAuditEventSchema.parse(rawData);

  const safePreview = parsed.sanitizedPreview
    .replace(/[\r\n\u0000-\u001f\u007f]/g, ' ')
    .replace(/(https?:\/\/)([^/@\s]+)@/gi, '$1[redacted]@')
    .trim()
    .slice(0, 96);

  return await store.runTransaction(async (tx) => {
    const memSnap = await tx.getDoc(
      store.collection('memberships').doc(`${parsed.pharmacyId}_${caller.uid}`)
    );
    const pharmacySnap = await tx.getDoc(store.collection('pharmacies').doc(parsed.pharmacyId));
    const { member } = assertTxMemberAndSub(memSnap, pharmacySnap, caller);
    assertTxBranchAccess(member, parsed.branchId || null);

    const logRef = store.collection('auditLogs').doc();
    const nowFs = store.serverTimestamp();
    const entityType = parsed.batchId
      ? 'batch'
      : parsed.productId
      ? 'product'
      : parsed.purchaseId
      ? 'purchase'
      : 'scan_event';
    const entityId =
      parsed.batchId ||
      parsed.productId ||
      parsed.purchaseId ||
      parsed.gtin ||
      parsed.payloadHashSha256.slice(0, 16).toLowerCase();

    const notesClean = parsed.notes
      ? parsed.notes.replace(/[\r\n\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
      : '';

    const reasonParts = [
      parsed.symbology ? `${parsed.classification} (${parsed.symbology})` : parsed.classification,
      `verify=${parsed.verificationStatus}`,
      `match=${parsed.catalogueMatchOutcome}`,
      notesClean || undefined,
    ].filter(Boolean);

    tx.set(logRef, {
      pharmacyId: parsed.pharmacyId,
      branchId: parsed.branchId || null,
      actorUid: caller.uid,
      action: `scan_${parsed.staffDecision}`,
      entityType,
      entityId,
      reason: reasonParts.join(' · ').slice(0, 320),
      before: null,
      after: {
        captureMethod: parsed.captureMethod,
        symbology: parsed.symbology || null,
        classification: parsed.classification,
        parserVersion: parsed.parserVersion,
        payloadHashSha256: parsed.payloadHashSha256.toLowerCase(),
        sanitizedPreview: safePreview,
        gtin: parsed.gtin || null,
        batchNumber: parsed.batchNumber || null,
        verificationStatus: parsed.verificationStatus,
        verificationProvider: parsed.verificationProvider,
        catalogueMatchOutcome: parsed.catalogueMatchOutcome,
        staffDecision: parsed.staffDecision,
        productId: parsed.productId || null,
        batchId: parsed.batchId || null,
        purchaseId: parsed.purchaseId || null,
      },
      createdAt: nowFs,
    });

    return { success: true, auditLogId: logRef.id };
  });
}

// ============================================================================
// Cloud Function Callables (region: asia-northeast1)
// ============================================================================

export const savePurchaseDraft = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = SavePurchaseDraftSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid purchase draft.');
    }
    await checkRateLimit(request.auth.uid, 'savePurchaseDraft', true);
    return await executeSavePurchaseDraftTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const upsertBranch = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = UpsertBranchSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid branch details.');
    }
    await checkRateLimit(request.auth.uid, 'upsertBranch', true);
    return await executeUpsertBranchTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const updatePharmacySettings = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = UpdatePharmacySettingsSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid settings payload.');
    }
    await checkRateLimit(request.auth.uid, 'updatePharmacySettings', true);
    return await executeUpdatePharmacySettingsTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const upsertCustomer = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = UpsertCustomerSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid customer details.');
    }
    await checkRateLimit(request.auth.uid, 'upsertCustomer', true);
    return await executeUpsertCustomerTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const recordCustomerPayment = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = RecordCustomerPaymentSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid customer payment.');
    }
    await checkRateLimit(request.auth.uid, 'recordCustomerPayment', true);
    return await executeRecordCustomerPaymentTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const adjustCustomerUdhaar = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = AdjustCustomerUdhaarSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid Udhaar adjustment.');
    }
    await checkRateLimit(request.auth.uid, 'adjustCustomerUdhaar', true);
    return await executeAdjustCustomerUdhaarTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const upsertSupplier = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = UpsertSupplierSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid supplier details.');
    }
    await checkRateLimit(request.auth.uid, 'upsertSupplier', true);
    return await executeUpsertSupplierTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const recordSupplierPayment = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = RecordSupplierPaymentSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid supplier payment.');
    }
    await checkRateLimit(request.auth.uid, 'recordSupplierPayment', true);
    return await executeRecordSupplierPaymentTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const createReturn = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = CreateReturnSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid return payload.');
    }
    await checkRateLimit(request.auth.uid, 'createReturn', true);
    return await executeCreateReturnTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const inspectSalesReturn = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = InspectSalesReturnSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid return inspection payload.');
    }
    await checkRateLimit(request.auth.uid, 'inspectSalesReturn', true);
    return await executeInspectSalesReturnTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const parkHeldBill = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = ParkHeldBillSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid held bill payload.');
    }
    await checkRateLimit(request.auth.uid, 'parkHeldBill', true);
    return await executeParkHeldBillTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const deleteHeldBill = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = DeleteHeldBillSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid delete held bill payload.');
    }
    await checkRateLimit(request.auth.uid, 'deleteHeldBill', true);
    return await executeDeleteHeldBillTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const recordOperatingExpense = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = RecordOperatingExpenseSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        parsed.error.issues[0]?.message || 'Invalid operating expense payload.'
      );
    }
    await checkRateLimit(request.auth.uid, 'recordOperatingExpense', true);
    return await executeRecordOperatingExpenseTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const voidOperatingExpense = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = VoidOperatingExpenseSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        parsed.error.issues[0]?.message || 'Invalid void expense payload.'
      );
    }
    await checkRateLimit(request.auth.uid, 'voidOperatingExpense', true);
    return await executeVoidOperatingExpenseTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);

export const logScanAuditEvent = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const parsed = LogScanAuditEventSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        parsed.error.issues[0]?.message || 'Invalid scan audit payload.'
      );
    }
    await checkRateLimit(request.auth.uid, 'logScanAuditEvent', true);
    return await executeLogScanAuditEventTx(
      txStore,
      { uid: request.auth.uid, email: request.auth.token.email ?? null, emailVerified: request.auth.token.email_verified === true },
      parsed.data
    );
  }
);
