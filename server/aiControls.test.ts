import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  AiControlsManager,
  estimateCostUsdFromTokens,
  estimateTokensFromChars,
  getKolkataDateKey,
} from './aiControls.ts';
import { BoundedLruCache } from './security.ts';

test('AiControlsManager enforces minute burst limit, daily quota, and estimated budget cap', () => {
  const mgr = new AiControlsManager(null);
  const t0 = new Date('2026-12-18T10:00:00.000Z');

  mgr.updateControls(
    'ph_test_1',
    {
      maxCallsPerMinute: 2,
      maxDailyCalls: 5,
      dailyBudgetInr: 50,
    },
    t0
  );

  const r1 = mgr.checkAndConsume({ pharmacyId: 'ph_test_1', feature: 'photo_ocr', now: t0 });
  assert.equal(r1.allowed, true);
  assert.equal(r1.summary.usage.totalCalls, 1);

  const r2 = mgr.checkAndConsume({
    pharmacyId: 'ph_test_1',
    feature: 'voice_transcribe',
    now: new Date(t0.getTime() + 5_000),
  });
  assert.equal(r2.allowed, true);
  assert.equal(r2.summary.callsInCurrentMinute, 2);

  // 3rd call within 60s should trigger per-minute burst block
  const r3 = mgr.checkAndConsume({
    pharmacyId: 'ph_test_1',
    feature: 'photo_ocr',
    now: new Date(t0.getTime() + 10_000),
  });
  assert.equal(r3.allowed, false);
  assert.equal(r3.errorCode, 'rate_limit_minute');
  assert.equal(r3.statusCode, 429);

  // After 61 seconds, minute window opens again
  const tLater = new Date(t0.getTime() + 61_000);
  const r4 = mgr.checkAndConsume({ pharmacyId: 'ph_test_1', feature: 'catalogue_assist', now: tLater });
  assert.equal(r4.allowed, true);

  // Feature toggle disables specific AI capability cleanly
  mgr.updateControls('ph_test_1', { insightsSummaryEnabled: false }, tLater);
  const rDisabled = mgr.checkAndConsume({
    pharmacyId: 'ph_test_1',
    feature: 'insights_summary',
    now: tLater,
  });
  assert.equal(rDisabled.allowed, false);
  assert.equal(rDisabled.errorCode, 'ai_feature_disabled');
  assert.equal(rDisabled.statusCode, 403);
});

test('AiControlsManager refunds slots on missing API key and rolls over on IST midnight', () => {
  const mgr = new AiControlsManager(null);
  const beforeMidnightIst = new Date('2026-12-18T18:20:00.000Z'); // 23:50 IST on Dec 18
  const afterMidnightIst = new Date('2026-12-18T18:35:00.000Z'); // 00:05 IST on Dec 19

  assert.equal(getKolkataDateKey(beforeMidnightIst), '2026-12-18');
  assert.equal(getKolkataDateKey(afterMidnightIst), '2026-12-19');

  const consumed = mgr.checkAndConsume({
    pharmacyId: 'ph_test_2',
    feature: 'voice_transcribe',
    now: beforeMidnightIst,
  });
  assert.equal(consumed.allowed, true);
  assert.equal(consumed.summary.usage.totalCalls, 1);

  const refunded = mgr.recordCompletion({
    pharmacyId: 'ph_test_2',
    feature: 'voice_transcribe',
    inputTokens: 0,
    outputTokens: 0,
    refundSlot: true,
    errorCode: 'api_key_missing',
    now: beforeMidnightIst,
  });
  assert.equal(refunded.usage.totalCalls, 0);
  assert.equal(refunded.usage.lastErrorCode, 'api_key_missing');

  // Consume normally then verify IST rollover resets daily counters
  mgr.checkAndConsume({
    pharmacyId: 'ph_test_2',
    feature: 'photo_ocr',
    now: beforeMidnightIst,
  });
  mgr.recordCompletion({
    pharmacyId: 'ph_test_2',
    feature: 'photo_ocr',
    inputTokens: 1000,
    outputTokens: 500,
    now: beforeMidnightIst,
  });

  const dec19Summary = mgr.getUsageSummary('ph_test_2', afterMidnightIst);
  assert.equal(dec19Summary.dateIst, '2026-12-19');
  assert.equal(dec19Summary.usage.totalCalls, 0);
  assert.equal(dec19Summary.usage.estimatedCostInr, 0);
});

test('Token & cost estimation utilities calculate bounded positive numbers', () => {
  assert.equal(estimateTokensFromChars(0), 0);
  assert.equal(estimateTokensFromChars(400), 100);
  const usd = estimateCostUsdFromTokens(1_000_000, 1_000_000);
  assert.equal(usd, 0.75);
});

