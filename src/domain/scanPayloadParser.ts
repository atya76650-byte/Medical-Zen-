import { normaliseBarcode, validateGtinCheckDigit } from './rules.ts';

export const SCAN_PARSER_VERSION = '2.0.0';

export type ScanPayloadClassification =
  | 'traditional_barcode'
  | 'qr_text'
  | 'qr_url'
  | 'gs1_datamatrix'
  | 'gs1_digital_link'
  | 'unknown';

export type ScanCaptureMethod = 'camera' | 'image_upload' | 'manual' | 'wedge';

export interface ScanCaptureMeta {
  symbology?: string | null;
  captureMethod?: ScanCaptureMethod;
}

export interface ScanUrlSafetyReport {
  isUrl: boolean;
  rawUrl: string;
  normalizedUrl: string | null;
  scheme: string | null;
  hostname: string | null;
  origin: string | null;
  pathname: string | null;
  hasCredentials: boolean;
  isSafeHttps: boolean;
  isBlocked: boolean;
  blockReason: string | null;
  warnings: string[];
}

export interface Gs1AiEntry {
  ai: string;
  label: string;
  rawValue: string;
  formattedValue?: string;
  fixedLength: boolean;
  truncated?: boolean;
}

export interface ParsedScanPayload {
  parserVersion: string;
  raw: string;
  normalizedRaw: string;
  symbology: string | null;
  aimPrefix: string | null;
  classification: ScanPayloadClassification;
  classificationLabel: string;
  isProductCode: boolean;
  isGs1: boolean;
  primaryBarcode: string;
  gtin: string;
  gtin13: string;
  gtinCheckDigitValid: boolean | null;
  batchNumber: string | null;
  mfgDate: string | null;
  expiryDate: string | null;
  bestBeforeDate: string | null;
  serialNumber: string | null;
  additionalAIs: Record<string, Gs1AiEntry>;
  aiEntries: Gs1AiEntry[];
  digitalLinkDomain: string | null;
  urlSafety: ScanUrlSafetyReport | null;
  qrText: string | null;
  parseErrors: string[];
  parseWarnings: string[];
}

interface AiSpec {
  label: string;
  fixedLength?: number;
  maxLength: number;
}

const FIXED_AI_TABLE: Record<string, AiSpec> = {
  '00': { label: 'SSCC', fixedLength: 18, maxLength: 18 },
  '01': { label: 'GTIN', fixedLength: 14, maxLength: 14 },
  '02': { label: 'Content GTIN', fixedLength: 14, maxLength: 14 },
  '11': { label: 'Production Date', fixedLength: 6, maxLength: 6 },
  '12': { label: 'Due Date', fixedLength: 6, maxLength: 6 },
  '13': { label: 'Packaging Date', fixedLength: 6, maxLength: 6 },
  '15': { label: 'Best Before Date', fixedLength: 6, maxLength: 6 },
  '16': { label: 'Sell By Date', fixedLength: 6, maxLength: 6 },
  '17': { label: 'Expiry Date', fixedLength: 6, maxLength: 6 },
  '20': { label: 'Product Variant', fixedLength: 2, maxLength: 2 },
  '410': { label: 'Ship-to GLN', fixedLength: 13, maxLength: 13 },
  '411': { label: 'Bill-to GLN', fixedLength: 13, maxLength: 13 },
  '412': { label: 'Purchased-from GLN', fixedLength: 13, maxLength: 13 },
  '413': { label: 'Ship-for GLN', fixedLength: 13, maxLength: 13 },
  '414': { label: 'Physical Location GLN', fixedLength: 13, maxLength: 13 },
  '415': { label: 'Invoicing Party GLN', fixedLength: 13, maxLength: 13 },
  '416': { label: 'Production Location GLN', fixedLength: 13, maxLength: 13 },
  '417': { label: 'Party GLN', fixedLength: 13, maxLength: 13 },
};

