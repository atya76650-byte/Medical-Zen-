import type {
  PharmacySettings,
  Product,
  PurchaseSupplyType,
  TaxCategory,
  TaxClassificationRule,
} from '../types/pharmacy.ts';
import { computeGst } from './rules.ts';

export const DEFAULT_TAX_CLASSIFICATION_RULES: TaxClassificationRule[] = [
  {
    ruleId: 'rule_pharma_12_std',
    name: 'Standard Allopathic Formulations (12%)',
    hsnCode: '3004',
    taxCategory: 'taxable',
    gstPercent: 12,
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isDefault: true,
    notes: 'Default HSN Chapter 3004 for packaged retail formulations.',
  },
  {
    ruleId: 'rule_pharma_5_essential',
    name: 'Essential Life-Saving Medicines / Vaccines (5%)',
    hsnCode: '3002',
    taxCategory: 'taxable',
    gstPercent: 5,
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isDefault: false,
    notes: 'Vaccines, antisera, insulin, and notified 5% medicines.',
  },
  {
    ruleId: 'rule_pharma_18_otc',
    name: 'Wellness / Nutraceuticals / Topical OTC (18%)',
    hsnCode: '2106',
    taxCategory: 'taxable',
    gstPercent: 18,
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isDefault: false,
    notes: 'Supplements, cosmetics, sanitizers, and 18% healthcare items.',
  },
  {
    ruleId: 'rule_pharma_0_exempt',
    name: 'Exempt Medical Supplies (0% Exempt)',
    hsnCode: '300290',
    taxCategory: 'exempt',
    gstPercent: 0,
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isDefault: false,
    notes: 'Human blood, contraceptives, and notified GST-exempt medical supplies.',
  },
  {
    ruleId: 'rule_pharma_0_nil',
    name: 'Nil-Rated Essential Goods (0% Nil-Rated)',
    hsnCode: '3006',
    taxCategory: 'nil_rated',
    gstPercent: 0,
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isDefault: false,
    notes: 'Nil-rated medical goods configured with effective date coverage.',
  },
  {
    ruleId: 'rule_pharma_non_gst',
    name: 'Non-GST Misc / Exempt Statutory Items',
    hsnCode: '0000',
    taxCategory: 'non_gst',
    gstPercent: 0,
    effectiveFrom: '2017-07-01',
    effectiveTo: null,
    isDefault: false,
    notes: 'Non-GST items tracked separately on GST summary tables.',
  },
];

export function getEffectiveTaxRules(
  settings?: Pick<PharmacySettings, 'taxClassificationRules'> | null
): TaxClassificationRule[] {
  const configured = settings?.taxClassificationRules;
  if (Array.isArray(configured) && configured.length > 0) {
    return configured;
  }
  return DEFAULT_TAX_CLASSIFICATION_RULES;
}

export function isRuleEffectiveOnDate(
  rule: Pick<TaxClassificationRule, 'effectiveFrom' | 'effectiveTo'>,
  referenceDateIst: string
): boolean {
  const ref = referenceDateIst.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ref)) return true;
  if (rule.effectiveFrom && ref < rule.effectiveFrom) return false;
  if (rule.effectiveTo && ref > rule.effectiveTo) return false;
  return true;
}

