import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import {
  MatchConfidence,
  RankedMedicineResult,
  ScoreOptions,
  ScoredMedicineCandidate,
  inferDosageForm as inferSharedDosageForm,
  normalizeText,
  parseMedicineText,
  parsePackUnits,
  rankMedicineCandidates,
} from '../src/domain/medicineMatcher.ts';

export type IndexedDosageForm =
  | 'tablet'
  | 'capsule'
  | 'syrup'
  | 'injection'
  | 'cream'
  | 'drops'
  | 'other';

export interface IndexedMedicineRecord {
  id: string;
  brandName: string;
  brandNameLower: string;
  brandStem: string;
  genericSalt: string;
  composition: string;
  strength: string;
  dosageForm: IndexedDosageForm;
  manufacturer: string;
  packSize: string;
  unitsPerPack: number;
  mrp: number;
  category: string;
  isDiscontinued: boolean;
}

export interface BrandMatchResult {
  record: IndexedMedicineRecord;
  score: number;
  confidence: MatchConfidence;
  requiresConfirmation: boolean;
  warnings: string[];
  candidates: Array<ScoredMedicineCandidate<IndexedMedicineRecord>>;
}

export function normalizeMedText(text: string): string {
  return normalizeText(text);
}

export function inferIndexedDosageForm(name: string, packSize: string): IndexedDosageForm {
  return inferSharedDosageForm(`${name} ${packSize}`) || 'other';
}

export function parseCompositionAndStrength(comp1: string, comp2: string): {
  genericSalt: string;
  strength: string;
} {
  const parts = [comp1, comp2].map((s) => s.trim()).filter(Boolean);
  const genericSalt = parts.join(' + ');

  const strengths: string[] = [];
  for (const part of parts) {
    const matches = part.match(/\(([^)]+)\)/g);
    if (matches) {
      for (const m of matches) {
        strengths.push(m.slice(1, -1).trim());
      }
    }
  }
  const strength = strengths.join(' / ');
  return { genericSalt, strength };
}

