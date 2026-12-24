import { setGlobalOptions } from 'firebase-functions/v2';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { z } from 'zod';
import * as crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import {
  db,
  txStore,
  firebaseAdminConfig,
  verifyDatabaseReadWrite,
  FieldValue,
  Timestamp,
  type DocumentSnapshot,
} from './firebaseAdmin';
import {
  PostPurchaseSchema,
  PostSaleSchema,
  CancelSaleSchema,
  BatchStatusSchema,
  executePostPurchaseTx,
  executePostSaleTx,
  executeCancelSaleTx,
  executeChangeBatchStatusTx,
} from './inventoryTransactions';
import { InvoiceBrandingSchema } from './operations';
import {
  assertSubscriptionOperational,
  runExpiredSubscriptionSweep,
} from './platformAdmin';
import { executeCreatePharmacyTx } from './pharmacyRegistration';
import { assertPharmacyOwnerRecord } from './authPolicy';

const FUNCTIONS_REGION = 'asia-northeast1';
setGlobalOptions({ region: FUNCTIONS_REGION });

// Secrets
const geminiApiKey = defineSecret('GEMINI_API_KEY');
const upcitemdbApiKey = defineSecret('UPCITEMDB_API_KEY');

// Constants
const GEMINI_FLASH_MODEL = 'gemini-2.5-flash';
const ENFORCE_APP_CHECK = process.env.FUNCTIONS_ENFORCE_APPCHECK === 'true';

// Rate Limiting Helper (sliding 1-minute window)
async function checkRateLimit(uid: string, funcName: string, isWrite: boolean) {
  const limit = isWrite ? 20 : 60;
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

// Pharmacy Owner & Membership Verification Helper
async function verifyMember(
  pharmacyId: string,
  uid: string,
  emailVerified?: boolean,
  email?: string | null
) {
  if (!emailVerified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const [memSnap, pSnap] = await Promise.all([
    db.collection('memberships').doc(`${pharmacyId}_${uid}`).get(),
    db.collection('pharmacies').doc(pharmacyId).get(),
  ]);
  return assertPharmacyOwnerRecord({
    uid,
    email: email ?? null,
    emailVerified,
    membershipExists: memSnap.exists,
    membershipData: memSnap.data(),
    pharmacyExists: pSnap.exists,
    pharmacyData: pSnap.data(),
  }).member;
}

// Subscription Check (Domain Rule 10 + expiry date & suspended/inactive/pending enforcement)
async function verifySubscriptionActive(pharmacyId: string) {
  const pSnap = await db.collection('pharmacies').doc(pharmacyId).get();
  if (!pSnap.exists) {
    throw new HttpsError('not-found', 'Pharmacy not found.');
  }
  const data = pSnap.data();
  assertSubscriptionOperational(data);
  return data;
}

// Math & transaction logic lives in ./inventoryTransactions

// a) createPharmacy
export const createPharmacy = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth || !request.auth.token.email_verified) {
      throw new HttpsError('unauthenticated', 'User must have a verified email.');
    }
    const uid = request.auth.uid;
    const email = (request.auth.token.email || '').toLowerCase();
    await checkRateLimit(uid, 'createPharmacy', true);

    try {
      return await executeCreatePharmacyTx(
        txStore,
        {
          uid,
          email,
          emailVerified: request.auth.token.email_verified === true,
        },
        request.data,
        (nowMs) => Timestamp.fromMillis(nowMs + 30 * 24 * 60 * 60 * 1000)
      );
    } catch (err) {
      if (err instanceof HttpsError) {
        throw err;
      }
      // Safe diagnostic log (no passwords, tokens, or PII)
      console.error('[createPharmacy] Unexpected backend error', {
        uid,
        projectId: firebaseAdminConfig.projectId,
        databaseId: firebaseAdminConfig.firestoreDatabaseId,
        code: (err as any)?.code ?? 'unknown',
        message: err instanceof Error ? err.message : String(err),
      });
      throw new HttpsError(
        'internal',
        'Pharmacy creation failed on the backend service. Please retry or contact support.'
      );
    }
  }
);

