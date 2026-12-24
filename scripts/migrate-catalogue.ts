import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  inferDosageForm,
  parseMedicineText,
  parsePackUnits,
} from '../src/domain/medicineMatcher.ts';
import { INDIAN_MEDICINES_SEED } from '../src/data/indianMedicinesSeed.ts';
import type { AuthoritativeCatalogueEntry, DosageForm, MedicineCatalogItem } from '../src/types/pharmacy.ts';

export type MigratedCatalogueRecord = Omit<AuthoritativeCatalogueEntry, 'importedAt' | 'importBatchId'> & {
  sourceLicence: string;
  legacyIds: string[];
};

const ALLOWED_FORMS: ReadonlySet<DosageForm> = new Set([
  'tablet',
  'capsule',
  'syrup',
  'injection',
  'cream',
  'drops',
  'other',
]);

export function rupeesToPaiseSafe(val: number | string | null | undefined): number {
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.round(val * 100);
  }
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/^₹/, '').replace(/,/g, '').trim();
    if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return 0;
    const parsed = parseFloat(cleaned);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.round(parsed * 100);
  }
  return 0;
}

export function normalizeValidBarcodes(candidates: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const raw of candidates) {
    const clean = (raw || '').replace(/[\s-]/g, '').trim();
    if (/^\d{8,14}$/.test(clean)) {
      out.add(clean);
    }
  }
  return Array.from(out);
}

export function generateCatalogueSearchPrefixes(name: string, genericName = '', strength = ''): string[] {
  const prefixes = new Set<string>();
  const texts = [name, genericName, strength].filter(Boolean);

  for (const text of texts) {
    const clean = text.toLowerCase().replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();
    const words = clean.split(/[\s-]+/).filter((w) => w.length >= 2);
    for (let len = 2; len <= Math.min(clean.length, 20); len++) {
      prefixes.add(clean.slice(0, len));
    }
    for (const word of words) {
      for (let len = 2; len <= Math.min(word.length, 20); len++) {
        prefixes.add(word.slice(0, len));
      }
    }
  }

  return Array.from(prefixes).slice(0, 200);
}

export function buildDeterministicCatalogueId(input: {
  source: string;
  name: string;
  strength: string;
  manufacturer: string;
  packSize: string;
}): string {
  const normalizedKey = [
    input.name.toLowerCase().trim(),
    input.strength.toLowerCase().trim(),
    input.manufacturer.toLowerCase().trim(),
    input.packSize.toLowerCase().trim(),
  ].join('|');
  const hash = crypto.createHash('sha256').update(normalizedKey).digest('hex').slice(0, 16);
  const cleanSource = (input.source || 'migrated').replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(0, 16);
  return `cat_${cleanSource}_${hash}`;
}

function resolveDosageForm(rawForm: string | undefined, name: string, packSize: string): DosageForm {
  const lower = (rawForm || '').toLowerCase().trim();
  if (ALLOWED_FORMS.has(lower as DosageForm)) {
    return lower as DosageForm;
  }
  return inferDosageForm(`${rawForm || ''} ${name} ${packSize}`) || 'other';
}

