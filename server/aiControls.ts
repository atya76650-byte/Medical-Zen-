import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export type AiFeatureKey =
  | 'photo_ocr'
  | 'catalogue_assist'
  | 'voice_transcribe'
  | 'insights_summary'
  | 'barcode_search';

export interface AiFeatureToggles {
  photoOcrEnabled: boolean;
  catalogueAssistEnabled: boolean;
  voiceTranscribeEnabled: boolean;
  insightsSummaryEnabled: boolean;
}

export interface AiControlPolicy extends AiFeatureToggles {
  maxCallsPerMinute: number;
  maxDailyCalls: number;
  dailyBudgetInr: number;
}

export interface AiUsageCounters {
  dateIst: string;
  totalCalls: number;
  byFeature: Record<AiFeatureKey, number>;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
  estimatedCostInr: number;
  blockedCalls: number;
  lastErrorCode: string | null;
  lastCallAt: string | null;
}

export interface PharmacyAiState {
  policy: AiControlPolicy;
  usage: AiUsageCounters;
}

export interface AiUsageSummary {
  pharmacyId: string;
  dateIst: string;
  policy: AiControlPolicy;
  usage: AiUsageCounters;
  remainingDailyCalls: number;
  remainingDailyBudgetInr: number;
  callsInCurrentMinute: number;
  apiKeyConfigured: boolean;
}

export const DEFAULT_AI_POLICY: AiControlPolicy = {
  photoOcrEnabled: true,
  catalogueAssistEnabled: true,
  voiceTranscribeEnabled: true,
  insightsSummaryEnabled: true,
  maxCallsPerMinute: 12,
  maxDailyCalls: 120,
  dailyBudgetInr: 75,
};

export const AiControlPatchSchema = z.object({
  photoOcrEnabled: z.boolean().optional(),
  catalogueAssistEnabled: z.boolean().optional(),
  voiceTranscribeEnabled: z.boolean().optional(),
  insightsSummaryEnabled: z.boolean().optional(),
  maxCallsPerMinute: z.number().int().min(1).max(60).optional(),
  maxDailyCalls: z.number().int().min(1).max(2000).optional(),
  dailyBudgetInr: z.number().min(1).max(10000).optional(),
});

export type AiControlPatch = z.infer<typeof AiControlPatchSchema>;

// Conservative cost model per call/token estimate for gemini-4-hydrogen / gemini-3.5-transcribe
// Marked explicitly as estimated telemetry; never an official billing invoice.
const USD_TO_INR_ESTIMATE = 85;
const INPUT_USD_PER_1M = 0.15;
const OUTPUT_USD_PER_1M = 0.60;

export function getKolkataDateKey(now: Date = new Date()): string {
  const istMs = now.getTime() + 5.5 * 3600 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / 4));
}

export function estimateCostUsdFromTokens(inputTokens: number, outputTokens: number): number {
  const usd =
    (Math.max(0, inputTokens) / 1_000_000) * INPUT_USD_PER_1M +
    (Math.max(0, outputTokens) / 1_000_000) * OUTPUT_USD_PER_1M;
  return Number(usd.toFixed(6));
}

function createEmptyCounters(dateIst: string): AiUsageCounters {
  return {
    dateIst,
    totalCalls: 0,
    byFeature: {
      photo_ocr: 0,
      catalogue_assist: 0,
      voice_transcribe: 0,
      insights_summary: 0,
      barcode_search: 0,
    },
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    estimatedCostUsd: 0,
    estimatedCostInr: 0,
    blockedCalls: 0,
    lastErrorCode: null,
    lastCallAt: null,
  };
}

function isFeatureEnabled(policy: AiControlPolicy, feature: AiFeatureKey): boolean {
  switch (feature) {
    case 'photo_ocr':
      return policy.photoOcrEnabled;
    case 'catalogue_assist':
      return policy.catalogueAssistEnabled;
    case 'voice_transcribe':
      return policy.voiceTranscribeEnabled;
    case 'insights_summary':
      return policy.insightsSummaryEnabled;
    case 'barcode_search':
      return policy.catalogueAssistEnabled;
  }
}

