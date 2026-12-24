import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { AccessibleDialog } from '../common/AccessibleDialog.tsx';
import { useI18n } from '../../i18n/index.tsx';
import { evaluateProductCompleteness } from '../../domain/inventoryIntelligence.ts';
import { normalizeDosageForm } from '../../domain/gs1Parser.ts';
import { parsePackUnits } from '../../domain/medicineMatcher.ts';
import { normalizeHsnCode } from '../../domain/taxRules.ts';
import {
  type CatalogueAssistResponse,
  runCatalogueAssistApi,
} from '../../lib/aiApi.ts';
import type { IndexedMedicineHit } from '../../services/medicineCatalogService.ts';
import type { Product, ProductBarcode } from '../../types/pharmacy.ts';

interface CatalogueAssistModalProps {
  open: boolean;
  onClose: () => void;
  pharmacyId?: string | null;
  product?: Product | null;
  linkedBarcodes?: ProductBarcode[];
  initialQuery?: string;
  onApplyProductUpdates?: (
    product: Product,
    patch: {
      name?: string;
      genericName?: string;
      strength?: string;
      dosageForm?: Product['dosageForm'];
      manufacturer?: string;
      packSize?: string;
      unitsPerPack?: number;
      hsnCode?: string;
      mrpPaise?: number;
      catalogueId?: string;
    }
  ) => Promise<void>;
  onSelectReferenceCandidate?: (hit: IndexedMedicineHit) => void;
}

type EditableEnrichKey =
  | 'brandName'
  | 'genericName'
  | 'strength'
  | 'dosageForm'
  | 'manufacturer'
  | 'packSize'
  | 'hsnCode'
  | 'mrpRupees';

