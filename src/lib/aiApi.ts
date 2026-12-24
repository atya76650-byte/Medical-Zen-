import type { BusinessInsightsReport } from '../domain/inventoryIntelligence.ts';
import type { IndexedMedicineHit } from '../services/medicineCatalogService.ts';
import { apiFetch } from './apiClient.ts';

export interface AiPolicySnapshot {
  photoOcrEnabled: boolean;
  catalogueAssistEnabled: boolean;
  voiceTranscribeEnabled: boolean;
  insightsSummaryEnabled: boolean;
  maxCallsPerMinute: number;
  maxDailyCalls: number;
  dailyBudgetInr: number;
}

export interface AiUsageSummaryDto {
  pharmacyId: string;
  dateIst: string;
  policy: AiPolicySnapshot;
  usage: {
    dateIst: string;
    totalCalls: number;
    byFeature: {
      photo_ocr: number;
      catalogue_assist: number;
      voice_transcribe: number;
      insights_summary: number;
    };
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
    estimatedCostUsd: number;
    estimatedCostInr: number;
    blockedCalls: number;
    lastErrorCode: string | null;
    lastCallAt: string | null;
  };
  remainingDailyCalls: number;
  remainingDailyBudgetInr: number;
  callsInCurrentMinute: number;
  apiKeyConfigured: boolean;
}

export interface CatalogueAssistResponse {
  aiUsed: boolean;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  requiresConfirmation: boolean;
  safetyNotice: string;
  missingFields: string[];
  uncertainFields: Array<{ field: string; reason: string }>;
  suggestedEnrichment: {
    brandName?: string | null;
    genericName?: string | null;
    strength?: string | null;
    dosageForm?: string | null;
    manufacturer?: string | null;
    packSize?: string | null;
    mrpRupees?: number | null;
    hsnCode?: string | null;
  } | null;
  candidates: IndexedMedicineHit[];
  notes: string;
  usage?: AiUsageSummaryDto;
}

export interface VoiceTranscribeResponse {
  transcript: string;
  suggestedQuery: string;
  detectedLanguage: 'en-IN' | 'hi-IN' | 'mixed';
  requiresConfirmation: boolean;
  safetyNotice: string;
  usage?: AiUsageSummaryDto;
}

export interface AiInsightsResponse {
  aiUsed: boolean;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  headline?: string;
  bullets?: string[];
  narrative: string;
  uncertaintyDisclaimer: string;
  usage?: AiUsageSummaryDto;
}

export async function runCatalogueAssistApi(params: {
  pharmacyId?: string | null;
  name?: string;
  genericName?: string;
  strength?: string;
  dosageForm?: string;
  manufacturer?: string;
  packSize?: string;
  hsnCode?: string;
  mrpRupees?: number | null;
  barcode?: string;
  packConfigConfirmed?: boolean;
}): Promise<CatalogueAssistResponse> {
  const res = await apiFetch('/api/ai/catalogue-assist', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.message || 'Catalogue assist failed');
  }
  return data as CatalogueAssistResponse;
}

export async function transcribeVoiceSearchApi(params: {
  pharmacyId?: string | null;
  audioBase64: string;
  mimeType: string;
  languageHint?: 'auto' | 'en-IN' | 'hi-IN';
}): Promise<VoiceTranscribeResponse> {
  const res = await apiFetch('/api/ai/transcribe-search', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.message || 'Voice transcription unavailable');
  }
  return data as VoiceTranscribeResponse;
}

export async function summarizeInsightsWithAiApi(params: {
  pharmacyId?: string | null;
  language: 'en' | 'hi';
  payload: BusinessInsightsReport['sanitizedAiPayload'];
}): Promise<AiInsightsResponse> {
  const res = await apiFetch('/api/ai/insights', {
    method: 'POST',
    body: JSON.stringify({
      pharmacyId: params.pharmacyId,
      language: params.language,
      ...params.payload,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.message || 'AI insights summary unavailable');
  }
  return data as AiInsightsResponse;
}

export async function fetchAiUsageApi(pharmacyId?: string | null): Promise<AiUsageSummaryDto> {
  const qs = pharmacyId ? `?pharmacyId=${encodeURIComponent(pharmacyId)}` : '';
  const res = await apiFetch(`/api/ai/usage${qs}`);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.message || 'Could not fetch AI usage metrics');
  }
  return (await res.json()) as AiUsageSummaryDto;
}

export async function updateAiControlsApi(
  pharmacyId: string | null | undefined,
  patch: Partial<AiPolicySnapshot>
): Promise<AiUsageSummaryDto> {
  const res = await apiFetch('/api/ai/controls', {
    method: 'POST',
    body: JSON.stringify({ pharmacyId, ...patch }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.message || 'Could not update AI controls');
  }
  return data as AiUsageSummaryDto;
}