export interface CheckAndConsumeResult {
  allowed: boolean;
  statusCode?: number;
  errorCode?:
    | 'ai_feature_disabled'
    | 'rate_limit_minute'
    | 'daily_quota_exceeded'
    | 'daily_budget_exceeded';
  message?: string;
  reservationToken?: string;
  summary: AiUsageSummary;
}

interface MinuteWindowEntry {
  token: string;
  ts: number;
}

/**
 * Per-pharmacy AI feature policy & usage tracker.
 *
 * IMPORTANT: Persistence uses process memory plus an optional local JSON file.
 * In multi-instance Cloud Run deployments this acts as TEMPORARY PER-INSTANCE
 * quota enforcement only — NOT a globally consistent distributed quota store.
 */
export class AiControlsManager {
  private readonly storePath: string | null;
  private readonly stateByPharmacy = new Map<string, PharmacyAiState>();
  private readonly minuteWindowByPharmacy = new Map<string, MinuteWindowEntry[]>();
  private readonly globalMinuteWindow: number[] = [];
  private globalDailyDateIst = getKolkataDateKey();
  private globalDailyCalls = 0;
  private readonly maxGlobalPerMinute: number;
  private readonly maxGlobalDailyCalls: number;
  private tokenSeq = 0;

  constructor(
    storePath: string | null = path.resolve(process.cwd(), 'server-data', 'ai-controls.json'),
    options?: { maxGlobalPerMinute?: number; maxGlobalDailyCalls?: number }
  ) {
    this.storePath = storePath;
    this.maxGlobalPerMinute = Math.max(1, options?.maxGlobalPerMinute ?? 120);
    this.maxGlobalDailyCalls = Math.max(1, options?.maxGlobalDailyCalls ?? 2000);
    this.loadFromDisk();
  }

  private normalizePharmacyId(pharmacyId?: string | null): string {
    const clean = (pharmacyId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(clean)) {
      throw new Error('INVALID_PHARMACY_ID');
    }
    return clean;
  }