// b) updatePharmacy
const UpdatePharmacySchema = z.object({
  pharmacyId: z.string(),
  name: z.string().min(2).max(100).optional(),
  addressLine: z.string().min(3).max(200).optional(),
  city: z.string().min(2).max(50).optional(),
  state: z.string().min(2).max(50).optional(),
  pincode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
  phone: z.string().min(10).max(15).optional(),
  gstin: z.string().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/).optional().nullable(),
  drugLicenceNo: z.string().max(50).optional().nullable(),
  invoicePrefix: z.string().regex(/^[A-Z]{2,6}$/).optional(),
  roundOffBill: z.boolean().optional(),
  requireScheduleHDetails: z.boolean().optional(),
  retentionNote: z.string().max(500).optional(),
  invoiceBranding: InvoiceBrandingSchema.optional(),
}).strict();

export const updatePharmacy = onCall(
  { region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsedResult = UpdatePharmacySchema.safeParse(request.data);
    if (!parsedResult.success) {
      throw new HttpsError(
        'invalid-argument',
        parsedResult.error.issues[0]?.message || 'Invalid pharmacy profile details.'
      );
    }
    const parsed = parsedResult.data;
    await checkRateLimit(uid, 'updatePharmacy', true);

    await verifyMember(
      parsed.pharmacyId,
      uid,
      request.auth.token.email_verified,
      request.auth.token.email
    );
    await verifySubscriptionActive(parsed.pharmacyId);

    try {
      const pRef = db.collection('pharmacies').doc(parsed.pharmacyId);
      const pSnap = await pRef.get();
      if (!pSnap.exists) throw new HttpsError('not-found', 'Pharmacy not found.');

      const { pharmacyId: _omitPharmacyId, ...rawFieldsToUpdate } = parsed;
      const fieldsToUpdate: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(rawFieldsToUpdate)) {
        if (value !== undefined) {
          fieldsToUpdate[key] = value;
        }
      }
      if (Object.keys(fieldsToUpdate).length === 0) {
        return { success: true };
      }

      const now = FieldValue.serverTimestamp();
      const batch = db.batch();
      batch.update(pRef, {
        ...fieldsToUpdate,
        updatedAt: now,
      });

      const settingsSync: Record<string, unknown> = {};
      if (parsed.invoicePrefix !== undefined) settingsSync.invoicePrefix = parsed.invoicePrefix;
      if (parsed.roundOffBill !== undefined) settingsSync.roundOffBill = parsed.roundOffBill;
      if (parsed.requireScheduleHDetails !== undefined) {
        settingsSync.requireScheduleHDetails = parsed.requireScheduleHDetails;
      }
      if (parsed.retentionNote !== undefined) settingsSync.retentionNote = parsed.retentionNote;
      if (parsed.invoiceBranding !== undefined) settingsSync.invoiceBranding = parsed.invoiceBranding;
      if (Object.keys(settingsSync).length > 0) {
        batch.set(
          db.collection('settings').doc(parsed.pharmacyId),
          {
            pharmacyId: parsed.pharmacyId,
            ...settingsSync,
            updatedAt: now,
            updatedByUid: uid,
          },
          { merge: true }
        );
      }

      const auditSummary: Record<string, unknown> = {
        updatedFieldCount: Object.keys(fieldsToUpdate).length,
        hasBrandingUpdate: parsed.invoiceBranding !== undefined,
      };
      if (parsed.invoicePrefix !== undefined) auditSummary.invoicePrefix = parsed.invoicePrefix;
      if (parsed.roundOffBill !== undefined) auditSummary.roundOffBill = parsed.roundOffBill;
      if (parsed.requireScheduleHDetails !== undefined) {
        auditSummary.requireScheduleHDetails = parsed.requireScheduleHDetails;
      }

      batch.set(db.collection('auditLogs').doc(), {
        pharmacyId: parsed.pharmacyId,
        actorUid: uid,
        action: 'update_pharmacy',
        entityType: 'pharmacy',
        entityId: parsed.pharmacyId,
        after: auditSummary,
        createdAt: now,
      });

      await batch.commit();
      return { success: true };
    } catch (err) {
      if (err instanceof HttpsError) {
        throw err;
      }
      // Safe diagnostic log (no PII, emails, tokens, or request payloads)
      console.error('[updatePharmacy] Unexpected backend error', {
        projectId: firebaseAdminConfig.projectId,
        databaseId: firebaseAdminConfig.firestoreDatabaseId,
        code: (err as any)?.code ?? 'unknown',
      });
      throw new HttpsError(
        'internal',
        'Pharmacy profile update failed on the backend service. Please retry.'
      );
    }
  }
);

