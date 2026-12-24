import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  getDefaultDatasetPath,
  medicineReferenceIndex,
} from './medicineIndex.ts';
import {
  AiControlPatchSchema,
  AiControlsManager,
  aiControlsManager as defaultAiControlsManager,
  estimateTokensFromChars,
} from './aiControls.ts';
import {
  runAiBusinessInsights,
  runCatalogueAssist,
  runPhotoOcrExtraction,
  runVoiceSearchTranscription,
} from './aiService.ts';
import {
  CachedGoogleCertProvider,
  FirestoreRestMembershipResolver,
  createAuthMiddleware,
  type GoogleCertProvider,
  type MembershipResolver,
} from './auth.ts';
import {
  BoundedLruCache,
  SlidingWindowRateLimiter,
  apiNotFoundHandler,
  createApiCorsMiddleware,
  createRateLimitMiddleware,
  getClientIp,
  parseAllowedOrigins,
  sanitizeLogRoute,
  sanitizedErrorHandler,
  securityHeadersMiddleware,
} from './security.ts';

export interface FirebaseAppletRuntimeConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

const PLACEHOLDER_VALUE_RE = /^(?:remixed-|your[_-]|my[_-]|replace[_-]|placeholder|example|changeme|todo)/i;

export function loadFirebaseRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): FirebaseAppletRuntimeConfig {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
    projectId?: unknown;
    firestoreDatabaseId?: unknown;
  };
  const fileProjectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
  const fileDatabaseId =
    typeof raw.firestoreDatabaseId === 'string' ? raw.firestoreDatabaseId.trim() : '';
  const envProjectId = typeof env.FIREBASE_PROJECT_ID === 'string' ? env.FIREBASE_PROJECT_ID.trim() : '';
  const envDatabaseId =
    typeof env.FIRESTORE_DATABASE_ID === 'string' ? env.FIRESTORE_DATABASE_ID.trim() : '';

  const isEmulator = Boolean(
    env.FIRESTORE_EMULATOR_HOST?.trim() ||
      env.FIREBASE_AUTH_EMULATOR_HOST?.trim() ||
      env.FIREBASE_STORAGE_EMULATOR_HOST?.trim()
  );
  const isDemoEmulatorOverride = isEmulator && /^demo-[a-z0-9-]+$/.test(envProjectId);

  if (!fileProjectId && !envProjectId) {
    throw new Error('Firebase projectId is not configured.');
  }
  if (!fileDatabaseId && !envDatabaseId) {
    throw new Error('Firebase firestoreDatabaseId is not configured.');
  }
  if (fileProjectId && envProjectId && fileProjectId !== envProjectId && !isDemoEmulatorOverride) {
    throw new Error(
      `Firebase projectId mismatch: FIREBASE_PROJECT_ID ("${envProjectId}") does not match firebase-applet-config.json ("${fileProjectId}").`
    );
  }
  if (fileDatabaseId && envDatabaseId && fileDatabaseId !== envDatabaseId) {
    throw new Error(
      `Firebase firestoreDatabaseId mismatch: FIRESTORE_DATABASE_ID ("${envDatabaseId}") does not match firebase-applet-config.json ("${fileDatabaseId}").`
    );
  }

  const projectId = isDemoEmulatorOverride ? envProjectId : fileProjectId || envProjectId;
  const firestoreDatabaseId = fileDatabaseId || envDatabaseId;
  if (PLACEHOLDER_VALUE_RE.test(projectId) || !/^[a-z][a-z0-9-]{4,29}$/.test(projectId)) {
    throw new Error(`Invalid or placeholder Firebase projectId ("${projectId}").`);
  }
  if (
    PLACEHOLDER_VALUE_RE.test(firestoreDatabaseId) ||
    (firestoreDatabaseId !== '(default)' && !/^[a-z][a-z0-9-]{2,62}$/.test(firestoreDatabaseId))
  ) {
    throw new Error(`Invalid or placeholder Firestore database ID ("${firestoreDatabaseId}").`);
  }
  return { projectId, firestoreDatabaseId };
}

