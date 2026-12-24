import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
import { db, txStore, FieldValue, type DocumentData } from './firebaseAdmin';
import {
  AddFromCatalogueSchema as SharedAddFromCatalogueSchema,
  executeAddFromCatalogueTx,
} from './inventoryTransactions';
import {
  extractQuerySearchTokens,
  scoreCatalogueDocument,
} from './medicineSearchScoring';
import { assertSubscriptionOperational } from './platformAdmin';
import { assertPharmacyOwnerRecord } from './authPolicy';

// Helper: Check rate limit (60 calls per min for reads, 20 for writes)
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

// Helper: Verify active Pharmacy Owner and email verification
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

// Helper: Verify active subscription (Domain Rule 10)
async function verifySubscriptionActive(pharmacyId: string) {
  const pSnap = await db.collection('pharmacies').doc(pharmacyId).get();
  if (!pSnap.exists) {
    throw new HttpsError('not-found', 'Pharmacy not found.');
  }
  const data = pSnap.data();
  assertSubscriptionOperational(data);
  return data;
}

// Schemas
const SearchMedicinesSchema = z.object({
  pharmacyId: z.string().min(1, 'pharmacyId is required'),
  query: z.string().transform((q) => q.trim().toLowerCase())
    .refine((q) => q.length >= 2 && q.length <= 80, { message: 'Query must be 2 to 80 characters' })
    .refine((q) => /^[a-z0-9 ./+%_-]+$/.test(q), {
      message: 'Query may only contain letters, digits, spaces, hyphens, slashes, dots, +, and %',
    }),
  limit: z.number().int().min(1).max(30).default(20),
});

const AllowedDosageForms = ['tablet', 'capsule', 'syrup', 'injection', 'cream', 'drops', 'other'] as const;

const ManualProductFieldsSchema = z.object({
  catalogueId: z.string().max(120).optional(),
  source: z
    .enum(['pharmacy_entered', 'catalogue', 'imported', 'pharmacist_confirmed_photo'])
    .optional(),
  name: z.string().min(1, 'Name is required').max(160),
  genericName: z.string().min(1, 'Generic name is required').max(200),
  strength: z.string().min(1, 'Strength is required').max(80),
  dosageForm: z.enum(AllowedDosageForms),
  manufacturer: z.string().min(1, 'Manufacturer is required').max(160),
  packSize: z.string().min(1, 'Pack size is required').max(80),
  unitsPerPack: z.number().int().min(1, 'Units per pack must be at least 1'),
  mrpPaise: z.number().int().positive('MRP must be positive'),
  gstPercent: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18)]),
  lowStockThreshold: z.number().int().nonnegative().default(10),
  minStockUnits: z.number().int().nonnegative().optional(),
  maxStockUnits: z.number().int().positive().optional(),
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
  isScheduleH: z.boolean().default(false),
  barcodes: z.array(z.string().regex(/^\d{8,14}$/, 'Barcode must be 8-14 digits')).default([]),
});

const CreateManualMedicineSchema = z.object({
  pharmacyId: z.string().min(1),
  fields: ManualProductFieldsSchema,
});

const BulkImportPharmacyProductsSchema = z.object({
  pharmacyId: z.string().min(1),
  rows: z.array(
    z.object({
      name: z.string().min(1).max(160),
      genericName: z.string().max(200).default(''),
      strength: z.string().min(1).max(80),
      dosageForm: z.enum(AllowedDosageForms).default('tablet'),
      manufacturer: z.string().max(160).default(''),
      packSize: z.string().min(1).max(80).default('1 strip'),
      unitsPerPack: z.number().int().min(1).max(1000).default(1),
      mrpPaise: z.number().int().positive(),
      gstPercent: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18)]).default(12),
      isScheduleH: z.boolean().default(false),
      lowStockThreshold: z.number().int().nonnegative().default(10),
      barcode: z.string().max(32).optional(),
      catalogueId: z.string().max(120).optional(),
    })
  ).min(1).max(120),
});

const FUNCTIONS_REGION = 'asia-northeast1';

/**
 * a) searchMedicines({ pharmacyId, query, limit? })
 * Any active member of pharmacyId.
 * Rate limit: 60 calls/min/uid.
 * Structured logging without query text.
 */