// f) upsertProduct
const UpsertProductSchema = z.object({
  pharmacyId: z.string(),
  productId: z.string().optional(),
  branchId: z.string().nullable().optional(),
  catalogueId: z.string().optional(),
  name: z.string().min(2).max(150),
  genericName: z.string().max(150).optional(),
  composition: z.string().max(240).optional(),
  strength: z.string().min(1).max(50),
  dosageForm: z.enum(['tablet', 'capsule', 'syrup', 'injection', 'cream', 'drops', 'other']),
  manufacturer: z.string().max(100).optional(),
  packSize: z.string().min(1).max(50),
  unitsPerPack: z.number().int().min(1),
  baseUnit: z.string().min(1).max(30).optional(),
  packagingUnits: z
    .array(
      z.object({
        unitName: z.enum(['box', 'strip', 'tablet', 'bottle', 'pack', 'unit']),
        label: z.string().min(1).max(60),
        unitsPerPackaging: z.number().int().min(1).max(10000),
        isDefaultSaleUnit: z.boolean().optional(),
        isDefaultPurchaseUnit: z.boolean().optional(),
      })
    )
    .max(10)
    .optional(),
  packConfigConfirmed: z.boolean().optional(),
  minStockUnits: z.number().int().min(0).max(1000000).optional(),
  maxStockUnits: z.number().int().min(1).max(1000000).optional(),
  sellingPricePaise: z.number().int().positive().optional(),
  mrpPaise: z.number().int().positive(),
  gstPercent: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18)]),
  hsnCode: z.string().max(12).nullable().optional(),
  taxCategory: z.enum(['taxable', 'exempt', 'nil_rated', 'non_gst']).optional(),
  isScheduleH: z.boolean(),
  lowStockThreshold: z.number().int().min(0).default(10),
  notes: z.string().max(500).optional(),
  status: z.enum(['active', 'archived']).default('active'),
  source: z.enum(['pharmacy_entered', 'catalogue', 'open_food_facts', 'upcitemdb', 'pharmacist_confirmed_photo', 'imported']),
}).strict();

export const upsertProduct = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const parsed = UpsertProductSchema.parse(request.data);
  await checkRateLimit(uid, 'upsertProduct', true);

  await verifyMember(
    parsed.pharmacyId,
    uid,
    request.auth.token.email_verified,
    request.auth.token.email
  );
  await verifySubscriptionActive(parsed.pharmacyId);

  const prodRef = parsed.productId
    ? db.collection('products').doc(parsed.productId)
    : db.collection('products').doc();

  await db.runTransaction(async (t) => {
    let beforeData: any = null;
    if (parsed.productId) {
      const snap = await t.get(prodRef);
      if (snap.exists) {
        beforeData = snap.data();
        if (beforeData?.pharmacyId && beforeData.pharmacyId !== parsed.pharmacyId) {
          throw new HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
        }
      }
    }

    if (
      parsed.sellingPricePaise !== undefined &&
      parsed.sellingPricePaise > parsed.mrpPaise
    ) {
      throw new HttpsError(
        'invalid-argument',
        'Selling price cannot exceed MRP.'
      );
    }

    const now = FieldValue.serverTimestamp();
    const resolvedTaxCategory =
      parsed.taxCategory || (parsed.gstPercent === 0 ? 'exempt' : 'taxable');
    const resolvedGstPercent = resolvedTaxCategory !== 'taxable' ? 0 : parsed.gstPercent;
    const payload: any = {
      ...parsed,
      hsnCode: parsed.hsnCode ? parsed.hsnCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || null : null,
      taxCategory: resolvedTaxCategory,
      gstPercent: resolvedGstPercent,
      productId: prodRef.id,
      updatedAt: now,
    };

    if (!beforeData) {
      payload.createdAt = now;
      payload.createdByUid = uid;
      payload.verified = false;
      payload.verifiedByUid = null;
      payload.verifiedAt = null;
    }

    t.set(prodRef, payload, { merge: true });

    if (
      beforeData &&
      (beforeData.mrpPaise !== parsed.mrpPaise ||
        beforeData.sellingPricePaise !== parsed.sellingPricePaise ||
        beforeData.gstPercent !== parsed.gstPercent)
    ) {
      const auditRef = db.collection('auditLogs').doc();
      t.set(auditRef, {
        pharmacyId: parsed.pharmacyId,
        actorUid: uid,
        action: 'product_price_tax_updated',
        entityType: 'product',
        entityId: prodRef.id,
        before: {
          mrpPaise: beforeData.mrpPaise,
          sellingPricePaise: beforeData.sellingPricePaise ?? null,
          gstPercent: beforeData.gstPercent,
        },
        after: {
          mrpPaise: parsed.mrpPaise,
          sellingPricePaise: parsed.sellingPricePaise ?? beforeData.sellingPricePaise ?? null,
          gstPercent: parsed.gstPercent,
        },
        createdAt: now,
      });
    }
  });

  return { productId: prodRef.id, success: true };
});