export interface BarcodeCacheEntry {
  source: string;
  payload?: Record<string, unknown>;
  notFound: boolean;
  fetchedAt: number;
}

export interface AppDependencies {
  projectId?: string;
  databaseId?: string;
  certProvider?: GoogleCertProvider;
  membershipResolver?: MembershipResolver;
  aiControls?: AiControlsManager;
  allowedOrigins?: Set<string>;
  nowSecFn?: () => number;
  nowMsFn?: () => number;
  rateLimitScale?: number;
  externalBarcodeLookup?: (
    cleanBarcode: string,
    opts: { allowAiSearch: boolean; pharmacyId: string | null }
  ) => Promise<Record<string, unknown>>;
  aiRunners?: {
    identifyFromPhoto?: typeof runPhotoOcrExtraction;
    catalogueAssist?: typeof runCatalogueAssist;
    transcribeSearch?: typeof runVoiceSearchTranscription;
    insights?: typeof runAiBusinessInsights;
  };
  catalogLoader?: () => Promise<void>;
  catalogService?: {
    getStats: () => { totalCount: number; activeCount: number; ready: boolean };
    searchRanked: typeof medicineReferenceIndex.searchRanked;
    matchBrand: typeof medicineReferenceIndex.matchBrand;
  };
  barcodeCacheMaxEntries?: number;
}

export const BARCODE_CACHE_MAX_ENTRIES = 2_000;
const BARCODE_FOUND_TTL_MS = 30 * 86_400_000;
const BARCODE_NOT_FOUND_TTL_MS = 10 * 60_000;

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

function getUidOrIpKey(req: Request): string {
  return req.authContext?.identity.uid || `ip:${getClientIp(req)}`;
}

export interface CreatedApp {
  app: Express;
  barcodeCache: BoundedLruCache<BarcodeCacheEntry>;
  finalizeErrorHandlers: () => void;
}

