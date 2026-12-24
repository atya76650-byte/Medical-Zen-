"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminListUsers = exports.adminListPlatformAuditLogs = exports.adminUpdatePharmacyMembership = exports.adminGetPharmacyDetails = exports.adminListPharmacies = exports.adminCheckStatus = exports.runBranchMigration = exports.approveReorderDraftPos = exports.cancelStockTransfer = exports.receiveStockTransfer = exports.dispatchStockTransfer = exports.rejectStockAdjustmentRequest = exports.approveStockAdjustmentRequest = exports.createStockAdjustmentRequest = exports.adjustInventoryStock = exports.confirmProductPackaging = exports.logScanAuditEvent = exports.voidOperatingExpense = exports.recordOperatingExpense = exports.deleteHeldBill = exports.parkHeldBill = exports.inspectSalesReturn = exports.createReturn = exports.recordSupplierPayment = exports.upsertSupplier = exports.adjustCustomerUdhaar = exports.recordCustomerPayment = exports.upsertCustomer = exports.updatePharmacySettings = exports.upsertBranch = exports.savePurchaseDraft = exports.bulkImportPharmacyProducts = exports.createManualMedicine = exports.addFromCatalogue = exports.searchMedicines = exports.verifyDatabaseRoundTrip = exports.dailyExpiryDigest = exports.getSharedInvoice = exports.rotateShareLink = exports.revokeShareLink = exports.changeBatchStatus = exports.cancelSale = exports.postSale = exports.postPurchase = exports.identifyFromPhoto = exports.lookupBarcode = exports.linkBarcode = exports.upsertProduct = exports.updatePharmacy = exports.createPharmacy = void 0;
exports.getPharmacySubscriptionStatus = void 0;
const v2_1 = require("firebase-functions/v2");
const https_1 = require("firebase-functions/v2/https");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const params_1 = require("firebase-functions/params");
const zod_1 = require("zod");
const crypto = __importStar(require("crypto"));
const genai_1 = require("@google/genai");
const firebaseAdmin_1 = require("./firebaseAdmin");
const inventoryTransactions_1 = require("./inventoryTransactions");
const operations_1 = require("./operations");
const platformAdmin_1 = require("./platformAdmin");
const pharmacyRegistration_1 = require("./pharmacyRegistration");
const authPolicy_1 = require("./authPolicy");
const FUNCTIONS_REGION = 'asia-northeast1';
(0, v2_1.setGlobalOptions)({ region: FUNCTIONS_REGION });
// Secrets
const geminiApiKey = (0, params_1.defineSecret)('GEMINI_API_KEY');
const upcitemdbApiKey = (0, params_1.defineSecret)('UPCITEMDB_API_KEY');
// Constants
const GEMINI_FLASH_MODEL = 'gemini-2.5-flash';
const ENFORCE_APP_CHECK = process.env.FUNCTIONS_ENFORCE_APPCHECK === 'true';
// Rate Limiting Helper (sliding 1-minute window)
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
// Pharmacy Owner & Membership Verification Helper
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
// Subscription Check (Domain Rule 10 + expiry date & suspended/inactive/pending enforcement)
async function verifySubscriptionActive(pharmacyId) {
    const pSnap = await firebaseAdmin_1.db.collection('pharmacies').doc(pharmacyId).get();
    if (!pSnap.exists) {
        throw new https_1.HttpsError('not-found', 'Pharmacy not found.');
    }
    const data = pSnap.data();
    (0, platformAdmin_1.assertSubscriptionOperational)(data);
    return data;
}
// Math & transaction logic lives in ./inventoryTransactions
// a) createPharmacy
exports.createPharmacy = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth || !request.auth.token.email_verified) {
        throw new https_1.HttpsError('unauthenticated', 'User must have a verified email.');
    }
    const uid = request.auth.uid;
    const email = (request.auth.token.email || '').toLowerCase();
    await checkRateLimit(uid, 'createPharmacy', true);
    try {
        return await (0, pharmacyRegistration_1.executeCreatePharmacyTx)(firebaseAdmin_1.txStore, {
            uid,
            email,
            emailVerified: request.auth.token.email_verified === true,
        }, request.data, (nowMs) => firebaseAdmin_1.Timestamp.fromMillis(nowMs + 30 * 24 * 60 * 60 * 1000));
    }
    catch (err) {
        if (err instanceof https_1.HttpsError) {
            throw err;
        }
        // Safe diagnostic log (no passwords, tokens, or PII)
        console.error('[createPharmacy] Unexpected backend error', {
            uid,
            projectId: firebaseAdmin_1.firebaseAdminConfig.projectId,
            databaseId: firebaseAdmin_1.firebaseAdminConfig.firestoreDatabaseId,
            code: err?.code ?? 'unknown',
            message: err instanceof Error ? err.message : String(err),
        });
        throw new https_1.HttpsError('internal', 'Pharmacy creation failed on the backend service. Please retry or contact support.');
    }
});
// b) updatePharmacy
const UpdatePharmacySchema = zod_1.z.object({
    pharmacyId: zod_1.z.string(),
    name: zod_1.z.string().min(2).max(100).optional(),
    addressLine: zod_1.z.string().min(3).max(200).optional(),
    city: zod_1.z.string().min(2).max(50).optional(),
    state: zod_1.z.string().min(2).max(50).optional(),
    pincode: zod_1.z.string().regex(/^[1-9][0-9]{5}$/).optional(),
    phone: zod_1.z.string().min(10).max(15).optional(),
    gstin: zod_1.z.string().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/).optional().nullable(),
    drugLicenceNo: zod_1.z.string().max(50).optional().nullable(),
    invoicePrefix: zod_1.z.string().regex(/^[A-Z]{2,6}$/).optional(),
    roundOffBill: zod_1.z.boolean().optional(),
    requireScheduleHDetails: zod_1.z.boolean().optional(),
    retentionNote: zod_1.z.string().max(500).optional(),
    invoiceBranding: operations_1.InvoiceBrandingSchema.optional(),
}).strict();
exports.updatePharmacy = (0, https_1.onCall)({ region: FUNCTIONS_REGION, enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsedResult = UpdatePharmacySchema.safeParse(request.data);
    if (!parsedResult.success) {
        throw new https_1.HttpsError('invalid-argument', parsedResult.error.issues[0]?.message || 'Invalid pharmacy profile details.');
    }
    const parsed = parsedResult.data;
    await checkRateLimit(uid, 'updatePharmacy', true);
    await verifyMember(parsed.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    await verifySubscriptionActive(parsed.pharmacyId);
    try {
        const pRef = firebaseAdmin_1.db.collection('pharmacies').doc(parsed.pharmacyId);
        const pSnap = await pRef.get();
        if (!pSnap.exists)
            throw new https_1.HttpsError('not-found', 'Pharmacy not found.');
        const { pharmacyId: _omitPharmacyId, ...rawFieldsToUpdate } = parsed;
        const fieldsToUpdate = {};
        for (const [key, value] of Object.entries(rawFieldsToUpdate)) {
            if (value !== undefined) {
                fieldsToUpdate[key] = value;
            }
        }
        if (Object.keys(fieldsToUpdate).length === 0) {
            return { success: true };
        }
        const now = firebaseAdmin_1.FieldValue.serverTimestamp();
        const batch = firebaseAdmin_1.db.batch();
        batch.update(pRef, {
            ...fieldsToUpdate,
            updatedAt: now,
        });
        const settingsSync = {};
        if (parsed.invoicePrefix !== undefined)
            settingsSync.invoicePrefix = parsed.invoicePrefix;
        if (parsed.roundOffBill !== undefined)
            settingsSync.roundOffBill = parsed.roundOffBill;
        if (parsed.requireScheduleHDetails !== undefined) {
            settingsSync.requireScheduleHDetails = parsed.requireScheduleHDetails;
        }
        if (parsed.retentionNote !== undefined)
            settingsSync.retentionNote = parsed.retentionNote;
        if (parsed.invoiceBranding !== undefined)
            settingsSync.invoiceBranding = parsed.invoiceBranding;
        if (Object.keys(settingsSync).length > 0) {
            batch.set(firebaseAdmin_1.db.collection('settings').doc(parsed.pharmacyId), {
                pharmacyId: parsed.pharmacyId,
                ...settingsSync,
                updatedAt: now,
                updatedByUid: uid,
            }, { merge: true });
        }
        const auditSummary = {
            updatedFieldCount: Object.keys(fieldsToUpdate).length,
            hasBrandingUpdate: parsed.invoiceBranding !== undefined,
        };
        if (parsed.invoicePrefix !== undefined)
            auditSummary.invoicePrefix = parsed.invoicePrefix;
        if (parsed.roundOffBill !== undefined)
            auditSummary.roundOffBill = parsed.roundOffBill;
        if (parsed.requireScheduleHDetails !== undefined) {
            auditSummary.requireScheduleHDetails = parsed.requireScheduleHDetails;
        }
        batch.set(firebaseAdmin_1.db.collection('auditLogs').doc(), {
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
    }
    catch (err) {
        if (err instanceof https_1.HttpsError) {
            throw err;
        }
        // Safe diagnostic log (no PII, emails, tokens, or request payloads)
        console.error('[updatePharmacy] Unexpected backend error', {
            projectId: firebaseAdmin_1.firebaseAdminConfig.projectId,
            databaseId: firebaseAdmin_1.firebaseAdminConfig.firestoreDatabaseId,
            code: err?.code ?? 'unknown',
        });
        throw new https_1.HttpsError('internal', 'Pharmacy profile update failed on the backend service. Please retry.');
    }
});
// f) upsertProduct
const UpsertProductSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string(),
    productId: zod_1.z.string().optional(),
    branchId: zod_1.z.string().nullable().optional(),
    catalogueId: zod_1.z.string().optional(),
    name: zod_1.z.string().min(2).max(150),
    genericName: zod_1.z.string().max(150).optional(),
    composition: zod_1.z.string().max(240).optional(),
    strength: zod_1.z.string().min(1).max(50),
    dosageForm: zod_1.z.enum(['tablet', 'capsule', 'syrup', 'injection', 'cream', 'drops', 'other']),
    manufacturer: zod_1.z.string().max(100).optional(),
    packSize: zod_1.z.string().min(1).max(50),
    unitsPerPack: zod_1.z.number().int().min(1),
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
    minStockUnits: zod_1.z.number().int().min(0).max(1000000).optional(),
    maxStockUnits: zod_1.z.number().int().min(1).max(1000000).optional(),
    sellingPricePaise: zod_1.z.number().int().positive().optional(),
    mrpPaise: zod_1.z.number().int().positive(),
    gstPercent: zod_1.z.union([zod_1.z.literal(0), zod_1.z.literal(5), zod_1.z.literal(12), zod_1.z.literal(18)]),
    hsnCode: zod_1.z.string().max(12).nullable().optional(),
    taxCategory: zod_1.z.enum(['taxable', 'exempt', 'nil_rated', 'non_gst']).optional(),
    isScheduleH: zod_1.z.boolean(),
    lowStockThreshold: zod_1.z.number().int().min(0).default(10),
    notes: zod_1.z.string().max(500).optional(),
    status: zod_1.z.enum(['active', 'archived']).default('active'),
    source: zod_1.z.enum(['pharmacy_entered', 'catalogue', 'open_food_facts', 'upcitemdb', 'pharmacist_confirmed_photo', 'imported']),
}).strict();
exports.upsertProduct = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsed = UpsertProductSchema.parse(request.data);
    await checkRateLimit(uid, 'upsertProduct', true);
    await verifyMember(parsed.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    await verifySubscriptionActive(parsed.pharmacyId);
    const prodRef = parsed.productId
        ? firebaseAdmin_1.db.collection('products').doc(parsed.productId)
        : firebaseAdmin_1.db.collection('products').doc();
    await firebaseAdmin_1.db.runTransaction(async (t) => {
        let beforeData = null;
        if (parsed.productId) {
            const snap = await t.get(prodRef);
            if (snap.exists) {
                beforeData = snap.data();
                if (beforeData?.pharmacyId && beforeData.pharmacyId !== parsed.pharmacyId) {
                    throw new https_1.HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
                }
            }
        }
        if (parsed.sellingPricePaise !== undefined &&
            parsed.sellingPricePaise > parsed.mrpPaise) {
            throw new https_1.HttpsError('invalid-argument', 'Selling price cannot exceed MRP.');
        }
        const now = firebaseAdmin_1.FieldValue.serverTimestamp();
        const resolvedTaxCategory = parsed.taxCategory || (parsed.gstPercent === 0 ? 'exempt' : 'taxable');
        const resolvedGstPercent = resolvedTaxCategory !== 'taxable' ? 0 : parsed.gstPercent;
        const payload = {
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
        if (beforeData &&
            (beforeData.mrpPaise !== parsed.mrpPaise ||
                beforeData.sellingPricePaise !== parsed.sellingPricePaise ||
                beforeData.gstPercent !== parsed.gstPercent)) {
            const auditRef = firebaseAdmin_1.db.collection('auditLogs').doc();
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
const LinkBarcodeSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string(),
    productId: zod_1.z.string(),
    barcode: zod_1.z.string().min(8).max(14),
    symbology: zod_1.z.string().default('EAN_13'),
    source: zod_1.z.string().default('user_scan'),
}).strict();
exports.linkBarcode = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsed = LinkBarcodeSchema.parse(request.data);
    await checkRateLimit(uid, 'linkBarcode', true);
    await verifyMember(parsed.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    await verifySubscriptionActive(parsed.pharmacyId);
    const barcodeDocId = `${parsed.pharmacyId}_${parsed.barcode}`;
    const barcodeRef = firebaseAdmin_1.db.collection('productBarcodes').doc(barcodeDocId);
    const prodRef = firebaseAdmin_1.db.collection('products').doc(parsed.productId);
    await firebaseAdmin_1.db.runTransaction(async (t) => {
        const existing = await t.get(barcodeRef);
        const prodSnap = await t.get(prodRef);
        let existingProdSnap = null;
        if (existing.exists && existing.data()?.productId && existing.data()?.productId !== parsed.productId) {
            existingProdSnap = await t.get(firebaseAdmin_1.db.collection('products').doc(existing.data().productId));
        }
        if (!prodSnap.exists) {
            throw new https_1.HttpsError('not-found', 'Product not found.');
        }
        if (prodSnap.data()?.pharmacyId !== parsed.pharmacyId) {
            throw new https_1.HttpsError('permission-denied', 'Product does not belong to this pharmacy.');
        }
        if (prodSnap.data()?.status === 'archived') {
            throw new https_1.HttpsError('failed-precondition', 'Cannot link barcode to an archived product.');
        }
        if (existing.exists && existing.data()?.productId !== parsed.productId) {
            const prodName = existingProdSnap?.exists ? existingProdSnap.data()?.name : 'another product';
            throw new https_1.HttpsError('failed-precondition', `Barcode already linked to ${prodName}.`);
        }
        const now = firebaseAdmin_1.FieldValue.serverTimestamp();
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
const LookupBarcodeSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string(),
    barcode: zod_1.z.string().min(8).max(14),
}).strict();
exports.lookupBarcode = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsed = LookupBarcodeSchema.parse(request.data);
    await checkRateLimit(uid, 'lookupBarcode', false);
    await verifyMember(parsed.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    // 1. Check local pharmacy mapping first
    const barcodeDocId = `${parsed.pharmacyId}_${parsed.barcode}`;
    const barcodeSnap = await firebaseAdmin_1.db.collection('productBarcodes').doc(barcodeDocId).get();
    if (barcodeSnap.exists && barcodeSnap.data()?.verified) {
        return {
            found: true,
            source: 'pharmacy_catalogue',
            productId: barcodeSnap.data()?.productId,
        };
    }
    // 2. Check barcodeCache
    const cacheSnap = await firebaseAdmin_1.db.collection('barcodeCache').doc(parsed.barcode).get();
    const now = Date.now();
    if (cacheSnap.exists) {
        const cData = cacheSnap.data();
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
                await firebaseAdmin_1.db.collection('barcodeCache').doc(parsed.barcode).set({
                    barcode: parsed.barcode,
                    source: 'open_food_facts',
                    payload,
                    notFound: false,
                    fetchedAt: new Date().toISOString(),
                });
                return { found: true, ...payload };
            }
        }
    }
    catch (err) {
        // Timeout or network error, continue to upcitemdb
    }
    // 4. Mark not found
    await firebaseAdmin_1.db.collection('barcodeCache').doc(parsed.barcode).set({
        barcode: parsed.barcode,
        notFound: true,
        fetchedAt: new Date().toISOString(),
    });
    return { found: false, notFound: true };
});
// i) identifyFromPhoto
const IdentifyPhotoSchema = zod_1.z.object({
    pharmacyId: zod_1.z.string(),
    imageBase64: zod_1.z.string(),
    mimeType: zod_1.z.enum(['image/jpeg', 'image/png', 'image/webp']),
}).strict();
exports.identifyFromPhoto = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK, secrets: [geminiApiKey] }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsed = IdentifyPhotoSchema.parse(request.data);
    await checkRateLimit(uid, 'identifyFromPhoto', true);
    await verifyMember(parsed.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    await verifySubscriptionActive(parsed.pharmacyId);
    // Check daily quota: max 50 calls per pharmacy per 24 hours
    const past24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const usageQuery = await firebaseAdmin_1.db.collection('aiUsage')
        .where('pharmacyId', '==', parsed.pharmacyId)
        .where('createdAt', '>=', firebaseAdmin_1.Timestamp.fromDate(past24h))
        .get();
    if (usageQuery.size >= 50) {
        throw new https_1.HttpsError('resource-exhausted', 'Daily AI photo quota of 50 calls exceeded.');
    }
    // Record aiUsage document before calling model
    await firebaseAdmin_1.db.collection('aiUsage').add({
        pharmacyId: parsed.pharmacyId,
        uid,
        kind: 'photo_ocr',
        createdAt: firebaseAdmin_1.FieldValue.serverTimestamp(),
    });
    const apiKey = geminiApiKey.value() || process.env.GEMINI_API_KEY;
    if (!apiKey)
        throw new https_1.HttpsError('unavailable', 'AI Service is not configured.');
    const ai = new genai_1.GoogleGenAI({ apiKey });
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
    }
    catch (err) {
        return { error: 'parse_failed' };
    }
});
// j) postPurchase
exports.postPurchase = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;
    const parsed = inventoryTransactions_1.PostPurchaseSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid purchase request.');
    }
    await checkRateLimit(uid, 'postPurchase', true);
    return await (0, inventoryTransactions_1.executePostPurchaseTx)(firebaseAdmin_1.txStore, { uid, email, emailVerified }, parsed.data);
});
// k) postSale
exports.postSale = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;
    const parsed = inventoryTransactions_1.PostSaleSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid sale request.');
    }
    await checkRateLimit(uid, 'postSale', true);
    return await (0, inventoryTransactions_1.executePostSaleTx)(firebaseAdmin_1.txStore, { uid, email, emailVerified }, parsed.data);
});
// l) cancelSale
exports.cancelSale = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;
    const parsed = inventoryTransactions_1.CancelSaleSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid cancel request.');
    }
    await checkRateLimit(uid, 'cancelSale', true);
    return await (0, inventoryTransactions_1.executeCancelSaleTx)(firebaseAdmin_1.txStore, { uid, email, emailVerified }, parsed.data);
});
// m) changeBatchStatus
exports.changeBatchStatus = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const email = request.auth.token.email || null;
    const emailVerified = request.auth.token.email_verified === true;
    const parsed = inventoryTransactions_1.BatchStatusSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', parsed.error.issues[0]?.message || 'Invalid batch status request.');
    }
    await checkRateLimit(uid, 'changeBatchStatus', true);
    return await (0, inventoryTransactions_1.executeChangeBatchStatusTx)(firebaseAdmin_1.txStore, { uid, email, emailVerified }, parsed.data);
});
// n) revokeShareLink & rotateShareLink
const RevokeShareSchema = zod_1.z.object({
    saleId: zod_1.z.string().min(1),
}).strict();
const RotateShareSchema = zod_1.z.object({
    saleId: zod_1.z.string().min(1),
    expiryDays: zod_1.z.number().int().min(1).max(365).optional(),
}).strict();
exports.revokeShareLink = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsed = RevokeShareSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', 'Valid saleId is required.');
    }
    const { saleId } = parsed.data;
    const sRef = firebaseAdmin_1.db.collection('sales').doc(saleId);
    const sSnap = await sRef.get();
    if (!sSnap.exists)
        throw new https_1.HttpsError('not-found', 'Sale not found.');
    const sale = sSnap.data();
    await verifyMember(sale.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    await sRef.update({ shareRevoked: true, updatedAt: firebaseAdmin_1.FieldValue.serverTimestamp() });
    if (typeof sale.shareToken === 'string' && sale.shareToken) {
        await firebaseAdmin_1.db.collection('shareTokens').doc(sale.shareToken).delete().catch(() => { });
    }
    return { success: true };
});
exports.rotateShareLink = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Login required.');
    const uid = request.auth.uid;
    const parsed = RotateShareSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', 'Valid saleId is required.');
    }
    const { saleId, expiryDays = 30 } = parsed.data;
    const sRef = firebaseAdmin_1.db.collection('sales').doc(saleId);
    const sSnap = await sRef.get();
    if (!sSnap.exists)
        throw new https_1.HttpsError('not-found', 'Sale not found.');
    const sale = sSnap.data();
    await verifyMember(sale.pharmacyId, uid, request.auth.token.email_verified, request.auth.token.email);
    const oldToken = typeof sale.shareToken === 'string' ? sale.shareToken : null;
    const newToken = crypto.randomBytes(24).toString('base64url');
    const shareExpiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
    await sRef.update({
        shareToken: newToken,
        shareRevoked: false,
        shareExpiresAt,
        updatedAt: firebaseAdmin_1.FieldValue.serverTimestamp(),
    });
    if (oldToken) {
        await firebaseAdmin_1.db.collection('shareTokens').doc(oldToken).delete().catch(() => { });
    }
    await firebaseAdmin_1.db.collection('shareTokens').doc(newToken).set({
        saleId,
        pharmacyId: sale.pharmacyId,
        expiresAt: shareExpiresAt,
        createdAt: firebaseAdmin_1.FieldValue.serverTimestamp(),
    });
    return { shareToken: newToken, shareExpiresAt };
});
// o) getSharedInvoice (Public, rate limited, no login required)
exports.getSharedInvoice = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    const token = request.data?.token;
    if (!token || typeof token !== 'string') {
        throw new https_1.HttpsError('not-found', 'This link is no longer active.');
    }
    const tokenSnap = await firebaseAdmin_1.db.collection('shareTokens').doc(token).get();
    if (!tokenSnap.exists) {
        throw new https_1.HttpsError('not-found', 'This link is no longer active.');
    }
    const tokenData = tokenSnap.data();
    const { saleId, pharmacyId } = tokenData;
    const saleSnap = await firebaseAdmin_1.db.collection('sales').doc(saleId).get();
    if (!saleSnap.exists)
        throw new https_1.HttpsError('not-found', 'This link is no longer active.');
    const sale = saleSnap.data();
    if (sale.shareRevoked || sale.shareToken !== token) {
        throw new https_1.HttpsError('not-found', 'This link is no longer active.');
    }
    const expiresAtRaw = tokenData.expiresAt || sale.shareExpiresAt || null;
    if (expiresAtRaw) {
        const expiresMs = new Date(expiresAtRaw).getTime();
        if (Number.isFinite(expiresMs) && Date.now() > expiresMs) {
            throw new https_1.HttpsError('not-found', 'This share link has expired or is no longer active.');
        }
    }
    const pSnap = await firebaseAdmin_1.db.collection('pharmacies').doc(pharmacyId).get();
    const pData = pSnap.data() || {};
    // Mask phone (never expose full phone, customer address, notes, or internal IDs)
    let maskedPhone = null;
    if (sale.customerPhone) {
        const rawDigits = String(sale.customerPhone).replace(/\D/g, '');
        if (rawDigits.length >= 4) {
            maskedPhone = `XXXXXX${rawDigits.slice(-4)}`;
        }
    }
    const resolvedTotal = typeof sale.totalPaise === 'number' ? sale.totalPaise : 0;
    const resolvedPaid = typeof sale.amountPaidPaise === 'number' ? sale.amountPaidPaise : 0;
    const resolvedCreditDue = typeof sale.creditDuePaise === 'number'
        ? sale.creditDuePaise
        : sale.paymentMode === 'credit'
            ? Math.max(0, resolvedTotal - Math.min(resolvedTotal, resolvedPaid))
            : 0;
    const resolvedCollected = typeof sale.collectedPaise === 'number'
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
        paymentStatus: sale.paymentStatus ||
            (sale.status === 'cancelled'
                ? 'cancelled'
                : resolvedCreditDue > 0
                    ? resolvedCollected > 0
                        ? 'partial'
                        : 'credit'
                    : 'paid'),
        items: (Array.isArray(sale.lines) ? sale.lines : []).map((l) => ({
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
exports.dailyExpiryDigest = (0, scheduler_1.onSchedule)({ schedule: '30 0 * * *', timeZone: 'Asia/Kolkata' }, async () => {
    const pharmaciesSnap = await firebaseAdmin_1.db.collection('pharmacies').get();
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
    for (const pDoc of pharmaciesSnap.docs) {
        const pharmacyId = pDoc.id;
        const batchesSnap = await firebaseAdmin_1.db.collection('batches')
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
                }
                else if (expTime <= in30Days.getTime()) {
                    expiring30Count++;
                }
            }
        }
        await firebaseAdmin_1.db.collection('pharmacies').doc(pharmacyId).collection('summary').doc('expiry').set({
            expiredCount,
            expiring30Count,
            updatedAt: firebaseAdmin_1.FieldValue.serverTimestamp(),
        });
    }
    // Automatically transition lapsed trial/active subscriptions to expired
    await (0, platformAdmin_1.runExpiredSubscriptionSweep)();
});
// Stage 0: Admin SDK & named Firestore round-trip verification callable
exports.verifyDatabaseRoundTrip = (0, https_1.onCall)({ enforceAppCheck: ENFORCE_APP_CHECK }, async (request) => {
    if (!request.auth || !request.auth.token.email_verified) {
        throw new https_1.HttpsError('unauthenticated', 'Verified email is required.');
    }
    const uid = request.auth.uid;
    await checkRateLimit(uid, 'verifyDatabaseRoundTrip', true);
    return await (0, firebaseAdmin_1.verifyDatabaseReadWrite)(firebaseAdmin_1.db, firebaseAdmin_1.firebaseAdminConfig, uid);
});
// Stage 13: Catalogue functions export
var catalogue_1 = require("./catalogue");
Object.defineProperty(exports, "searchMedicines", { enumerable: true, get: function () { return catalogue_1.searchMedicines; } });
Object.defineProperty(exports, "addFromCatalogue", { enumerable: true, get: function () { return catalogue_1.addFromCatalogue; } });
Object.defineProperty(exports, "createManualMedicine", { enumerable: true, get: function () { return catalogue_1.createManualMedicine; } });
Object.defineProperty(exports, "bulkImportPharmacyProducts", { enumerable: true, get: function () { return catalogue_1.bulkImportPharmacyProducts; } });
// Stage 14: Extended persistence & ledger operations export
var operations_2 = require("./operations");
Object.defineProperty(exports, "savePurchaseDraft", { enumerable: true, get: function () { return operations_2.savePurchaseDraft; } });
Object.defineProperty(exports, "upsertBranch", { enumerable: true, get: function () { return operations_2.upsertBranch; } });
Object.defineProperty(exports, "updatePharmacySettings", { enumerable: true, get: function () { return operations_2.updatePharmacySettings; } });
Object.defineProperty(exports, "upsertCustomer", { enumerable: true, get: function () { return operations_2.upsertCustomer; } });
Object.defineProperty(exports, "recordCustomerPayment", { enumerable: true, get: function () { return operations_2.recordCustomerPayment; } });
Object.defineProperty(exports, "adjustCustomerUdhaar", { enumerable: true, get: function () { return operations_2.adjustCustomerUdhaar; } });
Object.defineProperty(exports, "upsertSupplier", { enumerable: true, get: function () { return operations_2.upsertSupplier; } });
Object.defineProperty(exports, "recordSupplierPayment", { enumerable: true, get: function () { return operations_2.recordSupplierPayment; } });
Object.defineProperty(exports, "createReturn", { enumerable: true, get: function () { return operations_2.createReturn; } });
Object.defineProperty(exports, "inspectSalesReturn", { enumerable: true, get: function () { return operations_2.inspectSalesReturn; } });
Object.defineProperty(exports, "parkHeldBill", { enumerable: true, get: function () { return operations_2.parkHeldBill; } });
Object.defineProperty(exports, "deleteHeldBill", { enumerable: true, get: function () { return operations_2.deleteHeldBill; } });
Object.defineProperty(exports, "recordOperatingExpense", { enumerable: true, get: function () { return operations_2.recordOperatingExpense; } });
Object.defineProperty(exports, "voidOperatingExpense", { enumerable: true, get: function () { return operations_2.voidOperatingExpense; } });
Object.defineProperty(exports, "logScanAuditEvent", { enumerable: true, get: function () { return operations_2.logScanAuditEvent; } });
// Stage 15: Advanced Inventory ERP & Multi-Branch operations export
var inventoryErp_1 = require("./inventoryErp");
Object.defineProperty(exports, "confirmProductPackaging", { enumerable: true, get: function () { return inventoryErp_1.confirmProductPackaging; } });
Object.defineProperty(exports, "adjustInventoryStock", { enumerable: true, get: function () { return inventoryErp_1.adjustInventoryStock; } });
Object.defineProperty(exports, "createStockAdjustmentRequest", { enumerable: true, get: function () { return inventoryErp_1.createStockAdjustmentRequest; } });
Object.defineProperty(exports, "approveStockAdjustmentRequest", { enumerable: true, get: function () { return inventoryErp_1.approveStockAdjustmentRequest; } });
Object.defineProperty(exports, "rejectStockAdjustmentRequest", { enumerable: true, get: function () { return inventoryErp_1.rejectStockAdjustmentRequest; } });
Object.defineProperty(exports, "dispatchStockTransfer", { enumerable: true, get: function () { return inventoryErp_1.dispatchStockTransfer; } });
Object.defineProperty(exports, "receiveStockTransfer", { enumerable: true, get: function () { return inventoryErp_1.receiveStockTransfer; } });
Object.defineProperty(exports, "cancelStockTransfer", { enumerable: true, get: function () { return inventoryErp_1.cancelStockTransfer; } });
Object.defineProperty(exports, "approveReorderDraftPos", { enumerable: true, get: function () { return inventoryErp_1.approveReorderDraftPos; } });
Object.defineProperty(exports, "runBranchMigration", { enumerable: true, get: function () { return inventoryErp_1.runBranchMigration; } });
// Stage 16: Platform Super Admin & SaaS Subscription Management exports
var platformAdmin_2 = require("./platformAdmin");
Object.defineProperty(exports, "adminCheckStatus", { enumerable: true, get: function () { return platformAdmin_2.adminCheckStatus; } });
Object.defineProperty(exports, "adminListPharmacies", { enumerable: true, get: function () { return platformAdmin_2.adminListPharmacies; } });
Object.defineProperty(exports, "adminGetPharmacyDetails", { enumerable: true, get: function () { return platformAdmin_2.adminGetPharmacyDetails; } });
Object.defineProperty(exports, "adminUpdatePharmacyMembership", { enumerable: true, get: function () { return platformAdmin_2.adminUpdatePharmacyMembership; } });
Object.defineProperty(exports, "adminListPlatformAuditLogs", { enumerable: true, get: function () { return platformAdmin_2.adminListPlatformAuditLogs; } });
Object.defineProperty(exports, "adminListUsers", { enumerable: true, get: function () { return platformAdmin_2.adminListUsers; } });
Object.defineProperty(exports, "getPharmacySubscriptionStatus", { enumerable: true, get: function () { return platformAdmin_2.getPharmacySubscriptionStatus; } });