// g) linkBarcode
const LinkBarcodeSchema = z.object({
  pharmacyId: z.string(),
  productId: z.string(),
  barcode: z.string().min(8).max(14),
  symbology: z.string().default('EAN_13'),
  source: z.string().default('user_scan'),
}).strict();

export const linkBarcode = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const parsed = LinkBarcodeSchema.parse(request.data);
  await checkRateLimit(uid, 'linkBarcode', true);

  await verifyMember(
    parsed.pharmacyId,
    uid,
    request.auth.token.email_verified,
    request.auth.token.email
  );
  await verifySubscriptionActive(parsed.pharmacyId);

  const barcodeDocId = `${parsed.pharmacyId}_${parsed.barcode}`;
  const barcodeRef = db.collection('productBarcodes').doc(barcodeDocId);
  const prodRef = db.collection('products').doc(parsed.productId);

  await db.runTransaction(async (t) => {
    const existing = await t.get(barcodeRef);
    const prodSnap = await t.get(prodRef);

    let existingProdSnap: DocumentSnapshot | null = null;
    if (existing.exists && existing.data()?.productId && existing.data()?.productId !== parsed.productId) {
      existingProdSnap = await t.get(db.collection('products').doc(existing.data()!.productId));
    }

    if (!prodSnap.exists) {
      throw new HttpsError('not-found', 'Product not found.');
    }
    if (prodSnap.data()?.pharmacyId !== parsed.pharmacyId) {
      throw new HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
    }
    if (prodSnap.data()?.status === 'archived') {
      throw new HttpsError('failed-precondition', 'Cannot link barcode to an archived product.');
    }
    if (existing.exists && existing.data()?.productId !== parsed.productId) {
      const prodName = existingProdSnap?.exists ? existingProdSnap.data()?.name : 'another product';
      throw new HttpsError('failed-precondition', `Barcode already linked to ${prodName}.`);
    }

    const now = FieldValue.serverTimestamp();
    t.set(barcodeRef, {
      id: barcodeDocId,
      pharmacyId: parsed.pharmacyId,
      productId: parsed.productId,
      barcode: parsed.barcode,
      symbology: parsed.symbology,
      source: parsed.source,
      verified: true,
      verifiedByUid: uid,
      verifiedAt: now,
    });

    t.update(prodRef, {
      verified: true,
      verifiedByUid: uid,
      verifiedAt: now,
      updatedAt: now,
    });
  });

  return { success: true };
});

// h) lookupBarcode
const LookupBarcodeSchema = z.object({
  pharmacyId: z.string(),
  barcode: z.string().min(8).max(14),
}).strict();

