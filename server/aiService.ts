import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { validateOcrExtraction } from '../src/domain/medicineMatcher.ts';
import {
  getDefaultDatasetPath,
  medicineReferenceIndex,
} from './medicineIndex.ts';
import {
  aiControlsManager,
  estimateTokensFromChars,
  type AiUsageSummary,
} from './aiControls.ts';

// Shared text/vision Gemini client (Interactions API)
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Dedicated v1beta Gemini client strictly for gemini-3.5-transcribe audio transcription
function getAudioTranscribeClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export const PHARMACY_SAFETY_NOTICE =
  'AI assists data extraction and search only. The Pharmacy Owner must review and confirm every field before saving. Medical Zen AI never recommends medicine substitutions or clinical/dispensing decisions.';

// ============================================================================
// Request Validation Schemas (Zod)
// ============================================================================

export const IdentifyPhotoRequestSchema = z.object({
  pharmacyId: z.string().trim().max(80).optional().nullable(),
  imageBase64: z.string().min(32).max(8_500_000),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
});

export const CatalogueAssistRequestSchema = z.object({
  pharmacyId: z.string().trim().max(80).optional().nullable(),
  name: z.string().trim().max(180).optional().default(''),
  genericName: z.string().trim().max(240).optional().default(''),
  strength: z.string().trim().max(80).optional().default(''),
  dosageForm: z.string().trim().max(40).optional().default(''),
  manufacturer: z.string().trim().max(160).optional().default(''),
  packSize: z.string().trim().max(100).optional().default(''),
  hsnCode: z.string().trim().max(16).optional().default(''),
  mrpRupees: z.number().nonnegative().max(1_000_000).optional().nullable(),
  barcode: z.string().trim().max(48).optional().default(''),
  packConfigConfirmed: z.boolean().optional().default(false),
});

export const TranscribeSearchRequestSchema = z.object({
  pharmacyId: z.string().trim().max(80).optional().nullable(),
  audioBase64: z.string().min(32).max(4_500_000),
  mimeType: z.enum([
    'audio/webm',
    'audio/webm;codecs=opus',
    'audio/mp4',
    'audio/ogg',
    'audio/ogg;codecs=opus',
    'audio/wav',
    'audio/mpeg',
  ]),
  languageHint: z.enum(['auto', 'en-IN', 'hi-IN']).optional().default('auto'),
});

export const InsightsSummaryRequestSchema = z.object({
  pharmacyId: z.string().trim().max(80).optional().nullable(),
  language: z.enum(['en', 'hi']).optional().default('en'),
  branchLabel: z.string().trim().max(120),
  rangeLabel: z.string().trim().max(120),
  metrics: z.object({
    todaySalesInr: z.number().finite(),
    periodNetSalesInr: z.number().finite(),
    grossMarginPercent: z.number().finite(),
    expiredStockLossInr: z.number().finite(),
    nearExpiry30CostInr: z.number().finite(),
    stockoutCount: z.number().int().min(0),
    lowStockCount: z.number().int().min(0),
    slowMovingCount: z.number().int().min(0),
    reorderUrgentCount: z.number().int().min(0),
    delayedSupplierCount: z.number().int().min(0),
  }),
  findings: z
    .array(
      z.object({
        category: z.string().trim().max(60),
        title: z.string().trim().max(140),
        summary: z.string().trim().max(450),
        evidence: z.string().trim().max(300),
      })
    )
    .max(8),
});

function extractJsonObject(raw: string): Record<string, any> {
  const cleaned = raw.trim();
  try {
    return JSON.parse(cleaned) as Record<string, any>;
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('Malformed JSON output from model');
    return JSON.parse(match[0]) as Record<string, any>;
  }
}

const AI_REQUEST_TIMEOUT_MS = 6500;

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs = AI_REQUEST_TIMEOUT_MS,
  message = 'AI request timed out'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error(message) as Error & { isTimeout?: boolean; status?: number };
          timeoutErr.isTimeout = true;
          timeoutErr.status = 504;
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function runWithTransientRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let attempt = 0;
  let lastErr: unknown;
  while (attempt <= maxRetries) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (err?.isTimeout || err?.name === 'AbortError') break;
      const status = Number(err?.status || err?.code || 0);
      const isTransient = status === 429 || (status >= 500 && status <= 599);
      if (!isTransient || attempt === maxRetries) break;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
    attempt += 1;
  }
  throw lastErr;
}