export const CatalogueAssistModal: React.FC<CatalogueAssistModalProps> = ({
  open,
  onClose,
  pharmacyId,
  product,
  linkedBarcodes = [],
  initialQuery = '',
  onApplyProductUpdates,
  onSelectReferenceCandidate,
}) => {
  const { t } = useI18n();
  const [queryText, setQueryText] = useState('');
  const [assistResult, setAssistResult] = useState<CatalogueAssistResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedFields, setSelectedFields] = useState<Record<EditableEnrichKey, boolean>>({
    brandName: false,
    genericName: true,
    strength: true,
    dosageForm: true,
    manufacturer: true,
    packSize: true,
    hsnCode: true,
    mrpRupees: false,
  });
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [applySuccess, setApplySuccess] = useState<string | null>(null);

  const completeness = useMemo(() => {
    if (!product) return null;
    return evaluateProductCompleteness(product, linkedBarcodes);
  }, [product, linkedBarcodes]);

  useEffect(() => {
    if (!open) return;
    setAssistResult(null);
    setErrorMsg(null);
    setApplySuccess(null);
    setSelectedCandidateId(null);
    setQueryText(product ? product.name : initialQuery);
  }, [open, product, initialQuery]);

  const handleRunAssist = async (overrideName?: string) => {
    setIsLoading(true);
    setErrorMsg(null);
    setApplySuccess(null);
    try {
      const targetName = (overrideName ?? queryText).trim();
      const firstBarcode =
        product && linkedBarcodes.length > 0
          ? linkedBarcodes.find((b) => b.productId === product.productId)?.barcode
          : undefined;

      const res = await runCatalogueAssistApi({
        pharmacyId,
        name: targetName || product?.name,
        genericName: product?.genericName,
        strength: product?.strength,
        dosageForm: product?.dosageForm,
        manufacturer: product?.manufacturer,
        packSize: product?.packSize,
        hsnCode: product?.hsnCode ?? undefined,
        mrpRupees: product?.mrpPaise ? Number((product.mrpPaise / 100).toFixed(2)) : null,
        barcode: firstBarcode,
        packConfigConfirmed: product?.packConfigConfirmed,
      });
      setAssistResult(res);

      // Default-select only fields that are currently empty or generic on the product
      if (product && res.suggestedEnrichment) {
        const sug = res.suggestedEnrichment;
        setSelectedFields({
          brandName: false,
          genericName: Boolean(!product.genericName && sug.genericName),
          strength: Boolean(
            (!product.strength || product.strength.toLowerCase() === 'standard') && sug.strength
          ),
          dosageForm: false,
          manufacturer: Boolean(!product.manufacturer && sug.manufacturer),
          packSize: Boolean(!product.packSize && sug.packSize),
          hsnCode: Boolean(!product.hsnCode && sug.hsnCode),
          mrpRupees: Boolean((!product.mrpPaise || product.mrpPaise <= 0) && sug.mrpRupees),
        });
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Catalogue assist lookup failed.');
    } finally {
      setIsLoading(false);
    }
  };

  const applyCandidateToSuggestion = (hit: IndexedMedicineHit) => {
    setSelectedCandidateId(hit.id);
    setAssistResult((prev) => ({
      aiUsed: prev?.aiUsed ?? false,
      fallbackUsed: prev?.fallbackUsed ?? true,
      fallbackReason: prev?.fallbackReason ?? null,
      requiresConfirmation: true,
      safetyNotice: prev?.safetyNotice || t('ai.catalogue.safetyNotice'),
      missingFields: prev?.missingFields || [],
      uncertainFields: prev?.uncertainFields || [],
      suggestedEnrichment: {
        brandName: hit.brandName,
        genericName: hit.genericSalt || null,
        strength: hit.strength || null,
        dosageForm: String(hit.dosageForm || 'tablet'),
        manufacturer: hit.manufacturer || null,
        packSize: hit.packSize || null,
        mrpRupees: hit.mrp > 0 ? hit.mrp : null,
        hsnCode: prev?.suggestedEnrichment?.hsnCode || '30049099',
      },
      candidates: prev?.candidates || [hit],
      notes: `Loaded candidate "${hit.brandName}" for review — verify before applying.`,
    }));
  };

  const handleConfirmApply = async () => {
    if (!product || !onApplyProductUpdates || !assistResult?.suggestedEnrichment) return;
    const sug = assistResult.suggestedEnrichment;
    const patch: Parameters<typeof onApplyProductUpdates>[1] = {};

    if (selectedFields.brandName && sug.brandName) patch.name = sug.brandName.trim();
    if (selectedFields.genericName && sug.genericName) patch.genericName = sug.genericName.trim();
    if (selectedFields.strength && sug.strength) patch.strength = sug.strength.trim();
    if (selectedFields.dosageForm && sug.dosageForm) {
      patch.dosageForm = normalizeDosageForm(sug.dosageForm);
    }
    if (selectedFields.manufacturer && sug.manufacturer) {
      patch.manufacturer = sug.manufacturer.trim();
    }
    if (selectedFields.packSize && sug.packSize) {
      patch.packSize = sug.packSize.trim();
      patch.unitsPerPack = parsePackUnits(sug.packSize) || product.unitsPerPack;
    }
    if (selectedFields.hsnCode && sug.hsnCode) {
      const normalized = normalizeHsnCode(sug.hsnCode);
      if (normalized) patch.hsnCode = normalized;
    }
    if (selectedFields.mrpRupees && typeof sug.mrpRupees === 'number' && sug.mrpRupees > 0) {
      patch.mrpPaise = Math.round(sug.mrpRupees * 100);
    }
    if (selectedCandidateId) {
      patch.catalogueId = `ref_${selectedCandidateId}`;
    }

    if (Object.keys(patch).length === 0) {
      setErrorMsg('Select at least one suggested field to update.');
      return;
    }

    setIsApplying(true);
    setErrorMsg(null);
    try {
      await onApplyProductUpdates(product, patch);
      setApplySuccess(`Updated ${Object.keys(patch).length} verified field(s) on ${product.name}.`);
      setTimeout(() => onClose(), 800);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update product fields.');
    } finally {
      setIsApplying(false);
    }
  };

  const enrichmentEntries = useMemo(() => {
    const sug = assistResult?.suggestedEnrichment;
    if (!sug) return [];
    const list: Array<{
      key: EditableEnrichKey;
      label: string;
      currentVal: string;
      suggestedVal: string;
    }> = [];

    if (sug.brandName) {
      list.push({
        key: 'brandName',
        label: 'Brand Name',
        currentVal: product?.name || '—',
        suggestedVal: sug.brandName,
      });
    }
    if (sug.genericName) {
      list.push({
        key: 'genericName',
        label: 'Generic Salt',
        currentVal: product?.genericName || '—',
        suggestedVal: sug.genericName,
      });
    }
    if (sug.strength) {
      list.push({
        key: 'strength',
        label: 'Strength',
        currentVal: product?.strength || '—',
        suggestedVal: sug.strength,
      });
    }
    if (sug.dosageForm) {
      list.push({
        key: 'dosageForm',
        label: 'Dosage Form',
        currentVal: product?.dosageForm || '—',
        suggestedVal: sug.dosageForm,
      });
    }
    if (sug.manufacturer) {
      list.push({
        key: 'manufacturer',
        label: 'Manufacturer',
        currentVal: product?.manufacturer || '—',
        suggestedVal: sug.manufacturer,
      });
    }
    if (sug.packSize) {
      list.push({
        key: 'packSize',
        label: 'Pack Size',
        currentVal: product?.packSize || '—',
        suggestedVal: sug.packSize,
      });
    }
    if (sug.hsnCode) {
      list.push({
        key: 'hsnCode',
        label: 'HSN Code',
        currentVal: product?.hsnCode || '—',
        suggestedVal: sug.hsnCode,
      });
    }
    if (typeof sug.mrpRupees === 'number' && sug.mrpRupees > 0) {
      list.push({
        key: 'mrpRupees',
        label: 'MRP (₹)',
        currentVal: product?.mrpPaise ? `₹${(product.mrpPaise / 100).toFixed(2)}` : '—',
        suggestedVal: `₹${sug.mrpRupees.toFixed(2)}`,
      });
    }
    return list;
  }, [assistResult?.suggestedEnrichment, product]);

  return (
    <AccessibleDialog
      open={open}
      onClose={onClose}
      title={t('ai.catalogue.modalTitle')}
      subtitle={product ? `${product.name} · ${product.strength || 'Strength unset'}` : undefined}
      maxWidthClass="max-w-2xl"
    >
      <div className="space-y-4 text-xs">
        {/* Mandatory Clinical / Non-Substitution Safety Notice */}
        <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-amber-950 flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <p className="leading-relaxed font-medium">
            {assistResult?.safetyNotice || t('ai.catalogue.safetyNotice')}
          </p>
        </div>

        {/* Product Completeness Audit */}
        {completeness && (
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900">{t('ai.catalogue.missingFields')}</span>
              <span className="font-mono font-bold text-teal-800 tabular-nums">
                {completeness.completenessPercent}% complete
              </span>
            </div>
            {completeness.missingFields.length === 0 ? (
              <div className="text-emerald-700 font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                <span>{t('ai.catalogue.allFieldsComplete')}</span>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {completeness.missingFields.map((f) => (
                  <span
                    key={f.key}
                    className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${
                      f.importance === 'critical'
                        ? 'bg-red-50 border-red-200 text-red-800'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    {f.label}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Query & Lookup Trigger */}
        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Medicine brand or salt to look up (e.g. Dolo 650, Telma 40)"
            aria-label="Medicine query for catalogue assistance"
            className="flex-1 min-w-[200px] px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs min-h-[42px]"
          />
          <button
            type="button"
            disabled={isLoading || queryText.trim().length < 2}
            onClick={() => void handleRunAssist()}
            className="px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white rounded-xl font-semibold flex items-center gap-1.5 min-h-[42px]"
          >
            {isLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>{t('ai.catalogue.runAssist')}</span>
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {applySuccess && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{applySuccess}</span>
          </div>
        )}

        {assistResult && (
          <div className="space-y-4">
            <div className="p-2.5 bg-slate-100 border border-slate-200 rounded-xl text-[11px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{assistResult.notes}</span>
              <span className="font-mono text-[10px] text-slate-500">
                {assistResult.aiUsed ? '2.5L Index + Gemini Review' : 'Local 2.5L Index Only'}
              </span>
            </div>

            {assistResult.uncertainFields.length > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-1">
                <div className="font-bold text-amber-950">Uncertain / Flagged Fields</div>
                {assistResult.uncertainFields.map((u, idx) => (
                  <p key={`${u.field}_${idx}`} className="text-[11px] text-amber-900">
                    • <strong>{u.field}:</strong> {u.reason}
                  </p>
                ))}
              </div>
            )}

            {/* Ranked 2.5L+ Candidates */}
            {assistResult.candidates.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Database className="w-3.5 h-3.5 text-teal-700" />
                  <span>Ranked 2,53,973+ Reference Matches ({assistResult.candidates.length})</span>
                </div>
                <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {assistResult.candidates.map((hit) => (
                    <div
                      key={hit.id}
                      className={`p-2.5 flex items-center justify-between gap-2 ${
                        selectedCandidateId === hit.id ? 'bg-teal-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">{hit.brandName}</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {hit.genericSalt || 'Salt N/A'} · {hit.manufacturer || 'Mfr N/A'} · {hit.packSize}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {hit.mrp > 0 && (
                          <span className="font-bold text-teal-800 tabular-nums">
                            ₹{hit.mrp.toFixed(2)}
                          </span>
                        )}
                        {product ? (
                          <button
                            type="button"
                            onClick={() => applyCandidateToSuggestion(hit)}
                            className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-semibold text-slate-700"
                          >
                            Compare
                          </button>
                        ) : (
                          onSelectReferenceCandidate && (
                            <button
                              type="button"
                              onClick={() => {
                                onSelectReferenceCandidate(hit);
                                onClose();
                              }}
                              className="px-2.5 py-1 bg-teal-700 text-white hover:bg-teal-800 rounded-lg font-semibold"
                            >
                              Select
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Side-by-Side Suggested Enrichment Review (only when editing a Product) */}
            {product && onApplyProductUpdates && enrichmentEntries.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 font-bold text-slate-900">
                  Review Suggested Fields Before Saving
                </div>
                <div className="divide-y divide-slate-100">
                  {enrichmentEntries.map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-slate-50 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={selectedFields[item.key]}
                        onChange={(e) =>
                          setSelectedFields((prev) => ({
                            ...prev,
                            [item.key]: e.target.checked,
                          }))
                        }
                        className="w-4 h-4 rounded text-teal-700"
                      />
                      <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-1">
                        <span className="font-semibold text-slate-800">{item.label}</span>
                        <span className="text-slate-500 truncate">Current: {item.currentVal}</span>
                        <span className="font-semibold text-teal-800 truncate">
                          Suggested: {item.suggestedVal}
                        </span>
                      </div>
                    </label>
                  ))}
                </div>
                <div className="p-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3.5 py-2 rounded-xl border border-slate-300 text-slate-700 font-semibold min-h-[40px]"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={isApplying}
                    onClick={() => void handleConfirmApply()}
                    className="px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold flex items-center gap-1.5 min-h-[40px]"
                  >
                    {isApplying ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span>{t('ai.catalogue.applySelected')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </AccessibleDialog>
  );
};
