import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  deleteDoc,
  addDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import { INDIAN_MEDICINES_SEED } from '../data/indianMedicinesSeed.ts';
import {
  Batch,
  DosageForm,
  MedicineCatalogItem,
  MedicineMatchSource,
  Product,
  ProductBarcode,
  UnifiedCatalogueSearchResult,
  UserMedicine,
} from '../types/pharmacy.ts';
import {
  normalizeDosageForm,
  parseGs1Barcode,
} from '../domain/gs1Parser.ts';
import {
  type MatchConfidence,
  normalizeText,
  parsePackUnits,
  scoreMedicineCandidate,
} from '../domain/medicineMatcher.ts';
import {
  type ParsedScanPayload,
  parseScanPayload,
} from '../domain/scanPayloadParser.ts';
import {
  type CatalogueComparisonResult,
  type VerificationEvidence,
  compareScannedWithCatalogue,
  verifyMedicinePayload,
} from '../domain/verificationService.ts';
import { searchMedicinesApi } from '../lib/catalogueApi.ts';
import { apiFetch } from '../lib/apiClient.ts';

const USER_MEDICINES_COLLECTION = 'user_medicines';

export interface IndexedMedicineHit {
  id: string;
  brandName: string;
  brandNameLower?: string;
  brandStem?: string;
  genericSalt: string;
  composition?: string;
  strength: string;
  dosageForm: DosageForm | string;
  manufacturer: string;
  packSize: string;
  unitsPerPack?: number;
  mrp: number;
  category: string;
  isDiscontinued?: boolean;
  score?: number;
  matchConfidence?: MatchConfidence;
  warnings?: string[];
}

export interface LookupResult {
  matchSource: MedicineMatchSource;
  catalogId: string | null;
  productId?: string | null;
  barcode: string;
  brandName: string;
  genericSalt: string;
  strength: string;
  dosageForm: DosageForm;
  manufacturer: string;
  packSize: string;
  unitsPerPack: number;
  mrp: number | null;
  batchNumber: string;
  mfgDate: string;
  expiryDate: string;
  category: string;
  confidence: MatchConfidence;
  requiresConfirmation: boolean;
  warnings: string[];
  candidates: IndexedMedicineHit[];
  unreadableFields?: string[];
  uncertainFields?: string[];
  missingFields?: string[];
  safetyNotice?: string;
  notes?: string;
  isNonMedicinalExternalItem?: boolean;
  blockAutoSave?: boolean;
  parsedPayload: ParsedScanPayload;
  verification: VerificationEvidence;
  comparison: CatalogueComparisonResult;
}

export function buildBarcodeCandidates(barcode: string): string[] {
  const parsed = parseGs1Barcode(barcode);
  const cleanRaw = barcode.replace(/[\s-]/g, '').trim();
  const baseSet = new Set<string>(
    [parsed.gtin, parsed.gtin13, cleanRaw].filter(Boolean)
  );
  for (const val of Array.from(baseSet)) {
    if (/^\d{14}$/.test(val) && val.startsWith('0')) baseSet.add(val.slice(1));
    if (/^\d{13}$/.test(val)) baseSet.add(`0${val}`);
    if (/^\d{12}$/.test(val)) baseSet.add(`0${val}`);
  }
  return Array.from(baseSet).slice(0, 6);
}

/**
 * Pure read-only starter seed barcode lookup (bundled reference data only).
 * Never reads or writes the deprecated `medicine_catalog` collection.
 */
export function findStarterMedicineByBarcode(barcode: string): MedicineCatalogItem | null {
  const candidates = buildBarcodeCandidates(barcode);
  if (candidates.length === 0) return null;

  const seedMatch = INDIAN_MEDICINES_SEED.find(
    (m) =>
      candidates.includes(m.barcode) ||
      (m.linkedBarcodes || []).some((lb) => candidates.includes(lb))
  );
  if (!seedMatch) return null;

  return {
    ...seedMatch,
    id: `starter_${seedMatch.slug}`,
  };
}

