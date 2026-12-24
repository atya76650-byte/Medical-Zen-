"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bulkImportPharmacyProducts = exports.createManualMedicine = exports.addFromCatalogue = exports.searchMedicines = void 0;
const https_1 = require("firebase-functions/v2/https");
const zod_1 = require("zod");
const firebaseAdmin_1 = require("./firebaseAdmin");
const inventoryTransactions_1 = require("./inventoryTransactions");
const medicineSearchScoring_1 = require("./medicineSearchScoring");
const platformAdmin_1 = require("./platformAdmin");
const authPolicy_1 = require("./authPolicy");
// Helper: Check rate limit (60 calls per min for reads, 20 for writes)
async function checkRateLimit(uid, funcName, isWrite) {
    const limit = isWrite ? 20 : 60;
    const now = Date.now();
    const windowKey = `${uid}_${funcName}_${Math.floor(now / 60000)}`;
    const ref = firebaseAdmin_1.db.collection('rateLimits').doc(windowKey);
    await firebaseAdmin_1.db.runTransaction(async (t) => {
        const doc = await t.get(ref);
        const count = doc.exists ? (doc.data()?.count || 0) : 0;
        if (count >= limit) {
            throw new https_1.HttpsError('resource-exhausted', 'Rate limit exceeded. Try again in a minute.');
        }
        t.set(ref, { count: count + 1, windowStart: Math.floor(now / 60000) * 60000 }, { merge: true });
    });
}
// Helper: Verify active Pharmacy Owner and email verification
async function verifyMember(pharmacyId, uid, emailVerified, email) {
    if (!emailVerified) {
        throw new https_1.HttpsError('unauthenticated', 'Verified email is required.');
    }
    const [memSnap, pSnap] = await Promise.all([
        firebaseAdmin_1.db.collection('memberships').doc(`${pharmacyId}_${uid}`).get(),
        firebaseAdmin_1.db.collection('pharmacies').doc(pharmacyId).get(),
    ]);
    return (0, authPolicy_1.assertPharmacyOwnerRecord)({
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
async function verifySubscriptionActive(pharmacyId) {
    const pSnap = await firebaseAdmin_1.db.collection('pharmacies').doc(pharmacyId).get();
    if (!pSnap.exists) {
        throw new https_1.HttpsError('not-found', 'Pharmacy not found.');
    }
    const data = pSnap.data();
    (0, platformAdmin_1.assertSubscriptionOperational)(data);
    return data;
}
// Schemas
const SearchMedicinesSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string().min(1, 'pharmacyId is required'),
    query: zod_1.z.string().transform((q) => q.trim().toLowerCase())
        .refine((q) => q.length >= 2 && q.length <= 80, { message: 'Query must be 2 to 80 characters' })
        .refine((q) => /^[a-z0-9 ./+%_-]+$/.test(q), {
        message: 'Query may only contain letters, digits, spaces, hyphens, slashes, dots, +, and %',
    }),
    limit: zod_1.z.number().int().min(1).max(30).default(20),
});
const AllowedDosageForms = ['tablet', 'capsule', 'syrup', 'injection', 'cream', 'drops', 'other'];
const ManualProductFieldsSchema = zod_1.z.object({
    catalogueId: zod_1.z.string().max(120).optional(),
    source: zod_1.z
        .enum(['pharmacy_entered', 'catalogue', 'imported', 'pharmacist_confirmed_photo'])
        .optional(),
    name: zod_1.z.string().min(1, 'Name is required').max(160),
    genericName: zod_1.z.string().min(1, 'Generic name is required').max(200),
    strength: zod_1.z.string().min(1, 'Strength is required').max(80),
    dosageForm: zod_1.z.enum(AllowedDosageForms),
    manufacturer: zod_1.z.string().min(1, 'Manufacturer is required').max(160),
    packSize: zod_1.z.string().min(1, 'Pack size is required').max(80),
    unitsPerPack: zod_1.z.number().int().min(1, 'Units per pack must be at least 1'),
    mrpPaise: zod_1.z.number().int().positive('MRP must be positive'),
    gstPercent: zod_1.z.union([zod_1.z.literal(0), zod_1.z.literal(5), zod_1.z.literal(12), zod_1.z.literal(18)]),
    lowStockThreshold: zod_1.z.number().int().nonnegative().default(10),
    minStockUnits: zod_1.z.number().int().nonnegative().optional(),
    maxStockUnits: zod_1.z.number().int().positive().optional(),
    baseUnit: zod_1.z.string().min(1).max(30).optional(),
    packagingUnits: zod_1.z
        .array(zod_1.z.object({
        unitName: zod_1.z.enum(['box', 'strip', 'tablet', 'bottle', 'pack', 'unit']),
        label: zod_1.z.string().min(1).max(60),
        unitsPerPackaging: zod_1.z.number().int().min(1).max(10000),
        isDefaultSaleUnit: zod_1.z.boolean().optional(),
        isDefaultPurchaseUnit: zod_1.z.boolean().optional(),
    }))
        .max(10)
        .optional(),
    packConfigConfirmed: zod_1.z.boolean().optional(),
    isScheduleH: zod_1.z.boolean().default(false),
    barcodes: zod_1.z.array(zod_1.z.string().regex(/^\d{8,14}$/, 'Barcode must be 8-14 digits')).default([]),
});
const CreateManualMedicineSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string().min(1),
    fields: ManualProductFieldsSchema,
});
const BulkImportPharmacyProductsSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string().min(1),
    rows: zod_1.z.array(zod_1.z.object({
        name: zod_1.z.string().min(1).max(160),
        genericName: zod_1.z.string().max(200).default(''),
        strength: zod_1.z.string().min(1).max(80),
        dosageForm: zod_1.z.enum(AllowedDosageForms).default('tablet'),
        manufacturer: zod_1.z.string().max(160).default(''),
        packSize: zod_1.z.string().min(1).max(80).default('1 strip'),
        unitsPerPack: zod_1.z.number().int().min(1).max(1000).default(1),
        mrpPaise: zod_1.z.number().int().positive(),
        gstPercent: zod_1.z.union([zod_1.z.literal(0), zod_1.z.literal(5), zod_1.z.literal(12), zod_1.z.literal(18)]).default(12),
        isScheduleH: zod_1.z.boolean().default(false),
        lowStockThreshold: zod_1.z.number().int().nonnegative().default(10),
        barcode: zod_1.z.string().max(32).optional(),
        catalogueId: zod_1.z.string().max(120).optional(),
    })).min(1).max(120),
});
const FUNCTIONS_REGION = 'asia-northeast1';
/**
 * a) searchMedicines({ pharmacyId, query, limit? })
 * Any active member of pharmacyId.
 * Rate limit: 60 calls/min/uid.
 * Structured logging without query text.
 */