export const lookupBarcode = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const parsed = LookupBarcodeSchema.parse(request.data);
  await checkRateLimit(uid, 'lookupBarcode', false);

  await verifyMember(
    parsed.pharmacyId,
    uid,
    request.auth.token.email_verified,
    request.auth.token.email
  );

  // 1. Check local pharmacy mapping first
  const barcodeDocId = `${parsed.pharmacyId}_${parsed.barcode}`;
  const barcodeSnap = await db.collection('productBarcodes').doc(barcodeDocId).get();
  if (barcodeSnap.exists && barcodeSnap.data()?.verified) {
    return {
      found: true,
      source: 'pharmacy_catalogue',
      productId: barcodeSnap.data()?.productId,
    };
  }

  // 2. Check barcodeCache
  const cacheSnap = await db.collection('barcodeCache').doc(parsed.barcode).get();
  const now = Date.now();
  if (cacheSnap.exists) {
    const cData = cacheSnap.data()!;
    const fetchedAt = cData.fetchedAt ? new Date(cData.fetchedAt).getTime() : 0;
    const isFound = !cData.notFound;
    const maxAge = isFound ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
    if (now - fetchedAt < maxAge) {
      if (cData.notFound) {
        return { found: false, notFound: true };
      }
      return { found: true, ...cData.payload };
    }
  }

  // 3. Call Open Food Facts
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const offRes = await fetch(`https://world.openfoodfacts.org/api/v2/product/${parsed.barcode}.json`, {
      headers: { 'User-Agent': 'MedicalZen/0.1 (contact@yourdomain.com)' },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (offRes.ok) {
      const data = await offRes.json();
      if (data.status === 1 && data.product) {
        const payload = {
          source: 'open_food_facts',
          name: data.product.product_name || null,
          brand: data.product.brands || null,
          quantity: data.product.quantity || null,
          imageUrl: data.product.image_url || null,
          attribution: 'Data from Open Food Facts (ODbL)',
        };
        await db.collection('barcodeCache').doc(parsed.barcode).set({
          barcode: parsed.barcode,
          source: 'open_food_facts',
          payload,
          notFound: false,
          fetchedAt: new Date().toISOString(),
        });
        return { found: true, ...payload };
      }
    }
  } catch (err: any) {
    // Timeout or network error, continue to upcitemdb
  }

  // 4. Mark not found
  await db.collection('barcodeCache').doc(parsed.barcode).set({
    barcode: parsed.barcode,
    notFound: true,
    fetchedAt: new Date().toISOString(),
  });

  return { found: false, notFound: true };
});

// i) identifyFromPhoto
const IdentifyPhotoSchema = z.object({
  pharmacyId: z.string(),
  imageBase64: z.string(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
}).strict();

export const identifyFromPhoto = onCall({ enforceAppCheck: ENFORCE_APP_CHECK, secrets: [geminiApiKey] }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const parsed = IdentifyPhotoSchema.parse(request.data);
  await checkRateLimit(uid, 'identifyFromPhoto', true);

  await verifyMember(
    parsed.pharmacyId,
    uid,
    request.auth.token.email_verified,
    request.auth.token.email
  );
  await verifySubscriptionActive(parsed.pharmacyId);

  // Check daily quota: max 50 calls per pharmacy per 24 hours
  const past24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const usageQuery = await db.collection('aiUsage')
    .where('pharmacyId', '==', parsed.pharmacyId)
    .where('createdAt', '>=', Timestamp.fromDate(past24h))
    .get();

  if (usageQuery.size >= 50) {
    throw new HttpsError('resource-exhausted', 'Daily AI photo quota of 50 calls exceeded.');
  }

  // Record aiUsage document before calling model
  await db.collection('aiUsage').add({
    pharmacyId: parsed.pharmacyId,
    uid,
    kind: 'photo_ocr',
    createdAt: FieldValue.serverTimestamp(),
  });

  const apiKey = geminiApiKey.value() || process.env.GEMINI_API_KEY;
  if (!apiKey) throw new HttpsError('unavailable', 'AI Service is not configured.');

  const ai = new GoogleGenAI({ apiKey });

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_FLASH_MODEL,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                data: parsed.imageBase64,
                mimeType: parsed.mimeType,
              },
            },
            {
              text: 'Read only text that is physically printed on this medicine or product package. Do not guess, infer, or complete partial text. Return JSON matching the schema.',
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'object',
          properties: {
            brand_name: { type: 'string', nullable: true },
            generic_name: { type: 'string', nullable: true },
            strength: { type: 'string', nullable: true },
            dosage_form: { type: 'string', nullable: true },
            manufacturer: { type: 'string', nullable: true },
            batch_number: { type: 'string', nullable: true },
            expiry_date: { type: 'string', nullable: true },
            mrp_text: { type: 'string', nullable: true },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            unreadable_fields: { type: 'array', items: { type: 'string' } },
          },
          required: ['confidence', 'unreadable_fields'],
        },
      },
    });

    const parsedJson = JSON.parse(response.text || '{}');
    return {
      source: 'ai_extracted',
      verified: false,
      data: parsedJson,
    };
  } catch (err: any) {
    return { error: 'parse_failed' };
  }
});