export function parseCsvLineFast(line: string): string[] {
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
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export class MedicineReferenceIndex {
  private records: IndexedMedicineRecord[] = [];
  private exactMap = new Map<string, number>();
  private stemBuckets = new Map<string, number[]>();
  private prefixBuckets = new Map<string, number[]>();
  private saltBuckets = new Map<string, number[]>();
  private manufacturerBuckets = new Map<string, number[]>();
  private formBuckets = new Map<string, number[]>();
  private ready = false;
  private loadingPromise: Promise<void> | null = null;
  private activeCount = 0;

  isReady(): boolean {
    return this.ready;
  }

  getStats() {
    return {
      totalCount: this.records.length,
      activeCount: this.activeCount,
      ready: this.ready,
    };
  }

  private addToBucket(map: Map<string, number[]>, key: string, idx: number, maxBucketSize?: number) {
    if (!key) return;
    let list = map.get(key);
    if (!list) {
      list = [idx];
      map.set(key, list);
    } else if (!maxBucketSize || list.length < maxBucketSize) {
      list.push(idx);
    }
  }

  addRecord(
    recInput: Omit<IndexedMedicineRecord, 'brandStem' | 'unitsPerPack' | 'composition'> & {
      brandStem?: string;
      unitsPerPack?: number;
      composition?: string;
    }
  ) {
    const parsed = parseMedicineText(
      recInput.brandName,
      recInput.strength,
      recInput.dosageForm,
      recInput.genericSalt,
      recInput.packSize
    );
    const rec: IndexedMedicineRecord = {
      ...recInput,
      composition: recInput.composition || recInput.genericSalt || '',
      brandStem: recInput.brandStem || parsed.brandPhrase || parsed.brandRoot,
      unitsPerPack: recInput.unitsPerPack || parsed.packUnits || parsePackUnits(recInput.packSize),
    };

    const idx = this.records.length;
    this.records.push(rec);
    if (!rec.isDiscontinued) this.activeCount++;

    const norm = parsed.normalized;
    if (norm && !this.exactMap.has(norm)) {
      this.exactMap.set(norm, idx);
    }

    if (parsed.brandRoot) {
      this.addToBucket(this.stemBuckets, parsed.brandRoot, idx);
      if (parsed.brandRoot.length >= 3) {
        this.addToBucket(this.prefixBuckets, parsed.brandRoot.slice(0, 3), idx);
      }
      if (parsed.brandRoot.length >= 2) {
        this.addToBucket(this.prefixBuckets, parsed.brandRoot.slice(0, 2), idx, 5000);
      }
    }
    if (parsed.brandPhrase && parsed.brandPhrase !== parsed.brandRoot) {
      this.addToBucket(this.stemBuckets, parsed.brandPhrase, idx);
    }

    // Index active ingredient / composition / generic salt tokens
    for (const gw of parsed.genericWords.slice(0, 6)) {
      if (gw.length >= 3) {
        this.addToBucket(this.saltBuckets, gw, idx, 5000);
      }
    }

    // Index manufacturer words (skip generic corporate suffixes)
    const mfgWords = normalizeText(rec.manufacturer)
      .split(' ')
      .filter((w) => w.length >= 3 && !['ltd', 'limited', 'pvt', 'private', 'inc', 'corp', 'india', 'pharma', 'pharmaceuticals', 'labs', 'laboratories'].includes(w));
    for (const mw of mfgWords.slice(0, 3)) {
      this.addToBucket(this.manufacturerBuckets, mw, idx, 3000);
    }

    // Index dosage form for form-based discovery queries
    this.addToBucket(this.formBuckets, rec.dosageForm, idx, 600);
  }

  async loadFromGzipCsv(filePath: string): Promise<void> {
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      if (!fs.existsSync(filePath)) {
        this.ready = true;
        return;
      }

      const stream = fs.createReadStream(filePath).pipe(zlib.createGunzip());
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

      let isHeader = true;
      for await (const line of rl) {
        if (!line) continue;
        if (isHeader) {
          isHeader = false;
          continue;
        }
        const cols = parseCsvLineFast(line);
        if (cols.length < 7) continue;

        const id = cols[0]?.trim() || String(this.records.length + 1);
        const brandName = cols[1]?.trim() || '';
        if (!brandName) continue;

        const mrpRaw = parseFloat(cols[2]?.trim() || '0');
        const mrp = Number.isFinite(mrpRaw) && mrpRaw >= 0 ? mrpRaw : 0;
        const isDiscontinued = String(cols[3] || '').trim().toUpperCase() === 'TRUE';
        const manufacturer = cols[4]?.trim() || '';
        const type = cols[5]?.trim() || 'Allopathy';
        const packSize = cols[6]?.trim() || '';
        const comp1 = cols[7]?.trim() || '';
        const comp2 = cols[8]?.trim() || '';

        const { genericSalt, strength } = parseCompositionAndStrength(comp1, comp2);
        const dosageForm = inferIndexedDosageForm(brandName, packSize);

        this.addRecord({
          id,
          brandName,
          brandNameLower: brandName.toLowerCase(),
          genericSalt,
          composition: genericSalt,
          strength,
          dosageForm,
          manufacturer,
          packSize,
          mrp,
          category: type.charAt(0).toUpperCase() + type.slice(1),
          isDiscontinued,
        });
      }

      this.ready = true;
    })();

    return this.loadingPromise;
  }

  private collectCandidateRecords(queryText: string): IndexedMedicineRecord[] {
    const parsedQuery = parseMedicineText(queryText);
    const candidateIndices = new Set<number>();

    const exactIdx = this.exactMap.get(parsedQuery.normalized);
    if (exactIdx !== undefined) {
      candidateIndices.add(exactIdx);
    }

    if (parsedQuery.brandPhrase) {
      const phraseHits = this.stemBuckets.get(parsedQuery.brandPhrase);
      if (phraseHits) {
        for (const idx of phraseHits) candidateIndices.add(idx);
      }
    }

    if (parsedQuery.brandRoot) {
      const rootHits = this.stemBuckets.get(parsedQuery.brandRoot);
      if (rootHits) {
        for (const idx of rootHits) candidateIndices.add(idx);
      }

      // 3-char prefix hits catch typos like "Doloo 650" -> "dolo"
      if (parsedQuery.brandRoot.length >= 3) {
        const p3 = this.prefixBuckets.get(parsedQuery.brandRoot.slice(0, 3));
        if (p3) {
          for (let i = 0; i < p3.length && candidateIndices.size < 4500; i++) {
            candidateIndices.add(p3[i]);
          }
        }
      }
      // 2-char prefix hits if still small
      if (parsedQuery.brandRoot.length >= 2 && candidateIndices.size < 250) {
        const p2 = this.prefixBuckets.get(parsedQuery.brandRoot.slice(0, 2));
        if (p2) {
          for (let i = 0; i < p2.length && candidateIndices.size < 3500; i++) {
            candidateIndices.add(p2[i]);
          }
        }
      }
    }

    // Salt / active ingredient / composition lookup (e.g. "Amoxycillin 500", "Clavulanic Acid")
    for (const word of parsedQuery.brandWords.slice(0, 3)) {
      if (word.length < 3) continue;
      const saltHits = this.saltBuckets.get(word);
      if (saltHits) {
        for (let i = 0; i < saltHits.length && candidateIndices.size < 6000; i++) {
          candidateIndices.add(saltHits[i]);
        }
      }
    }

    // Manufacturer lookup (e.g. "Glaxo", "Micro Labs", "Alembic")
    if (candidateIndices.size < 800) {
      for (const word of parsedQuery.brandWords.slice(0, 2)) {
        if (word.length < 3) continue;
        const mfgHits = this.manufacturerBuckets.get(word);
        if (mfgHits) {
          for (let i = 0; i < mfgHits.length && candidateIndices.size < 3000; i++) {
            candidateIndices.add(mfgHits[i]);
          }
        }
      }
    }

    // Dosage form-only lookup (e.g. "syrup", "injection")
    if (candidateIndices.size === 0 && parsedQuery.dosageForm) {
      const formHits = this.formBuckets.get(parsedQuery.dosageForm);
      if (formHits) {
        for (let i = 0; i < formHits.length && candidateIndices.size < 500; i++) {
          candidateIndices.add(formHits[i]);
        }
      }
    }

    // Fallback linear scan for rare partial salt / manufacturer / mid-token queries
    if (candidateIndices.size === 0 && parsedQuery.brandWords.length > 0) {
      const needle = parsedQuery.brandWords[0];
      for (let i = 0; i < this.records.length && candidateIndices.size < 500; i++) {
        const rec = this.records[i];
        if (
          rec.brandNameLower.includes(needle) ||
          rec.genericSalt.toLowerCase().includes(needle) ||
          rec.manufacturer.toLowerCase().includes(needle) ||
          rec.dosageForm.includes(needle)
        ) {
          candidateIndices.add(i);
        }
      }
    }

    return Array.from(candidateIndices, (idx) => this.records[idx]);
  }

  searchRanked(
    queryText: string,
    options?: ScoreOptions & { limit?: number; minScore?: number }
  ): RankedMedicineResult<IndexedMedicineRecord> {
    const clean = queryText.trim();
    if (clean.length < 2) {
      return {
        candidates: [],
        bestMatch: null,
        confidence: 'none',
        requiresConfirmation: true,
        warnings: ['Query too short'],
      };
    }

    const pool = this.collectCandidateRecords(clean);
    return rankMedicineCandidates(clean, pool, {
      limit: options?.limit ?? 25,
      minScore: options?.minScore ?? 0.52,
      expectedStrength: options?.expectedStrength,
      expectedDosageForm: options?.expectedDosageForm,
      expectedManufacturer: options?.expectedManufacturer,
    });
  }

  search(queryText: string, maxResults = 25): IndexedMedicineRecord[] {
    return this.searchRanked(queryText, { limit: maxResults, minScore: 0.52 }).candidates.map(
      (c) => c.record
    );
  }

  matchBrand(
    extractedBrand:
      | string
      | {
          brandName?: string | null;
          strength?: string | null;
          dosageForm?: string | null;
          manufacturer?: string | null;
        },
    options?: ScoreOptions & { limit?: number }
  ): BrandMatchResult | null {
    const brandText = typeof extractedBrand === 'string' ? extractedBrand : extractedBrand?.brandName || '';
    const clean = brandText.trim();
    if (!clean) return null;

    const mergedOptions: ScoreOptions & { limit?: number } =
      typeof extractedBrand === 'object' && extractedBrand !== null
        ? {
            expectedStrength: options?.expectedStrength ?? extractedBrand.strength ?? null,
            expectedDosageForm: options?.expectedDosageForm ?? extractedBrand.dosageForm ?? null,
            expectedManufacturer: options?.expectedManufacturer ?? extractedBrand.manufacturer ?? null,
            limit: options?.limit,
          }
        : options || {};

    const ranked = this.searchRanked(clean, {
      limit: mergedOptions?.limit ?? 8,
      minScore: 0.55,
      expectedStrength: mergedOptions?.expectedStrength,
      expectedDosageForm: mergedOptions?.expectedDosageForm,
      expectedManufacturer: mergedOptions?.expectedManufacturer,
    });

    if (!ranked.bestMatch || ranked.confidence === 'none') {
      return null;
    }

    return {
      record: ranked.bestMatch.record,
      score: ranked.bestMatch.score,
      confidence: ranked.confidence,
      requiresConfirmation: ranked.requiresConfirmation,
      warnings: ranked.warnings,
      candidates: ranked.candidates,
    };
  }
}

export const medicineReferenceIndex = new MedicineReferenceIndex();

export function getDefaultDatasetPath(): string {
  return path.resolve(process.cwd(), 'server-data', 'indian_medicines_250k.csv.gz');
}

