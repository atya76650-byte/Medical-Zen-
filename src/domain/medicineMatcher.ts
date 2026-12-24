import type { DosageForm } from '../types/pharmacy.ts';

export type MatchConfidence = 'exact' | 'high' | 'ambiguous' | 'low' | 'none';

export interface MedicineCandidateInput {
  id?: string;
  catalogueId?: string;
  name?: string;
  brandName?: string;
  genericName?: string;
  genericSalt?: string;
  strength?: string;
  dosageForm?: string | null;
  manufacturer?: string;
  packSize?: string;
  unitsPerPack?: number;
  mrp?: number;
  mrpPaise?: number;
  barcode?: string;
  barcodes?: string[];
  linkedBarcodes?: string[];
  isDiscontinued?: boolean;
  verified?: boolean;
  source?: string;
}

export interface ParsedMedicineText {
  raw: string;
  normalized: string;
  brandRoot: string;
  brandWords: string[];
  brandPhrase: string;
  strengthTokens: string[];
  numericStrengths: string[];
  dosageForm: DosageForm | null;
  packUnits: number;
  genericWords: string[];
}

export interface ScoredMedicineCandidate<T extends MedicineCandidateInput = MedicineCandidateInput> {
  record: T;
  score: number;
  confidence: MatchConfidence;
  brandStem: string;
  warnings: string[];
  reasons: string[];
}

export interface RankedMedicineResult<T extends MedicineCandidateInput = MedicineCandidateInput> {
  candidates: Array<ScoredMedicineCandidate<T>>;
  bestMatch: ScoredMedicineCandidate<T> | null;
  confidence: MatchConfidence;
  requiresConfirmation: boolean;
  warnings: string[];
}

export interface DuplicateBarcodeLink {
  productId: string;
  productName?: string;
  barcode: string;
}

export interface DuplicateBarcodeCheck {
  hasConflict: boolean;
  barcode: string;
  conflictingProductIds: string[];
  conflictingProductNames: string[];
  warning: string | null;
}

export interface ValidatedOcrExtraction {
  brandName: string;
  genericSalt: string;
  strength: string;
  dosageForm: DosageForm;
  manufacturer: string;
  batchNumber: string | null;
  mfgDate: string | null;
  expiryDate: string | null;
  mrp: number | null;
  confidence: number;
  requiresConfirmation: boolean;
  warnings: string[];
  verified: false;
}

const DOSAGE_FORM_TOKENS = new Set([
  'tablet',
  'tablets',
  'tab',
  'tabs',
  'capsule',
  'capsules',
  'cap',
  'caps',
  'syrup',
  'syr',
  'suspension',
  'susp',
  'elixir',
  'linctus',
  'liquid',
  'oral',
  'injection',
  'inj',
  'vial',
  'ampoule',
  'infusion',
  'cream',
  'gel',
  'ointment',
  'oint',
  'lotion',
  'topical',
  'drops',
  'drop',
  'eye',
  'ear',
  'nasal',
  'strip',
  'bottle',
  'pack',
  'packet',
  'tube',
  'sachet',
  'powder',
  'solution',
  'spray',
  'inhaler',
  'rotacaps',
  'respules',
  'dt',
  'md',
]);

const RELEASE_MODIFIERS = new Set([
  'sr',
  'cr',
  'er',
  'xr',
  'mr',
  'pr',
  'dr',
  'dsr',
  'od',
  'bd',
  'hs',
  'xl',
  'ls',
  'ds',
  'dx',
  'af',
  'mf',
  'cv',
  'lb',
  'plus',
  'forte',
  'duo',
  'trio',
  'extra',
  'junior',
  'jr',
  'stat',
  'pulse',
  'kid',
  'kidtab',
  'iv',
  'im',
]);

const UNIT_TOKENS = new Set(['mg', 'mcg', 'ug', 'g', 'gm', 'ml', 'l', 'iu', 'w', 'v', 'of', 'per', 'in']);

const ALLOWED_DOSAGE_FORMS: ReadonlySet<DosageForm> = new Set([
  'tablet',
  'capsule',
  'syrup',
  'injection',
  'cream',
  'drops',
  'other',
]);