// j) postPurchase
export const postPurchase = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const email = request.auth.token.email || null;
  const emailVerified = request.auth.token.email_verified === true;
  const parsed = PostPurchaseSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid purchase request.');
  }
  await checkRateLimit(uid, 'postPurchase', true);

  return await executePostPurchaseTx(txStore, { uid, email, emailVerified }, parsed.data);
});

// k) postSale
export const postSale = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const email = request.auth.token.email || null;
  const emailVerified = request.auth.token.email_verified === true;
  const parsed = PostSaleSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid sale request.');
  }
  await checkRateLimit(uid, 'postSale', true);

  return await executePostSaleTx(txStore, { uid, email, emailVerified }, parsed.data);
});

// l) cancelSale
export const cancelSale = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const email = request.auth.token.email || null;
  const emailVerified = request.auth.token.email_verified === true;
  const parsed = CancelSaleSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid cancel request.');
  }
  await checkRateLimit(uid, 'cancelSale', true);

  return await executeCancelSaleTx(txStore, { uid, email, emailVerified }, parsed.data);
});

// m) changeBatchStatus
export const changeBatchStatus = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const email = request.auth.token.email || null;
  const emailVerified = request.auth.token.email_verified === true;
  const parsed = BatchStatusSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid batch status request.');
  }
  await checkRateLimit(uid, 'changeBatchStatus', true);

  return await executeChangeBatchStatusTx(txStore, { uid, email, emailVerified }, parsed.data);
});

// n) revokeShareLink & rotateShareLink
const RevokeShareSchema = z.object({
  saleId: z.string().min(1),
}).strict();

const RotateShareSchema = z.object({
  saleId: z.string().min(1),
  expiryDays: z.number().int().min(1).max(365).optional(),
}).strict();

export const revokeShareLink = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const parsed = RevokeShareSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'Valid saleId is required.');
  }
  const { saleId } = parsed.data;
  const sRef = db.collection('sales').doc(saleId);
  const sSnap = await sRef.get();
  if (!sSnap.exists) throw new HttpsError('not-found', 'Sale not found.');
  const sale = sSnap.data()!;

  await verifyMember(
    sale.pharmacyId,
    uid,
    request.auth.token.email_verified,
    request.auth.token.email
  );
  await sRef.update({ shareRevoked: true, updatedAt: FieldValue.serverTimestamp() });
  if (typeof sale.shareToken === 'string' && sale.shareToken) {
    await db.collection('shareTokens').doc(sale.shareToken).delete().catch(() => {});
  }
  return { success: true };
});

export const rotateShareLink = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const parsed = RotateShareSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'Valid saleId is required.');
  }
  const { saleId, expiryDays = 30 } = parsed.data;
  const sRef = db.collection('sales').doc(saleId);
  const sSnap = await sRef.get();
  if (!sSnap.exists) throw new HttpsError('not-found', 'Sale not found.');
  const sale = sSnap.data()!;

  await verifyMember(
    sale.pharmacyId,
    uid,
    request.auth.token.email_verified,
    request.auth.token.email
  );
  const oldToken = typeof sale.shareToken === 'string' ? sale.shareToken : null;
  const newToken = crypto.randomBytes(24).toString('base64url');
  const shareExpiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();

  await sRef.update({
    shareToken: newToken,
    shareRevoked: false,
    shareExpiresAt,
    updatedAt: FieldValue.serverTimestamp(),
  });
  if (oldToken) {
    await db.collection('shareTokens').doc(oldToken).delete().catch(() => {});
  }
  await db.collection('shareTokens').doc(newToken).set({
    saleId,
    pharmacyId: sale.pharmacyId,
    expiresAt: shareExpiresAt,
    createdAt: FieldValue.serverTimestamp(),
  });

  return { shareToken: newToken, shareExpiresAt };
});