export function transformLegacyToAuthoritativeCatalogue(
  legacyDoc: MedicineCatalogItem,
  legacyDocId?: string
): MigratedCatalogueRecord {
  const name = (legacyDoc.brandName || '').trim();
  const genericName = (legacyDoc.genericSalt || '').trim();
  const strength = (legacyDoc.strength || '').trim() || 'Standard';
  const manufacturer = (legacyDoc.manufacturer || '').trim();
  const packSize = (legacyDoc.packSize || '').trim() || '1 unit';
  const source = (legacyDoc.source || 'legacy_migration').trim();
  const dosageForm = resolveDosageForm(legacyDoc.dosageForm, name, packSize);
  const parsed = parseMedicineText(name, strength, dosageForm, genericName, packSize);
  const barcodes = normalizeValidBarcodes([legacyDoc.barcode, ...(legacyDoc.linkedBarcodes || [])]);

  const catalogueId = buildDeterministicCatalogueId({
    source,
    name,
    strength,
    manufacturer,
    packSize,
  });

  return {
    catalogueId,
    name,
    nameLower: name.toLowerCase(),
    brandStem: parsed.brandPhrase || parsed.brandRoot,
    genericName,
    genericNameLower: genericName.toLowerCase(),
    strength,
    dosageForm,
    manufacturer,
    packSize,
    unitsPerPack: parsePackUnits(packSize),
    mrpPaise: rupeesToPaiseSafe(legacyDoc.mrp),
    barcodes,
    searchPrefixes: generateCatalogueSearchPrefixes(name, genericName, strength),
    isDiscontinued: false,
    verified: source === 'seed' || source === 'verified' || barcodes.length > 0,
    source,
    sourceLicence: '',
    legacyIds: legacyDocId ? [legacyDocId] : legacyDoc.id ? [legacyDoc.id] : [],
  };
}

export function transformSeedToAuthoritativeCatalogue(
  seedItem: Omit<MedicineCatalogItem, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'>
): MigratedCatalogueRecord {
  const record = transformLegacyToAuthoritativeCatalogue({
    ...seedItem,
    source: seedItem.source || 'verified_indian_seed',
  });
  return {
    ...record,
    verified: true,
    source: 'verified_indian_seed',
  };
}

export function deduplicateCatalogueRecords(
  records: MigratedCatalogueRecord[]
): {
  deduplicated: MigratedCatalogueRecord[];
  mergedCount: number;
  legacyIdToCatalogueId: Map<string, string>;
} {
  const bySemanticKey = new Map<string, MigratedCatalogueRecord>();
  const legacyIdToCatalogueId = new Map<string, string>();
  let mergedCount = 0;

  for (const rec of records) {
    if (!rec.name) continue;
    const semanticKey = [
      rec.nameLower,
      rec.strength.toLowerCase(),
      rec.dosageForm,
      rec.manufacturer.toLowerCase(),
      rec.packSize.toLowerCase(),
    ].join('|');

    const existing = bySemanticKey.get(semanticKey);
    if (!existing) {
      bySemanticKey.set(semanticKey, {
        ...rec,
        barcodes: [...rec.barcodes],
        searchPrefixes: [...rec.searchPrefixes],
        legacyIds: [...rec.legacyIds],
      });
      for (const lid of rec.legacyIds) {
        legacyIdToCatalogueId.set(lid, rec.catalogueId);
      }
    } else {
      mergedCount++;
      const mergedBarcodes = new Set([...existing.barcodes, ...rec.barcodes]);
      const mergedPrefixes = new Set([...existing.searchPrefixes, ...rec.searchPrefixes]);
      const mergedLegacy = new Set([...existing.legacyIds, ...rec.legacyIds]);
      existing.barcodes = Array.from(mergedBarcodes);
      existing.searchPrefixes = Array.from(mergedPrefixes).slice(0, 200);
      existing.legacyIds = Array.from(mergedLegacy);
      existing.verified = existing.verified || rec.verified;
      if (existing.mrpPaise <= 0 && rec.mrpPaise > 0) existing.mrpPaise = rec.mrpPaise;
      if (!existing.genericName && rec.genericName) {
        existing.genericName = rec.genericName;
        existing.genericNameLower = rec.genericNameLower;
      }
      for (const lid of rec.legacyIds) {
        legacyIdToCatalogueId.set(lid, existing.catalogueId);
      }
    }
  }

  return {
    deduplicated: Array.from(bySemanticKey.values()),
    mergedCount,
    legacyIdToCatalogueId,
  };
}