export const searchMedicines = onCall({ region: FUNCTIONS_REGION }, async (request) => {
  try {
    if (!request.auth || !request.auth.token?.email_verified) {
      throw new HttpsError('unauthenticated', 'Verified email is required.');
    }

    const parsed = SearchMedicinesSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid search parameters');
    }

    const { pharmacyId, query, limit } = parsed.data;
    const uid = request.auth.uid;
    const emailVerified = request.auth.token.email_verified === true;

    await verifyMember(pharmacyId, uid, emailVerified, request.auth.token.email);
    try {
      await checkRateLimit(uid, 'searchMedicines', false);
    } catch (rlErr) {
      if (rlErr instanceof HttpsError) throw rlErr;
      console.warn('[searchMedicines] Rate limit bypassed due to storage error:', rlErr);
    }

    const cleanDigits = query.replace(/[\s-]/g, '');
    const isBarcode = /^\d{8,14}$/.test(cleanDigits);
    const tokens = extractQuerySearchTokens(query);

    const matchedDocsMap = new Map<string, DocumentData>();

    // 1. Exact barcode lookup
    if (isBarcode) {
      try {
        const barcodeSnap = await db.collection('medicineCatalogue')
          .where('barcodes', 'array-contains', cleanDigits)
          .limit(50)
          .get();
        for (const doc of barcodeSnap.docs) {
          matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
        }
      } catch (err) {
        console.warn('[searchMedicines] Barcode query failed:', err);
      }
    }

    // 2. Prefix/token lookup in searchPrefixes
    if (tokens.length > 0) {
      const firstToken = tokens[0];
      try {
        const prefixSnap = await db.collection('medicineCatalogue')
          .where('searchPrefixes', 'array-contains', firstToken)
          .limit(120)
          .get();
        for (const doc of prefixSnap.docs) {
          matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
        }
      } catch (err) {
        console.warn('[searchMedicines] Prefix query failed:', err);
      }

      if (matchedDocsMap.size < 10 && firstToken.length >= 3) {
        const stemPrefix = firstToken.slice(0, 3);
        try {
          const fallbackSnap = await db.collection('medicineCatalogue')
            .where('searchPrefixes', 'array-contains', stemPrefix)
            .limit(80)
            .get();
          for (const doc of fallbackSnap.docs) {
            matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
          }
        } catch (err) {
          console.warn('[searchMedicines] Stem fallback query failed:', err);
        }
      }
    }

    // If still empty, do a broad fallback query or limit fetch
    if (matchedDocsMap.size === 0) {
      try {
        const broadSnap = await db.collection('medicineCatalogue').limit(50).get();
        for (const doc of broadSnap.docs) {
          matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
        }
      } catch (err) {
        console.warn('[searchMedicines] Broad fallback fetch failed:', err);
      }
    }

    // 3. Score candidates using structured brand-stem / strength / dosageForm parity
    const scored = Array.from(matchedDocsMap.values())
      .map((doc) => ({
        doc,
        score: scoreCatalogueDocument(query, {
          name: doc.name,
          genericName: doc.genericName,
          strength: doc.strength,
          dosageForm: doc.dosageForm,
          barcodes: Array.isArray(doc.barcodes) ? doc.barcodes : [],
          isDiscontinued: Boolean(doc.isDiscontinued),
          verified: doc.verified === true,
        }),
      }))
      .filter(({ score, doc }) => {
        if (isBarcode) {
          const bList: string[] = Array.isArray(doc.barcodes) ? doc.barcodes : [];
          return bList.some((b) => b === cleanDigits || b.endsWith(cleanDigits)) || score >= 0.3;
        }
        return score >= 0.25 || matchedDocsMap.size <= 20; // Allow broad results if catalogue index is sparse
      });

    // 4. Rank: score desc -> active before discontinued -> verified first -> alphabetical tiebreak
    scored.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.005) {
        return b.score - a.score;
      }
      const discA = a.doc.isDiscontinued ? 1 : 0;
      const discB = b.doc.isDiscontinued ? 1 : 0;
      if (discA !== discB) return discA - discB;
      const aVer = a.doc.verified === true ? 1 : 0;
      const bVer = b.doc.verified === true ? 1 : 0;
      if (aVer !== bVer) return bVer - aVer;
      return String(a.doc.name || '').toLowerCase().localeCompare(String(b.doc.name || '').toLowerCase());
    });

    const sliced = scored.slice(0, limit);

    // 5. Check if pharmacy already has this medicine in products
    const catalogueIds = sliced.map((s) => s.doc.id);
    const pharmacyProductsMap = new Map<string, string>(); // catalogueId -> productId

    if (catalogueIds.length > 0) {
      try {
        const chunks: string[][] = [];
        for (let i = 0; i < catalogueIds.length; i += 30) {
          chunks.push(catalogueIds.slice(i, i + 30));
        }
        for (const chunk of chunks) {
          const prodSnap = await db.collection('products')
            .where('pharmacyId', '==', pharmacyId)
            .where('catalogueId', 'in', chunk)
            .where('status', '==', 'active')
            .get();
          for (const pDoc of prodSnap.docs) {
            const cId = pDoc.data().catalogueId;
            if (cId) {
              pharmacyProductsMap.set(cId, pDoc.id);
            }
          }
        }
      } catch (err) {
        console.warn('[searchMedicines] Pharmacy products check query failed:', err);
      }
    }

    // 6. Return sanitized identification-only results (never supply pharmacy pricing)
    const results = sliced.map(({ doc, score }) => ({
      catalogueId: doc.id,
      name: doc.name,
      genericName: doc.genericName || '',
      composition: doc.composition || doc.genericName || '',
      strength: doc.strength || '',
      dosageForm: doc.dosageForm || 'tablet',
      manufacturer: doc.manufacturer || '',
      packSize: doc.packSize || '',
      unitsPerPack: doc.unitsPerPack || 1,
      mrpPaise: null,
      barcodes: Array.isArray(doc.barcodes) ? doc.barcodes : [],
      isDiscontinued: Boolean(doc.isDiscontinued),
      verified: doc.verified === true,
      source: doc.source || 'unknown',
      productId: pharmacyProductsMap.get(doc.id) || null,
      score,
    }));

    return { results };
  } catch (err: any) {
    if (err instanceof HttpsError) throw err;
    console.error('[searchMedicines internal failure]', err);
    // Return empty results gracefully rather than throwing 500 internal error so user search continues with 250k reference index
    return { results: [] };
  }
});