export function createApp(deps: AppDependencies = {}): CreatedApp {
  const runtimeCfg =
    deps.projectId && deps.databaseId
      ? { projectId: deps.projectId, firestoreDatabaseId: deps.databaseId }
      : loadFirebaseRuntimeConfig();

  const certProvider = deps.certProvider ?? new CachedGoogleCertProvider();
  const membershipResolver =
    deps.membershipResolver ??
    new FirestoreRestMembershipResolver({
      projectId: runtimeCfg.projectId,
      databaseId: runtimeCfg.firestoreDatabaseId,
    });
  const aiControls = deps.aiControls ?? defaultAiControlsManager;
  const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
  const nowMsFn = deps.nowMsFn ?? (() => Date.now());
  const barcodeCache = new BoundedLruCache<BarcodeCacheEntry>(
    deps.barcodeCacheMaxEntries ?? BARCODE_CACHE_MAX_ENTRIES
  );
  const catalogLoader =
    deps.catalogLoader ?? (() => medicineReferenceIndex.loadFromGzipCsv(getDefaultDatasetPath()));
  const catalogService = deps.catalogService ?? medicineReferenceIndex;
  const aiRunners = {
    identifyFromPhoto: deps.aiRunners?.identifyFromPhoto ?? runPhotoOcrExtraction,
    catalogueAssist: deps.aiRunners?.catalogueAssist ?? runCatalogueAssist,
    transcribeSearch: deps.aiRunners?.transcribeSearch ?? runVoiceSearchTranscription,
    insights: deps.aiRunners?.insights ?? runAiBusinessInsights,
  };

  const scale = (n: number) => Math.max(1, Math.round(n * (deps.rateLimitScale ?? 1)));

  // Temporary PER-INSTANCE sliding-window rate limiters (NOT distributed across instances)
  const limiters = {
    publicStatsIp: createRateLimitMiddleware({
      name: 'stats-ip',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(60), windowMs: 60_000 }),
      keyFn: getClientIp,
    }),
    catalogSearchIp: createRateLimitMiddleware({
      name: 'cat-search-ip',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(120), windowMs: 60_000 }),
      keyFn: getClientIp,
    }),
    catalogSearchUid: createRateLimitMiddleware({
      name: 'cat-search-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(60), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    catalogMatchIp: createRateLimitMiddleware({
      name: 'cat-match-ip',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(90), windowMs: 60_000 }),
      keyFn: getClientIp,
    }),
    catalogMatchUid: createRateLimitMiddleware({
      name: 'cat-match-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(45), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    barcodeIp: createRateLimitMiddleware({
      name: 'barcode-ip',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(40), windowMs: 60_000 }),
      keyFn: getClientIp,
    }),
    barcodeUid: createRateLimitMiddleware({
      name: 'barcode-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(20), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    authCheckIp: createRateLimitMiddleware({
      name: 'auth-ip',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(180), windowMs: 60_000 }),
      keyFn: getClientIp,
    }),
    photoOcrUid: createRateLimitMiddleware({
      name: 'ocr-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(10), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    catalogueAssistUid: createRateLimitMiddleware({
      name: 'cat-assist-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(15), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    voiceTranscribeUid: createRateLimitMiddleware({
      name: 'voice-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(10), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    insightsUid: createRateLimitMiddleware({
      name: 'insights-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(8), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    aiUsageUid: createRateLimitMiddleware({
      name: 'ai-usage-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(30), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
    aiControlsUid: createRateLimitMiddleware({
      name: 'ai-controls-uid',
      limiter: new SlidingWindowRateLimiter({ maxRequests: scale(15), windowMs: 60_000 }),
      keyFn: getUidOrIpKey,
    }),
  };

  const authMw = createAuthMiddleware({
    projectId: runtimeCfg.projectId,
    certProvider,
    membershipResolver,
    nowSecFn: deps.nowSecFn,
  });

  const defaultExternalBarcodeLookup = async (
    cleanBarcode: string,
    opts: { allowAiSearch: boolean; pharmacyId: string | null }
  ): Promise<Record<string, unknown>> => {
    const now = nowMsFn();
    const cached = barcodeCache.get(cleanBarcode, now);
    if (cached) {
      if (cached.notFound) return { found: false, notFound: true };
      return { found: true, ...cached.payload };
    }

    const fetchJsonWithTimeout = async (url: string, headers: Record<string, string>, ms = 3500) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), ms);
      try {
        const res = await fetch(url, { headers, signal: controller.signal });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
      }
    };

    const ndcVariants = new Set<string>([cleanBarcode]);
    const digitsOnly = cleanBarcode.replace(/\D/g, '');
    if (digitsOnly.length === 10) {
      ndcVariants.add(`${digitsOnly.slice(0, 4)}-${digitsOnly.slice(4, 8)}-${digitsOnly.slice(8)}`);
      ndcVariants.add(`${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 8)}-${digitsOnly.slice(8)}`);
      ndcVariants.add(`${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 9)}-${digitsOnly.slice(9)}`);
    } else if (digitsOnly.length === 11) {
      ndcVariants.add(`${digitsOnly.slice(0, 5)}-${digitsOnly.slice(5, 9)}-${digitsOnly.slice(9)}`);
    } else if (digitsOnly.length === 12 || digitsOnly.length === 13) {
      const inner10 = digitsOnly.length === 12 ? digitsOnly.slice(1, 11) : digitsOnly.slice(2, 12);
      ndcVariants.add(`${inner10.slice(0, 4)}-${inner10.slice(4, 8)}-${inner10.slice(8)}`);
      ndcVariants.add(`${inner10.slice(0, 5)}-${inner10.slice(5, 8)}-${inner10.slice(8)}`);
      ndcVariants.add(`${inner10.slice(0, 5)}-${inner10.slice(5, 9)}-${inner10.slice(9)}`);
    }
    const ndcSearchExpr = Array.from(ndcVariants)
      .map((v) => `packaging.package_ndc:"${v}"+product_ndc:"${v}"`)
      .join('+');

    const uaHeader = { 'User-Agent': 'MedicalZen/1.0 (https://medicalzen.in)' };
    const [fdaData, opfData, obfData, offData, upcData] = await Promise.all([
      digitsOnly.length >= 10
        ? fetchJsonWithTimeout(
            `https://api.fda.gov/drug/ndc.json?search=${encodeURIComponent(ndcSearchExpr).replace(/%2B/g, '+')}&limit=1`,
            {},
            3500
          )
        : Promise.resolve(null),
      fetchJsonWithTimeout(
        `https://world.openproductsfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json`,
        uaHeader,
        3500
      ),
      fetchJsonWithTimeout(
        `https://world.openbeautyfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json`,
        uaHeader,
        3500
      ),
      fetchJsonWithTimeout(
        `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(cleanBarcode)}.json`,
        uaHeader,
        3500
      ),
      fetchJsonWithTimeout(
        `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(cleanBarcode)}`,
        { 'User-Agent': 'MedicalZen/1.0', Accept: 'application/json' },
        3500
      ),
    ]);

    const fdaHit = fdaData?.results?.[0];
    if (fdaHit) {
      const activeIngs = Array.isArray(fdaHit.active_ingredients)
        ? fdaHit.active_ingredients
            .map((i: { name?: string; strength?: string }) => `${i.name}${i.strength ? ` (${i.strength})` : ''}`)
            .join(', ')
        : null;
      const payload = {
        source: 'openfda_ndc',
        brandName: fdaHit.brand_name || fdaHit.nonproprietary_name || null,
        name: fdaHit.brand_name || null,
        genericSalt: fdaHit.generic_name || activeIngs || null,
        strength: fdaHit.active_ingredients?.[0]?.strength || null,
        dosageForm: fdaHit.dosage_form ? String(fdaHit.dosage_form).toLowerCase() : null,
        manufacturer: fdaHit.labeler_name || null,
        brand: fdaHit.labeler_name || null,
        packSize: fdaHit.packaging?.[0]?.description || null,
        quantity: fdaHit.packaging?.[0]?.description || null,
        category: fdaHit.pharm_class?.[0] || fdaHit.product_type || null,
        imageUrl: null,
        attribution: 'Data from openFDA Drug NDC Directory',
      };
      barcodeCache.set(cleanBarcode, { source: 'openfda_ndc', payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }

    if (opfData?.status === 1 && opfData.product && (opfData.product.product_name || opfData.product.generic_name)) {
      const payload = {
        source: 'open_products_facts',
        brandName: opfData.product.product_name || opfData.product.generic_name || null,
        name: opfData.product.product_name || null,
        genericSalt: opfData.product.generic_name || opfData.product.ingredients_text || null,
        strength: null,
        dosageForm: null,
        manufacturer: opfData.product.brands || null,
        brand: opfData.product.brands || null,
        packSize: opfData.product.quantity || null,
        quantity: opfData.product.quantity || null,
        category: opfData.product.categories_tags?.[0]?.replace(/^en:/, '') || null,
        imageUrl: opfData.product.image_url || null,
        attribution: 'Data from Open Products Facts (ODbL)',
      };
      barcodeCache.set(cleanBarcode, { source: 'open_products_facts', payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }

    if (obfData?.status === 1 && obfData.product?.product_name) {
      const payload = {
        source: 'open_beauty_facts',
        brandName: obfData.product.product_name || null,
        name: obfData.product.product_name || null,
        genericSalt: obfData.product.generic_name || obfData.product.ingredients_text || null,
        strength: null,
        dosageForm: null,
        manufacturer: obfData.product.brands || null,
        brand: obfData.product.brands || null,
        packSize: obfData.product.quantity || null,
        quantity: obfData.product.quantity || null,
        category: 'Topical / Personal Care',
        imageUrl: obfData.product.image_url || null,
        attribution: 'Data from Open Beauty Facts (ODbL)',
      };
      barcodeCache.set(cleanBarcode, { source: 'open_beauty_facts', payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }

    if (offData?.status === 1 && offData.product?.product_name) {
      const payload = {
        source: 'open_food_facts',
        brandName: offData.product.product_name || null,
        name: offData.product.product_name || null,
        genericSalt: offData.product.generic_name || null,
        strength: null,
        dosageForm: null,
        manufacturer: offData.product.brands || null,
        brand: offData.product.brands || null,
        packSize: offData.product.quantity || null,
        quantity: offData.product.quantity || null,
        category: null,
        imageUrl: offData.product.image_url || null,
        attribution: 'Data from Open Food Facts (ODbL)',
      };
      barcodeCache.set(cleanBarcode, { source: 'open_food_facts', payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }

    const upcItem = upcData?.items?.[0];
    if (upcItem?.title) {
      const payload = {
        source: 'upcitemdb',
        brandName: upcItem.title || null,
        name: upcItem.title || null,
        genericSalt: null,
        strength: null,
        dosageForm: null,
        manufacturer: upcItem.brand || null,
        brand: upcItem.brand || null,
        packSize: upcItem.size || null,
        quantity: upcItem.size || null,
        category: upcItem.category || null,
        imageUrl: upcItem.images?.[0] || null,
        attribution: 'Data from UPCitemdb',
      };
      barcodeCache.set(cleanBarcode, { source: 'upcitemdb', payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
      return { found: true, ...payload };
    }

    // Gemini Search Grounding ONLY runs when a verified pharmacyId membership is present
    // and passes the per-pharmacy AI quota/cost gate.
    if (opts.allowAiSearch && opts.pharmacyId && process.env.GEMINI_API_KEY) {
      const gate = aiControls.checkAndConsume({
        pharmacyId: opts.pharmacyId,
        feature: 'barcode_search',
      });
      if (gate.allowed) {
        const prompt =
          `Search the web for exact retail barcode / EAN-13 / GTIN / UPC "${cleanBarcode}". ` +
          `Check if this exact barcode number corresponds to a real medicine, tablet, capsule, syrup, injection, medical product, or OTC health product (especially in India). ` +
          `Only set "found": true if search results clearly link this exact barcode "${cleanBarcode}" to a specific product name. Never guess or invent a product.\n\n` +
          `Respond with ONLY a single JSON object (no markdown):\n` +
          `{"found": boolean, "brandName": string|null, "genericSalt": string|null, "strength": string|null, "dosageForm": "tablet"|"capsule"|"syrup"|"injection"|"cream"|"drops"|"other"|null, "manufacturer": string|null, "packSize": string|null, "mrp": number|null}`;

        try {
          await catalogLoader();
          const ai = getGeminiClient();
          const searchRes = await Promise.race([
            ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: prompt,
              config: { tools: [{ googleSearch: {} }] },
            }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Search timeout')), 8000)),
          ]);

          const rawText = (searchRes.text ?? '').trim();
          aiControls.recordCompletion({
            pharmacyId: opts.pharmacyId,
            feature: 'barcode_search',
            inputTokens: estimateTokensFromChars(prompt.length),
            outputTokens: estimateTokensFromChars(rawText.length),
          });

          const jsonMatch = rawText.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
            if (parsed?.found === true && typeof parsed?.brandName === 'string' && parsed.brandName.trim()) {
              const refMatch = catalogService.matchBrand(parsed.brandName);
              const rec = refMatch?.record;
              const chunks = searchRes.candidates?.[0]?.groundingMetadata?.groundingChunks;
              const firstSource = chunks?.find(
                (c: { web?: { title?: string; uri?: string } }) => c?.web?.title || c?.web?.uri
              )?.web;
              const payload = {
                source: 'google_search_barcode',
                brandName: rec?.brandName || parsed.brandName.trim(),
                name: rec?.brandName || parsed.brandName.trim(),
                genericSalt: parsed.genericSalt || rec?.genericSalt || null,
                strength: parsed.strength || rec?.strength || null,
                dosageForm: parsed.dosageForm || rec?.dosageForm || null,
                manufacturer: parsed.manufacturer || rec?.manufacturer || null,
                brand: parsed.manufacturer || rec?.manufacturer || null,
                packSize: parsed.packSize || rec?.packSize || null,
                quantity: parsed.packSize || rec?.packSize || null,
                mrp: typeof parsed.mrp === 'number' && parsed.mrp > 0 ? parsed.mrp : rec?.mrp || null,
                category: rec?.category || 'Web Barcode Match',
                imageUrl: null,
                attribution: firstSource?.title
                  ? `Google Search (${firstSource.title})`
                  : 'Matched via Google Search',
              };
              barcodeCache.set(cleanBarcode, { source: 'google_search_barcode', payload, notFound: false, fetchedAt: now }, BARCODE_FOUND_TTL_MS, now);
              return { found: true, ...payload };
            }
          }
        } catch {
          aiControls.recordCompletion({
            pharmacyId: opts.pharmacyId,
            feature: 'barcode_search',
            inputTokens: estimateTokensFromChars(prompt.length),
            outputTokens: 0,
            errorCode: 'barcode_search_failed',
          });
        }
      }
    }

    barcodeCache.set(cleanBarcode, { source: 'none', notFound: true, fetchedAt: now }, BARCODE_NOT_FOUND_TTL_MS, now);
    return { found: false, notFound: true };
  };

  const barcodeLookup = deps.externalBarcodeLookup ?? defaultExternalBarcodeLookup;

  const app = express();
  app.disable('x-powered-by');
  // Single Cloud Run / AI Studio reverse proxy hop — never `true` to prevent X-Forwarded-For spoofing
  app.set('trust proxy', 1);
  app.use(securityHeadersMiddleware);

  // Strict CORS policy on all /api routes (no wildcard *)
  app.use('/api', createApiCorsMiddleware(allowedOrigins));

  // Minimal safe operational logging for API errors/401s/403s (never logs tokens, bodies, or PII)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.on('finish', () => {
      if (res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 429) {
        console.warn('API guard:', req.method, sanitizeLogRoute(req.path), res.statusCode);
      }
    });
    next();
  });

  // Per-route JSON body parsers (no global 10mb limit)
  const jsonSmall = express.json({ limit: '16kb' });
  const jsonAssist = express.json({ limit: '32kb' });
  const jsonInsights = express.json({ limit: '64kb' });
  const jsonAudio = express.json({ limit: '6mb' });
  const jsonPhoto = express.json({ limit: '10mb' });

  // -------------------------------------------------------------------------
  // 0. PUBLIC READ-ONLY: Safe health & frontend/backend Firebase alignment check
  //    Never returns API keys, secrets, tokens, or PII.
  // -------------------------------------------------------------------------
  app.get('/api/health', limiters.publicStatsIp, (_req, res) => {
    return res.json({
      ok: true,
      projectId: runtimeCfg.projectId,
      firestoreDatabaseId: runtimeCfg.firestoreDatabaseId,
    });
  });

  // -------------------------------------------------------------------------
  // 1. PUBLIC READ-ONLY: Aggregate index count/readiness (no PII/rows)
  // -------------------------------------------------------------------------
  app.get('/api/catalog/stats', limiters.publicStatsIp, async (_req, res, next) => {
    try {
      await catalogLoader();
      return res.json(catalogService.getStats());
    } catch (err) {
      return next(err);
    }
  });

  // -------------------------------------------------------------------------
  // 1B. AUTHENTICATED USER: Server-Verified Super Admin Status Check
  // -------------------------------------------------------------------------
  app.get(
    '/api/auth/platform-admin-status',
    limiters.authCheckIp,
    authMw.requireAuth,
    async (req, res, next) => {
      try {
        const identity = req.authContext!.identity;
        const isPlatformAdmin = await membershipResolver.isPlatformAdmin(identity, {
          bypassCache: true,
        });
        return res.json({
          isPlatformAdmin,
          role: isPlatformAdmin ? 'SUPER_ADMIN' : null,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 2. AUTHENTICATED USER: 253k Indian medicine reference index search/match
  // -------------------------------------------------------------------------
  app.get(
    '/api/catalog/search',
    limiters.authCheckIp,
    limiters.catalogSearchIp,
    authMw.requireAuth,
    limiters.catalogSearchUid,
    async (req, res, next) => {
      try {
        await catalogLoader();
        const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
        if (rawQ.length > 120) {
          return res.status(400).json({
            error: 'invalid-argument',
            message: 'Search query must be 120 characters or fewer.',
          });
        }
        const rawLimit = Number(req.query.limit ?? 20);
        const maxResults = Number.isFinite(rawLimit)
          ? Math.min(50, Math.max(1, Math.round(rawLimit)))
          : 20;
        const ranked = catalogService.searchRanked(rawQ, { limit: maxResults });
        const results = ranked.candidates.map((c) => ({
          ...c.record,
          score: c.score,
          matchConfidence: c.confidence,
          warnings: c.warnings,
        }));
        return res.json({
          totalIndexed: catalogService.getStats().totalCount,
          confidence: ranked.confidence,
          requiresConfirmation: ranked.requiresConfirmation,
          warnings: ranked.warnings,
          results,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  app.post(
    '/api/catalog/matchBrand',
    limiters.authCheckIp,
    limiters.catalogMatchIp,
    authMw.requireAuth,
    limiters.catalogMatchUid,
    jsonSmall,
    async (req, res, next) => {
      try {
        await catalogLoader();
        const body = (req.body || {}) as Record<string, unknown>;
        const brandName = typeof body.brandName === 'string' ? body.brandName.trim() : '';
        const strength = typeof body.strength === 'string' ? body.strength.trim().slice(0, 80) : null;
        const dosageForm = typeof body.dosageForm === 'string' ? body.dosageForm.trim().slice(0, 40) : null;
        const manufacturer =
          typeof body.manufacturer === 'string' ? body.manufacturer.trim().slice(0, 160) : null;

        if (brandName.length > 180) {
          return res.status(400).json({
            error: 'invalid-argument',
            message: 'Brand name must be 180 characters or fewer.',
          });
        }

        const totalIndexed = catalogService.getStats().totalCount;
        if (!brandName) {
          return res.json({
            matched: false,
            confidence: 'none',
            requiresConfirmation: true,
            warnings: ['Brand name is required'],
            candidates: [],
            totalIndexed,
          });
        }
        const hit = catalogService.matchBrand(brandName, {
          expectedStrength: strength,
          expectedDosageForm: dosageForm,
          expectedManufacturer: manufacturer,
        });
        if (!hit) {
          return res.json({
            matched: false,
            confidence: 'none',
            requiresConfirmation: true,
            warnings: ['No reliable match found in Indian medicine index'],
            candidates: [],
            totalIndexed,
          });
        }
        return res.json({
          matched: true,
          score: hit.score,
          confidence: hit.confidence,
          requiresConfirmation: hit.requiresConfirmation,
          warnings: hit.warnings,
          totalIndexed,
          record: hit.record,
          candidates: hit.candidates.map((c) => ({
            ...c.record,
            score: c.score,
            matchConfidence: c.confidence,
            warnings: c.warnings,
          })),
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 3. AUTHENTICATED USER (optional pharmacyId -> ACTIVE MEMBER for AI search)
  // -------------------------------------------------------------------------
  const handleBarcodeLookup = (stripHyphens: boolean) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const barcode = (req.body as { barcode?: unknown } | undefined)?.barcode;
      if (!barcode || typeof barcode !== 'string') {
        return res.status(400).json({ error: 'invalid-argument', message: 'Barcode is required' });
      }
      const cleanBarcode = (stripHyphens ? barcode.replace(/[\s-]/g, '') : barcode.replace(/\s+/g, '')).trim();
      if (!/^[0-9A-Za-z-]{4,32}$/.test(cleanBarcode)) {
        return res.status(400).json({ error: 'invalid-argument', message: 'Invalid barcode format' });
      }
      const verifiedPharmacyId = req.authContext?.pharmacyId ?? null;
      const result = await barcodeLookup(cleanBarcode, {
        allowAiSearch: Boolean(verifiedPharmacyId),
        pharmacyId: verifiedPharmacyId,
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  };

  app.post(
    '/api/lookupExternalBarcode',
    limiters.authCheckIp,
    limiters.barcodeIp,
    authMw.requireAuth,
    limiters.barcodeUid,
    jsonSmall,
    authMw.requireOptionalPharmacyMember,
    handleBarcodeLookup(false)
  );

  app.post(
    '/api/lookupBarcode',
    limiters.authCheckIp,
    limiters.barcodeIp,
    authMw.requireAuth,
    limiters.barcodeUid,
    jsonSmall,
    authMw.requireOptionalPharmacyMember,
    handleBarcodeLookup(true)
  );

  // -------------------------------------------------------------------------
  // 4. ACTIVE PHARMACY MEMBER: Gemini OCR, Catalogue Assist, Voice Transcribe
  // -------------------------------------------------------------------------
  app.post(
    '/api/identifyFromPhoto',
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.photoOcrUid,
    jsonPhoto,
    authMw.requirePharmacyMember,
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext!.pharmacyId!;
        const result = await aiRunners.identifyFromPhoto(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );

  app.post(
    '/api/ai/catalogue-assist',
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.catalogueAssistUid,
    jsonAssist,
    authMw.requirePharmacyMember,
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext!.pharmacyId!;
        const result = await aiRunners.catalogueAssist(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );

  app.post(
    '/api/ai/transcribe-search',
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.voiceTranscribeUid,
    jsonAudio,
    authMw.requirePharmacyMember,
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext!.pharmacyId!;
        const result = await aiRunners.transcribeSearch(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );

  // -------------------------------------------------------------------------
  // 5. PHARMACY OWNER / PLATFORM ADMIN: AI Insights, Usage Metrics, Controls
  // -------------------------------------------------------------------------
  app.post(
    '/api/ai/insights',
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.insightsUid,
    jsonInsights,
    authMw.requirePharmacyOwnerOrAdmin(false),
    async (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext!.pharmacyId!;
        const result = await aiRunners.insights(req.body, verifiedPharmacyId, aiControls);
        return res.status(result.status).json(result.body);
      } catch (err) {
        return next(err);
      }
    }
  );

  app.get(
    '/api/ai/usage',
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.aiUsageUid,
    authMw.requirePharmacyOwnerOrAdmin(false),
    (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext!.pharmacyId!;
        return res.json(aiControls.getUsageSummary(verifiedPharmacyId));
      } catch (err) {
        return next(err);
      }
    }
  );

  // Always bypass membership/admin cache for policy/quota mutations
  app.post(
    '/api/ai/controls',
    limiters.authCheckIp,
    authMw.requireAuth,
    limiters.aiControlsUid,
    jsonSmall,
    authMw.requirePharmacyOwnerOrAdmin(true),
    (req, res, next) => {
      try {
        const verifiedPharmacyId = req.authContext!.pharmacyId!;
        const rawBody = (req.body || {}) as Record<string, unknown>;
        const { pharmacyId: _ignored, ...patch } = rawBody;
        const parsedPatch = AiControlPatchSchema.safeParse(patch);
        if (!parsedPatch.success) {
          return res.status(400).json({
            error: 'invalid-argument',
            message: 'Invalid AI quota or feature toggle values.',
          });
        }
        const updated = aiControls.updateControls(verifiedPharmacyId, parsedPatch.data);
        return res.json(updated);
      } catch (err) {
        return next(err);
      }
    }
  );

  // JSON 404 for unknown /api/* paths (must precede SPA fallback)
  app.use('/api', apiNotFoundHandler);

  const finalizeErrorHandlers = () => {
    app.use(sanitizedErrorHandler);
  };

  return { app, barcodeCache, finalizeErrorHandlers };
}