function parseCsvLineFast(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

async function read250kCsvRecords(filePath: string, limit?: number): Promise<MigratedCatalogueRecord[]> {
  const abs = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`CSV file not found at ${abs}`);
  }
  const stream = abs.endsWith('.gz')
    ? fs.createReadStream(abs).pipe(zlib.createGunzip())
    : fs.createReadStream(abs, 'utf8');
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  const out: MigratedCatalogueRecord[] = [];
  let headerParsed = false;
  let headers: string[] = [];

  for await (const line of rl) {
    if (!line.trim()) continue;
    const cols = parseCsvLineFast(line);
    if (!headerParsed) {
      headers = cols.map((h) => h.toLowerCase().replace(/[\s_-]/g, ''));
      headerParsed = true;
      continue;
    }

    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = cols[i] || '';
    });

    const name = row['name'] || row['brandname'] || cols[1] || '';
    if (!name) continue;
    const mrpRaw = row['mrp'] || row['price'] || row['mrprupees'] || cols[2] || '0';
    const isDiscontinued = String(row['isdiscontinued'] || cols[3] || '').toUpperCase() === 'TRUE';
    const manufacturer = row['manufacturername'] || row['manufacturer'] || cols[4] || '';
    const packSize = row['packsizelabel'] || row['packsize'] || cols[6] || '1 strip';
    const comp1 = row['shortcomposition1'] || row['genericname'] || cols[7] || '';
    const comp2 = row['shortcomposition2'] || cols[8] || '';
    const genericName = [comp1, comp2].filter(Boolean).join(' + ');

    const strengths: string[] = [];
    for (const part of [comp1, comp2]) {
      const ms = part.match(/\(([^)]+)\)/g);
      if (ms) strengths.push(...ms.map((m) => m.slice(1, -1).trim()));
    }
    const strength = strengths.join(' / ') || 'Standard';
    const dosageForm = resolveDosageForm(row['dosageform'], name, packSize);
    const parsed = parseMedicineText(name, strength, dosageForm, genericName, packSize);
    const barcodes = normalizeValidBarcodes((row['barcodes'] || row['barcode'] || '').split(/[,;\s]+/));

    const source = 'indian_250k_dataset';
    const catalogueId = buildDeterministicCatalogueId({
      source,
      name,
      strength,
      manufacturer,
      packSize,
    });

    out.push({
      catalogueId,
      name,
      nameLower: name.toLowerCase(),
      brandStem: parsed.brandPhrase || parsed.brandRoot,
      genericName,
      genericNameLower: genericName.toLowerCase(),
      strength,
      dosageForm,
      manufacturer,
      packSize,
      unitsPerPack: parsePackUnits(packSize),
      mrpPaise: rupeesToPaiseSafe(mrpRaw),
      barcodes,
      searchPrefixes: generateCatalogueSearchPrefixes(name, genericName, strength),
      isDiscontinued,
      verified: false,
      source,
      sourceLicence: '',
      legacyIds: [],
    });

    if (limit && out.length >= limit) break;
  }

  return out;
}