  private loadFromDisk(): void {
    if (!this.storePath) return;
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, PharmacyAiState>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [key, val] of Object.entries(parsed)) {
        if (val?.policy && val?.usage) {
          this.stateByPharmacy.set(key, {
            policy: { ...DEFAULT_AI_POLICY, ...val.policy },
            usage: {
              ...createEmptyCounters(val.usage.dateIst || getKolkataDateKey()),
              ...val.usage,
              byFeature: {
                photo_ocr: val.usage.byFeature?.photo_ocr || 0,
                catalogue_assist: val.usage.byFeature?.catalogue_assist || 0,
                voice_transcribe: val.usage.byFeature?.voice_transcribe || 0,
                insights_summary: val.usage.byFeature?.insights_summary || 0,
                barcode_search: val.usage.byFeature?.barcode_search || 0,
              },
            },
          });
        }
      }
    } catch {
      // Non-fatal: fallback to clean in-memory state
    }
  }

  private persistToDisk(): void {
    if (!this.storePath) return;
    try {
      const dir = path.dirname(this.storePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const serializable: Record<string, PharmacyAiState> = {};
      for (const [k, v] of this.stateByPharmacy.entries()) {
        serializable[k] = v;
      }
      const tempPath = `${this.storePath}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(serializable, null, 2), 'utf8');
      fs.renameSync(tempPath, this.storePath);
    } catch {
      // Non-fatal if container FS disallows write
    }
  }

  private getOrCreateState(pharmacyId?: string | null, now: Date = new Date()): PharmacyAiState {
    const key = this.normalizePharmacyId(pharmacyId);
    const todayIst = getKolkataDateKey(now);
    let existing = this.stateByPharmacy.get(key);
    if (!existing) {
      existing = {
        policy: { ...DEFAULT_AI_POLICY },
        usage: createEmptyCounters(todayIst),
      };
      this.stateByPharmacy.set(key, existing);
    } else if (existing.usage.dateIst !== todayIst) {
      // Roll over counters on IST midnight while preserving Owner policy
      existing.usage = createEmptyCounters(todayIst);
      this.persistToDisk();
    }
    return existing;
  }

  private pruneMinuteWindow(key: string, nowMs: number): MinuteWindowEntry[] {
    const arr = this.minuteWindowByPharmacy.get(key) || [];
    const active = arr.filter((entry) => nowMs - entry.ts < 60_000);
    this.minuteWindowByPharmacy.set(key, active);
    return active;
  }

  private pruneGlobalWindow(nowMs: number, todayIst: string): void {
    if (this.globalDailyDateIst !== todayIst) {
      this.globalDailyDateIst = todayIst;
      this.globalDailyCalls = 0;
    }
    const cutoff = nowMs - 60_000;
    while (this.globalMinuteWindow.length > 0 && this.globalMinuteWindow[0] <= cutoff) {
      this.globalMinuteWindow.shift();
    }
  }

  public getUsageSummary(
    pharmacyId?: string | null,
    now: Date = new Date(),
    apiKeyConfigured: boolean = Boolean(process.env.GEMINI_API_KEY)
  ): AiUsageSummary {
    const key = this.normalizePharmacyId(pharmacyId);
    const state = this.getOrCreateState(key, now);
    const recent = this.pruneMinuteWindow(key, now.getTime());
    return {
      pharmacyId: key,
      dateIst: state.usage.dateIst,
      policy: { ...state.policy },
      usage: {
        ...state.usage,
        byFeature: { ...state.usage.byFeature },
      },
      remainingDailyCalls: Math.max(0, state.policy.maxDailyCalls - state.usage.totalCalls),
      remainingDailyBudgetInr: Math.max(
        0,
        Number((state.policy.dailyBudgetInr - state.usage.estimatedCostInr).toFixed(4))
      ),
      callsInCurrentMinute: recent.length,
      apiKeyConfigured,
    };
  }

  public updateControls(
    pharmacyId: string | null | undefined,
    patch: AiControlPatch,
    now: Date = new Date()
  ): AiUsageSummary {
    const validated = AiControlPatchSchema.parse(patch);
    const state = this.getOrCreateState(pharmacyId, now);
    state.policy = {
      ...state.policy,
      ...validated,
    };
    this.persistToDisk();
    return this.getUsageSummary(pharmacyId, now);
  }

  public checkAndConsume(params: {
    pharmacyId?: string | null;
    feature: AiFeatureKey;
    now?: Date;
  }): CheckAndConsumeResult {
    const now = params.now ?? new Date();
    const nowMs = now.getTime();
    const key = this.normalizePharmacyId(params.pharmacyId);
    const state = this.getOrCreateState(key, now);
    const recent = this.pruneMinuteWindow(key, nowMs);

    if (!isFeatureEnabled(state.policy, params.feature)) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = 'ai_feature_disabled';
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 403,
        errorCode: 'ai_feature_disabled',
        message: `AI feature "${params.feature}" is currently disabled in Pharmacy Settings.`,
        summary: this.getUsageSummary(key, now),
      };
    }

    if (recent.length >= state.policy.maxCallsPerMinute) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = 'rate_limit_minute';
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'rate_limit_minute',
        message: `AI rate limit reached (${state.policy.maxCallsPerMinute} calls/minute). Using standard search/rules until cooldown resets.`,
        summary: this.getUsageSummary(key, now),
      };
    }

    if (state.usage.totalCalls >= state.policy.maxDailyCalls) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = 'daily_quota_exceeded';
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'daily_quota_exceeded',
        message: `Daily AI call limit of ${state.policy.maxDailyCalls} calls reached. Standard search and reports continue to work normally.`,
        summary: this.getUsageSummary(key, now),
      };
    }

    if (state.usage.estimatedCostInr >= state.policy.dailyBudgetInr) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = 'daily_budget_exceeded';
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'daily_budget_exceeded',
        message: `Daily AI estimated cost cap (₹${state.policy.dailyBudgetInr.toFixed(2)}) reached.`,
        summary: this.getUsageSummary(key, now),
      };
    }

    const todayIst = getKolkataDateKey(now);
    this.pruneGlobalWindow(nowMs, todayIst);
    if (this.globalMinuteWindow.length >= this.maxGlobalPerMinute) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = 'rate_limit_minute';
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'rate_limit_minute',
        message: 'AI service is temporarily busy. Please try again in a moment.',
        summary: this.getUsageSummary(key, now),
      };
    }

    if (this.globalDailyCalls >= this.maxGlobalDailyCalls) {
      state.usage.blockedCalls += 1;
      state.usage.lastErrorCode = 'daily_quota_exceeded';
      this.persistToDisk();
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'daily_quota_exceeded',
        message: 'Daily AI service safety cap reached for this instance. Standard search and reports continue normally.',
        summary: this.getUsageSummary(key, now),
      };
    }

    this.tokenSeq += 1;
    const reservationToken = `${key}_${nowMs}_${this.tokenSeq}`;
    recent.push({ token: reservationToken, ts: nowMs });
    this.minuteWindowByPharmacy.set(key, recent);
    this.globalMinuteWindow.push(nowMs);
    this.globalDailyCalls += 1;
    state.usage.totalCalls += 1;
    state.usage.byFeature[params.feature] = (state.usage.byFeature[params.feature] || 0) + 1;
    state.usage.lastCallAt = now.toISOString();
    state.usage.lastErrorCode = null;
    this.persistToDisk();

    return {
      allowed: true,
      reservationToken,
      summary: this.getUsageSummary(key, now),
    };
  }

  public recordCompletion(params: {
    pharmacyId?: string | null;
    feature: AiFeatureKey;
    inputTokens: number;
    outputTokens: number;
    errorCode?: string | null;
    refundSlot?: boolean;
    reservationToken?: string;
    now?: Date;
  }): AiUsageSummary {
    const now = params.now ?? new Date();
    const key = this.normalizePharmacyId(params.pharmacyId);
    const state = this.getOrCreateState(key, now);

    if (params.refundSlot) {
      state.usage.totalCalls = Math.max(0, state.usage.totalCalls - 1);
      state.usage.byFeature[params.feature] = Math.max(
        0,
        (state.usage.byFeature[params.feature] || 0) - 1
      );
      this.globalDailyCalls = Math.max(0, this.globalDailyCalls - 1);

      const recent = this.minuteWindowByPharmacy.get(key) || [];
      let removedTs: number | undefined;
      if (params.reservationToken) {
        const idx = recent.findIndex((entry) => entry.token === params.reservationToken);
        if (idx >= 0) {
          removedTs = recent.splice(idx, 1)[0]?.ts;
        }
      } else if (recent.length > 0) {
        removedTs = recent.pop()?.ts;
      }
      this.minuteWindowByPharmacy.set(key, recent);

      if (removedTs !== undefined) {
        const globalIdx = this.globalMinuteWindow.indexOf(removedTs);
        if (globalIdx >= 0) {
          this.globalMinuteWindow.splice(globalIdx, 1);
        }
      }
    } else {
      const inTok = Math.max(0, Math.round(params.inputTokens));
      const outTok = Math.max(0, Math.round(params.outputTokens));
      const addUsd = estimateCostUsdFromTokens(inTok, outTok);
      const addInr = Number((addUsd * USD_TO_INR_ESTIMATE).toFixed(4));
      state.usage.estimatedInputTokens += inTok;
      state.usage.estimatedOutputTokens += outTok;
      state.usage.estimatedCostUsd = Number((state.usage.estimatedCostUsd + addUsd).toFixed(6));
      state.usage.estimatedCostInr = Number((state.usage.estimatedCostInr + addInr).toFixed(4));
    }

    if (params.errorCode) {
      state.usage.lastErrorCode = params.errorCode;
    }

    this.persistToDisk();
    return this.getUsageSummary(key, now);
  }
}

export const aiControlsManager = new AiControlsManager();