// ============================================================================
// 1. Photo OCR + Field Audit + Ranked Catalogue Candidates
// ============================================================================

export async function runPhotoOcrExtraction(
  rawBody: unknown,
  verifiedPharmacyId?: string,
  controls: typeof aiControlsManager = aiControlsManager
) {
  const parsedBody = IdentifyPhotoRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return {
      status: 400,
      body: {
        error: 'invalid-argument',
        message: 'Provide valid base64 JPEG/PNG/WebP image under 6MB.',
      },
    };
  }

  const pharmacyId = verifiedPharmacyId || parsedBody.data.pharmacyId || '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: 'pharmacy-id-required',
        message: 'A valid pharmacyId is required.',
      },
    };
  }

  const { imageBase64, mimeType } = parsedBody.data;
  const gate = controls.checkAndConsume({
    pharmacyId,
    feature: 'photo_ocr',
  });
  if (!gate.allowed) {
    return {
      status: gate.statusCode || 429,
      body: {
        error: gate.errorCode || 'resource-exhausted',
        message: gate.message,
        usage: gate.summary,
      },
    };
  }

  let ai: GoogleGenAI;
  try {
    ai = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId,
      feature: 'photo_ocr',
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'api_key_missing',
      refundSlot: true,
      reservationToken: gate.reservationToken,
    });
    return {
      status: 503,
      body: {
        error: 'api_key_missing',
        message: 'Gemini API key is not configured on the server. Enter medicine details or search the catalogue manually.',
        usage: refunded,
      },
    };
  }

  const base64Data = imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const promptText =
    'Read ONLY text physically printed on this medicine box, blister strip, or bottle. ' +
    'Do NOT guess, extrapolate, or recommend alternative/substitute medicines or clinical usage. ' +
    'Extract: brandName, genericSalt, strength (e.g. "650 mg"), dosageForm (tablet|capsule|syrup|injection|cream|drops|other), ' +
    'manufacturer, packSize (e.g. "15 tablets per strip"), mrpText, batchNumber, mfgDate (YYYY-MM-DD or MM/YYYY), ' +
    'expiryDate (YYYY-MM-DD using last day of month if MM/YYYY printed), confidence ("high"|"medium"|"low"), ' +
    'unreadableFields (array of field names not clearly visible), and uncertainFields (array of {field, reason} where print is blurred, glare-obscured, or ambiguous). ' +
    'Use null for any field not clearly printed.';

  try {
    const interaction = await runWithTransientRetry(() =>
      withTimeout(
        ai.interactions.create({
          model: 'gemini-4-hydrogen',
          store: false,
          system_instruction:
            'You are a strict pharmacy optical character reader. Only transcribe printed packaging text. Never suggest clinical advice or therapeutic substitutes.',
          input: [
            { type: 'image', data: base64Data, mime_type: mimeType },
            { type: 'text', text: promptText },
          ],
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                brandName: { type: ['string', 'null'] },
                genericSalt: { type: ['string', 'null'] },
                strength: { type: ['string', 'null'] },
                dosageForm: { type: ['string', 'null'] },
                manufacturer: { type: ['string', 'null'] },
                packSize: { type: ['string', 'null'] },
                mrpText: { type: ['string', 'null'] },
                batchNumber: { type: ['string', 'null'] },
                mfgDate: { type: ['string', 'null'] },
                expiryDate: { type: ['string', 'null'] },
                confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                unreadableFields: { type: 'array', items: { type: 'string' } },
                uncertainFields: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      field: { type: 'string' },
                      reason: { type: 'string' },
                    },
                    required: ['field', 'reason'],
                  },
                },
              },
              required: ['confidence', 'unreadableFields'],
            },
          },
        } as any),
        AI_REQUEST_TIMEOUT_MS,
        'Photo extraction timed out'
      )
    );

    const rawOutput = (interaction as any).output_text ?? '';
    const parsedJson = extractJsonObject(rawOutput);

    const numericConf =
      parsedJson.confidence === 'high' ? 0.85 : parsedJson.confidence === 'medium' ? 0.6 : 0.35;
    const mrpParsed = parsedJson.mrpText
      ? parseFloat(String(parsedJson.mrpText).replace(/[^0-9.-]/g, ''))
      : null;

    const validated = validateOcrExtraction({
      brandName: parsedJson.brandName,
      genericSalt: parsedJson.genericSalt,
      strength: parsedJson.strength,
      dosageForm: parsedJson.dosageForm,
      manufacturer: parsedJson.manufacturer,
      batchNumber: parsedJson.batchNumber,
      mfgDate: parsedJson.mfgDate,
      expiryDate: parsedJson.expiryDate,
      mrp: Number.isFinite(mrpParsed) ? mrpParsed : null,
      mrpText: parsedJson.mrpText,
      confidence: numericConf,
    });

    const missingFields: string[] = [];
    if (!validated.brandName) missingFields.push('brandName');
    if (!validated.genericSalt) missingFields.push('genericSalt');
    if (!validated.strength) missingFields.push('strength');
    if (!validated.manufacturer) missingFields.push('manufacturer');
    if (!parsedJson.packSize) missingFields.push('packSize');
    if (validated.mrp === null) missingFields.push('mrp');
    if (!validated.batchNumber) missingFields.push('batchNumber');
    if (!validated.expiryDate) missingFields.push('expiryDate');

    const uncertainFields: Array<{ field: string; reason: string }> = Array.isArray(parsedJson.uncertainFields)
      ? parsedJson.uncertainFields
          .filter((u: any) => u && typeof u.field === 'string' && typeof u.reason === 'string')
          .slice(0, 10)
      : [];

    const usageSummary = controls.recordCompletion({
      pharmacyId,
      feature: 'photo_ocr',
      inputTokens: 1100 + estimateTokensFromChars(promptText.length),
      outputTokens: estimateTokensFromChars(rawOutput.length),
    });

    return {
      status: 200,
      body: {
        source: 'ai_extracted',
        verified: false,
        safetyNotice: PHARMACY_SAFETY_NOTICE,
        usage: usageSummary,
        data: {
          ...parsedJson,
          brandName: validated.brandName || parsedJson.brandName || null,
          genericSalt: validated.genericSalt || parsedJson.genericSalt || null,
          strength: validated.strength || parsedJson.strength || null,
          dosageForm: validated.dosageForm,
          manufacturer: validated.manufacturer || parsedJson.manufacturer || null,
          batchNumber: validated.batchNumber,
          mfgDate: validated.mfgDate,
          expiryDate: validated.expiryDate,
          mrp: validated.mrp,
          confidenceScore: validated.confidence,
          requiresConfirmation: true,
          warnings: validated.warnings,
          missingFields,
          uncertainFields,
          brand_name: validated.brandName || parsedJson.brandName || null,
          generic_name: validated.genericSalt || parsedJson.genericSalt || null,
          dosage_form: validated.dosageForm,
          batch_number: validated.batchNumber,
          mfg_date: validated.mfgDate,
          expiry_date: validated.expiryDate,
          mrp_text: parsedJson.mrpText ?? null,
          unreadable_fields: parsedJson.unreadableFields ?? [],
        },
      },
    };
  } catch (err: any) {
    const isTimeout = Boolean(err?.isTimeout);
    const updatedUsage = controls.recordCompletion({
      pharmacyId,
      feature: 'photo_ocr',
      inputTokens: 600,
      outputTokens: 0,
      errorCode: isTimeout ? 'ocr_timeout' : 'ocr_failed',
    });
    return {
      status: isTimeout ? 504 : 500,
      body: {
        error: isTimeout ? 'ai_timeout' : 'parse_failed',
        message: isTimeout
          ? 'Photo extraction timed out. Enter details manually or search the catalogue.'
          : 'Could not extract medicine details from photo. Enter manually.',
        usage: updatedUsage,
      },
    };
  }
}

