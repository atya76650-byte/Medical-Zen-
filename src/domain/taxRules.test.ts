import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TAX_CLASSIFICATION_RULES,
  isRuleEffectiveOnDate,
  validateTaxClassificationRule,
  resolveApplicableTaxRule,
  computeGstTaxSplit,
} from './taxRules.ts';
import type { TaxClassificationRule } from '../types/pharmacy.ts';

test('Tax Rules: isRuleEffectiveOnDate enforces inclusive effectiveFrom/effectiveTo IST bounds', () => {
  const rule = { effectiveFrom: '2026-04-01', effectiveTo: '2026-09-30' };
  assert.equal(isRuleEffectiveOnDate(rule, '2026-03-31'), false);
  assert.equal(isRuleEffectiveOnDate(rule, '2026-04-01'), true);
  assert.equal(isRuleEffectiveOnDate(rule, '2026-07-15'), true);
  assert.equal(isRuleEffectiveOnDate(rule, '2026-09-30'), true);
  assert.equal(isRuleEffectiveOnDate(rule, '2026-10-01'), false);

  const openEnded = { effectiveFrom: '2026-04-01', effectiveTo: null };
  assert.equal(isRuleEffectiveOnDate(openEnded, '2026-03-31'), false);
  assert.equal(isRuleEffectiveOnDate(openEnded, '2030-01-01'), true);
});

test('Tax Rules: validateTaxClassificationRule validates HSN, dates, and non-taxable 0% rule', () => {
  assert.deepEqual(
    validateTaxClassificationRule({
      name: 'Standard Pharma 12%',
      hsnCode: '3004',
      taxCategory: 'taxable',
      gstPercent: 12,
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
    }),
    { valid: true, error: null }
  );

  // Non-numeric / short HSN rejected
  const badHsn = validateTaxClassificationRule({
    name: 'Invalid HSN',
    hsnCode: '30',
    taxCategory: 'taxable',
    gstPercent: 12,
    effectiveFrom: '2026-04-01',
  });
  assert.equal(badHsn.valid, false);
  assert.match(badHsn.error || '', /4 to 8 numeric digits/);

  // effectiveTo < effectiveFrom rejected
  const badRange = validateTaxClassificationRule({
    name: 'Bad Dates',
    hsnCode: '3004',
    taxCategory: 'taxable',
    gstPercent: 12,
    effectiveFrom: '2026-05-01',
    effectiveTo: '2026-04-01',
  });
  assert.equal(badRange.valid, false);
  assert.match(badRange.error || '', /cannot precede/);

  // Non-taxable with non-zero GST rejected
  const badExempt = validateTaxClassificationRule({
    name: 'Exempt With Tax',
    hsnCode: '300290',
    taxCategory: 'exempt',
    gstPercent: 5,
    effectiveFrom: '2026-04-01',
  });
  assert.equal(badExempt.valid, false);
  assert.match(badExempt.error || '', /0% GST/);
});