const VARIABLE_AI_TABLE: Record<string, AiSpec> = {
  '10': { label: 'Batch / Lot Number', maxLength: 20 },
  '21': { label: 'Serial Number', maxLength: 20 },
  '22': { label: 'Consumer Product Variant', maxLength: 20 },
  '30': { label: 'Variable Count', maxLength: 8 },
  '37': { label: 'Count of Trade Items', maxLength: 8 },
  '240': { label: 'Additional Product ID', maxLength: 30 },
  '241': { label: 'Customer Part Number', maxLength: 30 },
  '250': { label: 'Secondary Serial Number', maxLength: 30 },
  '251': { label: 'Reference to Source Entity', maxLength: 30 },
  '400': { label: 'Customer PO Number', maxLength: 30 },
  '401': { label: 'GINC', maxLength: 30 },
  '402': { label: 'GSIN', maxLength: 17 },
  '420': { label: 'Ship-to Postal Code', maxLength: 20 },
  '421': { label: 'Ship-to Postal ISO', maxLength: 12 },
  '710': { label: 'NHRN Germany (PZN)', maxLength: 20 },
  '711': { label: 'NHRN France (CIP)', maxLength: 20 },
  '712': { label: 'NHRN Spain (CN)', maxLength: 20 },
  '713': { label: 'NHRN Brazil (DRN)', maxLength: 20 },
  '714': { label: 'NHRN Portugal (AIM)', maxLength: 20 },
  '715': { label: 'NHRN USA (NDC)', maxLength: 20 },
  '8200': { label: 'Extended Packaging URL', maxLength: 70 },
  '90': { label: 'Mutual Agreement Code', maxLength: 30 },
  '91': { label: 'Company Internal 91', maxLength: 90 },
  '92': { label: 'Company Internal 92', maxLength: 90 },
  '93': { label: 'Company Internal 93', maxLength: 90 },
  '94': { label: 'Company Internal 94', maxLength: 90 },
  '95': { label: 'Company Internal 95', maxLength: 90 },
  '96': { label: 'Company Internal 96', maxLength: 90 },
  '97': { label: 'Company Internal 97', maxLength: 90 },
  '98': { label: 'Company Internal 98', maxLength: 90 },
  '99': { label: 'Company Internal 99', maxLength: 90 },
};

const AIM_PREFIX_RE = /^(\](?:d2|Q3|C1|e0|E0|E4|I1|F0|G3|z0))/i;
const DANGEROUS_SCHEME_RE = /^(javascript|data|vbscript|file|blob|filesystem|about):/i;
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

export function toGtin13(gtin: string): string {
  if (gtin.length === 14 && gtin.startsWith('0')) {
    return gtin.slice(1);
  }
  return gtin;
}

export function padToGtin14(code: string): string {
  const digits = code.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 14) return digits;
  if ([8, 12, 13].includes(digits.length)) {
    return digits.padStart(14, '0');
  }
  return digits;
}

export function parseGs1DateYYMMDD(
  yymmdd: string,
  dayZeroStrategy: 'month_end' | 'month_start' = 'month_end'
): { isoDate: string | null; error: string | null } {
  if (!/^\d{6}$/.test(yymmdd)) {
    return {
      isoDate: null,
      error: `Invalid GS1 date "${yymmdd}" — expected 6 numeric digits (YYMMDD).`,
    };
  }
  const yy = parseInt(yymmdd.slice(0, 2), 10);
  const mm = parseInt(yymmdd.slice(2, 4), 10);
  const dd = parseInt(yymmdd.slice(4, 6), 10);

  if (mm < 1 || mm > 12) {
    return {
      isoDate: null,
      error: `Invalid month "${yymmdd.slice(2, 4)}" in GS1 date "${yymmdd}".`,
    };
  }

  const year = 2000 + yy;
  const maxDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  if (dd > maxDay) {
    return {
      isoDate: null,
      error: `Invalid calendar day "${yymmdd.slice(4, 6)}" for ${year}-${mm.toString().padStart(2, '0')} in GS1 date "${yymmdd}".`,
    };
  }

  const resolvedDay =
    dd === 0 ? (dayZeroStrategy === 'month_start' ? 1 : maxDay) : dd;

  return {
    isoDate: `${year}-${mm.toString().padStart(2, '0')}-${resolvedDay.toString().padStart(2, '0')}`,
    error: null,
  };
}