// ============================================================================
// 2. AI Catalogue Assist (Missing-Field Audit + Ranked 250k Matches + Graceful Fallback)
// ============================================================================

export async function runCatalogueAssist(
  rawBody: unknown,
  verifiedPharmacyId?: string,
  controls: typeof aiControlsManager = aiControlsManager
) {
  const parsed = CatalogueAssistRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: 'invalid-argument',
        message: 'Invalid medicine details for catalogue assistance.',
      },
    };
  }

  const pharmacyId = verifiedPharmacyId || parsed.data.pharmacyId || '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: 'pharmacy-id-required',
        message: 'A valid pharmacyId is required.',
      },
    };
  }

  const input = { ...parsed.data, pharmacyId };
  await medicineReferenceIndex.loadFromGzipCsv(getDefaultDatasetPath());

  const missingFields: string[] = [];
  if (!input.name) missingFields.push('brandName');
  if (!input.genericName) missingFields.push('genericName');
  if (!input.strength || input.strength.toLowerCase() === 'standard') missingFields.push('strength');
  if (!input.manufacturer) missingFields.push('manufacturer');
  if (!input.packSize) missingFields.push('packSize');
  if (!input.packConfigConfirmed) missingFields.push('packConfigConfirmed');
  if (!input.hsnCode) missingFields.push('hsnCode');
  if (!input.mrpRupees || input.mrpRupees <= 0) missingFields.push('mrp');
  if (!input.barcode) missingFields.push('barcode');

  const querySeed = [input.name, input.strength, input.genericName].filter(Boolean).join(' ').trim();
  const deterministicMatch = querySeed
    ? medicineReferenceIndex.searchRanked(querySeed, {
        limit: 8,
        expectedStrength: input.strength || null,
        expectedDosageForm: input.dosageForm || null,
        expectedManufacturer: input.manufacturer || null,
      })
    : null;

  const candidates = (deterministicMatch?.candidates || []).map((c) => ({
    ...c.record,
    score: c.score,
    matchConfidence: c.confidence,
    warnings: c.warnings,
  }));

  const buildLocalFallbackResponse = (
    fallbackReason: string | null,
    usage: AiUsageSummary
  ) => ({
    status: 200,
    body: {
      aiUsed: false,
      fallbackUsed: true,
      fallbackReason,
      requiresConfirmation: true,
      safetyNotice: PHARMACY_SAFETY_NOTICE,
      missingFields,
      uncertainFields: [] as Array<{ field: string; reason: string }>,
      suggestedEnrichment: candidates[0]
        ? {
            brandName: candidates[0].brandName,
            genericName: candidates[0].genericSalt || null,
            strength: candidates[0].strength || null,
            dosageForm: candidates[0].dosageForm || null,
            manufacturer: candidates[0].manufacturer || null,
            packSize: candidates[0].packSize || null,
            mrpRupees: candidates[0].mrp > 0 ? candidates[0].mrp : null,
            hsnCode: '30049099',
          }
        : null,
      candidates,
      notes: fallbackReason || 'Matched against 2,53,973+ Indian Medicine Reference Index.',
      usage,
    },
  });

  const gate = controls.checkAndConsume({
    pharmacyId: input.pharmacyId,
    feature: 'catalogue_assist',
  });
  if (!gate.allowed) {
    return buildLocalFallbackResponse(gate.message || 'AI catalogue assist disabled or quota reached', gate.summary);
  }

  let ai: GoogleGenAI;
  try {
    ai = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId: input.pharmacyId,
      feature: 'catalogue_assist',
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'api_key_missing',
      refundSlot: true,
      reservationToken: gate.reservationToken,
    });
    return buildLocalFallbackResponse('Gemini API key missing on server — using local reference index only.', refunded);
  }

  const candidateSnapshot = candidates.slice(0, 5).map((c) => ({
    id: c.id,
    brandName: c.brandName,
    genericSalt: c.genericSalt,
    strength: c.strength,
    dosageForm: c.dosageForm,
    manufacturer: c.manufacturer,
    packSize: c.packSize,
    mrp: c.mrp,
    score: c.score,
  }));

  const prompt =
    `Audit this pharmacy SKU entry and help normalize/flag missing or ambiguous metadata.\n` +
    `Entered SKU: ${JSON.stringify({
      name: input.name,
      genericName: input.genericName,
      strength: input.strength,
      dosageForm: input.dosageForm,
      manufacturer: input.manufacturer,
      packSize: input.packSize,
      hsnCode: input.hsnCode,
      mrpRupees: input.mrpRupees,
    })}\n` +
    `Top 250k Indian reference candidates: ${JSON.stringify(candidateSnapshot)}\n\n` +
    `Rules:\n` +
    `1. ONLY suggest field values explicitly present in the entered SKU or a matching reference candidate of the SAME medicine brand/formulation.\n` +
    `2. NEVER suggest substituting a different medicine or brand.\n` +
    `3. List missingFields and uncertainFields (any mismatch or ambiguity between entered data and candidates).\n` +
    `4. Suggest standard Indian HSN code (30049099 for allopathic formulations, 3002 for vaccines/sera, 3005 for dressings) only if missing.`;

  try {
    const interaction = await runWithTransientRetry(() =>
      withTimeout(
        ai.interactions.create({
          model: 'gemini-4-hydrogen',
          store: false,
          system_instruction:
            'You are a pharmacy inventory metadata assistant. Never recommend therapeutic substitutes, clinical guidance, or dispensing decisions.',
          input: prompt,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                normalizedSearchQuery: { type: 'string' },
                hsnSuggestion: { type: ['string', 'null'] },
                uncertainFields: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      field: { type: 'string' },
                      reason: { type: 'string' },
                    },
                    required: ['field', 'reason'],
                  },
                },
                reviewNote: { type: 'string' },
              },
              required: ['normalizedSearchQuery', 'uncertainFields', 'reviewNote'],
            },
          },
        } as any),
        AI_REQUEST_TIMEOUT_MS,
        'Catalogue AI assist timed out'
      )
    );

    const rawOutput = (interaction as any).output_text ?? '';
    const aiOut = extractJsonObject(rawOutput);
    const extraQuery =
      typeof aiOut.normalizedSearchQuery === 'string' &&
      aiOut.normalizedSearchQuery.trim().length >= 2 &&
      aiOut.normalizedSearchQuery.trim().toLowerCase() !== querySeed.toLowerCase()
        ? medicineReferenceIndex.searchRanked(aiOut.normalizedSearchQuery.trim(), { limit: 6 }).candidates
        : [];

    const mergedMap = new Map<string, any>();
    for (const c of candidates) mergedMap.set(String(c.id), c);
    for (const c of extraQuery) {
      if (!mergedMap.has(String(c.record.id))) {
        mergedMap.set(String(c.record.id), {
          ...c.record,
          score: c.score,
          matchConfidence: c.confidence,
          warnings: c.warnings,
        });
      }
    }
    const mergedCandidates = Array.from(mergedMap.values()).slice(0, 8);
    const best = mergedCandidates[0] || null;

    const usageSummary = controls.recordCompletion({
      pharmacyId: input.pharmacyId,
      feature: 'catalogue_assist',
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: estimateTokensFromChars(rawOutput.length),
    });

    return {
      status: 200,
      body: {
        aiUsed: true,
        fallbackUsed: false,
        fallbackReason: null,
        requiresConfirmation: true,
        safetyNotice: PHARMACY_SAFETY_NOTICE,
        missingFields,
        uncertainFields: Array.isArray(aiOut.uncertainFields) ? aiOut.uncertainFields : [],
        suggestedEnrichment: best
          ? {
              brandName: best.brandName,
              genericName: best.genericSalt || null,
              strength: best.strength || null,
              dosageForm: best.dosageForm || null,
              manufacturer: best.manufacturer || null,
              packSize: best.packSize || null,
              mrpRupees: best.mrp > 0 ? best.mrp : null,
              hsnCode:
                typeof aiOut.hsnSuggestion === 'string' && /^\d{4,8}$/.test(aiOut.hsnSuggestion.trim())
                  ? aiOut.hsnSuggestion.trim()
                  : '30049099',
            }
          : null,
        candidates: mergedCandidates,
        notes: typeof aiOut.reviewNote === 'string' ? aiOut.reviewNote : 'Review candidate matches before saving.',
        usage: usageSummary,
      },
    };
  } catch {
    const usage = controls.recordCompletion({
      pharmacyId: input.pharmacyId,
      feature: 'catalogue_assist',
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: 0,
      errorCode: 'catalogue_assist_failed',
    });
    return buildLocalFallbackResponse(
      'AI is temporarily unavailable — showing local 250k index matches.',
      usage
    );
  }
}