function loadAppletConfig(): { projectId?: string; firestoreDatabaseId?: string } {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) return {};
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const fromLegacy = args.includes('--from-legacy');
  const includeSeed = args.includes('--include-seed');
  const forceVerified = args.includes('--force-verified');
  const remapProducts = args.includes('--remap-products');

  const csvIdx = args.indexOf('--csv');
  const csvPath = csvIdx >= 0 ? args[csvIdx + 1] : '';
  const limitIdx = args.indexOf('--csv-limit');
  const csvLimit = limitIdx >= 0 ? parseInt(args[limitIdx + 1] || '0', 10) || undefined : undefined;

  if (!fromLegacy && !includeSeed && !csvPath) {
    console.log(
      'Usage: npx tsx scripts/migrate-catalogue.ts [--from-legacy] [--include-seed] [--csv <path>] [--csv-limit <n>] [--remap-products] [--dry-run] [--force-verified]'
    );
    process.exit(1);
  }

  const require = createRequire(import.meta.url);
  const admin = require('../functions/node_modules/firebase-admin');
  const { getFirestore } = require('../functions/node_modules/firebase-admin/lib/firestore');

  const cfg = loadAppletConfig();
  const projectId = cfg.projectId || '';
  const databaseId = cfg.firestoreDatabaseId || '';
  if (!projectId || !databaseId) {
    throw new Error('Missing projectId or firestoreDatabaseId in firebase-applet-config.json');
  }

  const app = admin.apps.length ? admin.app() : admin.initializeApp({ projectId });
  const db = getFirestore(app, databaseId);

  console.log(`Authoritative Catalogue Migration -> project=${projectId}, db=${databaseId}, dryRun=${dryRun}`);

  const collected: MigratedCatalogueRecord[] = [];

  if (includeSeed) {
    const seedRecords = INDIAN_MEDICINES_SEED.map((item) => transformSeedToAuthoritativeCatalogue(item));
    collected.push(...seedRecords);
    console.log(`Loaded ${seedRecords.length} verified Indian starter records.`);
  }

  if (fromLegacy) {
    const legacySnap = await db.collection('medicine_catalog').get();
    for (const doc of legacySnap.docs) {
      collected.push(transformLegacyToAuthoritativeCatalogue(doc.data() as MedicineCatalogItem, doc.id));
    }
    console.log(`Read ${legacySnap.size} legacy medicine_catalog records.`);
  }

  if (csvPath) {
    const csvRecs = await read250kCsvRecords(csvPath, csvLimit);
    collected.push(...csvRecs);
    console.log(`Parsed ${csvRecs.length} CSV reference records from ${csvPath}.`);
  }

  const { deduplicated, mergedCount, legacyIdToCatalogueId } = deduplicateCatalogueRecords(collected);
  console.log(
    `Prepared ${deduplicated.length} canonical medicineCatalogue entries (${mergedCount} duplicates merged).`
  );

  if (dryRun) {
    console.log('DRY RUN complete — no Firestore writes performed.');
    return;
  }

  const importBatchId = `mig_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  let written = 0;
  let skippedVerified = 0;

  for (let i = 0; i < deduplicated.length; i += 400) {
    const chunk = deduplicated.slice(i, i + 400);
    const refs = chunk.map((rec) => db.collection('medicineCatalogue').doc(rec.catalogueId));
    const existingSnaps = await db.getAll(...refs);
    const batch = db.batch();

    existingSnaps.forEach((snap: any, idx: number) => {
      const rec = chunk[idx];
      const ref = refs[idx];
      if (snap.exists) {
        const existingData = snap.data() || {};
        if (existingData.verified === true && !forceVerified) {
          // Merge only newly discovered valid barcodes without overwriting verified clinical metadata
          const mergedBarcodes = Array.from(
            new Set([...(Array.isArray(existingData.barcodes) ? existingData.barcodes : []), ...rec.barcodes])
          );
          if (mergedBarcodes.length > (existingData.barcodes?.length || 0)) {
            batch.set(ref, { barcodes: mergedBarcodes, importBatchId }, { merge: true });
            written++;
          } else {
            skippedVerified++;
          }
          return;
        }
      }

      const { legacyIds: _legacyIds, ...payload } = rec;
      batch.set(
        ref,
        {
          ...payload,
          importBatchId,
          importedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      written++;
    });

    await batch.commit();
  }

  let remappedProducts = 0;
  if (remapProducts && legacyIdToCatalogueId.size > 0) {
    const prodSnap = await db.collection('products').where('status', '==', 'active').get();
    const batch = db.batch();
    let pending = 0;
    for (const doc of prodSnap.docs) {
      const currentCatId = doc.data()?.catalogueId;
      if (typeof currentCatId === 'string' && legacyIdToCatalogueId.has(currentCatId)) {
        const targetId = legacyIdToCatalogueId.get(currentCatId)!;
        if (targetId !== currentCatId) {
          batch.update(doc.ref, { catalogueId: targetId });
          remappedProducts++;
          pending++;
        }
      }
      if (pending >= 400) {
        await batch.commit();
        pending = 0;
      }
    }
    if (pending > 0) {
      await batch.commit();
    }
  }

  console.log(
    `Migration complete: written=${written}, skippedVerified=${skippedVerified}, remappedProducts=${remappedProducts}`
  );
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