// o) getSharedInvoice (Public, rate limited, no login required)
export const getSharedInvoice = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  const token = request.data?.token;
  if (!token || typeof token !== 'string') {
    throw new HttpsError('not-found', 'This link is no longer active.');
  }

  const tokenSnap = await db.collection('shareTokens').doc(token).get();
  if (!tokenSnap.exists) {
    throw new HttpsError('not-found', 'This link is no longer active.');
  }

  const tokenData = tokenSnap.data()!;
  const { saleId, pharmacyId } = tokenData;
  const saleSnap = await db.collection('sales').doc(saleId).get();
  if (!saleSnap.exists) throw new HttpsError('not-found', 'This link is no longer active.');
  const sale = saleSnap.data()!;

  if (sale.shareRevoked || sale.shareToken !== token) {
    throw new HttpsError('not-found', 'This link is no longer active.');
  }

  const expiresAtRaw = tokenData.expiresAt || sale.shareExpiresAt || null;
  if (expiresAtRaw) {
    const expiresMs = new Date(expiresAtRaw).getTime();
    if (Number.isFinite(expiresMs) && Date.now() > expiresMs) {
      throw new HttpsError('not-found', 'This share link has expired or is no longer active.');
    }
  }

  const pSnap = await db.collection('pharmacies').doc(pharmacyId).get();
  const pData = pSnap.data() || {};

  // Mask phone (never expose full phone, customer address, notes, or internal IDs)
  let maskedPhone: string | null = null;
  if (sale.customerPhone) {
    const rawDigits = String(sale.customerPhone).replace(/\D/g, '');
    if (rawDigits.length >= 4) {
      maskedPhone = `XXXXXX${rawDigits.slice(-4)}`;
    }
  }

  const resolvedTotal = typeof sale.totalPaise === 'number' ? sale.totalPaise : 0;
  const resolvedPaid = typeof sale.amountPaidPaise === 'number' ? sale.amountPaidPaise : 0;
  const resolvedCreditDue =
    typeof sale.creditDuePaise === 'number'
      ? sale.creditDuePaise
      : sale.paymentMode === 'credit'
        ? Math.max(0, resolvedTotal - Math.min(resolvedTotal, resolvedPaid))
        : 0;
  const resolvedCollected =
    typeof sale.collectedPaise === 'number'
      ? sale.collectedPaise
      : Math.max(0, resolvedTotal - resolvedCreditDue);

  return {
    pharmacyName: pData.name,
    address: `${pData.addressLine}, ${pData.city}, ${pData.state} - ${pData.pincode}`,
    gstin: pData.gstin || null,
    drugLicenceNo: pData.drugLicenceNo || null,
    phone: pData.phone || null,
    invoiceBranding: pData.invoiceBranding || {},
    invoiceNumber: sale.invoiceNumber,
    date: sale.createdAt ? new Date(sale.createdAt.toMillis()).toISOString() : new Date().toISOString(),
    customerName: sale.customerName || null,
    customerPhoneMasked: maskedPhone,
    status: sale.status,
    paymentStatus:
      sale.paymentStatus ||
      (sale.status === 'cancelled'
        ? 'cancelled'
        : resolvedCreditDue > 0
          ? resolvedCollected > 0
            ? 'partial'
            : 'credit'
          : 'paid'),
    items: (Array.isArray(sale.lines) ? sale.lines : []).map((l: any) => ({
      productName: l.productNameSnapshot,
      strength: l.strengthSnapshot || '',
      batchNumber: l.batchNumberSnapshot,
      expiryDate: l.expiryDateSnapshot,
      quantity: l.quantity,
      unitPricePaise: l.unitPricePaise,
      gstPercent: l.gstPercent,
      gstPaise: l.gstPaise,
      lineTotalPaise: l.lineTotalPaise,
    })),
    subtotalPaise: sale.subtotalPaise,
    discountPaise: sale.discountPaise,
    gstPaise: sale.gstPaise,
    roundOffPaise: sale.roundOffPaise,
    totalPaise: resolvedTotal,
    paymentMode: sale.paymentMode,
    paymentComponents: Array.isArray(sale.paymentComponents) ? sale.paymentComponents : [],
    collectedPaise: resolvedCollected,
    creditDuePaise: resolvedCreditDue,
    amountPaidPaise: resolvedPaid,
    changePaise: sale.changePaise || 0,
    shareExpiresAt: expiresAtRaw,
  };
});