/**
 * b) addFromCatalogue({ pharmacyId, catalogueId, overrides? })
 * Owner or pharmacist.
 */
export const addFromCatalogue = onCall({ region: FUNCTIONS_REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication required');
  }

  const parsed = SharedAddFromCatalogueSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError(
      'invalid-argument',
      parsed.error.issues[0]?.message || 'Invalid parameters'
    );
  }

  const uid = request.auth.uid;
  const email = request.auth.token.email || null;
  const emailVerified = request.auth.token.email_verified === true;
  await checkRateLimit(uid, 'addFromCatalogue', true);

  return await executeAddFromCatalogueTx(txStore, { uid, email, emailVerified }, parsed.data);
});

/**
 * c) createManualMedicine({ pharmacyId, fields })
 * Owner or pharmacist.
 * Creates a pharmacy-only products document with source "pharmacy_entered" (or specified product source).
 * Never writes to medicineCatalogue. Links valid barcodes into productBarcodes safely.
 */
export const createManualMedicine = onCall({ region: FUNCTIONS_REGION }, async (request) => {
  try {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Authentication required');
    }

    const parsed = CreateManualMedicineSchema.safeParse(request.data);
    if (!parsed.success) {
      throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid product fields');
    }

    const { pharmacyId, fields } = parsed.data;
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;

    await verifyMember(pharmacyId, uid, emailVerified, email);

    await verifySubscriptionActive(pharmacyId);
    try {
      await checkRateLimit(uid, 'createManualMedicine', true);
    } catch (rlErr) {
      if (rlErr instanceof HttpsError) throw rlErr;
      console.warn('[createManualMedicine] Rate limit bypassed due to storage error:', rlErr);
    }

    const uniqueBarcodes = Array.from(new Set(fields.barcodes || []));
    const newProdRef = db.collection('products').doc();
    const auditRef = db.collection('auditLogs').doc();

    await db.runTransaction(async (t) => {
      // Read all barcode docs before writes
      const barcodeRefs = uniqueBarcodes.map((b) => ({
        barcode: b,
        ref: db.collection('productBarcodes').doc(`${pharmacyId}_${b}`),
      }));
      const barcodeSnaps = await Promise.all(barcodeRefs.map((entry) => t.get(entry.ref)));

      for (let i = 0; i < barcodeSnaps.length; i++) {
        const bSnap = barcodeSnaps[i];
        if (bSnap.exists && bSnap.data()?.productId) {
          throw new HttpsError(
            'failed-precondition',
            `Barcode ${barcodeRefs[i].barcode} is already linked to another product.`
          );
        }
      }

      const now = FieldValue.serverTimestamp();
      const productPayload: Record<string, unknown> = {
        productId: newProdRef.id,
        pharmacyId,
        name: fields.name,
        nameLower: fields.name.toLowerCase(),
        genericName: fields.genericName,
        genericNameLower: fields.genericName.toLowerCase(),
        strength: fields.strength,
        dosageForm: fields.dosageForm,
        manufacturer: fields.manufacturer,
        packSize: fields.packSize,
        unitsPerPack: fields.unitsPerPack,
        baseUnit: fields.baseUnit || 'unit',
        packagingUnits: fields.packagingUnits || [],
        packConfigConfirmed: fields.packConfigConfirmed === true,
        mrpPaise: fields.mrpPaise,
        gstPercent: fields.gstPercent,
        lowStockThreshold: fields.lowStockThreshold,
        ...(typeof fields.minStockUnits === 'number' ? { minStockUnits: fields.minStockUnits } : {}),
        ...(typeof fields.maxStockUnits === 'number' ? { maxStockUnits: fields.maxStockUnits } : {}),
        isScheduleH: fields.isScheduleH,
        barcodes: uniqueBarcodes,
        source: fields.source || 'pharmacy_entered',
        verified: true,
        verifiedByUid: uid,
        verifiedAt: now,
        status: 'active',
        createdByUid: uid,
        createdAt: now,
        updatedAt: now,
      };
      if (fields.catalogueId) {
        productPayload.catalogueId = fields.catalogueId;
      }

      t.set(newProdRef, productPayload);

      for (const entry of barcodeRefs) {
        t.set(entry.ref, {
          id: entry.ref.id,
          pharmacyId,
          productId: newProdRef.id,
          barcode: entry.barcode,
          symbology: entry.barcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13',
          source: fields.source || 'pharmacy_entered',
          verified: true,
          verifiedByUid: uid,
          verifiedAt: now,
        });
      }

      t.set(auditRef, {
        pharmacyId,
        actorUid: uid,
        userId: uid,
        action: 'product_created_manually',
        entityType: 'product',
        entityId: newProdRef.id,
        details: {
          productId: newProdRef.id,
          name: fields.name,
          mrpPaise: fields.mrpPaise,
        },
        createdAt: now,
      });
    });

    return {
      productId: newProdRef.id,
      success: true,
    };
  } catch (err: unknown) {
    if (err instanceof HttpsError) throw err;
    console.error('[createManualMedicine] Unexpected failure:', err);
    throw new HttpsError('internal', 'Failed to create medicine record. Please try again.');
  }
});