export function normalizeHsnCode(hsn?: string | null): string {
  const cleaned = (hsn || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return cleaned;
}

export function validateTaxClassificationRule(rule: {
  name: string;
  hsnCode: string;
  taxCategory: TaxCategory;
  gstPercent: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
}): { valid: boolean; error: string | null } {
  if (!rule.name.trim() || rule.name.trim().length < 2) {
    return { valid: false, error: 'Tax classification rule name must be at least 2 characters.' };
  }
  const hsn = normalizeHsnCode(rule.hsnCode);
  if (!/^[0-9]{4,8}$/.test(hsn)) {
    return { valid: false, error: 'HSN code must be 4 to 8 numeric digits (e.g. 3004 or 30049099).' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.effectiveFrom)) {
    return { valid: false, error: 'Effective From date must be YYYY-MM-DD (Asia/Kolkata).' };
  }
  if (rule.effectiveTo && !/^\d{4}-\d{2}-\d{2}$/.test(rule.effectiveTo)) {
    return { valid: false, error: 'Effective To date must be YYYY-MM-DD or left blank.' };
  }
  if (rule.effectiveTo && rule.effectiveTo < rule.effectiveFrom) {
    return { valid: false, error: 'Effective To date cannot precede Effective From date.' };
  }
  if (rule.taxCategory !== 'taxable' && rule.gstPercent !== 0) {
    return {
      valid: false,
      error: `${rule.taxCategory.replace('_', '-')} classifications must carry a 0% GST rate.`,
    };
  }
  if (![0, 5, 12, 18].includes(rule.gstPercent)) {
    return { valid: false, error: 'GST rate must be 0%, 5%, 12%, or 18%.' };
  }
  return { valid: true, error: null };
}

export interface ResolvedTaxRule {
  hsnCode: string;
  taxCategory: TaxCategory;
  gstPercent: 0 | 5 | 12 | 18;
  matchedRuleId: string | null;
  matchedRuleName: string;
  usedFallback: boolean;
}

/**
 * Centralized tax classification resolver used across POS, Purchases, Settings,
 * and GST Compliance Reports. Honors effective dates (Asia/Kolkata YYYY-MM-DD)
 * and never hardcodes tax logic inside UI components.
 */
export function resolveApplicableTaxRule(params: {
  product?: Pick<Product, 'hsnCode' | 'taxCategory' | 'gstPercent'> | null;
  lineHsnCode?: string | null;
  lineTaxCategory?: TaxCategory | null;
  lineGstPercent?: number | null;
  rules?: TaxClassificationRule[] | null;
  referenceDateIst: string;
}): ResolvedTaxRule {
  const rulesPool =
    params.rules && params.rules.length > 0 ? params.rules : DEFAULT_TAX_CLASSIFICATION_RULES;

  // Filter to rules active on referenceDateIst; keep most recent effectiveFrom first
  const activeRules = rulesPool
    .filter((r) => isRuleEffectiveOnDate(r, params.referenceDateIst))
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));

  const candidateHsn = normalizeHsnCode(params.lineHsnCode || params.product?.hsnCode);
  const explicitCategory = params.lineTaxCategory ?? params.product?.taxCategory ?? null;
  const rawGst = params.lineGstPercent ?? params.product?.gstPercent ?? null;

  // 1. If product/line explicitly has HSN configured, match longest HSN prefix among active rules
  if (candidateHsn) {
    const hsnMatches = activeRules
      .filter((r) => {
        const ruleHsn = normalizeHsnCode(r.hsnCode);
        return (
          ruleHsn.length > 0 &&
          (candidateHsn === ruleHsn ||
            candidateHsn.startsWith(ruleHsn) ||
            ruleHsn.startsWith(candidateHsn))
        );
      })
      .sort((a, b) => {
        const diffLen = normalizeHsnCode(b.hsnCode).length - normalizeHsnCode(a.hsnCode).length;
        return diffLen !== 0 ? diffLen : b.effectiveFrom.localeCompare(a.effectiveFrom);
      });

    if (hsnMatches.length > 0) {
      const best = hsnMatches[0];
      const effectiveCategory = explicitCategory || best.taxCategory;
      const hasExplicitGst =
        rawGst !== null && rawGst !== undefined && [0, 5, 12, 18].includes(Number(rawGst));
      const effectiveGst = (
        effectiveCategory !== 'taxable'
          ? 0
          : hasExplicitGst
            ? Number(rawGst)
            : best.gstPercent
      ) as 0 | 5 | 12 | 18;
      return {
        hsnCode: candidateHsn,
        taxCategory: effectiveCategory,
        gstPercent: effectiveGst,
        matchedRuleId: best.ruleId,
        matchedRuleName: best.name,
        usedFallback: false,
      };
    }
  }

  // 2. Match by explicit taxCategory (e.g. exempt / nil_rated / non_gst) or GST rate in active rules
  if (explicitCategory && explicitCategory !== 'taxable') {
    const catRule = activeRules.find((r) => r.taxCategory === explicitCategory);
    return {
      hsnCode: candidateHsn || catRule?.hsnCode || '300290',
      taxCategory: explicitCategory,
      gstPercent: 0,
      matchedRuleId: catRule?.ruleId || null,
      matchedRuleName: catRule?.name || `Configured ${explicitCategory.replace('_', '-')}`,
      usedFallback: !candidateHsn,
    };
  }

  const normalizedRate = (
    rawGst !== null && rawGst !== undefined && [0, 5, 12, 18].includes(Number(rawGst))
      ? Number(rawGst)
      : null
  ) as 0 | 5 | 12 | 18 | null;

  if (normalizedRate !== null) {
    const rateRule =
      activeRules.find((r) => r.gstPercent === normalizedRate && r.taxCategory === 'taxable') ||
      activeRules.find((r) => r.gstPercent === normalizedRate);
    if (rateRule) {
      return {
        hsnCode: candidateHsn || rateRule.hsnCode,
        taxCategory:
          explicitCategory || (normalizedRate === 0 ? rateRule.taxCategory : 'taxable'),
        gstPercent: normalizedRate,
        matchedRuleId: rateRule.ruleId,
        matchedRuleName: rateRule.name,
        usedFallback: !candidateHsn,
      };
    }
  }

  // 3. Default rule fallback for active date
  const defaultRule =
    activeRules.find((r) => r.isDefault) ||
    activeRules[0] ||
    DEFAULT_TAX_CLASSIFICATION_RULES[0];
  const fallbackGst = (
    normalizedRate !== null ? normalizedRate : defaultRule.gstPercent
  ) as 0 | 5 | 12 | 18;
  const fallbackCategory: TaxCategory =
    explicitCategory || (fallbackGst === 0 ? 'exempt' : defaultRule.taxCategory);

  return {
    hsnCode: candidateHsn || defaultRule.hsnCode,
    taxCategory: fallbackCategory,
    gstPercent: fallbackCategory !== 'taxable' ? 0 : fallbackGst,
    matchedRuleId: defaultRule.ruleId,
    matchedRuleName: defaultRule.name,
    usedFallback: true,
  };
}