export function normalizeText(text: string | null | undefined): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9.%+/-\s]/g, ' ')
    .replace(/[-/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function inferDosageForm(text: string | null | undefined): DosageForm | null {
  const lower = (text || '').toLowerCase();
  if (!lower.trim()) return null;
  if (/\b(rotacap|rotacaps|capsule|capsules|cap|caps|softgel)\b/.test(lower)) return 'capsule';
  if (/\b(syrup|syr|suspension|susp|elixir|linctus|oral liquid|dry syrup|liquid)\b/.test(lower)) return 'syrup';
  if (/\b(injection|inj|vial|ampoule|infusion)\b/.test(lower)) return 'injection';
  if (/\b(cream|gel|ointment|oint|lotion|topical|paste)\b/.test(lower)) return 'cream';
  if (/\b(drops|drop|eye drop|ear drop|nasal drop|respules)\b/.test(lower)) return 'drops';
  if (/\b(tablet|tablets|tab|tabs|kidtab)\b/.test(lower)) return 'tablet';
  if (/\b(powder|sachet|inhaler|spray|solution|granules)\b/.test(lower)) return 'other';
  return null;
}

export function parsePackUnits(packSize: string | null | undefined): number {
  const text = (packSize || '').toLowerCase();
  const match = text.match(/(\d+)\s*(tablets?|tabs?|capsules?|caps?|sachets?|units?|pcs?|ampoules?|vials?|bottles?)/i);
  if (match) {
    const parsed = parseInt(match[1], 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) return parsed;
  }
  const bareMatch = text.match(/\b(\d+)\s*['"]?[ts]\b/i);
  if (bareMatch) {
    const parsed = parseInt(bareMatch[1], 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) return parsed;
  }
  return 1;
}

function extractStrengthInfo(text: string): { strengthTokens: string[]; numericStrengths: string[] } {
  const lower = (text || '').toLowerCase();
  const strengthTokens: string[] = [];
  const numericSet = new Set<string>();

  // Explicit unit-attached numbers e.g. 650mg, 500 mg, 1.16%, 200mg/5ml
  const unitRegex = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|ug|gm|g|ml|iu|%)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = unitRegex.exec(lower)) !== null) {
    const num = String(parseFloat(match[1]));
    const unit = match[2].toLowerCase();
    const token = `${num}${unit}`;
    if (!strengthTokens.includes(token)) strengthTokens.push(token);
    if (unit !== 'ml' || !/\b5ml\b/.test(lower)) {
      numericSet.add(num);
    }
  }

  // Standalone dosage numbers in brand names e.g. "Dolo 650", "Augmentin 625 Duo", "Pan 40"
  // Exclude explicit pack patterns like "strip of 15 tablets" or small pack counts "10 tablets"
  const withoutPackNumbers = lower
    .replace(/\b(?:strip|bottle|packet|box|tube|vial)\s+of\s+\d+(?:\.\d+)?\s*(?:ml|gm|g|tablets?|capsules?|drops?|sachets?)?\b/g, ' ')
    .replace(/\b([1-3]?[0-9])\s*(?:tablets?|tabs?|capsules?|caps?|sachets?|strips?|units?)\b/g, ' ');

  const standaloneRegex = /\b(\d+(?:\.\d+)?)\b/g;
  while ((match = standaloneRegex.exec(withoutPackNumbers)) !== null) {
    const val = parseFloat(match[1]);
    if (Number.isFinite(val) && val > 0 && val <= 5000) {
      const normalizedNum = String(val);
      numericSet.add(normalizedNum);
      if (!strengthTokens.some((t) => t.startsWith(normalizedNum))) {
        strengthTokens.push(normalizedNum);
      }
    }
  }

  return {
    strengthTokens,
    numericStrengths: Array.from(numericSet),
  };
}

export function parseMedicineText(
  rawInput: string | null | undefined,
  extraStrength?: string | null,
  extraDosageForm?: string | null,
  extraGenericSalt?: string | null,
  extraPackSize?: string | null
): ParsedMedicineText {
  const raw = (rawInput || '').trim();
  const normalized = normalizeText(raw);

  // Strip unit-attached numbers cleanly before splitting words
  const brandClean = normalized
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|gm|g|ml|iu|%)\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
    .replace(/[%+.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawWords = brandClean
    .split(' ')
    .map((w) => w.trim())
    .filter((w) => w.length >= 1 && !DOSAGE_FORM_TOKENS.has(w) && !UNIT_TOKENS.has(w));

  // Keep single-letter suffixes like "D" in "Pan-D", drop isolated numeric artifacts
  const brandWords = rawWords.filter((w) => /[a-z]/.test(w));
  const brandRoot = brandWords[0] || '';
  const brandPhrase = brandWords.join(' ');

  const combinedStrengthText = [raw, extraStrength || ''].filter(Boolean).join(' ');
  const { strengthTokens, numericStrengths } = extractStrengthInfo(combinedStrengthText);

  const explicitForm = extraDosageForm && ALLOWED_DOSAGE_FORMS.has(extraDosageForm as DosageForm)
    ? (extraDosageForm as DosageForm)
    : null;
  const inferredForm = inferDosageForm(`${raw} ${extraPackSize || ''} ${extraDosageForm || ''}`);
  const dosageForm = inferredForm || explicitForm;

  const genericNorm = normalizeText(extraGenericSalt || '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|gm|g|ml|iu|%)\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
    .replace(/[%+.]/g, ' ')
    .trim();
  const genericWords = genericNorm
    .split(' ')
    .filter((w) => w.length >= 3 && !DOSAGE_FORM_TOKENS.has(w) && !UNIT_TOKENS.has(w));

  return {
    raw,
    normalized,
    brandRoot,
    brandWords,
    brandPhrase,
    strengthTokens,
    numericStrengths,
    dosageForm,
    packUnits: parsePackUnits(extraPackSize),
    genericWords,
  };
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function isAllowedTypo(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  const dist = levenshteinDistance(a, b);
  const maxLen = Math.max(a.length, b.length);
  if (maxLen <= 5) return dist <= 1;
  return dist <= 2;
}

function getCandidateName(c: MedicineCandidateInput): string {
  return (c.name || c.brandName || '').trim();
}

function getCandidateGeneric(c: MedicineCandidateInput): string {
  return (c.genericName || c.genericSalt || '').trim();
}

function getCandidateBarcodes(c: MedicineCandidateInput): string[] {
  const out = new Set<string>();
  if (c.barcode) out.add(c.barcode.trim());
  for (const b of c.barcodes || []) {
    if (b && b.trim()) out.add(b.trim());
  }
  for (const b of c.linkedBarcodes || []) {
    if (b && b.trim()) out.add(b.trim());
  }
  return Array.from(out);
}

function compareStrengths(
  queryStrengths: string[],
  candStrengths: string[]
): {
  delta: number;
  cap: number;
  exact: boolean;
  mismatch: boolean;
  warning: string | null;
  reason: string | null;
} {
  if (queryStrengths.length === 0 && candStrengths.length === 0) {
    return { delta: 0, cap: 1, exact: false, mismatch: false, warning: null, reason: null };
  }
  if (queryStrengths.length === 0 && candStrengths.length > 0) {
    return {
      delta: 0.02,
      cap: 0.89,
      exact: false,
      mismatch: false,
      warning: 'Strength not specified in query',
      reason: null,
    };
  }
  if (queryStrengths.length > 0 && candStrengths.length === 0) {
    return {
      delta: -0.06,
      cap: 0.85,
      exact: false,
      mismatch: false,
      warning: 'Catalogue entry missing strength',
      reason: null,
    };
  }

  const qSorted = [...queryStrengths].sort();
  const cSorted = [...candStrengths].sort();
  if (qSorted.length === cSorted.length && qSorted.every((v, idx) => v === cSorted[idx])) {
    return { delta: 0.3, cap: 1, exact: true, mismatch: false, warning: null, reason: 'Strength match' };
  }

  // Handle combo strength sum shorthand e.g. Augmentin 625 vs 500mg + 125mg (or ['500', '125', '625'])
  if (queryStrengths.length === 1 && candStrengths.length >= 2) {
    const qVal = parseFloat(queryStrengths[0]);
    const otherCand = candStrengths.filter((s) => s !== queryStrengths[0]);
    const candSumAll = candStrengths.reduce((acc, s) => acc + parseFloat(s), 0);
    const candSumOther = otherCand.reduce((acc, s) => acc + parseFloat(s), 0);
    if (
      Math.abs(candSumAll - qVal) < 0.01 ||
      (candStrengths.includes(queryStrengths[0]) &&
        (otherCand.length === 0 || Math.abs(candSumOther - qVal) < 0.01))
    ) {
      return { delta: 0.3, cap: 1, exact: true, mismatch: false, warning: null, reason: 'Combined strength match' };
    }
  }
  if (candStrengths.length === 1 && queryStrengths.length >= 2) {
    const cVal = parseFloat(candStrengths[0]);
    const otherQuery = queryStrengths.filter((s) => s !== candStrengths[0]);
    const qSumAll = queryStrengths.reduce((acc, s) => acc + parseFloat(s), 0);
    const qSumOther = otherQuery.reduce((acc, s) => acc + parseFloat(s), 0);
    if (
      Math.abs(qSumAll - cVal) < 0.01 ||
      (queryStrengths.includes(candStrengths[0]) &&
        (otherQuery.length === 0 || Math.abs(qSumOther - cVal) < 0.01))
    ) {
      return { delta: 0.3, cap: 1, exact: true, mismatch: false, warning: null, reason: 'Combined strength match' };
    }
  }

  const overlaps = queryStrengths.filter((q) => candStrengths.includes(q));
  if (overlaps.length > 0) {
    return {
      delta: 0.05,
      cap: 0.78,
      exact: false,
      mismatch: true,
      warning: `Combination strength differs (${queryStrengths.join('/')} vs ${candStrengths.join('/')})`,
      reason: 'Partial strength overlap',
    };
  }

  return {
    delta: -0.25,
    cap: 0.62,
    exact: false,
    mismatch: true,
    warning: `Strength mismatch (${queryStrengths.join('/')} vs ${candStrengths.join('/')})`,
    reason: null,
  };
}

export interface ScoreOptions {
  expectedStrength?: string | null;
  expectedDosageForm?: string | null;
  expectedManufacturer?: string | null;
}

export function scoreMedicineCandidate<T extends MedicineCandidateInput>(
  queryRaw: string,
  candidate: T,
  options?: ScoreOptions
): ScoredMedicineCandidate<T> {
  const warnings: string[] = [];
  const reasons: string[] = [];
  const candName = getCandidateName(candidate);
  const candGeneric = getCandidateGeneric(candidate);

  if (!queryRaw.trim() || !candName) {
    return {
      record: candidate,
      score: 0,
      confidence: 'none',
      brandStem: '',
      warnings: ['Empty medicine query or candidate'],
      reasons: [],
    };
  }

  const queryDigits = queryRaw.replace(/[\s-]/g, '');
  const candBarcodes = getCandidateBarcodes(candidate);
  if (/^\d{6,14}$/.test(queryDigits) && candBarcodes.some((b) => b === queryDigits || b.endsWith(queryDigits))) {
    const parsedCand = parseMedicineText(candName, candidate.strength, candidate.dosageForm, candGeneric, candidate.packSize);
    return {
      record: candidate,
      score: 1.0,
      confidence: 'exact',
      brandStem: parsedCand.brandPhrase || parsedCand.brandRoot,
      warnings: candidate.isDiscontinued ? ['Catalogue product marked discontinued'] : [],
      reasons: ['Exact barcode match'],
    };
  }

  const q = parseMedicineText(queryRaw, options?.expectedStrength, options?.expectedDosageForm);
  const c = parseMedicineText(candName, candidate.strength, candidate.dosageForm, candGeneric, candidate.packSize);

  let score = 0;
  let scoreCap = 1.0;
  let brandMismatch = false;
  let brandExact = false;

  // 1. Evaluate brand identity first (NEVER let "dolo" blindly match "dolopar")
  if (q.brandRoot && c.brandRoot) {
    if (q.brandPhrase === c.brandPhrase) {
      score += 0.6;
      brandExact = true;
      reasons.push('Exact brand stem match');
    } else if (q.brandRoot === c.brandRoot) {
      const extraQuery = q.brandWords.slice(1).filter((w) => !c.brandWords.slice(1).includes(w));
      const extraCand = c.brandWords.slice(1).filter((w) => !q.brandWords.slice(1).includes(w));

      if (extraQuery.length === 0 && extraCand.length === 0) {
        score += 0.58;
        brandExact = true;
        reasons.push('Exact brand stem match');
      } else if (extraQuery.length === 0 && extraCand.every((w) => RELEASE_MODIFIERS.has(w))) {
        const startsWithBrandWords = q.brandWords.every((w, idx) => c.brandWords[idx] === w);
        if (q.brandWords.length >= 2 && startsWithBrandWords) {
          score += 0.54;
          scoreCap = Math.min(scoreCap, 0.9);
        } else {
          score += 0.48;
          scoreCap = Math.min(scoreCap, 0.87);
        }
        warnings.push(`Variant modifier on match (${c.brandWords.join(' ')})`);
        reasons.push('Brand stem match with formulation modifier');
      } else {
        score += 0.4;
        scoreCap = Math.min(scoreCap, 0.78);
        warnings.push(`Brand qualifiers differ (${q.brandPhrase} vs ${c.brandPhrase})`);
      }
    } else if (isAllowedTypo(q.brandRoot, c.brandRoot)) {
      score += 0.46;
      scoreCap = Math.min(scoreCap, 0.88);
      warnings.push(`Approximate brand spelling (${q.brandRoot} -> ${c.brandRoot})`);
      reasons.push('Typo-tolerant brand stem match');
    } else {
      // Check if user searched by generic salt (e.g., "Amoxycillin 500")
      const significantQWords = q.brandWords.filter((w) => w.length >= 3);
      const matchedSaltWords = significantQWords.filter((qw) =>
        c.genericWords.some((gw) => gw === qw || isAllowedTypo(qw, gw))
      );

      if (significantQWords.length > 0 && matchedSaltWords.length === significantQWords.length) {
        score += 0.5;
        scoreCap = Math.min(scoreCap, 0.87);
        reasons.push('Generic salt match');
      } else if (significantQWords.length > 0 && matchedSaltWords.length > 0) {
        score += 0.32;
        scoreCap = Math.min(scoreCap, 0.72);
        warnings.push('Partial generic salt match');
      } else {
        // Check if user searched by manufacturer (e.g. "Glaxo", "Micro Labs", "Cipla")
        const candMfgNorm = normalizeText(candidate.manufacturer || '');
        const matchedMfgWords = significantQWords.filter(
          (qw) => candMfgNorm && candMfgNorm.includes(qw)
        );
        if (significantQWords.length > 0 && matchedMfgWords.length === significantQWords.length) {
          score += 0.52;
          scoreCap = Math.min(scoreCap, 0.84);
          reasons.push('Manufacturer match');
        } else if (significantQWords.length > 0 && matchedMfgWords.length > 0) {
          score += 0.34;
          scoreCap = Math.min(scoreCap, 0.74);
          reasons.push('Partial manufacturer match');
        } else {
          brandMismatch = true;
          // Prefix confusion (e.g. Dolo vs Dolopar) stays strictly capped below threshold
          const isPrefixTrap = c.brandRoot.startsWith(q.brandRoot) || q.brandRoot.startsWith(c.brandRoot);
          score += isPrefixTrap ? 0.18 : 0.08;
          scoreCap = Math.min(scoreCap, 0.45);
          warnings.push(`Brand root mismatch (${q.brandRoot} vs ${c.brandRoot})`);
        }
      }
    }
  } else if (c.genericWords.length > 0 && q.normalized) {
    const matched = q.brandWords.filter((w) => c.genericWords.includes(w));
    if (matched.length > 0) {
      score += 0.4;
      scoreCap = Math.min(scoreCap, 0.8);
      reasons.push('Generic salt match');
    } else if (q.dosageForm && c.dosageForm && q.dosageForm === c.dosageForm) {
      score += 0.55;
      scoreCap = Math.min(scoreCap, 0.78);
      reasons.push('Dosage form match');
    }
  } else if (q.dosageForm && c.dosageForm && q.dosageForm === c.dosageForm) {
    score += 0.55;
    scoreCap = Math.min(scoreCap, 0.78);
    reasons.push('Dosage form match');
  }

  // 2. Strength comparison
  const strengthCmp = compareStrengths(q.numericStrengths, c.numericStrengths);
  score += strengthCmp.delta;
  scoreCap = Math.min(scoreCap, strengthCmp.cap);
  if (strengthCmp.warning) warnings.push(strengthCmp.warning);
  if (strengthCmp.reason) reasons.push(strengthCmp.reason);

  // 3. Dosage form comparison
  if (q.dosageForm && c.dosageForm) {
    if (q.dosageForm === c.dosageForm) {
      score += 0.09;
      reasons.push('Dosage form match');
    } else {
      score -= 0.22;
      scoreCap = Math.min(scoreCap, 0.62);
      warnings.push(`Dosage form mismatch (expected ${q.dosageForm}, got ${c.dosageForm})`);
    }
  } else if (!q.dosageForm && c.dosageForm === 'tablet') {
    score += 0.01;
  }

  // 4. Manufacturer / Verified / Discontinued weighting
  if (options?.expectedManufacturer && candidate.manufacturer) {
    const qMfg = normalizeText(options.expectedManufacturer);
    const cMfg = normalizeText(candidate.manufacturer);
    if (qMfg && cMfg && (cMfg.includes(qMfg) || qMfg.includes(cMfg))) {
      score += 0.03;
      reasons.push('Manufacturer match');
    }
  }

  if (candidate.verified) {
    score += 0.01;
  }

  if (candidate.isDiscontinued) {
    score -= 0.08;
    scoreCap = Math.min(scoreCap, 0.85);
    warnings.push('Marked discontinued in reference dataset');
  }

  const finalScore = Math.max(0, Math.min(scoreCap, Number(score.toFixed(4))));

  let confidence: MatchConfidence = 'none';
  if (brandMismatch || finalScore < 0.4) {
    confidence = 'none';
  } else if (finalScore >= 0.94 && brandExact && !strengthCmp.mismatch && warnings.length === 0) {
    confidence = 'exact';
  } else if (
    finalScore >= 0.8 &&
    !strengthCmp.mismatch &&
    !warnings.some((w) => w.includes('Dosage form mismatch'))
  ) {
    confidence = 'high';
  } else {
    confidence = 'low';
  }

  return {
    record: candidate,
    score: finalScore,
    confidence,
    brandStem: c.brandPhrase || c.brandRoot,
    warnings,
    reasons,
  };
}

function getDistinctIdentityKey(cand: MedicineCandidateInput): string {
  const parsed = parseMedicineText(
    getCandidateName(cand),
    cand.strength,
    cand.dosageForm,
    getCandidateGeneric(cand),
    cand.packSize
  );
  return `${parsed.brandPhrase}|${parsed.numericStrengths.join(',')}|${parsed.dosageForm || 'other'}`;
}

export function rankMedicineCandidates<T extends MedicineCandidateInput>(
  queryRaw: string,
  records: T[],
  options?: ScoreOptions & { limit?: number; minScore?: number }
): RankedMedicineResult<T> {
  const limit = options?.limit ?? 20;
  const minScore = options?.minScore ?? 0.5;

  const scored: Array<ScoredMedicineCandidate<T>> = [];
  for (const rec of records) {
    const item = scoreMedicineCandidate(queryRaw, rec, options);
    if (item.score >= minScore && item.confidence !== 'none') {
      scored.push(item);
    }
  }

  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.005) return b.score - a.score;
    const discA = a.record.isDiscontinued ? 1 : 0;
    const discB = b.record.isDiscontinued ? 1 : 0;
    if (discA !== discB) return discA - discB;
    const verA = a.record.verified ? 1 : 0;
    const verB = b.record.verified ? 1 : 0;
    if (verA !== verB) return verB - verA;
    return getCandidateName(a.record).localeCompare(getCandidateName(b.record));
  });

  const limited = scored.slice(0, limit);
  if (limited.length === 0) {
    return {
      candidates: [],
      bestMatch: null,
      confidence: 'none',
      requiresConfirmation: true,
      warnings: ['No reliable medicine match found — confirm manually before saving'],
    };
  }

  const top = limited[0];
  const topIdentity = getDistinctIdentityKey(top.record);
  const closeRival = limited
    .slice(1)
    .find((c) => getDistinctIdentityKey(c.record) !== topIdentity && top.score - c.score <= 0.06);

  let overallConfidence: MatchConfidence = top.confidence;
  const warnings = [...top.warnings];
  let requiresConfirmation = top.confidence !== 'exact' && top.confidence !== 'high';

  if (closeRival) {
    overallConfidence = 'ambiguous';
    requiresConfirmation = true;
    warnings.push(
      `Multiple medicines closely match (${getCandidateName(top.record)} vs ${getCandidateName(closeRival.record)})`
    );
  }

  if (top.confidence === 'low') {
    requiresConfirmation = true;
  }

  return {
    candidates: limited,
    bestMatch: top,
    confidence: overallConfidence,
    requiresConfirmation,
    warnings: Array.from(new Set(warnings)),
  };
}

export function detectDuplicateBarcode(
  barcode: string | null | undefined,
  existingLinks: DuplicateBarcodeLink[],
  targetProductId?: string | null
): DuplicateBarcodeCheck {
  const clean = (barcode || '').replace(/[\s-]/g, '').trim();
  if (!clean) {
    return {
      hasConflict: false,
      barcode: '',
      conflictingProductIds: [],
      conflictingProductNames: [],
      warning: null,
    };
  }

  const conflicts = existingLinks.filter(
    (link) => link.barcode.trim() === clean && (!targetProductId || link.productId !== targetProductId)
  );
  const conflictingProductIds = Array.from(new Set(conflicts.map((c) => c.productId)));
  const conflictingProductNames = Array.from(
    new Set(conflicts.map((c) => c.productName || c.productId))
  );

  if (conflictingProductIds.length === 0) {
    return {
      hasConflict: false,
      barcode: clean,
      conflictingProductIds: [],
      conflictingProductNames: [],
      warning: null,
    };
  }

  return {
    hasConflict: true,
    barcode: clean,
    conflictingProductIds,
    conflictingProductNames,
    warning: `Barcode ${clean} is already linked to ${conflictingProductNames.join(', ')}`,
  };
}

function isReasonableIsoDate(dateStr: string | null | undefined, maxFutureYears = 12): boolean {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
  const nowYear = new Date().getUTCFullYear();
  return y >= 1995 && y <= nowYear + maxFutureYears;
}

export function validateOcrExtraction(raw: {
  brandName?: unknown;
  genericSalt?: unknown;
  strength?: unknown;
  dosageForm?: unknown;
  manufacturer?: unknown;
  batchNumber?: unknown;
  mfgDate?: unknown;
  expiryDate?: unknown;
  mrp?: unknown;
  mrpText?: unknown;
  confidence?: unknown;
}): ValidatedOcrExtraction {
  const warnings: string[] = [];

  const rawBrand = typeof raw.brandName === 'string' ? raw.brandName.trim().slice(0, 160) : '';
  const rawSalt = typeof raw.genericSalt === 'string' ? raw.genericSalt.trim().slice(0, 240) : '';
  const rawStrength = typeof raw.strength === 'string' ? raw.strength.trim().slice(0, 80) : '';
  const rawForm = typeof raw.dosageForm === 'string' ? raw.dosageForm.trim().toLowerCase() : '';
  const rawManufacturer = typeof raw.manufacturer === 'string' ? raw.manufacturer.trim().slice(0, 160) : '';
  const rawBatch = typeof raw.batchNumber === 'string' && raw.batchNumber.trim() ? raw.batchNumber.trim().slice(0, 64) : null;
  const rawMfgDate = typeof raw.mfgDate === 'string' && raw.mfgDate.trim() ? raw.mfgDate.trim().slice(0, 32) : null;
  const rawExpDate = typeof raw.expiryDate === 'string' && raw.expiryDate.trim() ? raw.expiryDate.trim().slice(0, 32) : null;

  let confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
    ? Math.max(0, Math.min(1, raw.confidence))
    : 0.5;

  // Reject barcode-only or garbage brand names
  const brandClean = /^\d{6,}$/.test(rawBrand.replace(/[\s-]/g, '')) ? '' : rawBrand;
  if (!brandClean) {
    warnings.push('Medicine brand name missing or unreadable in OCR output');
    confidence = Math.min(confidence, 0.35);
  }

  // Validate dosage form & detect contradictions with brand text
  let dosageForm: DosageForm = ALLOWED_DOSAGE_FORMS.has(rawForm as DosageForm)
    ? (rawForm as DosageForm)
    : (inferDosageForm(brandClean) || 'other');

  const inferredFromBrand = inferDosageForm(brandClean);
  if (rawForm && !ALLOWED_DOSAGE_FORMS.has(rawForm as DosageForm)) {
    const normalizedForm = inferDosageForm(rawForm);
    if (normalizedForm) {
      dosageForm = normalizedForm;
    } else {
      warnings.push(`Unrecognized OCR dosage form "${rawForm}" — verify manually`);
      confidence = Math.min(confidence, 0.65);
    }
  } else if (inferredFromBrand && dosageForm !== inferredFromBrand) {
    warnings.push(`OCR dosage form "${dosageForm}" contradicts brand label (${inferredFromBrand})`);
    dosageForm = inferredFromBrand;
    confidence = Math.min(confidence, 0.65);
  }

  if (!rawStrength) {
    warnings.push('Strength not detected — verify mg/ml strength before saving');
    confidence = Math.min(confidence, 0.72);
  }

  let mfgDate: string | null = rawMfgDate;
  let expiryDate: string | null = rawExpDate;

  if (
    mfgDate &&
    expiryDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(mfgDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(expiryDate) &&
    mfgDate > expiryDate
  ) {
    warnings.push(`Manufacturing date (${mfgDate}) is after expiry date (${expiryDate})`);
    confidence = Math.min(confidence, 0.45);
  }

  if (mfgDate && !isReasonableIsoDate(mfgDate, 1)) {
    warnings.push(`Unrecognized or future manufacturing date "${mfgDate}" — cleared for manual check`);
    mfgDate = null;
    confidence = Math.min(confidence, 0.7);
  }

  if (expiryDate && !isReasonableIsoDate(expiryDate, 15)) {
    warnings.push(`Suspicious or invalid expiry date "${expiryDate}" — verify strip print`);
    expiryDate = null;
    confidence = Math.min(confidence, 0.55);
  }

  let mrp: number | null = typeof raw.mrp === 'number' && Number.isFinite(raw.mrp) ? raw.mrp : null;
  if (mrp === null && typeof raw.mrpText === 'string' && raw.mrpText.trim()) {
    const numMatch = raw.mrpText.match(/-?\d+(?:\.\d+)?/);
    if (numMatch) {
      const parsedMrp = parseFloat(numMatch[0]);
      if (Number.isFinite(parsedMrp)) mrp = parsedMrp;
    }
  }
  if (mrp !== null && (mrp <= 0 || mrp > 500000)) {
    warnings.push(`Out-of-range OCR MRP (${mrp}) — cleared for manual entry`);
    mrp = null;
    confidence = Math.min(confidence, 0.7);
  }

  return {
    brandName: brandClean,
    genericSalt: rawSalt,
    strength: rawStrength,
    dosageForm,
    manufacturer: rawManufacturer,
    batchNumber: rawBatch,
    mfgDate,
    expiryDate,
    mrp,
    confidence: Number(confidence.toFixed(2)),
    requiresConfirmation: true,
    warnings,
    verified: false,
  };
}