// ============================================================================
// 3. Bilingual Hindi / English Voice Medicine Query Transcription (gemini-3.5-transcribe)
// ============================================================================

export async function runVoiceSearchTranscription(
  rawBody: unknown,
  verifiedPharmacyId?: string,
  controls: typeof aiControlsManager = aiControlsManager
) {
  const parsed = TranscribeSearchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: 'invalid-argument',
        message: 'Provide a short valid audio clip (webm/mp4/ogg/wav/mp3 under 3MB).',
      },
    };
  }

  const pharmacyId = verifiedPharmacyId || parsed.data.pharmacyId || '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: 'pharmacy-id-required',
        message: 'A valid pharmacyId is required.',
      },
    };
  }

  const { audioBase64, mimeType, languageHint } = parsed.data;
  const gate = controls.checkAndConsume({
    pharmacyId,
    feature: 'voice_transcribe',
  });
  if (!gate.allowed) {
    return {
      status: gate.statusCode || 429,
      body: {
        error: gate.errorCode || 'resource-exhausted',
        message: gate.message,
        usage: gate.summary,
      },
    };
  }

  let audioAi: GoogleGenAI;
  let textAi: GoogleGenAI;
  try {
    audioAi = getAudioTranscribeClient();
    textAi = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId,
      feature: 'voice_transcribe',
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'api_key_missing',
      refundSlot: true,
      reservationToken: gate.reservationToken,
    });
    return {
      status: 503,
      body: {
        error: 'api_key_missing',
        message: 'Voice transcription AI is unavailable (API key not configured). Use normal text search instead.',
        usage: refunded,
      },
    };
  }

  const base64Audio = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+;=_-]+;base64,/, '');
  const cleanMime = mimeType.split(';')[0];

  try {
    const transcribePrompt =
      languageHint === 'hi-IN'
        ? 'Transcribe the spoken Hindi or Hinglish pharmacy medicine search request verbatim.'
        : languageHint === 'en-IN'
          ? 'Transcribe the spoken Indian English pharmacy medicine search request verbatim.'
          : 'Transcribe the spoken Hindi or English pharmacy medicine search request verbatim.';

    const interaction = await runWithTransientRetry(() =>
      withTimeout(
        audioAi.interactions.create({
          model: 'gemini-3.5-transcribe',
          store: false,
          input: [
            { type: 'audio', data: base64Audio, mime_type: cleanMime },
            { type: 'text', text: transcribePrompt },
          ],
        } as any),
        AI_REQUEST_TIMEOUT_MS,
        'Voice transcription timed out'
      )
    );

    const rawTranscript = String((interaction as any).output_text ?? '').trim();
    if (!rawTranscript) {
      const usage = controls.recordCompletion({
        pharmacyId,
        feature: 'voice_transcribe',
        inputTokens: 350,
        outputTokens: 0,
        errorCode: 'empty_transcript',
      });
      return {
        status: 422,
        body: {
          error: 'empty_transcript',
          message: 'No speech detected in audio. Try speaking clearly or type in the search box.',
          usage,
        },
      };
    }

    // Normalize Hindi/Hinglish spoken medicine query into a clean search term string (never substitutes medicines)
    let suggestedQuery = rawTranscript;
    let detectedLanguage: 'en-IN' | 'hi-IN' | 'mixed' = /[\u0900-\u097F]/.test(rawTranscript) ? 'hi-IN' : 'en-IN';
    let normOutTokens = 0;

    try {
      const normRes = await withTimeout(
        textAi.interactions.create({
          model: 'gemini-4-hydrogen',
          store: false,
          system_instruction:
            'Extract only the medicine brand name, generic salt, or strength mentioned in a spoken Hindi/English pharmacy search transcript into an English/Romanized search query. Remove filler words like "dawai", "goli", "chahiye", "search", "open", "please", "dikhao". Never substitute a different medicine.',
          input: `Transcript: "${rawTranscript}"`,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                suggestedQuery: { type: 'string' },
                detectedLanguage: { type: 'string', enum: ['en-IN', 'hi-IN', 'mixed'] },
              },
              required: ['suggestedQuery', 'detectedLanguage'],
            },
          },
        } as any),
        4000,
        'Voice query normalization timed out'
      );
      const normText = String((normRes as any).output_text ?? '');
      normOutTokens = estimateTokensFromChars(normText.length);
      const normJson = extractJsonObject(normText);
      if (typeof normJson.suggestedQuery === 'string' && normJson.suggestedQuery.trim()) {
        suggestedQuery = normJson.suggestedQuery.trim().slice(0, 120);
      }
      if (normJson.detectedLanguage === 'hi-IN' || normJson.detectedLanguage === 'en-IN' || normJson.detectedLanguage === 'mixed') {
        detectedLanguage = normJson.detectedLanguage;
      }
    } catch {
      // Fallback cleanly to raw transcript
    }

    const usageSummary = controls.recordCompletion({
      pharmacyId,
      feature: 'voice_transcribe',
      inputTokens: 450 + estimateTokensFromChars(rawTranscript.length),
      outputTokens: estimateTokensFromChars(rawTranscript.length) + normOutTokens,
    });

    return {
      status: 200,
      body: {
        transcript: rawTranscript,
        suggestedQuery,
        detectedLanguage,
        requiresConfirmation: true,
        safetyNotice: 'Verify recognized speech as a search query before selecting any medicine.',
        usage: usageSummary,
      },
    };
  } catch (err: any) {
    const isTimeout = Boolean(err?.isTimeout);
    const usage = controls.recordCompletion({
      pharmacyId,
      feature: 'voice_transcribe',
      inputTokens: 350,
      outputTokens: 0,
      errorCode: isTimeout ? 'transcribe_timeout' : 'transcribe_failed',
    });
    return {
      status: isTimeout ? 504 : 500,
      body: {
        error: isTimeout ? 'ai_timeout' : 'transcribe_failed',
        message: isTimeout
          ? 'Voice transcription timed out. Please use normal text search.'
          : 'Voice transcription failed. Please use normal text search.',
        usage,
      },
    };
  }
}