test('Tax Rules: resolveApplicableTaxRule honors HSN prefix priority and effective date transitions', () => {
  const customRules: TaxClassificationRule[] = [
    {
      ruleId: 'old_3004_12',
      name: 'Old 3004 Rate (12%)',
      hsnCode: '3004',
      taxCategory: 'taxable',
      gstPercent: 12,
      effectiveFrom: '2020-04-01',
      effectiveTo: '2026-03-31',
      isDefault: true,
    },
    {
      ruleId: 'new_3004_5',
      name: 'Revised 3004 Rate (5%)',
      hsnCode: '3004',
      taxCategory: 'taxable',
      gstPercent: 5,
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
      isDefault: true,
    },
    {
      ruleId: 'specific_insulin_exempt',
      name: 'Notified Insulin Exempt',
      hsnCode: '300431',
      taxCategory: 'exempt',
      gstPercent: 0,
      effectiveFrom: '2026-04-01',
      effectiveTo: null,
      isDefault: false,
    },
  ];

  // Before changeover (2026-03-31) -> matches old 12% rule
  const pre = resolveApplicableTaxRule({
    lineHsnCode: '30049099',
    rules: customRules,
    referenceDateIst: '2026-03-31',
  });
  assert.equal(pre.matchedRuleId, 'old_3004_12');
  assert.equal(pre.gstPercent, 12);
  assert.equal(pre.taxCategory, 'taxable');
  assert.equal(pre.usedFallback, false);

  // On changeover (2026-04-01) -> matches revised 5% rule
  const post = resolveApplicableTaxRule({
    lineHsnCode: '30049099',
    rules: customRules,
    referenceDateIst: '2026-04-01',
  });
  assert.equal(post.matchedRuleId, 'new_3004_5');
  assert.equal(post.gstPercent, 5);
  assert.equal(post.usedFallback, false);

  // Longer HSN prefix (300431 vs 3004) wins -> exempt at 0%
  const insulin = resolveApplicableTaxRule({
    lineHsnCode: '30043110',
    rules: customRules,
    referenceDateIst: '2026-04-15',
  });
  assert.equal(insulin.matchedRuleId, 'specific_insulin_exempt');
  assert.equal(insulin.taxCategory, 'exempt');
  assert.equal(insulin.gstPercent, 0);

  // Exempt line forces 0% even if product has gstPercent: 12
  const forcedExempt = resolveApplicableTaxRule({
    product: { hsnCode: '300290', taxCategory: 'exempt', gstPercent: 12 },
    rules: DEFAULT_TAX_CLASSIFICATION_RULES,
    referenceDateIst: '2026-07-15',
  });
  assert.equal(forcedExempt.taxCategory, 'exempt');
  assert.equal(forcedExempt.gstPercent, 0);
});

test('Tax Rules: computeGstTaxSplit handles intra-state CGST/SGST odd paise, inter-state IGST, and non-taxable', () => {
  // Odd GST amount: 10500 at 5% -> taxable 10000, gst 500 -> CGST 250, SGST 250
  const evenSplit = computeGstTaxSplit({
    grossInclusivePaise: 10500,
    gstPercent: 5,
    taxCategory: 'taxable',
    supplyType: 'intra_state',
  });
  assert.equal(evenSplit.taxablePaise, 10000);
  assert.equal(evenSplit.gstPaise, 500);
  assert.equal(evenSplit.cgstPaise, 250);
  assert.equal(evenSplit.sgstPaise, 250);
  assert.equal(evenSplit.igstPaise, 0);

  // Odd paise GST: 101 at 12% -> taxable = Math.round(101*100/112) = 90, gst = 11 -> cgst 5, sgst 6
  const oddSplit = computeGstTaxSplit({
    grossInclusivePaise: 101,
    gstPercent: 12,
    taxCategory: 'taxable',
    supplyType: 'intra_state',
  });
  assert.equal(oddSplit.cgstPaise + oddSplit.sgstPaise, oddSplit.gstPaise);
  assert.equal(oddSplit.taxablePaise + oddSplit.gstPaise, 101);
  assert.equal(oddSplit.cgstPaise, 5);
  assert.equal(oddSplit.sgstPaise, 6);

  // Inter-state -> IGST only
  const inter = computeGstTaxSplit({
    grossInclusivePaise: 11800,
    gstPercent: 18,
    taxCategory: 'taxable',
    supplyType: 'inter_state',
  });
  assert.equal(inter.taxablePaise, 10000);
  assert.equal(inter.igstPaise, 1800);
  assert.equal(inter.cgstPaise, 0);
  assert.equal(inter.sgstPaise, 0);

  // Nil-rated & Non-GST categories
  const nil = computeGstTaxSplit({
    grossInclusivePaise: 5000,
    gstPercent: 0,
    taxCategory: 'nil_rated',
    supplyType: 'intra_state',
  });
  assert.equal(nil.nilRatedPaise, 5000);
  assert.equal(nil.taxablePaise, 0);
  assert.equal(nil.gstPaise, 0);

  const nonGst = computeGstTaxSplit({
    grossInclusivePaise: 2500,
    gstPercent: 0,
    taxCategory: 'non_gst',
  });
  assert.equal(nonGst.nonGstPaise, 2500);
  assert.equal(nonGst.gstPaise, 0);
});