export function inspectScanUrl(raw: string): ScanUrlSafetyReport {
  const trimmed = raw.trim();
  const compactForSchemeCheck = trimmed.replace(/[\u0000-\u0020]+/g, '');
  const warnings: string[] = [];

  if (DANGEROUS_SCHEME_RE.test(compactForSchemeCheck)) {
    const schemeMatch = compactForSchemeCheck.match(URL_SCHEME_RE);
    const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : 'unsafe';
    return {
      isUrl: true,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme,
      hostname: null,
      origin: null,
      pathname: null,
      hasCredentials: false,
      isSafeHttps: false,
      isBlocked: true,
      blockReason: `Blocked dangerous URI scheme "${scheme}:". Never execute or open executable/data links from scanned codes.`,
      warnings: [`Dangerous URI scheme "${scheme}:" detected and blocked.`],
    };
  }

  const looksLikeBareDomain =
    !/\s/.test(trimmed) &&
    /^[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(trimmed) &&
    !/^\d+(?:\.\d+)*$/.test(trimmed);

  const hasExplicitHttpOrScheme =
    URL_SCHEME_RE.test(trimmed) && !AIM_PREFIX_RE.test(trimmed) && !/^\(\d{2,4}\)/.test(trimmed);

  if (!hasExplicitHttpOrScheme && !looksLikeBareDomain) {
    return {
      isUrl: false,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme: null,
      hostname: null,
      origin: null,
      pathname: null,
      hasCredentials: false,
      isSafeHttps: false,
      isBlocked: false,
      blockReason: null,
      warnings: [],
    };
  }

  const candidateUrl = looksLikeBareDomain ? `https://${trimmed}` : trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return {
      isUrl: true,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme: URL_SCHEME_RE.exec(trimmed)?.[1]?.toLowerCase() || null,
      hostname: null,
      origin: null,
      pathname: null,
      hasCredentials: false,
      isSafeHttps: false,
      isBlocked: true,
      blockReason: 'Malformed URL payload could not be safely parsed.',
      warnings: ['Malformed URL payload detected and blocked from opening.'],
    };
  }

  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  const hasCredentials = Boolean(parsed.username || parsed.password);
  const hostname = parsed.hostname || null;

  if (scheme !== 'https' && scheme !== 'http') {
    return {
      isUrl: true,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme,
      hostname,
      origin: null,
      pathname: parsed.pathname || null,
      hasCredentials,
      isSafeHttps: false,
      isBlocked: true,
      blockReason: `Unsupported URL scheme "${scheme}:". Only HTTPS links are permitted for manual external inspection.`,
      warnings: [`Blocked non-HTTPS URI scheme "${scheme}:".`],
    };
  }

  if (hasCredentials) {
    return {
      isUrl: true,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme,
      hostname,
      origin: parsed.origin,
      pathname: parsed.pathname || null,
      hasCredentials: true,
      isSafeHttps: false,
      isBlocked: true,
      blockReason: 'Blocked URL containing embedded username/password credentials (phishing indicator).',
      warnings: ['URL contains embedded credentials and was blocked.'],
    };
  }

  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      isUrl: true,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme,
      hostname,
      origin: parsed.origin,
      pathname: parsed.pathname || null,
      hasCredentials: false,
      isSafeHttps: false,
      isBlocked: true,
      blockReason: 'Blocked URL containing invalid control characters.',
      warnings: ['Control characters detected inside URL payload.'],
    };
  }

  if (scheme === 'http') {
    warnings.push('Unencrypted HTTP URL — external navigation is blocked for pharmacy safety.');
    return {
      isUrl: true,
      rawUrl: trimmed,
      normalizedUrl: null,
      scheme,
      hostname,
      origin: parsed.origin,
      pathname: parsed.pathname || null,
      hasCredentials: false,
      isSafeHttps: false,
      isBlocked: true,
      blockReason: 'Unencrypted http:// URLs are blocked. Verify publisher over HTTPS before opening.',
      warnings,
    };
  }

  if (looksLikeBareDomain) {
    warnings.push('QR code omitted https:// scheme; verify the target domain before visiting.');
  }

  return {
    isUrl: true,
    rawUrl: trimmed,
    normalizedUrl: parsed.toString(),
    scheme,
    hostname,
    origin: parsed.origin,
    pathname: parsed.pathname || '/',
    hasCredentials: false,
    isSafeHttps: true,
    isBlocked: false,
    blockReason: null,
    warnings,
  };
}

function lookupAiSpec(segment: string): { ai: string; spec: AiSpec; kind: 'fixed' | 'variable' } | null {
  for (const len of [4, 3, 2]) {
    const code = segment.slice(0, len);
    if (code.length < len) continue;
    if (FIXED_AI_TABLE[code]) {
      return { ai: code, spec: FIXED_AI_TABLE[code], kind: 'fixed' };
    }
    if (VARIABLE_AI_TABLE[code]) {
      return { ai: code, spec: VARIABLE_AI_TABLE[code], kind: 'variable' };
    }
  }
  // 4-digit GS1 measurement AIs 310x - 369x (6 fixed numeric chars)
  if (/^3[1-6]\d\d$/.test(segment.slice(0, 4))) {
    return {
      ai: segment.slice(0, 4),
      spec: { label: `Trade Measure (${segment.slice(0, 4)})`, fixedLength: 6, maxLength: 6 },
      kind: 'fixed',
    };
  }
  return null;
}

function isKnownOneDSymbology(symbology: string | null): boolean {
  if (!symbology) return false;
  const s = symbology.toUpperCase();
  return [
    'EAN_13',
    'EAN_8',
    'UPC_A',
    'UPC_E',
    'CODE_128',
    'CODE_39',
    'CODE_93',
    'ITF',
    'CODABAR',
    'RSS_14',
    'RSS_EXPANDED',
  ].includes(s);
}