export interface GstSplitBreakdown {
  taxablePaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  exemptPaise: number;
  nilRatedPaise: number;
  nonGstPaise: number;
}

export function computeGstTaxSplit(params: {
  grossInclusivePaise: number;
  gstPercent: number;
  taxCategory: TaxCategory;
  supplyType?: PurchaseSupplyType;
}): GstSplitBreakdown {
  const gross = Math.max(0, Math.round(params.grossInclusivePaise));
  const supplyType = params.supplyType === 'inter_state' ? 'inter_state' : 'intra_state';

  if (params.taxCategory === 'exempt') {
    return {
      taxablePaise: 0,
      gstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      exemptPaise: gross,
      nilRatedPaise: 0,
      nonGstPaise: 0,
    };
  }
  if (params.taxCategory === 'nil_rated') {
    return {
      taxablePaise: 0,
      gstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      exemptPaise: 0,
      nilRatedPaise: gross,
      nonGstPaise: 0,
    };
  }
  if (params.taxCategory === 'non_gst') {
    return {
      taxablePaise: 0,
      gstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      exemptPaise: 0,
      nilRatedPaise: 0,
      nonGstPaise: gross,
    };
  }

  const { taxablePaise, gstPaise } = computeGst(gross, params.gstPercent);
  const cgstPaise = supplyType === 'intra_state' ? Math.floor(gstPaise / 2) : 0;
  const sgstPaise = supplyType === 'intra_state' ? gstPaise - cgstPaise : 0;
  const igstPaise = supplyType === 'inter_state' ? gstPaise : 0;

  return {
    taxablePaise,
    gstPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    exemptPaise: 0,
    nilRatedPaise: 0,
    nonGstPaise: 0,
  };
}
