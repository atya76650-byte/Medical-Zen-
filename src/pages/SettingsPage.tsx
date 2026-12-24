import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePharmacy } from '../services/store.tsx';
import { PLAN_CATALOG } from '../domain/subscription.ts';
import { isValidGstin, isValidPincode, getKolkataDateString } from '../domain/rules.ts';
import {
  DEFAULT_TAX_CLASSIFICATION_RULES,
  getEffectiveTaxRules,
  normalizeHsnCode,
  validateTaxClassificationRule,
} from '../domain/taxRules.ts';
import type { InvoiceBranding, TaxCategory, TaxClassificationRule } from '../types/pharmacy.ts';
import {
  Shield,
  Building,
  AlertTriangle,
  CheckCircle,
  Trash2,
  Database,
  FileSpreadsheet,
  LogIn,
  GitBranch,
  Download,
  Upload,
  ReceiptIndianRupee,
  Plus,
  RotateCcw,
  CreditCard,
} from 'lucide-react';
import { BulkImportCsvModal } from '../components/settings/BulkImportCsvModal.tsx';
import { AccountSecurityCard } from '../components/settings/AccountSecurityCard.tsx';
import { useFirebaseAuth } from '../services/firebaseAuth.tsx';
import {
  fetchReferenceCatalogStats,
} from '../services/medicineCatalogService.ts';
import { useI18n } from '../i18n/index.tsx';
import { SUPPORTED_LOCALES } from '../i18n/types.ts';
import { PrinterSettingsPanel } from '../components/printing/PrinterSettingsPanel.tsx';
import { PrintPreviewModal } from '../components/printing/PrintPreviewModal.tsx';
import { buildTestPrintDocument } from '../lib/printDocuments.ts';
import { Printer, Languages, Sparkles, RefreshCw } from 'lucide-react';
import {
  type AiUsageSummaryDto,
  fetchAiUsageApi,
  updateAiControlsApi,
} from '../lib/aiApi.ts';