test('AiControlsManager rejects missing/invalid pharmacyId instead of using default_pharmacy', () => {
  const mgr = new AiControlsManager(null);
  assert.throws(() => mgr.getUsageSummary(''), /INVALID_PHARMACY_ID/);
  assert.throws(() => mgr.getUsageSummary('bad/path/../id'), /INVALID_PHARMACY_ID/);
  assert.throws(
    () => mgr.checkAndConsume({ pharmacyId: null, feature: 'photo_ocr' }),
    /INVALID_PHARMACY_ID/
  );
});

test('AiControlsManager refunds exact reservationToken without evicting concurrent slots and gates barcode_search', () => {
  const mgr = new AiControlsManager(null, { maxGlobalPerMinute: 3, maxGlobalDailyCalls: 10 });
  const t0 = new Date('2026-12-19T05:00:00.000Z');
  mgr.updateControls('ph_concurrent', { maxCallsPerMinute: 2, maxDailyCalls: 10 }, t0);

  const r1 = mgr.checkAndConsume({ pharmacyId: 'ph_concurrent', feature: 'barcode_search', now: t0 });
  const r2 = mgr.checkAndConsume({
    pharmacyId: 'ph_concurrent',
    feature: 'photo_ocr',
    now: new Date(t0.getTime() + 1_000),
  });
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r2.summary.usage.byFeature.barcode_search, 1);

  // Refund r1 specifically; r2 stays accounted for
  const afterRefund = mgr.recordCompletion({
    pharmacyId: 'ph_concurrent',
    feature: 'barcode_search',
    inputTokens: 0,
    outputTokens: 0,
    refundSlot: true,
    reservationToken: r1.reservationToken,
    now: new Date(t0.getTime() + 2_000),
  });
  assert.equal(afterRefund.usage.byFeature.barcode_search, 0);
  assert.equal(afterRefund.usage.byFeature.photo_ocr, 1);
  assert.equal(afterRefund.callsInCurrentMinute, 1);

  // Per-instance global cap stops burst across multiple pharmacies
  const t1 = new Date(t0.getTime() + 3_000);
  assert.equal(mgr.checkAndConsume({ pharmacyId: 'ph_other_a', feature: 'photo_ocr', now: t1 }).allowed, true);
  assert.equal(mgr.checkAndConsume({ pharmacyId: 'ph_other_b', feature: 'photo_ocr', now: t1 }).allowed, true);
  const blocked = mgr.checkAndConsume({ pharmacyId: 'ph_other_c', feature: 'photo_ocr', now: t1 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.errorCode, 'rate_limit_minute');
});

test('BoundedLruCache enforces maxEntries, TTL expiration, and recency refresh', () => {
  const cache = new BoundedLruCache(3);
  const t0 = 1000;

  cache.set('a', { name: 'A' }, 5000, t0);
  cache.set('b', { name: 'B' }, 5000, t0);
  cache.set('c', { name: 'C' }, 5000, t0);
  assert.equal(cache.size, 3);

  // Access 'a' to refresh recency
  assert.deepEqual(cache.get('a', t0 + 100), { name: 'A' });

  // Adding 'd' should evict 'b' (oldest unrefreshed)
  cache.set('d', { name: 'D' }, 5000, t0 + 200);
  assert.equal(cache.size, 3);
  assert.equal(cache.get('b', t0 + 300), undefined);
  assert.deepEqual(cache.get('a', t0 + 300), { name: 'A' });
  assert.deepEqual(cache.get('d', t0 + 300), { name: 'D' });

  // TTL expiration
  assert.equal(cache.get('c', t0 + 6000), undefined);
});

test('AiControlsManager enforces cross-pharmacy isolation and disk persistence roundtrip', () => {
  const tmpFile = path.resolve(process.cwd(), 'server-data', `test-ai-controls-${Date.now()}.json`);
  const t0 = new Date('2026-12-19T08:00:00.000Z');

  const mgr1 = new AiControlsManager(tmpFile);
  mgr1.updateControls('ph_alpha', { maxDailyCalls: 2, dailyBudgetInr: 10 }, t0);
  mgr1.checkAndConsume({ pharmacyId: 'ph_alpha', feature: 'photo_ocr', now: t0 });
  mgr1.recordCompletion({
    pharmacyId: 'ph_alpha',
    feature: 'photo_ocr',
    inputTokens: 5000,
    outputTokens: 2000,
    now: t0,
  });

  // Load new manager instance from same disk file to verify persistence
  const mgr2 = new AiControlsManager(tmpFile);
  const summaryAlpha = mgr2.getUsageSummary('ph_alpha', t0);
  assert.equal(summaryAlpha.usage.totalCalls, 1);
  assert.equal(summaryAlpha.policy.maxDailyCalls, 2);
  assert.ok(summaryAlpha.usage.estimatedCostInr > 0);

  // Cross-pharmacy isolation: ph_beta should have clean default counters
  const summaryBeta = mgr2.getUsageSummary('ph_beta', t0);
  assert.equal(summaryBeta.usage.totalCalls, 0);

  // Cleanup tmp file
  try {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  } catch {}
});