// Scheduled Function: q) dailyExpiryDigest (06:00 Asia/Kolkata = 00:30 UTC)
export const dailyExpiryDigest = onSchedule({ schedule: '30 0 * * *', timeZone: 'Asia/Kolkata' }, async () => {
  const pharmaciesSnap = await db.collection('pharmacies').get();
  const now = new Date();
  const in30Days = new Date(now.getTime() + 30 * 24 * 3600 * 1000);

  for (const pDoc of pharmaciesSnap.docs) {
    const pharmacyId = pDoc.id;
    const batchesSnap = await db.collection('batches')
      .where('pharmacyId', '==', pharmacyId)
      .where('status', '==', 'active')
      .get();

    let expiredCount = 0;
    let expiring30Count = 0;

    for (const bDoc of batchesSnap.docs) {
      const b = bDoc.data();
      if (b.quantityOnHand > 0) {
        const expTime = new Date(b.expiryDate).getTime();
        if (expTime < now.getTime()) {
          expiredCount++;
        } else if (expTime <= in30Days.getTime()) {
          expiring30Count++;
        }
      }
    }

    await db.collection('pharmacies').doc(pharmacyId).collection('summary').doc('expiry').set({
      expiredCount,
      expiring30Count,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  // Automatically transition lapsed trial/active subscriptions to expired
  await runExpiredSubscriptionSweep();
});

// Stage 0: Admin SDK & named Firestore round-trip verification callable
export const verifyDatabaseRoundTrip = onCall({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
  if (!request.auth || !request.auth.token.email_verified) {
    throw new HttpsError('unauthenticated', 'Verified email is required.');
  }
  const uid = request.auth.uid;
  await checkRateLimit(uid, 'verifyDatabaseRoundTrip', true);
  return await verifyDatabaseReadWrite(db, firebaseAdminConfig, uid);
});

// Stage 13: Catalogue functions export
export {
  searchMedicines,
  addFromCatalogue,
  createManualMedicine,
  bulkImportPharmacyProducts,
} from './catalogue';

// Stage 14: Extended persistence & ledger operations export
export {
  savePurchaseDraft,
  upsertBranch,
  updatePharmacySettings,
  upsertCustomer,
  recordCustomerPayment,
  adjustCustomerUdhaar,
  upsertSupplier,
  recordSupplierPayment,
  createReturn,
  inspectSalesReturn,
  parkHeldBill,
  deleteHeldBill,
  recordOperatingExpense,
  voidOperatingExpense,
  logScanAuditEvent,
} from './operations';

// Stage 15: Advanced Inventory ERP & Multi-Branch operations export
export {
  confirmProductPackaging,
  adjustInventoryStock,
  createStockAdjustmentRequest,
  approveStockAdjustmentRequest,
  rejectStockAdjustmentRequest,
  dispatchStockTransfer,
  receiveStockTransfer,
  cancelStockTransfer,
  approveReorderDraftPos,
  runBranchMigration,
} from './inventoryErp';

// Stage 16: Platform Super Admin & SaaS Subscription Management exports
export {
  adminCheckStatus,
  adminListPharmacies,
  adminGetPharmacyDetails,
  adminUpdatePharmacyMembership,
  adminListPlatformAuditLogs,
  adminListUsers,
  getPharmacySubscriptionStatus,
} from './platformAdmin';