export const SettingsPage: React.FC = () => {
  const {
    currentPharmacy,
    pharmacySettings,
    branches,
    currentRole,
    memberships,
    currentUser,
    legacySessionSummary,
    updatePharmacy,
    saveInvoiceBranding,
    updatePharmacySettings,
    upsertBranch,
    runBranchMigration,
    exportLegacySession,
    importLegacySession,
    clearLegacySession,
    subscriptionAccess,
  } = usePharmacy();

  const { firebaseUser, signIn, authBusy } = useFirebaseAuth();
  const { locale, setLocale, t } = useI18n();
  const [isTestPrintModalOpen, setIsTestPrintModalOpen] = useState(false);

  // Pharmacy Profile Fields
  const [name, setName] = useState(currentPharmacy?.name || '');
  const [addressLine, setAddressLine] = useState(currentPharmacy?.addressLine || '');
  const [city, setCity] = useState(currentPharmacy?.city || '');
  const [state, setState] = useState(currentPharmacy?.state || '');
  const [pincode, setPincode] = useState(currentPharmacy?.pincode || '');
  const [phone, setPhone] = useState(currentPharmacy?.phone || '');
  const [gstin, setGstin] = useState(currentPharmacy?.gstin || '');
  const [drugLicenceNo, setDrugLicenceNo] = useState(currentPharmacy?.drugLicenceNo || '');
  const [invoicePrefix, setInvoicePrefix] = useState(currentPharmacy?.invoicePrefix || 'MZ');
  const [roundOffBill, setRoundOffBill] = useState<boolean>(currentPharmacy?.roundOffBill ?? false);
  const [requireScheduleH, setRequireScheduleH] = useState<boolean>(
    currentPharmacy?.requireScheduleHDetails ?? true
  );
  const [retentionNote, setRetentionNote] = useState(
    pharmacySettings?.retentionNote || currentPharmacy?.retentionNote || 'Statutory retention for 5 years'
  );
  const [lowStockDefault, setLowStockDefault] = useState<number>(
    pharmacySettings?.lowStockDefaultThreshold ?? 10
  );
  const [expiryAlertDays, setExpiryAlertDays] = useState<number>(
    pharmacySettings?.expiryAlertDays ?? 90
  );
  const [enableBranches, setEnableBranches] = useState<boolean>(
    pharmacySettings?.enableBranches ?? false
  );
  const [brandTagline, setBrandTagline] = useState<string>(
    currentPharmacy?.invoiceBranding?.tagline || pharmacySettings?.invoiceBranding?.tagline || ''
  );
  const [brandHeaderNote, setBrandHeaderNote] = useState<string>(
    currentPharmacy?.invoiceBranding?.headerNote || pharmacySettings?.invoiceBranding?.headerNote || ''
  );
  const [brandFooterNote, setBrandFooterNote] = useState<string>(
    currentPharmacy?.invoiceBranding?.footerNote || pharmacySettings?.invoiceBranding?.footerNote || ''
  );
  const [brandTerms, setBrandTerms] = useState<string>(
    currentPharmacy?.invoiceBranding?.termsAndConditions ||
      pharmacySettings?.invoiceBranding?.termsAndConditions ||
      ''
  );
  const [brandShowGstin, setBrandShowGstin] = useState<boolean>(
    currentPharmacy?.invoiceBranding?.showGstin ??
      pharmacySettings?.invoiceBranding?.showGstin ??
      true
  );
  const [brandShowDl, setBrandShowDl] = useState<boolean>(
    currentPharmacy?.invoiceBranding?.showDrugLicence ??
      pharmacySettings?.invoiceBranding?.showDrugLicence ??
      true
  );
  const [brandPrintFormat, setBrandPrintFormat] = useState<'a4' | 'thermal80'>(
    currentPharmacy?.invoiceBranding?.defaultPrintFormat ||
      pharmacySettings?.invoiceBranding?.defaultPrintFormat ||
      'a4'
  );
  const [defaultSupplyState, setDefaultSupplyState] = useState<string>(
    pharmacySettings?.defaultSupplyState || currentPharmacy?.state || 'Maharashtra'
  );
  const [taxRules, setTaxRules] = useState<TaxClassificationRule[]>(() =>
    getEffectiveTaxRules(pharmacySettings)
  );
  const [newRuleName, setNewRuleName] = useState('');
  const [newRuleCategory, setNewRuleCategory] = useState<TaxCategory>('taxable');
  const [newRuleGstPercent, setNewRuleGstPercent] = useState<0 | 5 | 12 | 18>(12);
  const [newRuleHsnCode, setNewRuleHsnCode] = useState('3004');
  const [newRuleEffectiveFrom, setNewRuleEffectiveFrom] = useState('2017-07-01');
  const [newRuleEffectiveTo, setNewRuleEffectiveTo] = useState('');
  const [newRuleIsDefault, setNewRuleIsDefault] = useState(false);
  const [newRuleNotes, setNewRuleNotes] = useState('');
  const [taxRuleError, setTaxRuleError] = useState<string | null>(null);
  const [isSavingTaxRules, setIsSavingTaxRules] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingBranding, setIsSavingBranding] = useState(false);
  const [brandingFeedback, setBrandingFeedback] = useState<string | null>(null);
  const [brandingError, setBrandingError] = useState<string | null>(null);

  // Branch Modal State
  const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchState, setBranchState] = useState('');
  const [branchPincode, setBranchPincode] = useState('');
  const [branchPhone, setBranchPhone] = useState('');
  const [branchIsDefault, setBranchIsDefault] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const [isSavingBranch, setIsSavingBranch] = useState(false);

  // Pharmacy Udhaar & Credit Sales Settings State
  const [udhaarEnabled, setUdhaarEnabled] = useState<boolean>(pharmacySettings?.udhaarEnabled !== false);
  const [allowNewCreditSales, setAllowNewCreditSales] = useState<boolean>(pharmacySettings?.allowNewCreditSales !== false);
  const [defaultCreditLimitRupees, setDefaultCreditLimitRupees] = useState<string>(
    typeof pharmacySettings?.defaultCreditLimitPaise === 'number'
      ? String(pharmacySettings.defaultCreditLimitPaise / 100)
      : '10000'
  );
  const [defaultCreditPeriodDays, setDefaultCreditPeriodDays] = useState<string>(
    typeof pharmacySettings?.defaultCreditPeriodDays === 'number'
      ? String(pharmacySettings.defaultCreditPeriodDays)
      : '30'
  );

  useEffect(() => {
    if (pharmacySettings) {
      setUdhaarEnabled(pharmacySettings.udhaarEnabled !== false);
      setAllowNewCreditSales(pharmacySettings.allowNewCreditSales !== false);
      if (typeof pharmacySettings.defaultCreditLimitPaise === 'number') {
        setDefaultCreditLimitRupees(String(pharmacySettings.defaultCreditLimitPaise / 100));
      }
      if (typeof pharmacySettings.defaultCreditPeriodDays === 'number') {
        setDefaultCreditPeriodDays(String(pharmacySettings.defaultCreditPeriodDays));
      }
    }
  }, [pharmacySettings]);

  const [isImportingLegacy, setIsImportingLegacy] = useState(false);
  const [isCsvModalOpen, setIsCsvModalOpen] = useState(false);
  const [refStats, setRefStats] = useState<{ totalCount: number; activeCount: number; ready: boolean } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [migrationDefaultBranchId, setMigrationDefaultBranchId] = useState<string>('');
  const [migrationPlanCounts, setMigrationPlanCounts] = useState<Record<string, number> | null>(null);
  const [migrationConfirmAction, setMigrationConfirmAction] = useState<'apply' | 'rollback' | null>(null);
  const [isMigrating, setIsMigrating] = useState(false);

  // AI Controls & Usage State (Owner-only governance, server-side only)
  const [aiUsage, setAiUsage] = useState<AiUsageSummaryDto | null>(null);
  const [aiPhotoOcr, setAiPhotoOcr] = useState(true);
  const [aiCatalogueAssist, setAiCatalogueAssist] = useState(true);
  const [aiVoiceTranscribe, setAiVoiceTranscribe] = useState(true);
  const [aiInsightsSummary, setAiInsightsSummary] = useState(true);
  const [aiMaxPerMin, setAiMaxPerMin] = useState(12);
  const [aiMaxDailyCalls, setAiMaxDailyCalls] = useState(120);
  const [aiDailyBudgetInr, setAiDailyBudgetInr] = useState(75);
  const [isSavingAiControls, setIsSavingAiControls] = useState(false);

  const loadAiUsageSummary = async () => {
    try {
      const summary = await fetchAiUsageApi(currentPharmacy?.pharmacyId);
      setAiUsage(summary);
      setAiPhotoOcr(summary.policy.photoOcrEnabled);
      setAiCatalogueAssist(summary.policy.catalogueAssistEnabled);
      setAiVoiceTranscribe(summary.policy.voiceTranscribeEnabled);
      setAiInsightsSummary(summary.policy.insightsSummaryEnabled);
      setAiMaxPerMin(summary.policy.maxCallsPerMinute);
      setAiMaxDailyCalls(summary.policy.maxDailyCalls);
      setAiDailyBudgetInr(summary.policy.dailyBudgetInr);
    } catch {
      // Ignore if backend AI endpoint is offline
    }
  };

  useEffect(() => {
    fetchReferenceCatalogStats().then(setRefStats);
  }, []);

  useEffect(() => {
    if (currentRole === 'owner') {
      void loadAiUsageSummary();
    }
  }, [currentPharmacy?.pharmacyId, currentRole]);

  useEffect(() => {
    if (!isBranchModalOpen && !migrationConfirmAction) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isBranchModalOpen && !isSavingBranch) setIsBranchModalOpen(false);
        if (migrationConfirmAction && !isMigrating) setMigrationConfirmAction(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isBranchModalOpen, isSavingBranch, migrationConfirmAction, isMigrating]);

  useEffect(() => {
    const defId =
      pharmacySettings?.defaultBranchId ||
      branches.find((b) => b.isDefault)?.branchId ||
      branches[0]?.branchId ||
      '';
    setMigrationDefaultBranchId(defId);
  }, [pharmacySettings?.defaultBranchId, branches]);

  useEffect(() => {
    if (!currentPharmacy && !pharmacySettings) return;
    if (currentPharmacy) {
      setName(currentPharmacy.name || '');
      setAddressLine(currentPharmacy.addressLine || '');
      setCity(currentPharmacy.city || '');
      setState(currentPharmacy.state || '');
      setPincode(currentPharmacy.pincode || '');
      setPhone(currentPharmacy.phone || '');
      setGstin(currentPharmacy.gstin || '');
      setDrugLicenceNo(currentPharmacy.drugLicenceNo || '');
      setInvoicePrefix(pharmacySettings?.invoicePrefix || currentPharmacy.invoicePrefix || 'MZ');
      setRoundOffBill(pharmacySettings?.roundOffBill ?? Boolean(currentPharmacy.roundOffBill));
      setRequireScheduleH(
        pharmacySettings?.requireScheduleHDetails ?? currentPharmacy.requireScheduleHDetails ?? true
      );
    }
    if (pharmacySettings) {
      setLowStockDefault(pharmacySettings.lowStockDefaultThreshold ?? 10);
      setExpiryAlertDays(pharmacySettings.expiryAlertDays ?? 90);
      setEnableBranches(Boolean(pharmacySettings.enableBranches));
    }
    setRetentionNote(
      pharmacySettings?.retentionNote ||
        currentPharmacy?.retentionNote ||
        'Statutory retention for 5 years'
    );
    const activeBranding =
      currentPharmacy?.invoiceBranding || pharmacySettings?.invoiceBranding || {};
    setBrandTagline(activeBranding.tagline || '');
    setBrandHeaderNote(activeBranding.headerNote || '');
    setBrandFooterNote(activeBranding.footerNote || '');
    setBrandTerms(activeBranding.termsAndConditions || '');
    setBrandShowGstin(activeBranding.showGstin ?? true);
    setBrandShowDl(activeBranding.showDrugLicence ?? true);
    setBrandPrintFormat(activeBranding.defaultPrintFormat || 'a4');
    setDefaultSupplyState(
      pharmacySettings?.defaultSupplyState || currentPharmacy?.state || 'Maharashtra'
    );
    setTaxRules(getEffectiveTaxRules(pharmacySettings));
  }, [currentPharmacy, pharmacySettings]);

  if (currentRole !== 'owner') {
    return (
      <div className="max-w-xl mx-auto py-16 px-4 text-center space-y-3">
        <div className="w-12 h-12 bg-amber-50 text-amber-700 rounded-full flex items-center justify-center mx-auto border border-amber-200">
          <Shield className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">Permission Denied</h2>
        <p className="text-xs text-slate-500">
          Only the pharmacy owner has access to pharmacy settings, tax profiles, and Udhaar configuration.
        </p>
      </div>
    );
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      setError('Invalid GSTIN format (must be 15 alphanumeric characters)');
      return;
    }
    const cleanPincode = pincode.trim();
    if (!isValidPincode(cleanPincode)) {
      setError('Invalid Pincode (must be exactly 6 digits)');
      return;
    }
    const cleanPhone = phone.trim().replace(/\s+/g, '');
    if (cleanPhone.length < 10 || cleanPhone.length > 15) {
      setError('Phone number must be between 10 and 15 characters');
      return;
    }
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 100) {
      setError('Pharmacy name must be between 2 and 100 characters');
      return;
    }
    const cleanAddress = addressLine.trim();
    if (cleanAddress.length < 3 || cleanAddress.length > 200) {
      setError('Address line must be between 3 and 200 characters');
      return;
    }
    const cleanCity = city.trim();
    if (cleanCity.length < 2 || cleanCity.length > 50) {
      setError('City must be between 2 and 50 characters');
      return;
    }
    const cleanState = state.trim();
    if (cleanState.length < 2 || cleanState.length > 50) {
      setError('State must be between 2 and 50 characters');
      return;
    }
    const cleanPrefix = invoicePrefix.trim().toUpperCase();
    if (!/^[A-Z]{2,6}$/.test(cleanPrefix)) {
      setError(t('onboarding.errPrefix'));
      return;
    }

    setIsSavingProfile(true);
    const nextBranding = {
      tagline: brandTagline.trim(),
      headerNote: brandHeaderNote.trim(),
      footerNote: brandFooterNote.trim(),
      termsAndConditions: brandTerms.trim(),
      showGstin: brandShowGstin,
      showDrugLicence: brandShowDl,
      defaultPrintFormat: brandPrintFormat,
    };
    try {
      await updatePharmacy({
        name: cleanName,
        addressLine: cleanAddress,
        city: cleanCity,
        state: cleanState,
        pincode: cleanPincode,
        phone: cleanPhone,
        gstin: cleanGstin || null,
        drugLicenceNo: drugLicenceNo.trim() || null,
        invoicePrefix: cleanPrefix,
        roundOffBill,
        requireScheduleHDetails: requireScheduleH,
        retentionNote: retentionNote.trim(),
        invoiceBranding: nextBranding,
      });
      await updatePharmacySettings({
        invoicePrefix: cleanPrefix,
        roundOffBill,
        requireScheduleHDetails: requireScheduleH,
        lowStockDefaultThreshold: Math.max(0, Number(lowStockDefault) || 0),
        expiryAlertDays: Math.min(365, Math.max(7, Number(expiryAlertDays) || 90)),
        enableBranches,
        retentionNote,
        invoiceBranding: nextBranding,
        defaultSupplyState: defaultSupplyState.trim() || state.trim() || null,
        taxClassificationRules: taxRules,
        udhaarEnabled,
        allowNewCreditSales,
        defaultCreditLimitPaise: defaultCreditLimitRupees.trim() ? Math.round(Number(defaultCreditLimitRupees) * 100) : null,
        defaultCreditPeriodDays: defaultCreditPeriodDays.trim() ? Math.max(0, Number(defaultCreditPeriodDays)) : null,
      });
      setFeedback('Pharmacy profile, tax classifications, and operational settings saved.');
    } catch (err: any) {
      setError(err.message || 'Failed to update settings');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const applyBrandingPreset = (preset: InvoiceBranding) => {
    setBrandTagline(preset.tagline || '');
    setBrandHeaderNote(preset.headerNote || '');
    setBrandFooterNote(preset.footerNote || '');
    setBrandTerms(preset.termsAndConditions || '');
    setBrandShowGstin(preset.showGstin ?? true);
    setBrandShowDl(preset.showDrugLicence ?? true);
    setBrandPrintFormat(preset.defaultPrintFormat || 'a4');
    setBrandingError(null);
    setBrandingFeedback(null);
  };

  const handleSaveBrandingOnly = async () => {
    setBrandingError(null);
    setBrandingFeedback(null);
    setError(null);
    setIsSavingBranding(true);
    try {
      await saveInvoiceBranding({
        tagline: brandTagline.trim(),
        headerNote: brandHeaderNote.trim(),
        footerNote: brandFooterNote.trim(),
        termsAndConditions: brandTerms.trim(),
        showGstin: brandShowGstin,
        showDrugLicence: brandShowDl,
        defaultPrintFormat: brandPrintFormat,
      });
      setBrandingFeedback('Invoice branding & print preferences saved.');
    } catch (err: any) {
      setBrandingError(err?.message || 'Unable to save invoice branding right now.');
    } finally {
      setIsSavingBranding(false);
    }
  };

  const handleSaveTaxRulesOnly = async (nextRules: TaxClassificationRule[]) => {
    setTaxRuleError(null);
    setIsSavingTaxRules(true);
    try {
      await updatePharmacySettings({
        taxClassificationRules: nextRules,
        defaultSupplyState: defaultSupplyState.trim() || state.trim() || null,
      });
      setTaxRules(nextRules);
      setFeedback('GST tax classification rules saved.');
    } catch (err: any) {
      setTaxRuleError(err?.message || 'Failed to save GST tax classification rules');
    } finally {
      setIsSavingTaxRules(false);
    }
  };

  const handleAddTaxRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setTaxRuleError(null);
    const candidate: TaxClassificationRule = {
      ruleId: `tax_rule_${Date.now()}`,
      name: newRuleName.trim(),
      hsnCode: normalizeHsnCode(newRuleHsnCode),
      taxCategory: newRuleCategory,
      gstPercent: newRuleCategory === 'taxable' ? newRuleGstPercent : 0,
      effectiveFrom: newRuleEffectiveFrom.trim() || getKolkataDateString(),
      effectiveTo: newRuleEffectiveTo.trim() || null,
      isDefault: newRuleIsDefault,
      notes: newRuleNotes.trim() || null,
    };
    const validation = validateTaxClassificationRule(candidate);
    if (!validation.valid) {
      setTaxRuleError(validation.error || 'Invalid tax classification rule.');
      return;
    }
    const baseRules = newRuleIsDefault
      ? taxRules.map((r) => ({ ...r, isDefault: false }))
      : taxRules;
    const next = [...baseRules, candidate];
    await handleSaveTaxRulesOnly(next);
    setNewRuleName('');
    setNewRuleHsnCode('');
    setNewRuleNotes('');
    setNewRuleIsDefault(false);
  };

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setBranchError(null);
    if (!isValidPincode(branchPincode)) {
      setBranchError('Invalid 6-digit pincode');
      return;
    }
    setIsSavingBranch(true);
    try {
      await upsertBranch({
        name: branchName.trim(),
        code: branchCode.trim().toUpperCase(),
        addressLine: branchAddress.trim(),
        city: branchCity.trim(),
        state: branchState.trim(),
        pincode: branchPincode.trim(),
        phone: branchPhone.trim(),
        isDefault: branchIsDefault || branches.length === 0,
        status: 'active',
      });
      if (!enableBranches) {
        await updatePharmacySettings({ enableBranches: true });
      }
      setIsBranchModalOpen(false);
      setBranchName('');
      setBranchCode('');
      setBranchAddress('');
      setBranchCity('');
      setBranchState('');
      setBranchPincode('');
      setBranchPhone('');
      setBranchIsDefault(false);
      setFeedback('Branch created and saved.');
    } catch (err: any) {
      setBranchError(err?.message || 'Failed to save branch');
    } finally {
      setIsSavingBranch(false);
    }
  };



  const currentPharmacyMembers = memberships.filter(
    (m) => m.pharmacyId === currentPharmacy?.pharmacyId && m.status === 'active'
  );

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 pb-6 md:pb-8 space-y-6 text-xs">
      <BulkImportCsvModal
        open={isCsvModalOpen}
        onClose={() => setIsCsvModalOpen(false)}
        onImported={(count) => {
          setFeedback(`Successfully imported ${count} pharmacy products and barcodes.`);
        }}
      />

      {/* Header */}
      <div>
        <h1 className="text-xl font-bold text-slate-900">{t('settings.title')}</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          {t('settings.subtitle')}
        </p>
      </div>

      {/* Counter Language & Formatting Card */}
      <section className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Languages className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" />
            <div>
              <h2 className="font-bold text-sm text-slate-900">{t('settings.languageTitle')}</h2>
              <p className="text-[11px] text-slate-500 mt-0.5">{t('settings.languageDesc')}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('nav.language')}>
            {Object.values(SUPPORTED_LOCALES).map((loc) => (
              <button
                key={loc.code}
                type="button"
                onClick={() => setLocale(loc.code)}
                className={`px-3.5 py-2 rounded-xl border text-xs font-semibold min-h-[44px] transition ${
                  locale === loc.code
                    ? 'bg-teal-700 border-teal-700 text-white shadow-xs'
                    : 'bg-slate-50 border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {loc.nativeName} ({loc.englishName})
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Receipt Printers & ESC/POS Hardware Card */}
      <section className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-100">
          <div className="flex items-start gap-2.5">
            <Printer className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" />
            <div>
              <h2 className="font-bold text-sm text-slate-900">{t('settings.printerTitle')}</h2>
              <p className="text-[11px] text-slate-500 mt-0.5">{t('settings.printerDesc')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsTestPrintModalOpen(true)}
            className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 min-h-[44px]"
          >
            <Printer className="w-4 h-4" />
            <span>{t('print.openPreview')}</span>
          </button>
        </div>

        <PrinterSettingsPanel pharmacy={currentPharmacy} />
      </section>

      <PrintPreviewModal
        open={isTestPrintModalOpen}
        onClose={() => setIsTestPrintModalOpen(false)}
        document={buildTestPrintDocument(currentPharmacy)}
        pharmacy={currentPharmacy}
      />

      {feedback && (
        <div className="p-3 bg-teal-50 border border-teal-200 rounded-xl text-teal-800 font-semibold flex items-center gap-2">
          <CheckCircle className="w-4 h-4 text-teal-600 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {error && (
        <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-semibold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Pharmacy Details Form */}
      <form onSubmit={handleSaveProfile} noValidate className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex items-center gap-2 font-bold text-sm text-slate-900 pb-2 border-b border-slate-100">
          <Building className="w-4 h-4 text-teal-700" />
          <span>Store & Tax Profile</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label htmlFor="settings-name" className="block font-semibold text-slate-700 mb-1">
              Pharmacy Name *
            </label>
            <input
              id="settings-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
            />
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="settings-address" className="block font-semibold text-slate-700 mb-1">
              Address *
            </label>
            <input
              id="settings-address"
              type="text"
              required
              value={addressLine}
              onChange={(e) => setAddressLine(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
            />
          </div>

          <div>
            <label htmlFor="settings-city" className="block font-semibold text-slate-700 mb-1">
              City *
            </label>
            <input
              id="settings-city"
              type="text"
              required
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
            />
          </div>

          <div>
            <label htmlFor="settings-state" className="block font-semibold text-slate-700 mb-1">
              State *
            </label>
            <input
              id="settings-state"
              type="text"
              required
              value={state}
              onChange={(e) => setState(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
            />
          </div>

          <div>
            <label htmlFor="settings-pincode" className="block font-semibold text-slate-700 mb-1">
              Pincode (6 digits) *
            </label>
            <input
              id="settings-pincode"
              type="text"
              required
              maxLength={6}
              value={pincode}
              onChange={(e) => setPincode(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] font-mono"
            />
          </div>

          <div>
            <label htmlFor="settings-phone" className="block font-semibold text-slate-700 mb-1">
              Phone Number *
            </label>
            <input
              id="settings-phone"
              type="text"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
            />
          </div>

          <div>
            <label htmlFor="settings-gstin" className="block font-semibold text-slate-700 mb-1">
              GSTIN (15 characters)
            </label>
            <input
              id="settings-gstin"
              type="text"
              value={gstin}
              onChange={(e) => setGstin(e.target.value.toUpperCase())}
              placeholder="e.g. 27AABCU9603R1ZM"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] font-mono uppercase"
            />
          </div>

          <div>
            <label htmlFor="settings-dl" className="block font-semibold text-slate-700 mb-1">
              Drug Licence Number
            </label>
            <input
              id="settings-dl"
              type="text"
              value={drugLicenceNo}
              onChange={(e) => setDrugLicenceNo(e.target.value)}
              placeholder="e.g. MH-MZ-2026-9921"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px]"
            />
          </div>

          <div>
            <label htmlFor="settings-prefix" className="block font-semibold text-slate-700 mb-1">
              Invoice Prefix (2-6 letters)
            </label>
            <input
              id="settings-prefix"
              type="text"
              maxLength={6}
              value={invoicePrefix}
              onChange={(e) => setInvoicePrefix(e.target.value.toUpperCase())}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] font-mono uppercase"
            />
          </div>
          <div>
            <label htmlFor="settings-low-stock" className="block font-semibold text-slate-700 mb-1">
              Default Low-Stock Alert Threshold
            </label>
            <input
              id="settings-low-stock"
              type="number"
              min={0}
              max={10000}
              value={lowStockDefault}
              onChange={(e) => setLowStockDefault(parseInt(e.target.value, 10) || 0)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="settings-expiry-days" className="block font-semibold text-slate-700 mb-1">
              Expiry Alert Window (Days)
            </label>
            <input
              id="settings-expiry-days"
              type="number"
              min={7}
              max={365}
              value={expiryAlertDays}
              onChange={(e) => setExpiryAlertDays(parseInt(e.target.value, 10) || 90)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[44px] tabular-nums"
            />
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="settings-retention-note" className="block font-semibold text-slate-700 mb-1">
              Pharmacy Statutory Retention Policy Note
            </label>
            <input
              id="settings-retention-note"
              type="text"
              value={retentionNote}
              onChange={(e) => setRetentionNote(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs min-h-[44px]"
            />
            <p className="text-[11px] text-slate-400 mt-1">
              Indian Pharmacy Drugs &amp; Cosmetics Rules prescribe that retail prescription records and sales registers are retained for at least 2 to 5 years.
            </p>
          </div>
        </div>

        {/* Toggles */}
        <div className="pt-2 space-y-3 border-t border-slate-100">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={roundOffBill}
              onChange={(e) => setRoundOffBill(e.target.checked)}
              className="w-5 h-5 rounded text-teal-700 focus:ring-teal-600"
            />
            <div>
              <span className="font-semibold text-slate-900">Round off Grand Total to whole rupees</span>
              <p className="text-[11px] text-slate-500">Automatically rounds 50+ paise up, and stores the exact round-off amount on the invoice.</p>
            </div>
          </label>

          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={requireScheduleH}
              onChange={(e) => setRequireScheduleH(e.target.checked)}
              className="w-5 h-5 rounded text-teal-700 focus:ring-teal-600"
            />
            <div>
              <span className="font-semibold text-slate-900">Enforce Schedule H Prescription Details at POS</span>
              <p className="text-[11px] text-slate-500">Requires entering doctor's name and registration number before dispensing Schedule H drugs.</p>
            </div>
          </label>

          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={enableBranches}
              onChange={(e) => setEnableBranches(e.target.checked)}
              className="w-5 h-5 rounded text-teal-700 focus:ring-teal-600"
            />
            <div>
              <span className="font-semibold text-slate-900">Enable Multi-Branch Operations</span>
              <p className="text-[11px] text-slate-500">Allows switching counter locations in the top navigation bar.</p>
            </div>
          </label>
        </div>

        {/* Invoice Branding & Print Format */}
        <div id="invoice-branding-section" className="pt-4 space-y-4 border-t border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-sm text-slate-900">Invoice Branding &amp; Print Preferences</div>
              <p className="text-[11px] text-slate-500">
                Customize header tagline, notes, terms, statutory numbers, and default paper format across A4, thermal bills, PDFs, and shared links.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() =>
                  applyBrandingPreset({
                    tagline: 'Trusted Neighbourhood Pharmacy',
                    headerNote: 'Genuine medicines · Free home delivery within 3 km',
                    footerNote: 'Thank you for choosing us! Wishing you a speedy recovery.',
                    termsAndConditions:
                      'Medicines once dispensed cannot be returned without the original GST bill within 7 days. Open strips and cold-chain items are non-returnable.',
                    showGstin: true,
                    showDrugLicence: true,
                    defaultPrintFormat: 'a4',
                  })
                }
                className="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg text-[11px] font-semibold"
              >
                Community Pharmacy
              </button>
              <button
                type="button"
                onClick={() =>
                  applyBrandingPreset({
                    tagline: '24x7 Chemist & Wellness Store',
                    headerNote: 'Open 24 Hours · WhatsApp prescription refills available',
                    footerNote: 'Verify batch & expiry at counter. Keep medicines out of reach of children.',
                    termsAndConditions:
                      'Schedule H & H1 drugs are dispensed strictly against a valid registered medical practitioner prescription.',
                    showGstin: true,
                    showDrugLicence: true,
                    defaultPrintFormat: 'a4',
                  })
                }
                className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-semibold"
              >
                24x7 Care
              </button>
              <button
                type="button"
                onClick={() =>
                  applyBrandingPreset({
                    tagline: 'Express Retail Pharmacy',
                    headerNote: 'Fast Counter Billing',
                    footerNote: 'Thank you! Visit again.',
                    termsAndConditions: 'Exchange within 7 days with original bill only.',
                    showGstin: true,
                    showDrugLicence: true,
                    defaultPrintFormat: 'thermal80',
                  })
                }
                className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-semibold"
              >
                80mm Thermal
              </button>
              <button
                type="button"
                onClick={() =>
                  applyBrandingPreset({
                    tagline: '',
                    headerNote: '',
                    footerNote: '',
                    termsAndConditions: '',
                    showGstin: true,
                    showDrugLicence: true,
                    defaultPrintFormat: 'a4',
                  })
                }
                className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-500 border border-slate-200 rounded-lg text-[11px] font-medium"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="settings-brand-tagline" className="block font-semibold text-slate-700 mb-1">
                  Invoice Tagline
                </label>
                <input
                  id="settings-brand-tagline"
                  type="text"
                  maxLength={120}
                  value={brandTagline}
                  onChange={(e) => setBrandTagline(e.target.value)}
                  placeholder="e.g. Trusted Community Pharmacy"
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[42px]"
                />
              </div>
              <div>
                <label htmlFor="settings-brand-format" className="block font-semibold text-slate-700 mb-1">
                  Default Print Format
                </label>
                <select
                  id="settings-brand-format"
                  value={brandPrintFormat}
                  onChange={(e) => setBrandPrintFormat(e.target.value as 'a4' | 'thermal80')}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[42px]"
                >
                  <option value="a4">A4 Tax Invoice</option>
                  <option value="thermal80">80mm Thermal Receipt</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="settings-brand-header" className="block font-semibold text-slate-700 mb-1">
                  Header Note (Optional)
                </label>
                <input
                  id="settings-brand-header"
                  type="text"
                  maxLength={240}
                  value={brandHeaderNote}
                  onChange={(e) => setBrandHeaderNote(e.target.value)}
                  placeholder="e.g. Home delivery available within 3 km"
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[42px]"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="settings-brand-footer" className="block font-semibold text-slate-700 mb-1">
                  Footer Note
                </label>
                <input
                  id="settings-brand-footer"
                  type="text"
                  maxLength={240}
                  value={brandFooterNote}
                  onChange={(e) => setBrandFooterNote(e.target.value)}
                  placeholder="e.g. Thank you for visiting! Get well soon."
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[42px]"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="settings-brand-terms" className="block font-semibold text-slate-700 mb-1">
                  Terms &amp; Conditions
                </label>
                <textarea
                  id="settings-brand-terms"
                  rows={2}
                  maxLength={500}
                  value={brandTerms}
                  onChange={(e) => setBrandTerms(e.target.value)}
                  placeholder="e.g. Medicines once sold cannot be returned without original bill."
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="sm:col-span-2 flex flex-wrap gap-6 pt-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={brandShowGstin}
                    onChange={(e) => setBrandShowGstin(e.target.checked)}
                    className="w-4 h-4 rounded text-teal-700"
                  />
                  <span className="font-semibold text-slate-800">Show GSTIN on printed/shared invoices</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={brandShowDl}
                    onChange={(e) => setBrandShowDl(e.target.checked)}
                    className="w-4 h-4 rounded text-teal-700"
                  />
                  <span className="font-semibold text-slate-800">Show Drug Licence No. on invoices</span>
                </label>
              </div>
            </div>

            {/* Live Invoice Branding Preview */}
            <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                <span>Live {brandPrintFormat === 'thermal80' ? '80mm Thermal' : 'A4 Tax Invoice'} Preview</span>
                <span className="text-teal-700 font-mono">{(invoicePrefix || 'MZ').toUpperCase()}/26-27/001</span>
              </div>
              <div
                className={`bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs mx-auto text-[11px] text-slate-700 space-y-2 ${
                  brandPrintFormat === 'thermal80' ? 'max-w-[270px] font-mono text-[10px]' : 'w-full'
                }`}
              >
                <div className="text-center border-b border-dashed border-slate-200 pb-2 space-y-0.5">
                  <div className="font-bold text-slate-900 text-xs">{name.trim() || 'Your Pharmacy Name'}</div>
                  {brandTagline.trim() && (
                    <div className="text-teal-700 font-medium">{brandTagline.trim()}</div>
                  )}
                  <div className="text-[10px] text-slate-500">
                    {[addressLine.trim(), city.trim(), state.trim(), pincode.trim()].filter(Boolean).join(', ') ||
                      'Pharmacy Address'}
                    {phone.trim() ? ` · Ph: ${phone.trim()}` : ''}
                  </div>
                  {(brandShowGstin || brandShowDl) && (
                    <div className="text-[10px] text-slate-600 flex flex-wrap justify-center gap-x-2">
                      {brandShowGstin && <span>GSTIN: {gstin.trim() || '27AABCU9603R1ZM'}</span>}
                      {brandShowDl && <span>DL: {drugLicenceNo.trim() || 'MH-MZ-2026-9921'}</span>}
                    </div>
                  )}
                  {brandHeaderNote.trim() && (
                    <div className="mt-1 px-2 py-0.5 bg-teal-50 text-teal-800 rounded text-[10px] font-medium">
                      {brandHeaderNote.trim()}
                    </div>
                  )}
                </div>

                <div className="space-y-1 border-b border-dashed border-slate-200 pb-2">
                  <div className="flex justify-between font-semibold text-slate-500 text-[10px]">
                    <span>Item</span>
                    <span>Total</span>
                  </div>
                  <div className="flex justify-between text-slate-800">
                    <span>Paracetamol 650mg (1x15)</span>
                    <span className="tabular-nums font-semibold">₹32.00</span>
                  </div>
                </div>

                {brandFooterNote.trim() && (
                  <div className="text-center font-semibold text-slate-800">{brandFooterNote.trim()}</div>
                )}
                {brandTerms.trim() && (
                  <div className="text-[10px] text-slate-500 leading-snug border-t border-slate-100 pt-1.5">
                    <span className="font-semibold text-slate-600">Terms: </span>
                    {brandTerms.trim()}
                  </div>
                )}
              </div>
            </div>
          </div>

          {brandingError && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-semibold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{brandingError}</span>
            </div>
          )}

          {brandingFeedback && (
            <div role="status" className="p-3 bg-teal-50 border border-teal-200 rounded-xl text-teal-800 font-semibold flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-teal-600 shrink-0" />
              <span>{brandingFeedback}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isSavingBranding || isSavingProfile}
              onClick={() => void handleSaveBrandingOnly()}
              className="px-4 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold rounded-xl min-h-[40px] flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isSavingBranding ? 'Saving Branding...' : 'Save Invoice Branding'}</span>
            </button>
            <button
              type="button"
              onClick={() => setIsTestPrintModalOpen(true)}
              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl min-h-[40px] flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Test Print Slip</span>
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div role="status" className="p-3 bg-teal-50 border border-teal-200 rounded-xl text-teal-800 font-semibold flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-teal-600 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={isSavingProfile}
          className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold rounded-xl min-h-[44px]"
        >
          {isSavingProfile ? 'Saving Settings...' : 'Save Pharmacy Settings'}
        </button>
      </form>

      {/* GST Tax Classifications & Place of Supply Section */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
            <ReceiptIndianRupee className="w-4 h-4 text-teal-700" />
            <span>GST Tax Classifications &amp; Effective Dates ({taxRules.length})</span>
          </div>
          <button
            type="button"
            disabled={isSavingTaxRules}
            onClick={() => void handleSaveTaxRulesOnly(DEFAULT_TAX_CLASSIFICATION_RULES)}
            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg flex items-center gap-1.5 min-h-[36px]"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Restore Standard Pharmacy GST Rules</span>
          </button>
        </div>

        <p className="text-[11px] text-slate-600 leading-relaxed">
          Centralized GST classification rules resolve CGST/SGST (intra-state) vs IGST (inter-state), HSN matching, and effective date ranges across billing and GST compliance reports.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label htmlFor="settings-default-pos-state" className="block font-semibold text-slate-700 mb-1">
              Default Place of Supply State (Home State)
            </label>
            <div className="flex gap-2">
              <input
                id="settings-default-pos-state"
                type="text"
                value={defaultSupplyState}
                onChange={(e) => setDefaultSupplyState(e.target.value)}
                placeholder="e.g. Maharashtra"
                className="flex-1 p-2.5 bg-slate-50 border border-slate-300 rounded-xl min-h-[40px]"
              />
              <button
                type="button"
                disabled={isSavingTaxRules}
                onClick={() => void handleSaveTaxRulesOnly(taxRules)}
                className="px-3 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl min-h-[40px]"
              >
                Save State
              </button>
            </div>
          </div>
        </div>

        {taxRuleError && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {taxRuleError}
          </div>
        )}

        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                <th className="py-2 px-3">Classification Name</th>
                <th className="py-2 px-3">HSN Code</th>
                <th className="py-2 px-3">Category</th>
                <th className="py-2 px-3">GST %</th>
                <th className="py-2 px-3">Effective Window</th>
                <th className="py-2 px-3">Default</th>
                <th className="py-2 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {taxRules.map((rule) => (
                <tr key={rule.ruleId} className="hover:bg-slate-50/70">
                  <td className="py-2 px-3">
                    <div className="font-semibold text-slate-900">{rule.name}</div>
                    {rule.notes && <div className="text-[10px] text-slate-500">{rule.notes}</div>}
                  </td>
                  <td className="py-2 px-3 font-mono font-semibold text-slate-700">{rule.hsnCode}</td>
                  <td className="py-2 px-3 capitalize text-slate-700">{rule.taxCategory.replace('_', ' ')}</td>
                  <td className="py-2 px-3 font-mono tabular-nums font-semibold text-slate-900">
                    {rule.gstPercent}%
                  </td>
                  <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                    {rule.effectiveFrom} → {rule.effectiveTo || 'Open'}
                  </td>
                  <td className="py-2 px-3">
                    <button
                      type="button"
                      disabled={isSavingTaxRules}
                      onClick={() => {
                        const updated = taxRules.map((r) => ({
                          ...r,
                          isDefault: r.ruleId === rule.ruleId,
                        }));
                        void handleSaveTaxRulesOnly(updated);
                      }}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold min-h-[34px] ${
                        rule.isDefault
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}
                    >
                      {rule.isDefault ? 'Default' : 'Set Default'}
                    </button>
                  </td>
                  <td className="py-2 px-3 text-right">
                    <button
                      type="button"
                      disabled={isSavingTaxRules || taxRules.length <= 1}
                      onClick={() => {
                        const remaining = taxRules.filter((r) => r.ruleId !== rule.ruleId);
                        void handleSaveTaxRulesOnly(remaining);
                      }}
                      title="Remove rule"
                      aria-label={`Remove ${rule.name} tax rule`}
                      className="min-w-[34px] min-h-[34px] inline-flex items-center justify-center rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600 disabled:opacity-40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form onSubmit={handleAddTaxRule} className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 pt-2 border-t border-slate-100 text-xs items-end">
          <div className="sm:col-span-2">
            <label htmlFor="tax-rule-name" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Classification Name *
            </label>
            <input
              id="tax-rule-name"
              type="text"
              value={newRuleName}
              onChange={(e) => setNewRuleName(e.target.value)}
              placeholder="e.g. Topical Cosmetics & Skincare (18%)"
              required
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl text-xs"
            />
          </div>
          <div>
            <label htmlFor="tax-rule-hsn" className="block text-[11px] font-semibold text-slate-600 mb-1">
              HSN Code (4-8 digits) *
            </label>
            <input
              id="tax-rule-hsn"
              type="text"
              maxLength={8}
              value={newRuleHsnCode}
              onChange={(e) => setNewRuleHsnCode(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="e.g. 3304"
              required
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor="tax-rule-cat" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Category
            </label>
            <select
              id="tax-rule-cat"
              value={newRuleCategory}
              onChange={(e) => {
                const nextCat = e.target.value as TaxCategory;
                setNewRuleCategory(nextCat);
                if (nextCat !== 'taxable') {
                  setNewRuleGstPercent(0);
                }
              }}
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl text-xs"
            >
              <option value="taxable">Taxable</option>
              <option value="exempt">Exempt</option>
              <option value="nil_rated">Nil-Rated</option>
              <option value="non_gst">Non-GST</option>
            </select>
          </div>
          <div>
            <label htmlFor="tax-rule-gst" className="block text-[11px] font-semibold text-slate-600 mb-1">
              GST %
            </label>
            <select
              id="tax-rule-gst"
              value={newRuleCategory === 'taxable' ? newRuleGstPercent : 0}
              disabled={newRuleCategory !== 'taxable'}
              onChange={(e) => setNewRuleGstPercent(Number(e.target.value) as 0 | 5 | 12 | 18)}
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl text-xs disabled:opacity-60"
            >
              <option value={0}>0%</option>
              <option value={5}>5%</option>
              <option value={12}>12%</option>
              <option value={18}>18%</option>
            </select>
          </div>
          <div>
            <label htmlFor="tax-rule-notes" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Notes (Optional)
            </label>
            <input
              id="tax-rule-notes"
              type="text"
              value={newRuleNotes}
              onChange={(e) => setNewRuleNotes(e.target.value)}
              placeholder="Schedule / notification note"
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="tax-rule-from" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Effective From (IST) *
            </label>
            <input
              id="tax-rule-from"
              type="date"
              value={newRuleEffectiveFrom}
              onChange={(e) => setNewRuleEffectiveFrom(e.target.value)}
              required
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="tax-rule-to" className="block text-[11px] font-semibold text-slate-600 mb-1">
              Effective To (Optional)
            </label>
            <input
              id="tax-rule-to"
              type="date"
              value={newRuleEffectiveTo}
              onChange={(e) => setNewRuleEffectiveTo(e.target.value)}
              className="w-full p-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs"
            />
          </div>
          <label className="flex items-center gap-2 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={newRuleIsDefault}
              onChange={(e) => setNewRuleIsDefault(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
            <span className="font-medium text-slate-700">Set as Default</span>
          </label>
          <button
            type="submit"
            disabled={isSavingTaxRules}
            className="px-3 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold rounded-xl flex items-center justify-center gap-1 min-h-[38px]"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Rule</span>
          </button>
        </form>
      </div>

      {/* Branches Management Section */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
            <GitBranch className="w-4 h-4 text-teal-700" />
            <span>Branches ({branches.length})</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setBranchError(null);
              setBranchCity(currentPharmacy?.city || '');
              setBranchState(currentPharmacy?.state || '');
              setBranchPincode(currentPharmacy?.pincode || '');
              setBranchPhone(currentPharmacy?.phone || '');
              setIsBranchModalOpen(true);
            }}
            className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg min-h-[36px]"
          >
            + Add Branch
          </button>
        </div>

        {branches.length === 0 ? (
          <p className="text-slate-500">
            No additional branches configured yet. Default operations use your primary pharmacy store.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {branches.map((br) => (
              <div key={br.branchId} className="py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-900">
                    {br.name} <span className="font-mono text-slate-500">({br.code})</span>
                    {br.isDefault && (
                      <span className="ml-2 px-1.5 py-0.5 text-[10px] font-bold bg-teal-50 text-teal-700 rounded">
                        Default
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {br.addressLine}, {br.city} - {br.pincode}
                  </div>
                </div>
                <span className="text-[10px] uppercase font-bold text-slate-500">{br.status}</span>
              </div>
            ))}
          </div>
        )}

        {/* Reversible Multi-Branch Schema Migration (Owner-Only) */}
        {branches.length > 0 && (
          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold text-slate-900">
                  Reversible Branch Schema Migration
                </div>
                <p className="text-[11px] text-slate-600">
                  Backfill unbranched batches, sales, purchases, and movements onto a target default branch while keeping shared product/supplier/customer masters org-wide.
                </p>
              </div>
              {pharmacySettings?.lastBranchMigrationId && (
                <span className="px-2 py-1 rounded bg-teal-50 border border-teal-200 text-teal-800 font-mono text-[10px] font-semibold">
                  Last Migration: {pharmacySettings.lastBranchMigrationId}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label
                  htmlFor="migration-default-branch"
                  className="block text-[11px] font-semibold text-slate-700 mb-1"
                >
                  Target Default Branch
                </label>
                <select
                  id="migration-default-branch"
                  value={migrationDefaultBranchId}
                  onChange={(e) => setMigrationDefaultBranchId(e.target.value)}
                  className="p-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold"
                >
                  {branches.map((b) => (
                    <option key={b.branchId} value={b.branchId}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                disabled={isMigrating || !migrationDefaultBranchId}
                onClick={async () => {
                  setError(null);
                  setIsMigrating(true);
                  try {
                    const res = await runBranchMigration({
                      action: 'plan',
                      defaultBranchId: migrationDefaultBranchId,
                    });
                    setMigrationPlanCounts(res.counts);
                    setFeedback(
                      `Migration dry-run complete: ${res.counts.total ?? 0} unbranched record(s) found.`
                    );
                  } catch (err: any) {
                    setError(err?.message || 'Failed to plan branch migration.');
                  } finally {
                    setIsMigrating(false);
                  }
                }}
                className="px-3.5 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 rounded-lg font-semibold min-h-[38px]"
              >
                Plan Migration (Dry Run)
              </button>

              <button
                type="button"
                disabled={isMigrating || !migrationDefaultBranchId}
                onClick={() => setMigrationConfirmAction('apply')}
                className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white rounded-lg font-semibold min-h-[38px]"
              >
                Apply Migration
              </button>

              {pharmacySettings?.lastBranchMigrationId && (
                <button
                  type="button"
                  disabled={isMigrating}
                  onClick={() => setMigrationConfirmAction('rollback')}
                  className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 rounded-lg font-semibold min-h-[38px]"
                >
                  Rollback Last Migration
                </button>
              )}
            </div>

            {migrationPlanCounts && (
              <div className="p-2.5 bg-white border border-slate-200 rounded-lg flex flex-wrap gap-3 text-[11px] text-slate-700 tabular-nums">
                <span>Batches: <strong>{migrationPlanCounts.batches ?? 0}</strong></span>
                <span>Purchases: <strong>{migrationPlanCounts.purchases ?? 0}</strong></span>
                <span>Sales: <strong>{migrationPlanCounts.sales ?? 0}</strong></span>
                <span>Movements: <strong>{migrationPlanCounts.stockMovements ?? 0}</strong></span>
                <span>Returns: <strong>{migrationPlanCounts.returns ?? 0}</strong></span>
                <span>Held Bills: <strong>{migrationPlanCounts.heldBills ?? 0}</strong></span>
                <span>Total Unbranched: <strong>{migrationPlanCounts.total ?? 0}</strong></span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Account Security & Credential Linking */}
      <AccountSecurityCard />

      {/* Unified Medicine Catalogue & Pharmacy CSV Import Section */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
            <Database className="w-4 h-4 text-teal-700" />
            <span>Global Medicine Reference &amp; Pharmacy Imports</span>
          </div>
          {!firebaseUser ? (
            <button
              type="button"
              disabled={authBusy}
              onClick={() => void signIn()}
              className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg font-semibold flex items-center gap-1.5 min-h-[36px]"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>{authBusy ? 'Signing in...' : 'Sign in with Google'}</span>
            </button>
          ) : (
            <span className="text-[11px] font-semibold text-emerald-700">
              Signed in as {firebaseUser.email}
            </span>
          )}
        </div>

        <div className="p-3.5 bg-teal-50 border border-teal-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div className="font-bold text-teal-950">
              {refStats?.totalCount
                ? `${refStats.totalCount.toLocaleString()} Indian Medicines Reference Index Active`
                : 'Indian Medicines Reference Index Active'}
            </div>
            <p className="text-[11px] text-teal-800 mt-0.5 leading-relaxed">
              Connected to the unified authoritative <code className="font-mono">medicineCatalogue</code> and local reference index for instant name/salt matching, ranked barcode/OCR candidate confirmation, and pharmacy product imports.
            </p>
          </div>
          <span className="px-2.5 py-1 bg-teal-700 text-white text-[11px] font-bold rounded-lg shrink-0 self-start sm:self-center">
            Unified Ready
          </span>
        </div>

        <p className="text-slate-600 leading-relaxed">
          Upload your pharmacy&apos;s stock CSV to create scoped inventory SKUs and link EAN-13/GTIN barcodes directly inside <code className="font-mono text-slate-800">products</code> and <code className="font-mono text-slate-800">productBarcodes</code>.
        </p>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setIsCsvModalOpen(true)}
            className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white font-semibold rounded-xl flex items-center gap-2 min-h-[44px]"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Bulk Import CSV to Pharmacy</span>
          </button>
          <Link
            to="/easyswitch"
            className="px-4 py-2.5 bg-white hover:bg-teal-50 border border-teal-300 text-teal-900 font-semibold rounded-xl flex items-center gap-2 min-h-[44px]"
          >
            <Database className="w-4 h-4 text-teal-700" />
            <span>Open EasySwitch Data Migration Centre</span>
          </Link>
        </div>
        <p className="text-[11px] text-slate-500">
          Migrating from EasySol, Marg ERP, Vyapar, myBillBook, Excel, or custom CSV exports? EasySwitch adds column mapping, dry-run validation, duplicate protection, and reconciliation reports.
        </p>
      </div>

      {/* SaaS Subscription & Plan (separate from Staff & Access Roles) */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
            <CreditCard className="w-4 h-4 text-teal-700" />
            <span>SaaS Subscription &amp; Plan</span>
          </div>
          <Link
            to="/billing"
            className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-lg font-semibold text-xs transition inline-flex items-center min-h-[36px]"
          >
            View Billing &amp; Renewal
          </Link>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-medium text-slate-500">Current Plan</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5">
              {PLAN_CATALOG[subscriptionAccess.planId].name}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-medium text-slate-500">Subscription Status</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5 capitalize">
              {subscriptionAccess.effectiveStatus.replace('_', ' ')}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div className="text-[11px] font-medium text-slate-500">Expiry Date</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5">
              {subscriptionAccess.expiresAtIso
                ? new Date(subscriptionAccess.expiresAtIso).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })
                : 'Not set'}
            </div>
          </div>
        </div>
        <p className="text-[11px] text-slate-500 leading-relaxed">
          Your SaaS subscription controls platform plan limits and billing status separately from store operations. Subscription activation and renewals are managed by the Super Admin.
        </p>
      </div>

      {/* Pharmacy Udhaar Settings Section */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
            <ReceiptIndianRupee className="w-4 h-4 text-teal-700" />
            <span>Pharmacy Udhaar &amp; Credit Sales Settings</span>
          </div>
          <span className="text-[11px] font-medium text-teal-700 bg-teal-50 px-2 py-0.5 rounded-md">
            {udhaarEnabled ? 'Udhaar Active' : 'Udhaar Disabled'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer">
            <div>
              <div className="font-semibold text-xs text-slate-900">Enable Udhaar Feature</div>
              <div className="text-[11px] text-slate-500">Allow tracking customer credit and dues</div>
            </div>
            <input
              type="checkbox"
              checked={udhaarEnabled}
              onChange={(e) => setUdhaarEnabled(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
          </label>

          <label className="flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer">
            <div>
              <div className="font-semibold text-xs text-slate-900">Allow New Credit Sales</div>
              <div className="text-[11px] text-slate-500">Enable or pause new credit sales at POS checkout</div>
            </div>
            <input
              type="checkbox"
              checked={allowNewCreditSales}
              disabled={!udhaarEnabled}
              onChange={(e) => setAllowNewCreditSales(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700 disabled:opacity-50"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-700">Default Credit Limit (₹)</label>
            <input
              type="number"
              min="0"
              step="100"
              value={defaultCreditLimitRupees}
              onChange={(e) => setDefaultCreditLimitRupees(e.target.value)}
              placeholder="e.g. 10000"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold"
            />
            <p className="text-[10px] text-slate-500">Default credit ceiling applied when customer limit is unset.</p>
          </div>

          <div className="space-y-1">
            <label className="block text-xs font-semibold text-slate-700">Default Credit Period (Days)</label>
            <input
              type="number"
              min="0"
              max="365"
              value={defaultCreditPeriodDays}
              onChange={(e) => setDefaultCreditPeriodDays(e.target.value)}
              placeholder="e.g. 30"
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold"
            />
            <p className="text-[10px] text-slate-500">Number of days before credit invoice is due for payment.</p>
          </div>
        </div>
      </div>

      {/* Legacy Session Data Backup & Migration */}
      {legacySessionSummary.hasData && (
        <div className="bg-amber-50 p-5 rounded-2xl border border-amber-200 space-y-3">
          <div className="font-bold text-sm text-amber-950">Legacy Browser Session Data Detected</div>
          <p className="text-amber-900">
            Found {legacySessionSummary.productsCount} products, {legacySessionSummary.batchesCount} batches, and{' '}
            {legacySessionSummary.salesCount} sales in legacy <code className="font-mono">sessionStorage</code>.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={exportLegacySession}
              className="px-3.5 py-2 bg-white border border-amber-300 text-amber-900 rounded-xl font-semibold flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON Backup</span>
            </button>
            <button
              type="button"
              disabled={isImportingLegacy}
              onClick={async () => {
                setIsImportingLegacy(true);
                setError(null);
                try {
                  const res = await importLegacySession();
                  setFeedback(
                    `Imported ${res.productsImported} products, ${res.barcodesImported} barcodes${
                      res.openingBatchPurchaseId ? ', and opening stock' : ''
                    }.${res.errors.length > 0 ? ` (${res.errors.length} warnings)` : ''}`
                  );
                } catch (err: any) {
                  setError(err?.message || 'Failed to import legacy data');
                } finally {
                  setIsImportingLegacy(false);
                }
              }}
              className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl font-semibold flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{isImportingLegacy ? 'Importing...' : 'Import Products & Stock to Cloud'}</span>
            </button>
            <button
              type="button"
              onClick={clearLegacySession}
              className="px-3.5 py-2 bg-white border border-slate-300 text-slate-700 rounded-xl font-semibold"
            >
              Clear Legacy Cache
            </button>
          </div>
        </div>
      )}

      {/* AI Assistance, Usage & Cost Controls (Owner-Only) */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-teal-700" />
              <span>{t('ai.controls.title')}</span>
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">{t('ai.controls.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={() => void loadAiUsageSummary()}
            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-semibold flex items-center gap-1.5 min-h-[36px]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Usage</span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Today&apos;s AI Calls (IST)</div>
            <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
              {aiUsage ? `${aiUsage.usage.totalCalls} / ${aiUsage.policy.maxDailyCalls}` : '—'}
            </div>
            <div className="text-[10px] text-slate-500">
              {aiUsage ? `${aiUsage.remainingDailyCalls} remaining today` : 'Loading...'}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Est. Daily Cost</div>
            <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
              {aiUsage
                ? `₹${aiUsage.usage.estimatedCostInr.toFixed(2)} / ₹${aiUsage.policy.dailyBudgetInr.toFixed(0)}`
                : '—'}
            </div>
            <div className="text-[10px] text-slate-500 tabular-nums">
              {aiUsage ? `USD $${aiUsage.usage.estimatedCostUsd.toFixed(4)}` : ''}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Burst Rate (1m)</div>
            <div className="text-base font-bold text-slate-900 tabular-nums mt-0.5">
              {aiUsage ? `${aiUsage.callsInCurrentMinute} / ${aiUsage.policy.maxCallsPerMinute}` : '—'}
            </div>
            <div className="text-[10px] text-slate-500">
              {aiUsage ? `${aiUsage.usage.blockedCalls} throttled today` : ''}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Server Key Status</div>
            <div className="text-xs font-bold text-slate-900 mt-1">
              {aiUsage
                ? aiUsage.apiKeyConfigured
                  ? 'Configured (Server-only)'
                  : 'Missing — Fallback Active'
                : 'Checking...'}
            </div>
            <div className="text-[10px] text-slate-500">Never exposed to browser</div>
          </div>
        </div>

        {aiUsage && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-700 flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
            <span>Photo OCR: <strong>{aiUsage.usage.byFeature.photo_ocr}</strong></span>
            <span>Catalogue Assist: <strong>{aiUsage.usage.byFeature.catalogue_assist}</strong></span>
            <span>Voice Transcribe: <strong>{aiUsage.usage.byFeature.voice_transcribe}</strong></span>
            <span>Insights Summary: <strong>{aiUsage.usage.byFeature.insights_summary}</strong></span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <label className="flex items-center gap-2.5 p-2.5 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer">
            <input
              type="checkbox"
              checked={aiPhotoOcr}
              onChange={(e) => setAiPhotoOcr(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
            <div>
              <span className="font-semibold text-slate-800 block">Strip Photo OCR Extraction</span>
              <span className="text-[10px] text-slate-500">Extracts label text for pharmacy owner review</span>
            </div>
          </label>
          <label className="flex items-center gap-2.5 p-2.5 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer">
            <input
              type="checkbox"
              checked={aiCatalogueAssist}
              onChange={(e) => setAiCatalogueAssist(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
            <div>
              <span className="font-semibold text-slate-800 block">Catalogue Field Enrichment</span>
              <span className="text-[10px] text-slate-500">Suggests missing fields &amp; 2.5L matches</span>
            </div>
          </label>
          <label className="flex items-center gap-2.5 p-2.5 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer">
            <input
              type="checkbox"
              checked={aiVoiceTranscribe}
              onChange={(e) => setAiVoiceTranscribe(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
            <div>
              <span className="font-semibold text-slate-800 block">Hindi/English Voice Transcription</span>
              <span className="text-[10px] text-slate-500">Server fallback when Web Speech is absent</span>
            </div>
          </label>
          <label className="flex items-center gap-2.5 p-2.5 bg-slate-50 border border-slate-200 rounded-xl cursor-pointer">
            <input
              type="checkbox"
              checked={aiInsightsSummary}
              onChange={(e) => setAiInsightsSummary(e.target.checked)}
              className="w-4 h-4 rounded text-teal-700"
            />
            <div>
              <span className="font-semibold text-slate-800 block">Plain-Language Insights Refinement</span>
              <span className="text-[10px] text-slate-500">Non-PII aggregate summary only</span>
            </div>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="ai-max-per-min" className="block font-semibold text-slate-700 mb-1">
              Max Calls / Minute
            </label>
            <input
              id="ai-max-per-min"
              type="number"
              min={1}
              max={60}
              value={aiMaxPerMin}
              onChange={(e) => setAiMaxPerMin(Math.max(1, Math.min(60, Number(e.target.value) || 1)))}
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="ai-max-daily-calls" className="block font-semibold text-slate-700 mb-1">
              Max Daily Calls (IST)
            </label>
            <input
              id="ai-max-daily-calls"
              type="number"
              min={1}
              max={5000}
              value={aiMaxDailyCalls}
              onChange={(e) =>
                setAiMaxDailyCalls(Math.max(1, Math.min(5000, Number(e.target.value) || 1)))
              }
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="ai-daily-budget-inr" className="block font-semibold text-slate-700 mb-1">
              Daily Cost Cap (₹ INR)
            </label>
            <input
              id="ai-daily-budget-inr"
              type="number"
              min={1}
              max={5000}
              step={5}
              value={aiDailyBudgetInr}
              onChange={(e) =>
                setAiDailyBudgetInr(Math.max(1, Math.min(5000, Number(e.target.value) || 1)))
              }
              className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl tabular-nums"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          <p className="text-[11px] text-slate-500">
            Standard text search, barcode scanning, 2.5L reference matching, and local insights always continue working if AI quotas are reached.
          </p>
          <button
            type="button"
            disabled={isSavingAiControls}
            onClick={async () => {
              setIsSavingAiControls(true);
              setError(null);
              try {
                const updated = await updateAiControlsApi(currentPharmacy?.pharmacyId, {
                  photoOcrEnabled: aiPhotoOcr,
                  catalogueAssistEnabled: aiCatalogueAssist,
                  voiceTranscribeEnabled: aiVoiceTranscribe,
                  insightsSummaryEnabled: aiInsightsSummary,
                  maxCallsPerMinute: aiMaxPerMin,
                  maxDailyCalls: aiMaxDailyCalls,
                  dailyBudgetInr: aiDailyBudgetInr,
                });
                setAiUsage(updated);
                setFeedback('Saved AI rate limits, daily INR budget, and feature controls.');
              } catch (err: any) {
                setError(err?.message || 'Failed to save AI controls');
              } finally {
                setIsSavingAiControls(false);
              }
            }}
            className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white rounded-xl font-semibold min-h-[42px] shrink-0"
          >
            {isSavingAiControls ? t('common.saving') : t('ai.controls.save')}
          </button>
        </div>
      </div>

      {/* Stage 12: Statutory Retention, Privacy & Account Closure */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <h2 className="font-bold text-sm text-slate-900">Privacy, Retention & Statutory Compliance</h2>

        <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 space-y-2 text-slate-700">
          <div className="font-semibold text-slate-900">Customer Data & Telemetry Privacy Notice:</div>
          <p className="text-[11px] leading-relaxed">
            Medical Zen collects customer name and phone numbers strictly on an optional basis for tax invoice delivery and credit ledger tracking. Customer numbers are never sold or shared with third parties. On public invoices (/i/:token), phone numbers are masked (e.g. XXXXXX1234).
          </p>
        </div>

        <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 space-y-1 text-slate-700">
          <div className="font-semibold text-slate-900">Active Retention Policy Summary:</div>
          <p className="text-[11px] text-slate-600">{retentionNote || 'Statutory retention for 5 years'}</p>
        </div>

        <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div>
            <span className="font-semibold text-slate-800">Account Closure & Tenant Purge:</span>
            <p className="text-[11px] text-slate-500">Contact platform administration at <code>support@medicalzen.in</code> for verified deletion.</p>
          </div>
        </div>
      </div>

      {/* Add Branch Modal */}
      {isBranchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl p-6 border border-slate-200 space-y-4 text-xs sm:my-auto max-h-[92dvh] overflow-y-auto pb-safe sm:pb-6">
            <h3 className="text-base font-bold text-slate-900">Add Pharmacy Branch</h3>
            <form onSubmit={handleSaveBranch} noValidate className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="branch-name-input" className="block font-semibold text-slate-700 mb-1">
                    Branch Name *
                  </label>
                  <input
                    id="branch-name-input"
                    type="text"
                    required
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    placeholder="e.g. Andheri West"
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label htmlFor="branch-code-input" className="block font-semibold text-slate-700 mb-1">
                    Branch Code *
                  </label>
                  <input
                    id="branch-code-input"
                    type="text"
                    required
                    value={branchCode}
                    onChange={(e) => setBranchCode(e.target.value.toUpperCase())}
                    placeholder="e.g. BR02"
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono uppercase"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="branch-address-input" className="block font-semibold text-slate-700 mb-1">
                  Address *
                </label>
                <input
                  id="branch-address-input"
                  type="text"
                  required
                  value={branchAddress}
                  onChange={(e) => setBranchAddress(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label htmlFor="branch-city-input" className="block font-semibold text-slate-700 mb-1">
                    City *
                  </label>
                  <input
                    id="branch-city-input"
                    type="text"
                    required
                    value={branchCity}
                    onChange={(e) => setBranchCity(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label htmlFor="branch-state-input" className="block font-semibold text-slate-700 mb-1">
                    State *
                  </label>
                  <input
                    id="branch-state-input"
                    type="text"
                    required
                    value={branchState}
                    onChange={(e) => setBranchState(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label htmlFor="branch-pincode-input" className="block font-semibold text-slate-700 mb-1">
                    Pincode *
                  </label>
                  <input
                    id="branch-pincode-input"
                    type="text"
                    required
                    maxLength={6}
                    value={branchPincode}
                    onChange={(e) => setBranchPincode(e.target.value)}
                    className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="branch-phone-input" className="block font-semibold text-slate-700 mb-1">
                  Phone *
                </label>
                <input
                  id="branch-phone-input"
                  type="tel"
                  required
                  value={branchPhone}
                  onChange={(e) => setBranchPhone(e.target.value)}
                  className="w-full p-2.5 bg-slate-50 border border-slate-300 rounded-xl"
                />
              </div>
              <label htmlFor="branch-is-default" className="flex items-center gap-2 cursor-pointer">
                <input
                  id="branch-is-default"
                  type="checkbox"
                  checked={branchIsDefault}
                  onChange={(e) => setBranchIsDefault(e.target.checked)}
                  className="w-4 h-4 rounded text-teal-700"
                />
                <span className="font-semibold text-slate-700">Set as default branch</span>
              </label>
              {branchError && (
                <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-medium">
                  {branchError}
                </div>
              )}
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSavingBranch}
                  onClick={() => setIsBranchModalOpen(false)}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingBranch}
                  className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
                >
                  {isSavingBranch ? 'Saving...' : 'Save Branch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reversible Branch Migration Confirmation Modal */}
      {migrationConfirmAction && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="migration-confirm-title"
            className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl p-6 border border-slate-200 space-y-4 text-xs pb-safe sm:pb-6"
          >
            <h3 id="migration-confirm-title" className="text-base font-bold text-slate-900">
              {migrationConfirmAction === 'apply'
                ? 'Apply Reversible Branch Schema Migration?'
                : 'Rollback Last Branch Migration?'}
            </h3>
            <p className="text-slate-600 leading-relaxed">
              {migrationConfirmAction === 'apply'
                ? `Unbranched batches, purchases, sales, movements, returns, and held bills will be tagged with branch "${
                    branches.find((b) => b.branchId === migrationDefaultBranchId)?.name ||
                    migrationDefaultBranchId
                  }" and a reversible migration ID. Shared masters remain org-wide.`
                : `Records tagged with migration ID "${pharmacySettings?.lastBranchMigrationId}" will have their branch migration assignment cleared safely.`}
            </p>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                disabled={isMigrating}
                onClick={() => setMigrationConfirmAction(null)}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isMigrating}
                onClick={async () => {
                  setIsMigrating(true);
                  setError(null);
                  try {
                    const res = await runBranchMigration({
                      action: migrationConfirmAction,
                      defaultBranchId: migrationDefaultBranchId,
                      migrationId: pharmacySettings?.lastBranchMigrationId || undefined,
                    });
                    setMigrationPlanCounts(res.counts);
                    setFeedback(
                      migrationConfirmAction === 'apply'
                        ? `Applied migration ${res.migrationId || ''} (${res.counts.total ?? 0} record(s)).`
                        : `Rolled back migration ${res.migrationId || ''} (${res.counts.total ?? 0} record(s)).`
                    );
                    setMigrationConfirmAction(null);
                  } catch (err: any) {
                    setError(err?.message || 'Branch migration failed.');
                    setMigrationConfirmAction(null);
                  } finally {
                    setIsMigrating(false);
                  }
                }}
                className="flex-1 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold min-h-[44px]"
              >
                {isMigrating
                  ? 'Running...'
                  : migrationConfirmAction === 'apply'
                    ? 'Confirm & Apply'
                    : 'Confirm Rollback'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