// ============================================================================
// 4. Plain-Language Operational Insights Summary (Sanitized Metrics Only)
// ============================================================================

export async function runAiBusinessInsights(
  rawBody: unknown,
  verifiedPharmacyId?: string,
  controls: typeof aiControlsManager = aiControlsManager
) {
  const parsed = InsightsSummaryRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: 'invalid-argument',
        message: 'Invalid aggregate business metrics payload.',
      },
    };
  }

  const pharmacyId = verifiedPharmacyId || parsed.data.pharmacyId || '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(pharmacyId)) {
    return {
      status: 400,
      body: {
        error: 'pharmacy-id-required',
        message: 'A valid pharmacyId is required.',
      },
    };
  }

  const data = { ...parsed.data, pharmacyId };
  const fallbackSummary =
    data.findings.map((f) => `${f.title}: ${f.summary}`).join(' ') ||
    'All monitored operational metrics are within normal thresholds.';

  const gate = controls.checkAndConsume({
    pharmacyId: data.pharmacyId,
    feature: 'insights_summary',
  });
  if (!gate.allowed) {
    return {
      status: 200,
      body: {
        aiUsed: false,
        fallbackUsed: true,
        fallbackReason: gate.message,
        narrative: fallbackSummary,
        uncertaintyDisclaimer:
          'Summary derived deterministically from persisted pharmacy records. Figures reflect historical transactions, not guaranteed future demand.',
        usage: gate.summary,
      },
    };
  }

  let ai: GoogleGenAI;
  try {
    ai = getGeminiClient();
  } catch {
    const refunded = controls.recordCompletion({
      pharmacyId: data.pharmacyId,
      feature: 'insights_summary',
      inputTokens: 0,
      outputTokens: 0,
      errorCode: 'api_key_missing',
      refundSlot: true,
      reservationToken: gate.reservationToken,
    });
    return {
      status: 200,
      body: {
        aiUsed: false,
        fallbackUsed: true,
        fallbackReason: 'Gemini API key missing on server — using deterministic operational summary.',
        narrative: fallbackSummary,
        uncertaintyDisclaimer:
          'Summary derived deterministically from persisted pharmacy records. Figures reflect historical transactions, not guaranteed future demand.',
        usage: refunded,
      },
    };
  }

  const langLabel = data.language === 'hi' ? 'Hindi (simple Devanagari business phrasing)' : 'clear Indian pharmacy English';
  const prompt =
    `Summarize these sanitized pharmacy analytics in 3-5 short plain-language operational bullets in ${langLabel}.\n` +
    `Branch: ${data.branchLabel} · Period: ${data.rangeLabel}\n` +
    `Aggregate Metrics: ${JSON.stringify(data.metrics)}\n` +
    `Grounded Findings: ${JSON.stringify(data.findings)}\n\n` +
    `Strict rules:\n` +
    `- Only cite numbers and facts present in Aggregate Metrics / Grounded Findings.\n` +
    `- Do NOT predict exact future profits or present forecasts as guaranteed outcomes.\n` +
    `- Remind that purchase orders require Owner approval.\n` +
    `- Do NOT give medical or clinical advice.`;

  try {
    const interaction = await runWithTransientRetry(() =>
      withTimeout(
        ai.interactions.create({
          model: 'gemini-4-hydrogen',
          store: false,
          system_instruction:
            'You are an analytical pharmacy operations advisor. Summarize only provided quantitative facts concisely with appropriate uncertainty caveats.',
          input: prompt,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                headline: { type: 'string' },
                bullets: { type: 'array', items: { type: 'string' } },
                uncertaintyDisclaimer: { type: 'string' },
              },
              required: ['headline', 'bullets', 'uncertaintyDisclaimer'],
            },
          },
        } as any),
        AI_REQUEST_TIMEOUT_MS,
        'AI insights summary timed out'
      )
    );

    const rawOutput = (interaction as any).output_text ?? '';
    const parsedOut = extractJsonObject(rawOutput);
    const usage = controls.recordCompletion({
      pharmacyId: data.pharmacyId,
      feature: 'insights_summary',
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: estimateTokensFromChars(rawOutput.length),
    });

    const bullets = Array.isArray(parsedOut.bullets)
      ? parsedOut.bullets.map((b: unknown) => String(b).trim()).filter(Boolean).slice(0, 6)
      : [];

    return {
      status: 200,
      body: {
        aiUsed: true,
        fallbackUsed: false,
        fallbackReason: null,
        headline: typeof parsedOut.headline === 'string' ? parsedOut.headline : 'Operational Summary',
        bullets,
        narrative: bullets.join(' · ') || fallbackSummary,
        uncertaintyDisclaimer:
          typeof parsedOut.uncertaintyDisclaimer === 'string'
            ? parsedOut.uncertaintyDisclaimer
            : 'Based solely on persisted historical records; forecasts and replenishment estimates are not guaranteed outcomes.',
        usage,
      },
    };
  } catch {
    const usage = controls.recordCompletion({
      pharmacyId: data.pharmacyId,
      feature: 'insights_summary',
      inputTokens: estimateTokensFromChars(prompt.length),
      outputTokens: 0,
      errorCode: 'insights_failed',
    });
    return {
      status: 200,
      body: {
        aiUsed: false,
        fallbackUsed: true,
        fallbackReason: 'AI summary is temporarily unavailable — displaying deterministic findings.',
        narrative: fallbackSummary,
        uncertaintyDisclaimer:
          'Summary derived deterministically from persisted pharmacy records. Figures reflect historical transactions, not guaranteed future demand.',
        usage,
      },
    };
  }
}