export async function fetchReferenceCatalogStats(): Promise<{
  totalCount: number;
  activeCount: number;
  ready: boolean;
}> {
  try {
    const res = await fetch('/api/catalog/stats');
    if (!res.ok) return { totalCount: 0, activeCount: 0, ready: false };
    return await res.json();
  } catch {
    return { totalCount: 0, activeCount: 0, ready: false };
  }
}

export async function searchReferenceCatalog250k(
  queryText: string,
  maxResults: number = 20
): Promise<{
  totalIndexed: number;
  confidence: MatchConfidence;
  requiresConfirmation: boolean;
  warnings: string[];
  results: IndexedMedicineHit[];
}> {
  const clean = queryText.trim();
  if (clean.length < 2) {
    return {
      totalIndexed: 0,
      confidence: 'none',
      requiresConfirmation: false,
      warnings: [],
      results: [],
    };
  }
  const res = await apiFetch(
    `/api/catalog/search?q=${encodeURIComponent(clean)}&limit=${encodeURIComponent(String(maxResults))}`
  );
  if (!res.ok) {
    throw new Error('Failed to search 2.5L+ Indian medicine database');
  }
  return await res.json();
}

export async function matchBrandIn250k(
  input:
    | string
    | {
        brandName: string;
        strength?: string;
        dosageForm?: string;
        manufacturer?: string;
      }
): Promise<{
  matched: boolean;
  score?: number;
  confidence?: MatchConfidence;
  requiresConfirmation?: boolean;
  warnings?: string[];
  totalIndexed?: number;
  record?: IndexedMedicineHit;
  candidates?: IndexedMedicineHit[];
}> {
  const payload =
    typeof input === 'string'
      ? { brandName: input.trim() }
      : {
          brandName: (input.brandName || '').trim(),
          strength: input.strength?.trim(),
          dosageForm: input.dosageForm?.trim(),
          manufacturer: input.manufacturer?.trim(),
        };

  if (!payload.brandName) return { matched: false, confidence: 'none', warnings: [], candidates: [] };
  try {
    const res = await apiFetch('/api/catalog/matchBrand', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { matched: false, confidence: 'none', warnings: [], candidates: [] };
    return await res.json();
  } catch {
    return { matched: false, confidence: 'none', warnings: [], candidates: [] };
  }
}

function buildSemanticIdentityKey(name: string, strength: string, dosageForm: string): string {
  return `${normalizeText(name)}|${normalizeText(strength)}|${normalizeDosageForm(dosageForm)}`;
}

/**
 * Unified Search across BOTH the authoritative Firestore `medicineCatalogue`
 * and the 253,973-record Indian Reference Index, ranked consistently and
 * deduplicated while preserving authoritative Firestore catalogue IDs.
 */
export async function searchUnifiedCatalogue(
  pharmacyId: string | null | undefined,
  queryText: string,
  limitCount: number = 25
): Promise<{
  results: UnifiedCatalogueSearchResult[];
  warnings: string[];
  requiresConfirmation: boolean;
  totalIndexed: number;
}> {
  const clean = queryText.trim();
  if (clean.length < 2) {
    return { results: [], warnings: [], requiresConfirmation: false, totalIndexed: 0 };
  }

  const [firestoreResult, indexResult] = await Promise.allSettled([
    pharmacyId ? searchMedicinesApi(pharmacyId, clean, limitCount) : Promise.resolve([]),
    searchReferenceCatalog250k(clean, limitCount),
  ]);

  const firestoreHits = firestoreResult.status === 'fulfilled' ? firestoreResult.value : [];
  const indexData =
    indexResult.status === 'fulfilled'
      ? indexResult.value
      : {
          totalIndexed: 0,
          confidence: 'none' as MatchConfidence,
          requiresConfirmation: false,
          warnings: [],
          results: [] as IndexedMedicineHit[],
        };

  const mergedByKey = new Map<string, UnifiedCatalogueSearchResult>();

  // 1. Add authoritative Firestore catalogue docs first
  for (const doc of firestoreHits) {
    const form = normalizeDosageForm(String(doc.dosageForm || 'tablet'));
    const computedScore =
      typeof doc.score === 'number'
        ? doc.score
        : scoreMedicineCandidate(clean, {
            name: doc.name,
            genericName: doc.genericName,
            strength: doc.strength,
            dosageForm: form,
            manufacturer: doc.manufacturer,
            packSize: doc.packSize,
            barcodes: doc.barcodes,
            isDiscontinued: doc.isDiscontinued,
            verified: doc.verified,
          }).score;

    const entry: UnifiedCatalogueSearchResult = {
      catalogueId: doc.catalogueId,
      name: doc.name,
      genericName: doc.genericName,
      composition: doc.composition || doc.genericName || '',
      strength: doc.strength,
      dosageForm: form,
      manufacturer: doc.manufacturer,
      packSize: doc.packSize,
      unitsPerPack: doc.unitsPerPack || parsePackUnits(doc.packSize) || 1,
      // Strict separation: master catalogue never supplies pharmacy MRP/selling/purchase prices.
      mrpPaise: null,
      barcodes: doc.barcodes || [],
      isDiscontinued: Boolean(doc.isDiscontinued),
      verified: Boolean(doc.verified),
      source: doc.source || 'firestore_catalogue',
      productId: doc.productId || null,
      origin: 'firestore_catalogue',
      score: computedScore,
      warnings: doc.isDiscontinued ? ['Marked discontinued in reference records'] : [],
    };
    const key = buildSemanticIdentityKey(entry.name, entry.strength, entry.dosageForm);
    mergedByKey.set(key, entry);
  }

  // 2. Merge 253,973 Indian Medicine Index hits without overwriting verified Firestore docs
  for (const hit of indexData.results || []) {
    const form = normalizeDosageForm(String(hit.dosageForm || 'tablet'));
    const entry: UnifiedCatalogueSearchResult = {
      catalogueId: `ref_${hit.id}`,
      name: hit.brandName,
      genericName: hit.genericSalt || '',
      composition: hit.composition || hit.genericSalt || '',
      strength: hit.strength || '',
      dosageForm: form,
      manufacturer: hit.manufacturer || '',
      packSize: hit.packSize || '1 strip',
      unitsPerPack: hit.unitsPerPack || parsePackUnits(hit.packSize) || 1,
      // Strict separation: master catalogue never supplies pharmacy MRP/selling/purchase prices.
      mrpPaise: null,
      barcodes: [],
      isDiscontinued: Boolean(hit.isDiscontinued),
      verified: false,
      source: 'indian_medicine_index_250k',
      productId: null,
      origin: 'reference_index',
      score: typeof hit.score === 'number' ? hit.score : 0.7,
      warnings: hit.warnings || (hit.isDiscontinued ? ['Marked discontinued in reference records'] : []),
    };
    const key = buildSemanticIdentityKey(entry.name, entry.strength, entry.dosageForm);
    if (!mergedByKey.has(key)) {
      mergedByKey.set(key, entry);
    }
  }

  const combined = Array.from(mergedByKey.values()).sort((a, b) => {
    const scoreDiff = (b.score || 0) - (a.score || 0);
    if (Math.abs(scoreDiff) > 0.01) return scoreDiff;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    if (Boolean(a.isDiscontinued) !== Boolean(b.isDiscontinued)) {
      return a.isDiscontinued ? 1 : -1;
    }
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });

  return {
    results: combined.slice(0, limitCount),
    warnings: indexData.warnings || [],
    requiresConfirmation: Boolean(indexData.requiresConfirmation),
    totalIndexed: indexData.totalIndexed || 253973,
  };
}

/**
 * Multi-step Medicine Identification & Candidate Pipeline:
 * 1. Pharmacy productBarcodes + products check (exact pharmacy SKU hit)
 * 2. Bundled starter medicine barcodes (read-only) + External public drug registries
 * 3. Gemini Vision OCR -> Validated extraction + Ranked 250k candidate lookup (NEVER auto-writes global catalogue)
 */
export async function runMedicineIdentificationPipeline(params: {
  rawBarcode?: string;
  symbology?: string | null;
  imageBase64?: string;
  mimeType?: string;
  selectedRecord?: IndexedMedicineHit;
  existingProducts?: Product[];
  existingBarcodes?: ProductBarcode[];
  existingBatches?: Batch[];
  pharmacyId?: string | null;
  onStepChange?: (stepLabel: string) => void;
}): Promise<LookupResult> {
  const {
    rawBarcode,
    symbology = null,
    imageBase64,
    mimeType = 'image/jpeg',
    selectedRecord,
    existingProducts = [],
    existingBarcodes = [],
    existingBatches = [],
    onStepChange,
  } = params;

  const gs1 = parseGs1Barcode(rawBarcode || '');
  const parsedPayload = parseScanPayload(rawBarcode || '', { symbology });
  const lookupBarcode = gs1.gtin13 || gs1.gtin || '';
  const barcodeVariants = buildBarcodeCandidates(rawBarcode || lookupBarcode);

  const buildScanEvidence = async (ctx: {
    matchedProduct?: Product | null;
    matchedCatalogueName?: string | null;
    matchedCatalogueMrpRupees?: number | null;
    isDiscontinuedReference?: boolean;
  }): Promise<{
    parsedPayload: ParsedScanPayload;
    verification: VerificationEvidence;
    comparison: CatalogueComparisonResult;
  }> => {
    const verification = await verifyMedicinePayload({
      parsed: parsedPayload,
      matchedProduct: ctx.matchedProduct ?? null,
      matchedCatalogueName: ctx.matchedCatalogueName ?? null,
      matchedCatalogueMrpRupees: ctx.matchedCatalogueMrpRupees ?? null,
      isDiscontinuedReference: ctx.isDiscontinuedReference ?? false,
      existingBarcodes,
      existingBatches,
    });
    const comparison = compareScannedWithCatalogue({
      parsed: parsedPayload,
      matchedProduct: ctx.matchedProduct ?? null,
      matchedCatalogueName: ctx.matchedCatalogueName ?? null,
      matchedCatalogueMrpRupees: ctx.matchedCatalogueMrpRupees ?? null,
      isDiscontinuedReference: ctx.isDiscontinuedReference ?? false,
      existingBatches,
    });
    return { parsedPayload, verification, comparison };
  };

  // Direct pick from the 2.5L+ Indian Medicine Reference Database
  if (selectedRecord) {
    const warnings = [...(selectedRecord.warnings || [])];
    if (selectedRecord.isDiscontinued) {
      warnings.push('Reference dataset marks this formulation as discontinued.');
    }
    const evidence = await buildScanEvidence({
      matchedCatalogueName: selectedRecord.brandName,
      matchedCatalogueMrpRupees: selectedRecord.mrp > 0 ? selectedRecord.mrp : null,
      isDiscontinuedReference: Boolean(selectedRecord.isDiscontinued),
    });
    return {
      matchSource: 'Verified Catalog Match',
      catalogId: null,
      productId: null,
      barcode: lookupBarcode,
      brandName: selectedRecord.brandName,
      genericSalt: selectedRecord.genericSalt,
      strength: selectedRecord.strength,
      dosageForm: normalizeDosageForm(String(selectedRecord.dosageForm || 'tablet')),
      manufacturer: selectedRecord.manufacturer,
      packSize: selectedRecord.packSize,
      unitsPerPack: selectedRecord.unitsPerPack || parsePackUnits(selectedRecord.packSize) || 1,
      mrp: selectedRecord.mrp > 0 ? selectedRecord.mrp : null,
      batchNumber: gs1.batchNumber || '',
      mfgDate: gs1.mfgDate || '',
      expiryDate: gs1.expiryDate || '',
      category: selectedRecord.category || 'Allopathy',
      confidence: 'exact',
      requiresConfirmation: false,
      warnings,
      candidates: [selectedRecord],
      notes: 'Selected from 2,53,973+ Indian Medicine Reference Index',
      ...evidence,
    };
  }

  // Step 1: Check Pharmacy's own linked productBarcodes
  if (lookupBarcode && existingBarcodes.length > 0) {
    onStepChange?.('Step 1/3: Checking pharmacy barcode mappings...');
    const linked = existingBarcodes.find((b) => barcodeVariants.includes(b.barcode));
    if (linked) {
      const prod = existingProducts.find((p) => p.productId === linked.productId);
      if (prod) {
        const evidence = await buildScanEvidence({
          matchedProduct: prod,
          matchedCatalogueName: prod.name,
          matchedCatalogueMrpRupees: Number((prod.mrpPaise / 100).toFixed(2)),
        });
        return {
          matchSource: 'Verified Catalog Match',
          catalogId: prod.catalogueId || null,
          productId: prod.productId,
          barcode: lookupBarcode,
          brandName: prod.name,
          genericSalt: prod.genericName || '',
          strength: prod.strength || '',
          dosageForm: prod.dosageForm,
          manufacturer: prod.manufacturer || '',
          packSize: prod.packSize,
          unitsPerPack: prod.unitsPerPack || 1,
          mrp: Number((prod.mrpPaise / 100).toFixed(2)),
          batchNumber: gs1.batchNumber || '',
          mfgDate: gs1.mfgDate || '',
          expiryDate: gs1.expiryDate || '',
          category: 'Pharmacy Inventory',
          confidence: 'exact',
          requiresConfirmation: false,
          warnings: [],
          candidates: [],
          notes: 'Matched existing product in your pharmacy inventory',
          ...evidence,
        };
      }
    }
  }

  // Step 1b: Check read-only starter barcode seed + Step 2 External registries
  if (lookupBarcode) {
    const starterHit = findStarterMedicineByBarcode(rawBarcode || lookupBarcode);
    if (starterHit) {
      const evidence = await buildScanEvidence({
        matchedCatalogueName: starterHit.brandName,
        matchedCatalogueMrpRupees: starterHit.mrp,
      });
      return {
        matchSource: 'Verified Catalog Match',
        catalogId: starterHit.id || null,
        productId: null,
        barcode: lookupBarcode,
        brandName: starterHit.brandName,
        genericSalt: starterHit.genericSalt,
        strength: starterHit.strength,
        dosageForm: normalizeDosageForm(String(starterHit.dosageForm)),
        manufacturer: starterHit.manufacturer,
        packSize: starterHit.packSize,
        unitsPerPack: parsePackUnits(starterHit.packSize) || 1,
        mrp: starterHit.mrp,
        batchNumber: gs1.batchNumber || '',
        mfgDate: gs1.mfgDate || '',
        expiryDate: gs1.expiryDate || '',
        category: starterHit.category,
        confidence: 'exact',
        requiresConfirmation: false,
        warnings: [],
        candidates: [],
        notes: 'Matched bundled Indian starter reference barcode',
        ...evidence,
      };
    }

    onStepChange?.('Step 2/3: Checking drug registries & barcode databases...');
    try {
      const extRes = await apiFetch('/api/lookupExternalBarcode', {
        method: 'POST',
        body: JSON.stringify({
          barcode: lookupBarcode,
          pharmacyId: params.pharmacyId || undefined,
        }),
      });
      if (extRes.ok) {
        const ext = await extRes.json();
        if (ext.found) {
          const extSource = String(ext.source || '').toLowerCase();
          const extCategory = String(ext.category || '').trim();
          const isNonMedicinalExternalItem =
            extSource === 'open_food_facts' ||
            extSource === 'open_beauty_facts' ||
            extSource === 'open_products_facts' ||
            /\b(food|snack|bakery|pastry|confectionery|candy|chocolate|biscuit|beverage|drink|juice|dairy|grocery|cosmetic|beauty|household)\b/i.test(
              extCategory
            );

          if (isNonMedicinalExternalItem) {
            const label = ext.name ? `"${String(ext.name)}"` : 'external non-medicinal product';
            const sourceLabel = String(ext.attribution || ext.source || 'External DB');
            const nonMedWarnings = [
              'External barcode is registered as a non-medicinal / food item. Cross-source medicine saving is blocked. Manual pharmacist catalogue matching is required.',
            ];
            const evidence = await buildScanEvidence({
              matchedCatalogueName: null,
              matchedCatalogueMrpRupees: null,
              isDiscontinuedReference: false,
            });

            return {
              matchSource: 'External DB Match',
              catalogId: null,
              productId: null,
              barcode: lookupBarcode,
              brandName: '',
              genericSalt: '',
              strength: '',
              dosageForm: 'other',
              manufacturer: '',
              packSize: '',
              unitsPerPack: 1,
              mrp: null,
              batchNumber: gs1.batchNumber || '',
              mfgDate: gs1.mfgDate || '',
              expiryDate: gs1.expiryDate || '',
              category: extCategory || (extSource === 'open_food_facts' ? 'Food / Non-Medicinal' : 'Non-Medicinal External Item'),
              confidence: 'none',
              requiresConfirmation: true,
              warnings: nonMedWarnings,
              candidates: [],
              safetyNotice: `Blocked from auto-saving: ${sourceLabel} identifies barcode ${lookupBarcode} as non-medicinal (${label}). Medicine fields were intentionally left blank to prevent dangerous cross-source fusion. Search and select a verified medicine from the catalogue below before saving.`,
              notes: `${sourceLabel} · Non-medicinal barcode (${label}) — blocked from auto-save`,
              isNonMedicinalExternalItem: true,
              blockAutoSave: true,
              ...evidence,
            };
          }

          const refHit = ext.name
            ? await matchBrandIn250k({
                brandName: String(ext.name),
                strength: ext.strength ? String(ext.strength) : undefined,
                dosageForm: ext.dosageForm ? String(ext.dosageForm) : undefined,
                manufacturer: ext.brand ? String(ext.brand) : undefined,
              })
            : { matched: false, candidates: [] as IndexedMedicineHit[], warnings: [] as string[] };

          const rec = refHit.matched ? refHit.record : undefined;
          const resolvedMrp =
            typeof ext.mrp === 'number' && ext.mrp > 0
              ? ext.mrp
              : rec && rec.mrp > 0
              ? rec.mrp
              : null;
          const warnings = [...(refHit.warnings || [])];
          const needsConfirm = Boolean(refHit.requiresConfirmation) || (!rec && !ext.genericSalt);
          const evidence = await buildScanEvidence({
            matchedCatalogueName: rec?.brandName || ext.name || null,
            matchedCatalogueMrpRupees: resolvedMrp,
            isDiscontinuedReference: Boolean(rec?.isDiscontinued),
          });

          return {
            matchSource: 'External DB Match',
            catalogId: null,
            productId: null,
            barcode: lookupBarcode,
            brandName: rec?.brandName || ext.name || '',
            genericSalt: ext.genericSalt || rec?.genericSalt || '',
            strength: ext.strength || rec?.strength || '',
            dosageForm: normalizeDosageForm(String(ext.dosageForm || rec?.dosageForm || 'tablet')),
            manufacturer: ext.brand || rec?.manufacturer || '',
            packSize: ext.quantity || rec?.packSize || '',
            unitsPerPack: rec?.unitsPerPack || parsePackUnits(ext.quantity || rec?.packSize || '') || 1,
            mrp: resolvedMrp,
            batchNumber: gs1.batchNumber || '',
            mfgDate: gs1.mfgDate || '',
            expiryDate: gs1.expiryDate || '',
            category: rec?.category || 'External Lookup',
            confidence: refHit.confidence || (rec ? 'high' : 'low'),
            requiresConfirmation: needsConfirm,
            warnings,
            candidates: refHit.candidates || (rec ? [rec] : []),
            notes: rec
              ? `${ext.attribution || ext.source} · Enriched from 2.5L+ India DB`
              : ext.attribution || ext.source,
            ...evidence,
          };
        }
      }
    } catch {
      // Proceed to Step 3 or manual entry
    }
  }

  // Step 3: Gemini Vision OCR (when strip photo provided)
  if (imageBase64) {
    onStepChange?.('Step 3/3: Extracting printed label details with Gemini Vision...');
    const ocrRes = await apiFetch('/api/identifyFromPhoto', {
      method: 'POST',
      body: JSON.stringify({
        pharmacyId: params.pharmacyId || undefined,
        imageBase64,
        mimeType,
      }),
    });

    const ocrJson = await ocrRes.json();
    if (!ocrRes.ok || ocrJson.error) {
      throw new Error(ocrJson.message || 'Could not extract details from the medicine photo.');
    }

    const data = ocrJson.data || {};
    const extractedBrand = String(data.brandName || data.brand_name || '').trim();
    const extractedSalt = String(data.genericSalt || data.generic_name || '').trim();
    const extractedStrength = String(data.strength || '').trim();
    const extractedForm = normalizeDosageForm(data.dosageForm || data.dosage_form);
    const extractedMfg = String(data.manufacturer || '').trim();
    const extractedPack = String(data.packSize || '').trim();
    const extractedBatch = String(data.batchNumber || '').trim();
    const extractedMfgDate = String(data.mfgDate || data.mfg_date || '').trim();
    const extractedExpiry = String(data.expiryDate || '').trim();
    const mrpRaw = String(data.mrpText || data.mrp_text || '').replace(/[^0-9.]/g, '');
    const extractedMrp = mrpRaw ? parseFloat(mrpRaw) : null;
    const ocrWarnings: string[] = Array.isArray(data.warnings) ? data.warnings : [];
    const ocrRequiresConfirmation = Boolean(data.requiresConfirmation);
    const uncertainFields: string[] = Array.isArray(data.uncertainFields)
      ? data.uncertainFields
      : [];
    const missingFields: string[] = Array.isArray(data.missingFields)
      ? data.missingFields
      : [];

    onStepChange?.('Step 3/3: Ranking candidates against 2,53,973+ Indian medicines...');
    const ref250kHit = await matchBrandIn250k({
      brandName: extractedBrand,
      strength: extractedStrength || undefined,
      dosageForm: extractedForm !== 'other' ? extractedForm : undefined,
      manufacturer: extractedMfg || undefined,
    });

    const refRecord = ref250kHit.matched ? ref250kHit.record : undefined;
    const candidates = ref250kHit.candidates || (refRecord ? [refRecord] : []);
    const mergedWarnings = Array.from(
      new Set([
        ...ocrWarnings,
        ...(ref250kHit.warnings || []),
      ])
    );

    const resolvedPack = extractedPack || refRecord?.packSize || '10 units per strip';
    const resolvedOcrMrp =
      extractedMrp !== null && Number.isFinite(extractedMrp)
        ? extractedMrp
        : refRecord?.mrp ?? null;
    const evidence = await buildScanEvidence({
      matchedCatalogueName: refRecord?.brandName || extractedBrand || null,
      matchedCatalogueMrpRupees: resolvedOcrMrp,
      isDiscontinuedReference: Boolean(refRecord?.isDiscontinued),
    });

    return {
      matchSource: 'AI Strip Scan — Please Verify',
      catalogId: null,
      productId: null,
      barcode: lookupBarcode,
      brandName: refRecord?.brandName || extractedBrand,
      genericSalt: extractedSalt || refRecord?.genericSalt || '',
      strength: extractedStrength || refRecord?.strength || '',
      dosageForm:
        (extractedForm !== 'other' ? extractedForm : undefined) ||
        normalizeDosageForm(String(refRecord?.dosageForm || 'tablet')),
      manufacturer: extractedMfg || refRecord?.manufacturer || '',
      packSize: resolvedPack,
      unitsPerPack: refRecord?.unitsPerPack || parsePackUnits(resolvedPack) || 1,
      mrp: resolvedOcrMrp,
      batchNumber: gs1.batchNumber || extractedBatch,
      mfgDate: gs1.mfgDate || extractedMfgDate,
      expiryDate: gs1.expiryDate || extractedExpiry,
      category: refRecord?.category || 'Scanned Strip',
      confidence: ref250kHit.confidence || (ocrRequiresConfirmation ? 'low' : 'high'),
      requiresConfirmation:
        ocrRequiresConfirmation ||
        Boolean(ref250kHit.requiresConfirmation) ||
        mergedWarnings.length > 0 ||
        uncertainFields.length > 0 ||
        !refRecord,
      warnings: mergedWarnings,
      candidates,
      notes: refRecord
        ? `OCR matched 2,53,973+ India DB (${Math.round((ref250kHit.score || 0.8) * 100)}% match) — pharmacist confirmation required`
        : 'Extracted from strip photo (no unverified catalogue write performed)',
      unreadableFields: Array.isArray(data.unreadableFields || data.unreadable_fields)
        ? data.unreadableFields || data.unreadable_fields
        : [],
      uncertainFields,
      missingFields,
      safetyNotice: typeof ocrJson.safetyNotice === 'string' ? ocrJson.safetyNotice : undefined,
      ...evidence,
    };
  }

  // Not found in barcode registries and no strip photo supplied yet
  const evidence = await buildScanEvidence({});
  return {
    matchSource: 'Manual Entry',
    catalogId: null,
    productId: null,
    barcode: lookupBarcode,
    brandName: '',
    genericSalt: '',
    strength: '',
    dosageForm: 'tablet',
    manufacturer: '',
    packSize: '10 units per strip',
    unitsPerPack: 10,
    mrp: null,
    batchNumber: gs1.batchNumber || '',
    mfgDate: gs1.mfgDate || '',
    expiryDate: gs1.expiryDate || '',
    category: 'General',
    confidence: 'none',
    requiresConfirmation: true,
    warnings: lookupBarcode
      ? [`Barcode ${lookupBarcode} not found in pharmacy inventory or external registries.`]
      : [],
    candidates: [],
    ...evidence,
  };
}

export async function saveUserMedicine(
  input: Omit<UserMedicine, 'id' | 'addedAt' | 'updatedAt'>
): Promise<string> {
  try {
    const docRef = await addDoc(collection(db, USER_MEDICINES_COLLECTION), {
      userId: input.userId,
      pharmacyId: input.pharmacyId || null,
      medicineName: input.medicineName.trim().slice(0, 160),
      genericSalt: input.genericSalt.trim().slice(0, 240),
      strength: input.strength.trim().slice(0, 80),
      dosageForm: normalizeDosageForm(String(input.dosageForm)),
      manufacturer: input.manufacturer.trim().slice(0, 160),
      barcode: input.barcode.trim().slice(0, 64),
      batchNumber: input.batchNumber.trim().slice(0, 64),
      expiryDate: input.expiryDate.trim().slice(0, 20),
      quantity: Math.max(0, Math.round(Number(input.quantity) || 0)),
      dosageInstructions: input.dosageInstructions.trim().slice(0, 400),
      mrp: input.mrp ?? null,
      matchSource: input.matchSource || 'Manual Entry',
      catalogId: input.catalogId || null,
      addedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return docRef.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, USER_MEDICINES_COLLECTION);
  }
}

export function subscribeUserMedicines(
  userId: string,
  onData: (medicines: UserMedicine[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(
    collection(db, USER_MEDICINES_COLLECTION),
    where('userId', '==', userId),
    orderBy('addedAt', 'desc'),
    limit(100)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: UserMedicine[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          userId: String(data.userId || ''),
          pharmacyId: data.pharmacyId,
          medicineName: String(data.medicineName || ''),
          genericSalt: String(data.genericSalt || ''),
          strength: String(data.strength || ''),
          dosageForm: data.dosageForm || 'tablet',
          manufacturer: String(data.manufacturer || ''),
          barcode: String(data.barcode || ''),
          batchNumber: String(data.batchNumber || ''),
          expiryDate: String(data.expiryDate || ''),
          quantity: Number(data.quantity || 0),
          dosageInstructions: String(data.dosageInstructions || ''),
          mrp: typeof data.mrp === 'number' ? data.mrp : null,
          matchSource: data.matchSource,
          catalogId: data.catalogId || null,
          addedAt: data.addedAt,
          updatedAt: data.updatedAt,
        };
      });
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, USER_MEDICINES_COLLECTION);
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function deleteUserMedicine(medicineId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, USER_MEDICINES_COLLECTION, medicineId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${USER_MEDICINES_COLLECTION}/${medicineId}`);
  }
}