function is2DSymbology(symbology: string | null): boolean {
  if (!symbology) return false;
  const s = symbology.toUpperCase();
  return ['QR_CODE', 'DATA_MATRIX', 'AZTEC', 'PDF_417'].includes(s);
}

function parseGs1DigitalLink(urlReport: ScanUrlSafetyReport): {
  matched: boolean;
  aiEntries: Gs1AiEntry[];
  errors: string[];
  warnings: string[];
} {
  if (!urlReport.isUrl || !urlReport.pathname) {
    return { matched: false, aiEntries: [], errors: [], warnings: [] };
  }

  let parsed: URL | null = null;
  try {
    parsed = new URL(urlReport.normalizedUrl || urlReport.rawUrl);
  } catch {
    return { matched: false, aiEntries: [], errors: [], warnings: [] };
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  const gtinIdx = segments.findIndex((seg) => seg === '01');
  if (gtinIdx === -1 || gtinIdx + 1 >= segments.length) {
    return { matched: false, aiEntries: [], errors: [], warnings: [] };
  }

  const rawPathGtin = decodeURIComponent(segments[gtinIdx + 1] || '').trim();
  if (!/^\d{6,16}$/.test(rawPathGtin)) {
    return { matched: false, aiEntries: [], errors: [], warnings: [] };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const aiEntries: Gs1AiEntry[] = [];

  const isTruncatedGtin = ![8, 12, 13, 14].includes(rawPathGtin.length);
  const gtin14 = isTruncatedGtin ? rawPathGtin : padToGtin14(rawPathGtin);
  if (isTruncatedGtin) {
    errors.push(`Truncated or invalid GTIN length (${rawPathGtin.length} digits) in GS1 Digital Link.`);
  }

  aiEntries.push({
    ai: '01',
    label: 'GTIN',
    rawValue: gtin14,
    fixedLength: true,
    truncated: isTruncatedGtin,
  });

  // Path pairs after /01/<gtin> (e.g. /10/<batch>/21/<serial>)
  for (let i = gtinIdx + 2; i + 1 < segments.length; i += 2) {
    const key = decodeURIComponent(segments[i]).trim();
    const val = decodeURIComponent(segments[i + 1]).trim();
    const specMatch = lookupAiSpec(key);
    if (specMatch && specMatch.ai === key) {
      aiEntries.push({
        ai: key,
        label: specMatch.spec.label,
        rawValue: val.slice(0, specMatch.spec.maxLength),
        fixedLength: specMatch.kind === 'fixed',
      });
    } else if (/^\d{2,4}$/.test(key)) {
      warnings.push(`Unrecognized GS1 path AI (${key}) in Digital Link.`);
      aiEntries.push({
        ai: key,
        label: `Custom AI (${key})`,
        rawValue: val,
        fixedLength: false,
      });
    }
  }

  // Query parameters that are strictly numeric GS1 AIs (e.g. ?17=280630&10=LOT1&11=250115&21=SER)
  for (const [k, rawVal] of parsed.searchParams.entries()) {
    const val = rawVal.trim();
    if (!val) continue;
    const specMatch = lookupAiSpec(k);
    if (specMatch && specMatch.ai === k) {
      aiEntries.push({
        ai: k,
        label: specMatch.spec.label,
        rawValue: val.slice(0, specMatch.spec.maxLength),
        fixedLength: specMatch.kind === 'fixed',
      });
    }
  }

  return { matched: true, aiEntries, errors, warnings };
}

function parseParenthesizedGs1(cleaned: string): {
  matched: boolean;
  aiEntries: Gs1AiEntry[];
  errors: string[];
  warnings: string[];
} {
  const tokens = Array.from(cleaned.matchAll(/\((\d{2,4})\)([^(\u001d]*)/g));
  if (tokens.length === 0) {
    return { matched: false, aiEntries: [], errors: [], warnings: [] };
  }

  const aiEntries: Gs1AiEntry[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const match of tokens) {
    const ai = match[1];
    const value = (match[2] || '').trim();
    const spec = FIXED_AI_TABLE[ai] || VARIABLE_AI_TABLE[ai] || (
      /^3[1-6]\d\d$/.test(ai) ? { label: `Trade Measure (${ai})`, fixedLength: 6, maxLength: 6 } : null
    );

    if (!spec) {
      warnings.push(`Unrecognized GS1 Application Identifier (${ai}).`);
      aiEntries.push({
        ai,
        label: `Unknown AI (${ai})`,
        rawValue: value,
        fixedLength: false,
      });
      continue;
    }

    const isFixed = typeof spec.fixedLength === 'number';
    let truncated = false;
    if (isFixed && value.length < (spec.fixedLength as number)) {
      truncated = true;
      errors.push(`GS1 AI (${ai}) ${spec.label} is truncated (${value.length}/${spec.fixedLength} chars).`);
    }

    aiEntries.push({
      ai,
      label: spec.label,
      rawValue: value.slice(0, spec.maxLength),
      fixedLength: isFixed,
      truncated,
    });
  }

  return { matched: true, aiEntries, errors, warnings };
}

function parseFnc1StreamGs1(
  cleaned: string,
  hasAimGs1: boolean
): {
  matched: boolean;
  aiEntries: Gs1AiEntry[];
  errors: string[];
  warnings: string[];
} {
  const normalized = cleaned.replace(/<GS>/gi, '\u001d');
  const hasFnc1Sep = normalized.includes('\u001d');
  const looksLike01Stream = /^01\d{6,}/.test(normalized) && (hasFnc1Sep || hasAimGs1 || normalized.length > 16);
  const looksLikeOtherGs1Stream = hasAimGs1 && /^(00|01|02|11|17|10|21)\d/.test(normalized);

  if (!looksLike01Stream && !looksLikeOtherGs1Stream) {
    return { matched: false, aiEntries: [], errors: [], warnings: [] };
  }

  const aiEntries: Gs1AiEntry[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  let idx = 0;

  while (idx < normalized.length) {
    if (normalized[idx] === '\u001d') {
      idx += 1;
      continue;
    }

    const rem = normalized.slice(idx);
    const match = lookupAiSpec(rem);
    if (!match) {
      const gsPos = rem.indexOf('\u001d');
      const unknownChunk = (gsPos === -1 ? rem : rem.slice(0, gsPos)).slice(0, 24);
      warnings.push(`Stopped or skipped unrecognized GS1 segment near "${unknownChunk}".`);
      if (gsPos !== -1) {
        idx += gsPos + 1;
        continue;
      }
      break;
    }

    const { ai, spec, kind } = match;
    const valueStart = idx + ai.length;

    if (kind === 'fixed' && spec.fixedLength) {
      const rawSlice = normalized.slice(valueStart, valueStart + spec.fixedLength);
      const gsInside = rawSlice.indexOf('\u001d');
      const actualValue = gsInside !== -1 ? rawSlice.slice(0, gsInside) : rawSlice;
      const truncated = actualValue.length < spec.fixedLength;
      if (truncated) {
        errors.push(
          `GS1 AI (${ai}) ${spec.label} is truncated (${actualValue.length}/${spec.fixedLength} chars).`
        );
      }
      aiEntries.push({
        ai,
        label: spec.label,
        rawValue: actualValue,
        fixedLength: true,
        truncated,
      });
      idx = valueStart + actualValue.length + (gsInside !== -1 ? 1 : 0);
    } else {
      const gsPos = normalized.indexOf('\u001d', valueStart);
      const rawValue =
        gsPos !== -1 ? normalized.slice(valueStart, gsPos) : normalized.slice(valueStart);
      aiEntries.push({
        ai,
        label: spec.label,
        rawValue: rawValue.trim().slice(0, spec.maxLength),
        fixedLength: false,
      });
      idx = gsPos !== -1 ? gsPos + 1 : normalized.length;
    }
  }

  return {
    matched: aiEntries.length > 0,
    aiEntries,
    errors,
    warnings,
  };
}

function finalizeGs1Payload(params: {
  raw: string;
  normalizedRaw: string;
  symbology: string | null;
  aimPrefix: string | null;
  classification: 'gs1_datamatrix' | 'gs1_digital_link';
  aiEntries: Gs1AiEntry[];
  errors: string[];
  warnings: string[];
  urlSafety: ScanUrlSafetyReport | null;
}): ParsedScanPayload {
  const {
    raw,
    normalizedRaw,
    symbology,
    aimPrefix,
    classification,
    aiEntries,
    urlSafety,
  } = params;
  const parseErrors = [...params.errors];
  const parseWarnings = [...params.warnings];

  let gtin = '';
  let batchNumber: string | null = null;
  let mfgDate: string | null = null;
  let expiryDate: string | null = null;
  let bestBeforeDate: string | null = null;
  let serialNumber: string | null = null;
  const additionalAIs: Record<string, Gs1AiEntry> = {};

  for (const entry of aiEntries) {
    if (entry.ai === '01' && !gtin) {
      gtin = entry.rawValue.replace(/\D/g, '');
    } else if (entry.ai === '10' && !batchNumber) {
      batchNumber = entry.rawValue.trim() || null;
    } else if (entry.ai === '11' && !mfgDate) {
      const d = parseGs1DateYYMMDD(entry.rawValue, 'month_start');
      if (d.error) parseErrors.push(d.error);
      mfgDate = d.isoDate;
      entry.formattedValue = d.isoDate || undefined;
    } else if (entry.ai === '15' && !bestBeforeDate) {
      const d = parseGs1DateYYMMDD(entry.rawValue, 'month_end');
      if (d.error) parseErrors.push(d.error);
      bestBeforeDate = d.isoDate;
      entry.formattedValue = d.isoDate || undefined;
    } else if (entry.ai === '17' && !expiryDate) {
      const d = parseGs1DateYYMMDD(entry.rawValue, 'month_end');
      if (d.error) parseErrors.push(d.error);
      expiryDate = d.isoDate;
      entry.formattedValue = d.isoDate || undefined;
    } else if (entry.ai === '21' && !serialNumber) {
      serialNumber = entry.rawValue.trim() || null;
    }

    additionalAIs[entry.ai] = entry;
  }

  let gtinCheckDigitValid: boolean | null = null;
  if (gtin) {
    if (/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(gtin)) {
      gtinCheckDigitValid = validateGtinCheckDigit(gtin);
      if (!gtinCheckDigitValid) {
        parseErrors.push(`GTIN "${gtin}" failed GS1 check-digit validation.`);
      }
    } else {
      gtinCheckDigitValid = false;
      parseErrors.push(`GTIN "${gtin}" has invalid length (${gtin.length} digits).`);
    }
  } else {
    parseWarnings.push('GS1 payload does not contain a GTIN (AI 01) identifier.');
  }

  if (mfgDate && expiryDate && mfgDate > expiryDate) {
    parseWarnings.push(`Manufacturing date (${mfgDate}) is after expiry date (${expiryDate}).`);
  }

  const gtin13 = gtin ? toGtin13(gtin) : '';
  const primaryBarcode = gtin13 || gtin;

  return {
    parserVersion: SCAN_PARSER_VERSION,
    raw,
    normalizedRaw,
    symbology,
    aimPrefix,
    classification,
    classificationLabel:
      classification === 'gs1_digital_link'
        ? 'GS1 Digital Link / QR'
        : 'GS1 DataMatrix / GS1-128',
    isProductCode: Boolean(gtin),
    isGs1: true,
    primaryBarcode,
    gtin,
    gtin13,
    gtinCheckDigitValid,
    batchNumber,
    mfgDate,
    expiryDate: expiryDate || bestBeforeDate,
    bestBeforeDate,
    serialNumber,
    additionalAIs,
    aiEntries,
    digitalLinkDomain: urlSafety?.hostname || null,
    urlSafety,
    qrText: null,
    parseErrors,
    parseWarnings,
  };
}

export function normaliseUniversalScanInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (
    AIM_PREFIX_RE.test(trimmed) ||
    trimmed.includes('\u001d') ||
    trimmed.includes('<GS>') ||
    /\(\d{2,4}\)/.test(trimmed) ||
    /^01\d{14}/.test(trimmed) ||
    inspectScanUrl(trimmed).isUrl ||
    /\s{1,}/.test(trimmed) ||
    /[:\/?=&#]/.test(trimmed)
  ) {
    return trimmed;
  }
  return normaliseBarcode(trimmed);
}

export function parseScanPayload(
  rawInput: string,
  options: { symbology?: string | null } = {}
): ParsedScanPayload {
  const raw = rawInput.trim();
  const symbology = options.symbology ? options.symbology.trim().toUpperCase() : null;

  if (!raw) {
    return {
      parserVersion: SCAN_PARSER_VERSION,
      raw: '',
      normalizedRaw: '',
      symbology,
      aimPrefix: null,
      classification: 'unknown',
      classificationLabel: 'Empty / Unknown Payload',
      isProductCode: false,
      isGs1: false,
      primaryBarcode: '',
      gtin: '',
      gtin13: '',
      gtinCheckDigitValid: null,
      batchNumber: null,
      mfgDate: null,
      expiryDate: null,
      bestBeforeDate: null,
      serialNumber: null,
      additionalAIs: {},
      aiEntries: [],
      digitalLinkDomain: null,
      urlSafety: null,
      qrText: null,
      parseErrors: ['No payload supplied.'],
      parseWarnings: [],
    };
  }

  const aimMatch = raw.match(AIM_PREFIX_RE);
  const aimPrefix = aimMatch ? aimMatch[1] : null;
  const cleaned = aimPrefix ? raw.slice(aimPrefix.length).trim() : raw;
  const hasAimGs1 = Boolean(aimPrefix && /\](d2|Q3|C1|e0)/i.test(aimPrefix));

  // 1. Check URLs / Dangerous URIs first (GS1 Digital Link vs Ordinary QR URL)
  const urlReport = inspectScanUrl(cleaned);
  if (urlReport.isUrl) {
    if (!urlReport.isBlocked) {
      const digitalLink = parseGs1DigitalLink(urlReport);
      if (digitalLink.matched) {
        return finalizeGs1Payload({
          raw,
          normalizedRaw: urlReport.normalizedUrl || cleaned,
          symbology,
          aimPrefix,
          classification: 'gs1_digital_link',
          aiEntries: digitalLink.aiEntries,
          errors: digitalLink.errors,
          warnings: [...urlReport.warnings, ...digitalLink.warnings],
          urlSafety: urlReport,
        });
      }
    }

    const parseWarnings = [...urlReport.warnings];
    const parseErrors: string[] = [];
    if (urlReport.isBlocked && urlReport.blockReason) {
      parseErrors.push(urlReport.blockReason);
    } else {
      parseWarnings.push(
        'Ordinary QR URL — query parameters are NOT trusted as verified medicine attributes.'
      );
    }

    return {
      parserVersion: SCAN_PARSER_VERSION,
      raw,
      normalizedRaw: urlReport.normalizedUrl || cleaned,
      symbology,
      aimPrefix,
      classification: 'qr_url',
      classificationLabel: urlReport.isBlocked ? 'Blocked QR URL' : 'QR Web URL',
      isProductCode: false,
      isGs1: false,
      primaryBarcode: '',
      gtin: '',
      gtin13: '',
      gtinCheckDigitValid: null,
      batchNumber: null,
      mfgDate: null,
      expiryDate: null,
      bestBeforeDate: null,
      serialNumber: null,
      additionalAIs: {},
      aiEntries: [],
      digitalLinkDomain: urlReport.hostname,
      urlSafety: urlReport,
      qrText: null,
      parseErrors,
      parseWarnings,
    };
  }

  // 2. Check Parenthesized GS1 DataMatrix / GS1-128 / GS1 QR
  const parenGs1 = parseParenthesizedGs1(cleaned);
  if (parenGs1.matched) {
    return finalizeGs1Payload({
      raw,
      normalizedRaw: cleaned,
      symbology,
      aimPrefix,
      classification: 'gs1_datamatrix',
      aiEntries: parenGs1.aiEntries,
      errors: parenGs1.errors,
      warnings: parenGs1.warnings,
      urlSafety: null,
    });
  }

  // 3. Check FNC1-delimited GS1 DataMatrix / AIM GS1 prefix
  const fnc1Gs1 = parseFnc1StreamGs1(cleaned, hasAimGs1);
  if (fnc1Gs1.matched) {
    return finalizeGs1Payload({
      raw,
      normalizedRaw: cleaned,
      symbology,
      aimPrefix,
      classification: 'gs1_datamatrix',
      aiEntries: fnc1Gs1.aiEntries,
      errors: fnc1Gs1.errors,
      warnings: fnc1Gs1.warnings,
      urlSafety: null,
    });
  }

  // 4. Truncated standalone "01..." GS1 prefix (only when AIM GS1 / DataMatrix symbology, never overriding valid 8/12/13/14-digit 1D GTINs)
  const isValid1dLength = /^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(cleaned);
  if (
    hasAimGs1 ||
    (symbology === 'DATA_MATRIX' && (/^01\d{2,13}$/.test(cleaned) || (!isValid1dLength && /^\d{15,}$/.test(cleaned))))
  ) {
    return {
      parserVersion: SCAN_PARSER_VERSION,
      raw,
      normalizedRaw: cleaned,
      symbology,
      aimPrefix,
      classification: 'gs1_datamatrix',
      classificationLabel: 'Malformed / Truncated GS1 DataMatrix',
      isProductCode: false,
      isGs1: true,
      primaryBarcode: '',
      gtin: '',
      gtin13: '',
      gtinCheckDigitValid: false,
      batchNumber: null,
      mfgDate: null,
      expiryDate: null,
      bestBeforeDate: null,
      serialNumber: null,
      additionalAIs: {},
      aiEntries: [],
      digitalLinkDomain: null,
      urlSafety: null,
      qrText: null,
      parseErrors: ['Truncated or unreadable GS1 DataMatrix payload.'],
      parseWarnings: [],
    };
  }

  // 5. Traditional 1D product barcode detection
  const clean1d = normaliseBarcode(cleaned);
  const isNumericGtin = /^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(clean1d);
  const isNumericItf = symbology === 'ITF' && /^\d{6,14}$/.test(clean1d) && clean1d.length % 2 === 0;
  const isExplicit1DAlpha =
    isKnownOneDSymbology(symbology) && /^[A-Za-z0-9\-\.\$\/\+%]{3,48}$/.test(clean1d);
  const isImplicit1DSku =
    !symbology &&
    !is2DSymbology(symbology) &&
    (/^\d{6,14}$/.test(clean1d) ||
      (/^[A-Z0-9][A-Z0-9_-]{4,31}$/i.test(cleaned.trim()) &&
        !/\s/.test(cleaned.trim()) &&
        /\d/.test(cleaned.trim())));

  if (isNumericGtin || isNumericItf || isExplicit1DAlpha || isImplicit1DSku) {
    let gtinCheckDigitValid: boolean | null = null;
    const parseErrors: string[] = [];
    const parseWarnings: string[] = [];

    if (/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(clean1d)) {
      gtinCheckDigitValid = validateGtinCheckDigit(clean1d);
      if (!gtinCheckDigitValid) {
        parseWarnings.push(
          `Barcode "${clean1d}" failed standard GTIN-${clean1d.length} check-digit verification.`
        );
      }
    }

    const gtin13 = toGtin13(clean1d);
    return {
      parserVersion: SCAN_PARSER_VERSION,
      raw,
      normalizedRaw: clean1d,
      symbology,
      aimPrefix,
      classification: 'traditional_barcode',
      classificationLabel: symbology ? `1D Barcode (${symbology})` : '1D Product Barcode',
      isProductCode: true,
      isGs1: false,
      primaryBarcode: gtin13 || clean1d,
      gtin: clean1d,
      gtin13,
      gtinCheckDigitValid,
      batchNumber: null,
      mfgDate: null,
      expiryDate: null,
      bestBeforeDate: null,
      serialNumber: null,
      additionalAIs: {},
      aiEntries: [],
      digitalLinkDomain: null,
      urlSafety: null,
      qrText: null,
      parseErrors,
      parseWarnings,
    };
  }

  // 6. Control-only or excessively short non-printable strings -> unknown
  const printableOnly = cleaned.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (printableOnly.length < 2 || (!/[A-Za-z0-9]/.test(printableOnly) && printableOnly.length < 6)) {
    return {
      parserVersion: SCAN_PARSER_VERSION,
      raw,
      normalizedRaw: printableOnly,
      symbology,
      aimPrefix,
      classification: 'unknown',
      classificationLabel: 'Unsupported / Unrecognized Payload',
      isProductCode: false,
      isGs1: false,
      primaryBarcode: '',
      gtin: '',
      gtin13: '',
      gtinCheckDigitValid: null,
      batchNumber: null,
      mfgDate: null,
      expiryDate: null,
      bestBeforeDate: null,
      serialNumber: null,
      additionalAIs: {},
      aiEntries: [],
      digitalLinkDomain: null,
      urlSafety: null,
      qrText: null,
      parseErrors: ['Payload format is empty, corrupt, or unsupported.'],
      parseWarnings: [],
    };
  }

  // 7. Plain QR text (or unrecognized multi-word text from 2D scanner / manual entry)
  return {
    parserVersion: SCAN_PARSER_VERSION,
    raw,
    normalizedRaw: printableOnly,
    symbology,
    aimPrefix,
    classification: 'qr_text',
    classificationLabel: symbology === 'QR_CODE' ? 'Ordinary QR Text' : 'Unstructured Text / QR Payload',
    isProductCode: false,
    isGs1: false,
    primaryBarcode: '',
    gtin: '',
    gtin13: '',
    gtinCheckDigitValid: null,
    batchNumber: null,
    mfgDate: null,
    expiryDate: null,
    bestBeforeDate: null,
    serialNumber: null,
    additionalAIs: {},
    aiEntries: [],
    digitalLinkDomain: null,
    urlSafety: null,
    qrText: printableOnly,
    parseErrors: [],
    parseWarnings: [
      'Decoded payload is ordinary text rather than a GTIN or GS1 product code. Search catalogue or link manually if this identifies a medicine.',
    ],
  };
}

/**
 * Computes a lowercase hex SHA-256 digest using pure TypeScript (works uniformly
 * in browser contexts, Vitest/tsx unit tests, and Node without requiring node:crypto).
 */
export function sha256HexSync(input: string): string {
  const utf8 = unescape(encodeURIComponent(input));
  const msg = new Uint8Array(utf8.length);
  for (let i = 0; i < utf8.length; i++) {
    msg[i] = utf8.charCodeAt(i);
  }

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = msg.length * 8;
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}