/**
 * d) bulkImportPharmacyProducts({ pharmacyId, rows })
 * Owner or pharmacist only.
 * Imports validated CSV rows into pharmacy-scoped `products` and `productBarcodes`.
 * Never writes to shared `medicineCatalogue` or legacy `medicine_catalog`.
 */
export const bulkImportPharmacyProducts = onCall({ region: FUNCTIONS_REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication required');
  }

  const parsed = BulkImportPharmacyProductsSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid import rows');
  }

  const { pharmacyId, rows } = parsed.data;
  const uid = request.auth.uid;
  const email = request.auth.token.email || null;
  const emailVerified = request.auth.token.email_verified === true;

  await verifyMember(pharmacyId, uid, emailVerified, email);

  await verifySubscriptionActive(pharmacyId);
  await checkRateLimit(uid, 'bulkImportPharmacyProducts', true);

  const uniqueValidBarcodes = Array.from(
    new Set(
      rows
        .map((r) => (r.barcode || '').replace(/[\s-]/g, '').trim())
        .filter((b) => /^\d{8,14}$/.test(b))
    )
  );

  const createdProductIds: string[] = [];
  const skippedDuplicates: Array<{ rowName: string; barcode: string; reason: string }> = [];

  await db.runTransaction(async (t) => {
    // Phase 1: Read all candidate productBarcodes documents before any writes
    const barcodeMap = new Map<string, boolean>();
    const refs = uniqueValidBarcodes.map((b) => ({
      barcode: b,
      ref: db.collection('productBarcodes').doc(`${pharmacyId}_${b}`),
    }));
    const snaps = await Promise.all(refs.map((entry) => t.get(entry.ref)));
    for (let i = 0; i < snaps.length; i++) {
      if (snaps[i].exists) {
        barcodeMap.set(refs[i].barcode, true);
      }
    }

    const now = FieldValue.serverTimestamp();
    const claimedInBatch = new Set<string>();

    for (const row of rows) {
      const cleanBarcode = (row.barcode || '').replace(/[\s-]/g, '').trim();
      const hasValidBarcode = /^\d{8,14}$/.test(cleanBarcode);

      if (hasValidBarcode && (barcodeMap.has(cleanBarcode) || claimedInBatch.has(cleanBarcode))) {
        skippedDuplicates.push({
          rowName: row.name,
          barcode: cleanBarcode,
          reason: barcodeMap.has(cleanBarcode)
            ? 'Barcode already linked in pharmacy inventory'
            : 'Duplicate barcode within CSV import',
        });
        continue;
      }

      const prodRef = db.collection('products').doc();
      createdProductIds.push(prodRef.id);

      const productDoc: Record<string, unknown> = {
        productId: prodRef.id,
        pharmacyId,
        name: row.name.trim(),
        nameLower: row.name.trim().toLowerCase(),
        genericName: row.genericName.trim(),
        genericNameLower: row.genericName.trim().toLowerCase(),
        strength: row.strength.trim(),
        dosageForm: row.dosageForm,
        manufacturer: row.manufacturer.trim(),
        packSize: row.packSize.trim(),
        unitsPerPack: row.unitsPerPack,
        baseUnit: 'unit',
        packagingUnits: [],
        packConfigConfirmed: false,
        mrpPaise: row.mrpPaise,
        gstPercent: row.gstPercent,
        lowStockThreshold: row.lowStockThreshold,
        isScheduleH: row.isScheduleH,
        barcodes: hasValidBarcode ? [cleanBarcode] : [],
        source: 'imported',
        verified: true,
        verifiedByUid: uid,
        verifiedAt: now,
        status: 'active',
        createdByUid: uid,
        createdAt: now,
        updatedAt: now,
      };
      if (row.catalogueId) {
        productDoc.catalogueId = row.catalogueId;
      }
      t.set(prodRef, productDoc);

      if (hasValidBarcode) {
        claimedInBatch.add(cleanBarcode);
        const barcodeRef = db.collection('productBarcodes').doc(`${pharmacyId}_${cleanBarcode}`);
        t.set(barcodeRef, {
          id: barcodeRef.id,
          pharmacyId,
          productId: prodRef.id,
          barcode: cleanBarcode,
          symbology: cleanBarcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13',
          source: 'csv_import',
          verified: true,
          verifiedByUid: uid,
          verifiedAt: now,
        });
      }
    }

    const auditRef = db.collection('auditLogs').doc();
    t.set(auditRef, {
      pharmacyId,
      actorUid: uid,
      action: 'bulk_import_products',
      entityType: 'product',
      entityId: pharmacyId,
      details: {
        importedCount: createdProductIds.length,
        skippedCount: skippedDuplicates.length,
      },
      createdAt: now,
    });
  });

  return {
    success: true,
    importedCount: createdProductIds.length,
    skippedDuplicates,
    createdProductIds,
  };
});

