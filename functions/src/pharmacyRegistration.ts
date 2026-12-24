import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import type { TxStore } from './inventoryTransactions';

export const CreatePharmacySchema = z
  .object({
    name: z.string().trim().min(2, 'Pharmacy name must be at least 2 characters.').max(100),
    addressLine: z.string().trim().min(3, 'Street address must be at least 3 characters.').max(200),
    city: z.string().trim().min(2, 'City must be at least 2 characters.').max(50),
    state: z.string().trim().min(2, 'State must be at least 2 characters.').max(50),
    pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Invalid 6-digit Indian pincode.'),
    phone: z.string().trim().min(10, 'Phone number must be at least 10 digits.').max(15),
    gstin: z
      .string()
      .trim()
      .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/, 'Invalid 15-character GSTIN format.')
      .optional()
      .nullable(),
    drugLicenceNo: z.string().trim().max(50).optional().nullable(),
    invoicePrefix: z
      .string()
      .trim()
      .regex(/^[A-Z]{2,6}$/, 'Invoice prefix must be 2 to 6 uppercase letters.')
      .optional(),
    requestId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{8,64}$/, 'Invalid request ID format.')
      .optional(),
  })
  .strict();

export type CreatePharmacyInput = z.infer<typeof CreatePharmacySchema>;

export interface CreatePharmacyCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export interface CreatePharmacyResult {
  pharmacyId: string;
  success: true;
  replayed?: boolean;
}

export function formatZodValidationError(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'Invalid pharmacy registration details.';
  const field = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${field}${first.message}`;
}

export function parseCreatePharmacyInput(raw: unknown): CreatePharmacyInput {
  const normalized =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? {
          ...(raw as Record<string, unknown>),
          ...(typeof (raw as any).phone === 'string'
            ? { phone: (raw as any).phone.replace(/\s+/g, '') }
            : {}),
          ...(typeof (raw as any).gstin === 'string' && (raw as any).gstin.trim() === ''
            ? { gstin: null }
            : {}),
          ...(typeof (raw as any).drugLicenceNo === 'string' &&
          (raw as any).drugLicenceNo.trim() === ''
            ? { drugLicenceNo: null }
            : {}),
        }
      : raw;

  const result = CreatePharmacySchema.safeParse(normalized);
  if (!result.success) {
    throw new HttpsError('invalid-argument', formatZodValidationError(result.error));
  }
  return result.data;
}

export async function executeCreatePharmacyTx(
  store: TxStore,
  caller: CreatePharmacyCaller,
  rawInput: unknown,
  makeTrialEndsAt: (nowMs: number) => unknown
): Promise<CreatePharmacyResult> {
  if (!caller.uid || !caller.emailVerified) {
    throw new HttpsError('unauthenticated', 'User must have a verified email.');
  }

  const parsed = parseCreatePharmacyInput(rawInput);
  const email = caller.email.trim().toLowerCase();
  const invoicePrefix = parsed.invoicePrefix || 'MZ';
  const idempotencyKey = parsed.requestId
    ? `createPharmacy_${caller.uid}_${parsed.requestId}`
    : null;

  return store.runTransaction(async (tx) => {
    // 1. All reads MUST occur before any writes in Firestore transactions.
    if (idempotencyKey) {
      const idemRef = store.collection('idempotencyKeys').doc(idempotencyKey);
      const idemSnap = await tx.getDoc(idemRef);
      if (idemSnap.exists) {
        const existingPharmacyId = idemSnap.data()?.pharmacyId;
        if (typeof existingPharmacyId === 'string' && existingPharmacyId.length > 0) {
          return { pharmacyId: existingPharmacyId, success: true, replayed: true };
        }
      }
    }

    const activeMemsQuery = store
      .collection('memberships')
      .where('uid', '==', caller.uid)
      .where('status', '==', 'active')
      .limit(1);
    const existingMems = await tx.getQuery(activeMemsQuery);
    if (!existingMems.empty) {
      throw new HttpsError(
        'failed-precondition',
        'User already belongs to an active pharmacy.'
      );
    }

    // 2. Atomic writes: pharmacy + OWNER membership + settings (+ optional idempotency marker)
    const pharmacyRef = store.collection('pharmacies').doc();
    const pharmacyId = pharmacyRef.id;
    const now = store.serverTimestamp();
    const trialEndsAt = makeTrialEndsAt(store.nowMs());

    const pharmacyDoc = {
      pharmacyId,
      name: parsed.name,
      addressLine: parsed.addressLine,
      city: parsed.city,
      state: parsed.state,
      pincode: parsed.pincode,
      phone: parsed.phone,
      gstin: parsed.gstin || null,
      drugLicenceNo: parsed.drugLicenceNo || null,
      ownerUid: caller.uid,
      ownerEmail: email,
      invoicePrefix,
      nextInvoiceSeq: 1,
      nextCreditNoteSeq: 1,
      nextReceiptSeq: 1,
      financialYearStartMonth: 4,
      roundOffBill: false,
      requireScheduleHDetails: true,
      invoiceBranding: {},
      subscriptionStatus: 'trial',
      planId: 'trial',
      paymentStatus: 'trial',
      membershipStartAt: now,
      membershipExpiresAt: trialEndsAt,
      trialEndsAt,
      adminNotes: '',
      suspendedReason: null,
      createdAt: now,
      updatedAt: now,
      createdByUid: caller.uid,
    };

    const membershipRef = store.collection('memberships').doc(`${pharmacyId}_${caller.uid}`);
    const membershipDoc = {
      id: `${pharmacyId}_${caller.uid}`,
      pharmacyId,
      uid: caller.uid,
      email,
      role: 'owner',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };

    const settingsRef = store.collection('settings').doc(pharmacyId);
    const settingsDoc = {
      pharmacyId,
      invoicePrefix,
      roundOffBill: false,
      requireScheduleHDetails: true,
      lowStockDefaultThreshold: 10,
      expiryAlertDays: 90,
      enableBranches: false,
      defaultBranchId: null,
      retentionNote: '',
      invoiceBranding: {},
      udhaarEnabled: true,
      allowNewCreditSales: true,
      defaultCreditLimitPaise: null,
      defaultCreditPeriodDays: 30,
      updatedAt: now,
      updatedByUid: caller.uid,
    };

    tx.set(pharmacyRef, pharmacyDoc);
    tx.set(membershipRef, membershipDoc);
    tx.set(settingsRef, settingsDoc);

    if (idempotencyKey) {
      const idemRef = store.collection('idempotencyKeys').doc(idempotencyKey);
      tx.set(idemRef, {
        pharmacyId,
        uid: caller.uid,
        operation: 'createPharmacy',
        createdAt: now,
      });
    }

    return { pharmacyId, success: true };
  });
}