exports.searchMedicines = (0, https_1.onCall)({ region: FUNCTIONS_REGION }, async (request) => {
    try {
        if (!request.auth || !request.auth.token?.email_verified) {
            throw new https_1.HttpsError('unauthenticated', 'Verified email is required.');
        }
        const parsed = SearchMedicinesSchema.safeParse(request.data);
        if (!parsed.success) {
            throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid search parameters');
        }
        const { pharmacyId, query, limit } = parsed.data;
        const uid = request.auth.uid;
        const emailVerified = request.auth.token.email_verified === true;
        await verifyMember(pharmacyId, uid, emailVerified, request.auth.token.email);
        try {
            await checkRateLimit(uid, 'searchMedicines', false);
        }
        catch (rlErr) {
            if (rlErr instanceof https_1.HttpsError)
                throw rlErr;
            console.warn('[searchMedicines] Rate limit bypassed due to storage error:', rlErr);
        }
        const cleanDigits = query.replace(/[\s-]/g, '');
        const isBarcode = /^\d{8,14}$/.test(cleanDigits);
        const tokens = (0, medicineSearchScoring_1.extractQuerySearchTokens)(query);
        const matchedDocsMap = new Map();
        // 1. Exact barcode lookup
        if (isBarcode) {
            try {
                const barcodeSnap = await firebaseAdmin_1.db.collection('medicineCatalogue')
                    .where('barcodes', 'array-contains', cleanDigits)
                    .limit(50)
                    .get();
                for (const doc of barcodeSnap.docs) {
                    matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
                }
            }
            catch (err) {
                console.warn('[searchMedicines] Barcode query failed:', err);
            }
        }
        // 2. Prefix/token lookup in searchPrefixes
        if (tokens.length > 0) {
            const firstToken = tokens[0];
            try {
                const prefixSnap = await firebaseAdmin_1.db.collection('medicineCatalogue')
                    .where('searchPrefixes', 'array-contains', firstToken)
                    .limit(120)
                    .get();
                for (const doc of prefixSnap.docs) {
                    matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
                }
            }
            catch (err) {
                console.warn('[searchMedicines] Prefix query failed:', err);
            }
            if (matchedDocsMap.size < 10 && firstToken.length >= 3) {
                const stemPrefix = firstToken.slice(0, 3);
                try {
                    const fallbackSnap = await firebaseAdmin_1.db.collection('medicineCatalogue')
                        .where('searchPrefixes', 'array-contains', stemPrefix)
                        .limit(80)
                        .get();
                    for (const doc of fallbackSnap.docs) {
                        matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
                    }
                }
                catch (err) {
                    console.warn('[searchMedicines] Stem fallback query failed:', err);
                }
            }
        }
        // If still empty, do a broad fallback query or limit fetch
        if (matchedDocsMap.size === 0) {
            try {
                const broadSnap = await firebaseAdmin_1.db.collection('medicineCatalogue').limit(50).get();
                for (const doc of broadSnap.docs) {
                    matchedDocsMap.set(doc.id, { id: doc.id, ...doc.data() });
                }
            }
            catch (err) {
                console.warn('[searchMedicines] Broad fallback fetch failed:', err);
            }
        }
        // 3. Score candidates using structured brand-stem / strength / dosageForm parity
        const scored = Array.from(matchedDocsMap.values())
            .map((doc) => ({
            doc,
            score: (0, medicineSearchScoring_1.scoreCatalogueDocument)(query, {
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
                const bList = Array.isArray(doc.barcodes) ? doc.barcodes : [];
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
            if (discA !== discB)
                return discA - discB;
            const aVer = a.doc.verified === true ? 1 : 0;
            const bVer = b.doc.verified === true ? 1 : 0;
            if (aVer !== bVer)
                return bVer - aVer;
            return String(a.doc.name || '').toLowerCase().localeCompare(String(b.doc.name || '').toLowerCase());
        });
        const sliced = scored.slice(0, limit);
        // 5. Check if pharmacy already has this medicine in products
        const catalogueIds = sliced.map((s) => s.doc.id);
        const pharmacyProductsMap = new Map(); // catalogueId -> productId
        if (catalogueIds.length > 0) {
            try {
                const chunks = [];
                for (let i = 0; i < catalogueIds.length; i += 30) {
                    chunks.push(catalogueIds.slice(i, i + 30));
                }
                for (const chunk of chunks) {
                    const prodSnap = await firebaseAdmin_1.db.collection('products')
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
            }
            catch (err) {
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
    }
    catch (err) {
        if (err instanceof https_1.HttpsError)
            throw err;
        console.error('[searchMedicines internal failure]', err);
        // Return empty results gracefully rather than throwing 500 internal error so user search continues with 250k reference index
        return { results: [] };
    }
});
/**
 * b) addFromCatalogue({ pharmacyId, catalogueId, overrides? })
 * Owner or pharmacist.
 */
exports.addFromCatalogue = (0, https_1.onCall)({ region: FUNCTIONS_REGION }, async (request) => {
    if (!request.auth) {
        throw new https_1.HttpsError('unauthenticated', 'Authentication required');
    }
    const parsed = inventoryTransactions_1.AddFromCatalogueSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid parameters');
    }
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;
    await checkRateLimit(uid, 'addFromCatalogue', true);
    return await (0, inventoryTransactions_1.executeAddFromCatalogueTx)(firebaseAdmin_1.txStore, { uid, email, emailVerified }, parsed.data);
});
/**
 * c) createManualMedicine({ pharmacyId, fields })
 * Owner or pharmacist.
 * Creates a pharmacy-only products document with source "pharmacy_entered" (or specified product source).
 * Never writes to medicineCatalogue. Links valid barcodes into productBarcodes safely.
 */
exports.createManualMedicine = (0, https_1.onCall)({ region: FUNCTIONS_REGION }, async (request) => {
    try {
        if (!request.auth) {
            throw new https_1.HttpsError('unauthenticated', 'Authentication required');
        }
        const parsed = CreateManualMedicineSchema.safeParse(request.data);
        if (!parsed.success) {
            throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid product fields');
        }
        const { pharmacyId, fields } = parsed.data;
        const uid = request.auth.uid;
        const email = request.auth.token.email || null;
        const emailVerified = request.auth.token.email_verified === true;
        await verifyMember(pharmacyId, uid, emailVerified, email);
        await verifySubscriptionActive(pharmacyId);
        try {
            await checkRateLimit(uid, 'createManualMedicine', true);
        }
        catch (rlErr) {
            if (rlErr instanceof https_1.HttpsError)
                throw rlErr;
            console.warn('[createManualMedicine] Rate limit bypassed due to storage error:', rlErr);
        }
        const uniqueBarcodes = Array.from(new Set(fields.barcodes || []));
        const newProdRef = firebaseAdmin_1.db.collection('products').doc();
        const auditRef = firebaseAdmin_1.db.collection('auditLogs').doc();
        await firebaseAdmin_1.db.runTransaction(async (t) => {
            // Read all barcode docs before writes
            const barcodeRefs = uniqueBarcodes.map((b) => ({
                barcode: b,
                ref: firebaseAdmin_1.db.collection('productBarcodes').doc(`${pharmacyId}_${b}`),
            }));
            const barcodeSnaps = await Promise.all(barcodeRefs.map((entry) => t.get(entry.ref)));
            for (let i = 0; i < barcodeSnaps.length; i++) {
                const bSnap = barcodeSnaps[i];
                if (bSnap.exists && bSnap.data()?.productId) {
                    throw new https_1.HttpsError('failed-precondition', `Barcode ${barcodeRefs[i].barcode} is already linked to another product.`);
                }
            }
            const now = firebaseAdmin_1.FieldValue.serverTimestamp();
            const productPayload = {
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
    }
    catch (err) {
        if (err instanceof https_1.HttpsError)
            throw err;
        console.error('[createManualMedicine] Unexpected failure:', err);
        throw new https_1.HttpsError('internal', 'Failed to create medicine record. Please try again.');
    }
});
/**
 * d) bulkImportPharmacyProducts({ pharmacyId, rows })
 * Owner or pharmacist only.
 * Imports validated CSV rows into pharmacy-scoped `products` and `productBarcodes`.
 * Never writes to shared `medicineCatalogue` or legacy `medicine_catalog`.
 */
exports.bulkImportPharmacyProducts = (0, https_1.onCall)({ region: FUNCTIONS_REGION }, async (request) => {
    if (!request.auth) {
        throw new https_1.HttpsError('unauthenticated', 'Authentication required');
    }
    const parsed = BulkImportPharmacyProductsSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid import rows');
    }
    const { pharmacyId, rows } = parsed.data;
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;
    await verifyMember(pharmacyId, uid, emailVerified, email);
    await verifySubscriptionActive(pharmacyId);
    await checkRateLimit(uid, 'bulkImportPharmacyProducts', true);
    const uniqueValidBarcodes = Array.from(new Set(rows
        .map((r) => (r.barcode || '').replace(/[\s-]/g, '').trim())
        .filter((b) => /^\d{8,14}$/.test(b))));
    const createdProductIds = [];
    const skippedDuplicates = [];
    await firebaseAdmin_1.db.runTransaction(async (t) => {
        // Phase 1: Read all candidate productBarcodes documents before any writes
        const barcodeMap = new Map();
        const refs = uniqueValidBarcodes.map((b) => ({
            barcode: b,
            ref: firebaseAdmin_1.db.collection('productBarcodes').doc(`${pharmacyId}_${b}`),
        }));
        const snaps = await Promise.all(refs.map((entry) => t.get(entry.ref)));
        for (let i = 0; i < snaps.length; i++) {
            if (snaps[i].exists) {
                barcodeMap.set(refs[i].barcode, true);
            }
        }
        const now = firebaseAdmin_1.FieldValue.serverTimestamp();
        const claimedInBatch = new Set();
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
            const prodRef = firebaseAdmin_1.db.collection('products').doc();
            createdProductIds.push(prodRef.id);
            const productDoc = {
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
                const barcodeRef = firebaseAdmin_1.db.collection('productBarcodes').doc(`${pharmacyId}_${cleanBarcode}`);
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
        const auditRef = firebaseAdmin_1.db.collection('auditLogs').doc();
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
