/**
 * Catalogue API Client
 * Calls authenticated Cloud Functions via Firebase SDK httpsCallable (asia-northeast1).
 */

import { BackendCallError, callBackend } from '../services/functionsClient.ts';
import {
  collection,
  doc,
  getDocs,
  limit as firestoreLimit,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase.ts';
import { normalizeDocData } from '../services/repositories/firestoreSerialization.ts';

export interface CatalogueMedicine {
  catalogueId: string;
  name: string;
  genericName: string;
  composition?: string;
  strength: string;
  dosageForm: string;
  manufacturer: string;
  packSize: string;
  unitsPerPack: number;
  mrpPaise: number | null;
  barcodes?: string[];
  isDiscontinued?: boolean;
  verified: boolean;
  source: string;
  productId: string | null;
  origin?: 'firestore_catalogue' | 'reference_index';
  score?: number;
  warnings?: string[];
}

export interface CatalogueOverrides {
  mrpPaise?: number;
  gstPercent?: 0 | 5 | 12 | 18;
  lowStockThreshold?: number;
  isScheduleH?: boolean;
}

export interface ManualMedicineFields {
  catalogueId?: string;
  source?: 'pharmacy_entered' | 'catalogue' | 'imported' | 'pharmacist_confirmed_photo';
  name: string;
  genericName: string;
  composition?: string;
  strength: string;
  dosageForm: 'tablet' | 'capsule' | 'syrup' | 'injection' | 'cream' | 'drops' | 'other';
  manufacturer: string;
  packSize: string;
  unitsPerPack: number;
  sellingPricePaise?: number;
  mrpPaise: number;
  gstPercent: 0 | 5 | 12 | 18;
  lowStockThreshold?: number;
  isScheduleH?: boolean;
  barcodes?: string[];
}

export interface BulkImportProductRow {
  name: string;
  genericName: string;
  strength: string;
  dosageForm: 'tablet' | 'capsule' | 'syrup' | 'injection' | 'cream' | 'drops' | 'other';
  manufacturer: string;
  packSize: string;
  unitsPerPack: number;
  mrpPaise: number;
  gstPercent: 0 | 5 | 12 | 18;
  isScheduleH: boolean;
  lowStockThreshold: number;
  barcode?: string;
  catalogueId?: string;
}

export interface BulkImportResult {
  success: boolean;
  importedCount: number;
  skippedDuplicates: Array<{ rowName: string; barcode: string; reason: string }>;
  createdProductIds: string[];
}

export async function searchMedicinesApi(
  pharmacyId: string,
  searchQuery: string,
  searchLimit: number = 20
): Promise<CatalogueMedicine[]> {
  try {
    const res = await callBackend<
      { pharmacyId: string; query: string; limit: number },
      { results: CatalogueMedicine[] }
    >('searchMedicines', { pharmacyId, query: searchQuery, limit: searchLimit }, { silent: true });
    return res.results || [];
  } catch (err: any) {
    if (String(err?.code || '') !== 'internal' && String(err?.code || '') !== 'unavailable' && String(err?.code || '') !== 'not-found') {
      throw err;
    }
    // Fallback: client-side Firestore search in medicineCatalogue collection
    try {
      const cleanDigits = searchQuery.replace(/[\s-]/g, '');
      const isBarcode = /^\d{8,14}$/.test(cleanDigits);
      const matches: CatalogueMedicine[] = [];
      const seen = new Set<string>();

      if (isBarcode) {
        const barcodeSnap = await getDocs(
          query(collection(db, 'medicineCatalogue'), where('barcodes', 'array-contains', cleanDigits), firestoreLimit(searchLimit))
        );
        for (const doc of barcodeSnap.docs) {
          const raw = normalizeDocData(doc.id, doc.data() as Record<string, unknown>, 'catalogueId') as Record<string, unknown>;
          if (!seen.has(doc.id)) {
            seen.add(doc.id);
            matches.push({
              catalogueId: doc.id,
              name: String(raw.name || ''),
              genericName: String(raw.genericName || ''),
              composition: String(raw.composition || raw.genericName || ''),
              strength: String(raw.strength || ''),
              dosageForm: String(raw.dosageForm || 'tablet'),
              manufacturer: String(raw.manufacturer || ''),
              packSize: String(raw.packSize || ''),
              unitsPerPack: typeof raw.unitsPerPack === 'number' ? raw.unitsPerPack : Number(raw.unitsPerPack || 1),
              mrpPaise: null,
              barcodes: Array.isArray(raw.barcodes) ? (raw.barcodes as string[]) : [],
              isDiscontinued: Boolean(raw.isDiscontinued),
              verified: Boolean(raw.verified),
              source: String(raw.source || 'firestore_catalogue'),
              productId: null,
              score: 0.95,
            });
          }
        }
      }

      const qLower = searchQuery.trim().toLowerCase();
      const allSnap = await getDocs(query(collection(db, 'medicineCatalogue'), firestoreLimit(50)));
      for (const doc of allSnap.docs) {
        if (matches.length >= searchLimit) break;
        const raw = normalizeDocData(doc.id, doc.data() as Record<string, unknown>, 'catalogueId') as Record<string, unknown>;
        const name = String(raw.name || '').toLowerCase();
        const generic = String(raw.genericName || '').toLowerCase();
        const composition = String(raw.composition || '').toLowerCase();
        const manufacturer = String(raw.manufacturer || '').toLowerCase();
        const dosageForm = String(raw.dosageForm || '').toLowerCase();
        const strength = String(raw.strength || '').toLowerCase();
        if (
          (name.includes(qLower) ||
            generic.includes(qLower) ||
            composition.includes(qLower) ||
            manufacturer.includes(qLower) ||
            dosageForm.includes(qLower) ||
            strength.includes(qLower)) &&
          !seen.has(doc.id)
        ) {
          seen.add(doc.id);
          matches.push({
            catalogueId: doc.id,
            name: String(raw.name || ''),
            genericName: String(raw.genericName || ''),
            composition: String(raw.composition || raw.genericName || ''),
            strength: String(raw.strength || ''),
            dosageForm: String(raw.dosageForm || 'tablet'),
            manufacturer: String(raw.manufacturer || ''),
            packSize: String(raw.packSize || ''),
            unitsPerPack: typeof raw.unitsPerPack === 'number' ? raw.unitsPerPack : Number(raw.unitsPerPack || 1),
            mrpPaise: null,
            barcodes: Array.isArray(raw.barcodes) ? (raw.barcodes as string[]) : [],
            isDiscontinued: Boolean(raw.isDiscontinued),
            verified: Boolean(raw.verified),
            source: String(raw.source || 'firestore_catalogue'),
            productId: null,
            score: 0.8,
          });
        }
      }
      return matches;
    } catch {
      return [];
    }
  }
}


export async function addFromCatalogueApi(
  pharmacyId: string,
  catalogueId: string,
  overrides?: CatalogueOverrides
): Promise<{ productId: string; alreadyExisted?: boolean }> {
  return await callBackend<
    { pharmacyId: string; catalogueId: string; overrides?: CatalogueOverrides },
    { productId: string; alreadyExisted?: boolean }
  >('addFromCatalogue', { pharmacyId, catalogueId, overrides });
}

export async function createManualMedicineApi(
  pharmacyId: string,
  fields: ManualMedicineFields
): Promise<{ productId: string; success?: boolean }> {
  const cleanName = fields.name.trim().slice(0, 160);
  const cleanGeneric = (fields.genericName?.trim() || 'Not specified').slice(0, 200);
  const cleanStrength = (fields.strength?.trim() || 'Standard').slice(0, 80);
  const cleanManufacturer = (fields.manufacturer?.trim() || 'Standard').slice(0, 160);
  const cleanPackSize = (fields.packSize?.trim() || '1 strip').slice(0, 80);
  const cleanCatalogueId = fields.catalogueId?.trim().slice(0, 120) || undefined;
  const cleanUnits = Math.min(10000, Math.max(1, Math.round(Number(fields.unitsPerPack || 1))));
  const cleanMrpPaise = Math.round(Number(fields.mrpPaise));
  const cleanLowStock = Math.min(1000000, Math.max(0, Math.round(Number(fields.lowStockThreshold ?? 10))));
  const cleanSource =
    fields.source === 'catalogue' ||
    fields.source === 'imported' ||
    fields.source === 'pharmacist_confirmed_photo' ||
    fields.source === 'pharmacy_entered'
      ? fields.source
      : 'pharmacy_entered';
  const uniqueBarcodes = Array.from(
    new Set((fields.barcodes || []).map((b) => b.trim()).filter((b) => /^\d{8,14}$/.test(b)))
  ).slice(0, 10);

  const cleanComposition = (fields.composition?.trim() || '').slice(0, 240);
  const cleanSellingPricePaise =
    typeof fields.sellingPricePaise === 'number' && Number.isFinite(fields.sellingPricePaise)
      ? Math.round(fields.sellingPricePaise)
      : undefined;

  if (
    cleanSellingPricePaise !== undefined &&
    (cleanSellingPricePaise <= 0 || cleanSellingPricePaise > cleanMrpPaise)
  ) {
    throw new BackendCallError(
      'invalid-argument',
      'Selling price must be positive and cannot exceed MRP.'
    );
  }

  const normalizedFields: ManualMedicineFields = {
    ...(cleanCatalogueId ? { catalogueId: cleanCatalogueId } : {}),
    source: cleanSource,
    name: cleanName,
    genericName: cleanGeneric,
    ...(cleanComposition ? { composition: cleanComposition } : {}),
    strength: cleanStrength,
    dosageForm: fields.dosageForm,
    manufacturer: cleanManufacturer,
    packSize: cleanPackSize,
    unitsPerPack: cleanUnits,
    ...(cleanSellingPricePaise !== undefined ? { sellingPricePaise: cleanSellingPricePaise } : {}),
    mrpPaise: cleanMrpPaise,
    gstPercent: fields.gstPercent,
    lowStockThreshold: cleanLowStock,
    isScheduleH: Boolean(fields.isScheduleH),
    barcodes: uniqueBarcodes,
  };

  try {
    return await callBackend<
      { pharmacyId: string; fields: ManualMedicineFields },
      { productId: string; success?: boolean }
    >('createManualMedicine', { pharmacyId, fields: normalizedFields }, { silent: true });
  } catch (err) {
    const isUnavailable =
      err instanceof BackendCallError &&
      (err.code === 'internal' || err.code === 'not-found' || err.code === 'unavailable');
    if (!isUnavailable) {
      throw err;
    }

    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      throw new BackendCallError(
        'unauthenticated',
        'Please sign in with a verified email account to add medicines.'
      );
    }

    if (!cleanName || cleanMrpPaise <= 0 || cleanMrpPaise > 100000000) {
      throw new BackendCallError(
        'invalid-argument',
        'Please provide a valid medicine name and positive MRP.'
      );
    }

    if (uniqueBarcodes.length > 0) {
      const existingBarcodeSnap = await getDocs(
        query(
          collection(db, 'productBarcodes'),
          where('pharmacyId', '==', pharmacyId),
          where('barcode', 'in', uniqueBarcodes),
          firestoreLimit(1)
        )
      );
      if (!existingBarcodeSnap.empty) {
        const taken = String(existingBarcodeSnap.docs[0].data()?.barcode || uniqueBarcodes[0]);
        throw new BackendCallError(
          'failed-precondition',
          `Barcode ${taken} is already linked to another product.`
        );
      }
    }

    const newProdRef = doc(collection(db, 'products'));
    const now = serverTimestamp();
    const productPayload: Record<string, unknown> = {
      productId: newProdRef.id,
      pharmacyId,
      name: cleanName,
      nameLower: cleanName.toLowerCase(),
      genericName: cleanGeneric,
      genericNameLower: cleanGeneric.toLowerCase(),
      ...(cleanComposition ? { composition: cleanComposition } : {}),
      strength: cleanStrength,
      dosageForm: fields.dosageForm,
      manufacturer: cleanManufacturer,
      packSize: cleanPackSize,
      unitsPerPack: cleanUnits,
      baseUnit: 'unit',
      packagingUnits: [],
      packConfigConfirmed: false,
      ...(cleanSellingPricePaise !== undefined ? { sellingPricePaise: cleanSellingPricePaise } : {}),
      mrpPaise: cleanMrpPaise,
      gstPercent: fields.gstPercent,
      lowStockThreshold: cleanLowStock,
      isScheduleH: Boolean(fields.isScheduleH),
      barcodes: uniqueBarcodes,
      source: cleanSource,
      verified: true,
      verifiedByUid: user.uid,
      verifiedAt: now,
      status: 'active',
      createdByUid: user.uid,
      createdAt: now,
      updatedAt: now,
    };
    if (cleanCatalogueId) {
      productPayload.catalogueId = cleanCatalogueId;
    }

    const batch = writeBatch(db);
    batch.set(newProdRef, productPayload);
    for (const barcode of uniqueBarcodes) {
      const barcodeDocId = `${pharmacyId}_${barcode}`;
      batch.set(doc(db, 'productBarcodes', barcodeDocId), {
        id: barcodeDocId,
        pharmacyId,
        productId: newProdRef.id,
        barcode,
        symbology: barcode.length === 14 ? 'GS1_GTIN14' : 'EAN_13',
        source: cleanSource,
        verified: true,
        verifiedByUid: user.uid,
        verifiedAt: now,
      });
    }

    try {
      await batch.commit();
    } catch (writeErr: any) {
      if (String(writeErr?.code || '').includes('permission-denied')) {
        throw new BackendCallError(
          'permission-denied',
          'Could not add medicine. Verify you are the pharmacy owner with an active subscription and no duplicate barcode.'
        );
      }
      throw writeErr;
    }

    return { productId: newProdRef.id, success: true };
  }
}

export async function bulkImportPharmacyProductsApi(
  pharmacyId: string,
  rows: BulkImportProductRow[]
): Promise<BulkImportResult> {
  const chunkSize = 120;
  let importedCount = 0;
  const skippedDuplicates: Array<{ rowName: string; barcode: string; reason: string }> = [];
  const createdProductIds: string[] = [];

  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const res = await callBackend<
      { pharmacyId: string; rows: BulkImportProductRow[] },
      BulkImportResult
    >('bulkImportPharmacyProducts', { pharmacyId, rows: chunk });
    importedCount += res.importedCount || 0;
    if (Array.isArray(res.skippedDuplicates)) {
      skippedDuplicates.push(...res.skippedDuplicates);
    }
    if (Array.isArray(res.createdProductIds)) {
      createdProductIds.push(...res.createdProductIds);
    }
  }

  return {
    success: true,
    importedCount,
    skippedDuplicates,
    createdProductIds,
  };
}

