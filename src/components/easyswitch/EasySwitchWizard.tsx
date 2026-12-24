import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import { usePharmacy } from '../../services/store.tsx';
import {
  parseSpreadsheetFile,
  type ParsedSpreadsheet,
} from '../../domain/spreadsheetParser.ts';
import {
  autoSuggestMappings,
  buildValidationReportCsv,
  collectImportedFingerprints,
  EASYSWITCH_CATEGORIES,
  EASYSWITCH_SOURCES,
  generateImportId,
  loadEasySwitchHistory,
  saveEasySwitchHistory,
  validateImportRowsChunked,
  type ColumnMappingSuggestion,
  type EasySwitchCategoryId,
  type EasySwitchHistoryRecord,
  type EasySwitchSourceId,
  type ValidationReport,
} from '../../domain/easyswitch.ts';
import { formatPaise, getKolkataDateString } from '../../domain/rules.ts';
import type { LedgerPaymentMode, OperatingExpenseCategory } from '../../types/pharmacy.ts';

const STEPS = [
  'Source',
  'Category',
  'Upload',
  'Auto-Map',
  'Review Maps',
  'Validate',
  'Preview',
  'Import',
  'Report',
] as const;

const SAMPLE_CSVS: Record<EasySwitchCategoryId, string> = {
  customers:
    'Customer Name,Phone,Address,GSTIN,Credit Limit,Opening Balance\nRamesh Sharma,9876543210,Jaipur,,10000,"₹1,250.00"\nशर्मा मेडिकल,9876543211,Ajmer,,25000,0\n',
  suppliers:
    'Supplier Name,Phone,GSTIN,Drug Licence No,Address,Opening Payable\nMedLink Distributors,9820011122,27AABCU9603R1ZM,MH-12345,Mumbai,45000\n',
  general_inventory:
    'Item Name,Category,Brand,SKU,Barcode,MRP,Purchase Price,Quantity,GST%\nBaby Lotion 200ml,Personal Care,CarePlus,BL-200,8901234567890,240.00,175.00,15,18\n',
  expenses:
    'Date,Category,Description,Amount,Vendor,Payment Mode,Reference No\n24/12/2026,Rent,Shop Rent December,"₹18,000.00",Landlord,Bank Transfer,RENT-DEC-26\n',
  opening_balances:
    'Customer Name,Phone,Opening Balance,Dr/Cr,As-Of Date\nRamesh Sharma,9876543210,1250.00,Dr,01/12/2026\n',
  business_profiles:
    'Pharmacy Name,Address,City,State,Pincode,Phone,GSTIN,Drug Licence No\nAarogya Medical Store,12 MG Road,Jaipur,Rajasthan,302001,9876543210,08AAAAA0000A1Z5,RJ-JPR-12345\n',
  historical_accounting:
    'Date,Voucher No,Party Name,Debit,Credit,Narration\n20/12/2026,VCH-101,Walk-in Cash,5000.00,0,Historical daily sales\n',
};

function downloadTextFile(content: string, filename: string, mime = 'text/csv;charset=utf-8;') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function normalizeGstSlab(raw: number | null): 0 | 5 | 12 | 18 {
  if (raw === 0 || raw === 5 || raw === 12 || raw === 18) return raw;
  return 12;
}

export const EasySwitchWizard: React.FC = () => {
  const {
    currentPharmacy,
    customers,
    suppliers,
    generalItems,
    generalCategories,
    operatingExpenses,
    upsertCustomer,
    createGeneralItem,
    recordOperatingExpense,
    voidOperatingExpense,
    adjustCustomerUdhaar,
    updatePharmacy,
  } = usePharmacy();

  const pharmacyId = currentPharmacy?.pharmacyId;
  const [step, setStep] = useState(1);
  const [sourceId, setSourceId] = useState<EasySwitchSourceId>('easysol');
  const [categoryId, setCategoryId] = useState<EasySwitchCategoryId>('customers');
  const [fileName, setFileName] = useState<string>('');
  const [parsedSheet, setParsedSheet] = useState<ParsedSpreadsheet | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);

  const [mappings, setMappings] = useState<ColumnMappingSuggestion[]>([]);
  const [validating, setValidating] = useState(false);
  const [validationProgress, setValidationProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [validationReport, setValidationReport] = useState<ValidationReport | null>(null);

  const [dryRun, setDryRun] = useState(true);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const cancelRef = useRef(false);

  const [activeResult, setActiveResult] = useState<EasySwitchHistoryRecord | null>(null);
  const [history, setHistory] = useState<EasySwitchHistoryRecord[]>(() =>
    loadEasySwitchHistory(pharmacyId)
  );
  const [showHistory, setShowHistory] = useState(false);
  const [rollbackBusyId, setRollbackBusyId] = useState<string | null>(null);
  const [rollbackMsg, setRollbackMsg] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    setHistory(loadEasySwitchHistory(pharmacyId));
  }, [pharmacyId]);

  const categoryDef = useMemo(
    () => EASYSWITCH_CATEGORIES.find((c) => c.id === categoryId)!,
    [categoryId]
  );

  const sourceDef = useMemo(
    () => EASYSWITCH_SOURCES.find((s) => s.id === sourceId)!,
    [sourceId]
  );

  const existingSnapshot = useMemo(() => {
    const customerPhones = new Set(customers.map((c) => c.phone).filter(Boolean));
    const supplierNames = new Set(suppliers.map((s) => s.name.trim().toLowerCase()).filter(Boolean));
    const itemBarcodes = new Set(
      generalItems.map((i) => i.barcode || '').filter(Boolean)
    );
    const itemSkus = new Set(generalItems.map((i) => (i.sku || '').toLowerCase()).filter(Boolean));
    const expenseRefs = new Set(
      operatingExpenses.map((e) => e.referenceNo || '').filter(Boolean)
    );
    return { customerPhones, supplierNames, itemBarcodes, itemSkus, expenseRefs };
  }, [customers, suppliers, generalItems, operatingExpenses]);

  const alreadyImportedFingerprints = useMemo(
    () => collectImportedFingerprints(history, categoryId),
    [history, categoryId]
  );

  const unconfirmedOrMissingMappings = useMemo(() => {
    return categoryDef.fields.filter((f) => {
      const m = mappings.find((x) => x.fieldKey === f.key);
      if (f.required && (!m || !m.sourceHeader)) return true;
      if (m && m.sourceHeader && m.confidence === 'medium' && !m.confirmed) return true;
      return false;
    });
  }, [categoryDef.fields, mappings]);

  const handleFileSelected = async (file: File | undefined | null) => {
    if (!file) return;
    setParseError(null);
    setParsing(true);
    setValidationReport(null);
    setActiveResult(null);
    try {
      const sheet = await parseSpreadsheetFile(file);
      if (sheet.headers.length === 0 || sheet.rows.length === 0) {
        setParseError('The uploaded file appears empty or has no data rows beneath the header row.');
        setParsedSheet(null);
        return;
      }
      setFileName(file.name);
      setParsedSheet(sheet);
      setMappings(autoSuggestMappings(sheet.headers, categoryId));
      setStep(4);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to parse spreadsheet file.');
      setParsedSheet(null);
    } finally {
      setParsing(false);
    }
  };

  const handleRunValidation = async () => {
    if (!parsedSheet) return;
    setValidating(true);
    setValidationProgress({ done: 0, total: parsedSheet.rows.length });
    setStep(6);
    try {
      const report = await validateImportRowsChunked({
        sheet: parsedSheet,
        categoryId,
        sourceId,
        mappings,
        existing: existingSnapshot,
        importId: generateImportId(categoryId),
        chunkSize: 250,
        onProgress: (done, total) => setValidationProgress({ done, total }),
      });
      setValidationReport(report);
    } finally {
      setValidating(false);
    }
  };

  const importableRows = useMemo(() => {
    if (!validationReport) return [];
    return validationReport.rows.filter((r) => {
      if (r.status === 'error') return false;
      if (skipDuplicates && alreadyImportedFingerprints.has(r.fingerprint)) return false;
      if (skipDuplicates && r.issues.some((i) => i.code === 'duplicate_existing')) return false;
      return true;
    });
  }, [validationReport, skipDuplicates, alreadyImportedFingerprints]);

  const handleExecuteImport = async () => {
    if (!validationReport || !pharmacyId) return;
    cancelRef.current = false;
    setImporting(true);
    setStep(8);

    const startedAt = new Date().toISOString();
    const candidates = importableRows;
    setImportProgress({ done: 0, total: candidates.length });

    let importedCount = 0;
    let skippedCount = validationReport.totalRows - candidates.length;
    let failedCount = 0;
    let errorSample: string | null = null;
    const importedFingerprints: string[] = [];
    const createdRecordIds: Array<{ entityType: string; entityId: string }> = [];

    const forceDryRun = dryRun || !categoryDef.firestoreSupportedDirectly;

    if (forceDryRun) {
      for (let i = 0; i < candidates.length; i += 1) {
        if (cancelRef.current) break;
        if ((i + 1) % 250 === 0 || i === candidates.length - 1) {
          setImportProgress({ done: i + 1, total: candidates.length });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      const blockedRowCount = validationReport.totalRows - candidates.length;
      const record: EasySwitchHistoryRecord = {
        importId: validationReport.importId,
        pharmacyId,
        sourceId,
        categoryId,
        fileName,
        dryRun: true,
        startedAt,
        completedAt: new Date().toISOString(),
        totalRows: validationReport.totalRows,
        importedCount: 0,
        skippedCount: Math.max(0, blockedRowCount - validationReport.errorCount),
        failedCount: validationReport.errorCount,
        status: 'dry_run',
        importedFingerprints: [],
        createdRecordIds: [],
        rollbackEligible: false,
        errorSample: !categoryDef.firestoreSupportedDirectly
          ? categoryDef.backendNote || 'Validated in dry-run reconciliation mode.'
          : `${candidates.length} eligible row(s) ready for import; ${validationReport.errorCount} blocked by validation errors.`,
      };
      const updated = [record, ...history].slice(0, 25);
      saveEasySwitchHistory(pharmacyId, updated);
      setHistory(updated);
      setActiveResult(record);
      setImporting(false);
      setStep(9);
      return;
    }

    // Live idempotent chunked import through existing authorized store repositories
    const fallbackCat = generalCategories[0] || { categoryId: 'otc_general', name: 'General Retail' };

    for (let i = 0; i < candidates.length; i += 1) {
      if (cancelRef.current) {
        skippedCount += candidates.length - i;
        break;
      }
      const row = candidates[i];
      const n = row.normalized;

      try {
        if (categoryId === 'customers') {
          const res = await upsertCustomer({
            name: String(n.name || ''),
            phone: String(n.phone || ''),
            email: n.email ? String(n.email) : null,
            address: n.address ? String(n.address) : null,
            gstin: n.gstin ? String(n.gstin) : null,
            creditLimitPaise: typeof n.creditLimit === 'number' && n.creditLimit > 0 ? n.creditLimit : null,
            udhaarEnabled: typeof n.openingBalance === 'number' && n.openingBalance > 0,
          });
          createdRecordIds.push({ entityType: 'customer', entityId: res.customerId });
          if (typeof n.openingBalance === 'number' && n.openingBalance > 0 && !res.deduplicated) {
            await adjustCustomerUdhaar({
              customerId: res.customerId,
              direction: 'debit',
              amountPaise: n.openingBalance,
              reason: `EasySwitch opening balance (${validationReport.importId})`,
              idempotencyKey: `${validationReport.importId}_${row.fingerprint}_bal`,
            });
          }
          importedCount += 1;
          importedFingerprints.push(row.fingerprint);
        } else if (categoryId === 'opening_balances') {
          const phone = String(n.phone || '');
          const matched = customers.find((c) => c.phone === phone);
          if (!matched) {
            skippedCount += 1;
          } else {
            const amt = typeof n.openingBalance === 'number' ? Math.abs(n.openingBalance) : 0;
            const balType = String(n.balanceType || n.openingBalanceDcFlag || 'dr').toLowerCase();
            if (amt > 0) {
              await adjustCustomerUdhaar({
                customerId: matched.customerId,
                direction: balType.includes('cr') ? 'credit' : 'debit',
                amountPaise: amt,
                reason: `EasySwitch opening balance (${validationReport.importId})`,
                idempotencyKey: `${validationReport.importId}_${row.fingerprint}`,
              });
              importedCount += 1;
              importedFingerprints.push(row.fingerprint);
            } else {
              skippedCount += 1;
            }
          }
        } else if (categoryId === 'general_inventory') {
          const mrpPaise = typeof n.mrp === 'number' ? n.mrp : 0;
          const costPaise = typeof n.purchasePrice === 'number' ? Math.max(0, n.purchasePrice) : 0;
          const sku = n.sku ? String(n.sku) : null;
          const res = await createGeneralItem({
            idempotencyKey: `${validationReport.importId}_${row.fingerprint}`,
            name: String(n.name || ''),
            brand: n.brand ? String(n.brand) : null,
            categoryId: fallbackCat.categoryId,
            categoryName: n.category ? String(n.category) : fallbackCat.name,
            sku,
            skuLower: sku ? sku.toLowerCase() : null,
            barcode: n.barcode ? String(n.barcode) : null,
            unit: 'unit',
            packSize: '1 unit',
            purchaseCostPaise: costPaise,
            sellingPricePaise: mrpPaise,
            mrpPaise,
            pricingStatus: 'configured',
            initialQuantity: typeof n.quantity === 'number' && n.quantity >= 0 ? n.quantity : 0,
            reorderLevel: 5,
            hsnCode: null,
            taxCategory: 'taxable',
            gstPercent: normalizeGstSlab(typeof n.gstPercent === 'number' ? n.gstPercent : null),
            trackBatchExpiry: false,
            batchNumber: null,
            expiryDate: null,
            supplierName: null,
            notes: `Imported via EasySwitch (${validationReport.importId})`,
          });
          if (!res.idempotentReplay) {
            createdRecordIds.push({ entityType: 'general_item', entityId: res.itemId });
          }
          importedCount += 1;
          importedFingerprints.push(row.fingerprint);
        } else if (categoryId === 'expenses') {
          const res = await recordOperatingExpense({
            expenseDate: String(n.expenseDate || getKolkataDateString()),
            category: (String(n.category || 'misc') as OperatingExpenseCategory),
            description: String(n.description || 'Imported expense'),
            vendorName: n.vendorName ? String(n.vendorName) : null,
            amountPaise: typeof n.amount === 'number' ? n.amount : 0,
            paymentMode: (String(n.paymentMode || 'cash') as LedgerPaymentMode),
            referenceNo: n.referenceNo ? String(n.referenceNo) : `${validationReport.importId}-${row.rowNumber}`,
          });
          createdRecordIds.push({ entityType: 'expense', entityId: res.expenseId });
          importedCount += 1;
          importedFingerprints.push(row.fingerprint);
        } else if (categoryId === 'business_profiles' && i === 0) {
          await updatePharmacy({
            name: String(n.name || currentPharmacy?.name || ''),
            addressLine: String(n.addressLine || currentPharmacy?.addressLine || ''),
            city: String(n.city || currentPharmacy?.city || ''),
            state: String(n.state || currentPharmacy?.state || ''),
            pincode: String(n.pincode || currentPharmacy?.pincode || ''),
            phone: String(n.phone || currentPharmacy?.phone || ''),
            gstin: n.gstin ? String(n.gstin) : currentPharmacy?.gstin || null,
            drugLicenceNo: n.drugLicenceNo ? String(n.drugLicenceNo) : currentPharmacy?.drugLicenceNo || null,
          });
          importedCount += 1;
          importedFingerprints.push(row.fingerprint);
        }
      } catch (err) {
        failedCount += 1;
        if (!errorSample) {
          errorSample = err instanceof Error ? err.message : 'Row import failed';
        }
      }

      setImportProgress({ done: i + 1, total: candidates.length });
      if ((i + 1) % 25 === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }

    const status: EasySwitchHistoryRecord['status'] =
      importedCount === 0 && failedCount > 0
        ? 'failed'
        : failedCount > 0 || cancelRef.current
          ? 'partial'
          : 'completed';

    const record: EasySwitchHistoryRecord = {
      importId: validationReport.importId,
      pharmacyId,
      sourceId,
      categoryId,
      fileName,
      dryRun: false,
      startedAt,
      completedAt: new Date().toISOString(),
      totalRows: validationReport.totalRows,
      importedCount,
      skippedCount,
      failedCount,
      status,
      importedFingerprints,
      createdRecordIds,
      rollbackEligible: categoryId === 'expenses' && createdRecordIds.length > 0,
      errorSample,
    };

    const updated = [record, ...history].slice(0, 25);
    saveEasySwitchHistory(pharmacyId, updated);
    setHistory(updated);
    setActiveResult(record);
    setImporting(false);
    setStep(9);
  };

  const handleRollbackExpenseImport = async (rec: EasySwitchHistoryRecord) => {
    if (!pharmacyId || !rec.rollbackEligible || rec.categoryId !== 'expenses') return;
    setRollbackBusyId(rec.importId);
    setRollbackMsg(null);
    let voided = 0;
    try {
      for (const ref of rec.createdRecordIds) {
        if (ref.entityType === 'expense') {
          await voidOperatingExpense({
            expenseId: ref.entityId,
            voidReason: `EasySwitch rollback (${rec.importId})`,
          });
          voided += 1;
        }
      }
      const nextHistory = history.map((h) =>
        h.importId === rec.importId
          ? { ...h, status: 'rolled_back' as const, rollbackEligible: false }
          : h
      );
      saveEasySwitchHistory(pharmacyId, nextHistory);
      setHistory(nextHistory);
      if (activeResult?.importId === rec.importId) {
        setActiveResult({ ...rec, status: 'rolled_back', rollbackEligible: false });
      }
      setRollbackMsg(`Voided ${voided} imported expense voucher(s) cleanly.`);
    } catch (err) {
      setRollbackMsg(err instanceof Error ? err.message : 'Rollback could not complete.');
    } finally {
      setRollbackBusyId(null);
    }
  };

  const handleResetWizard = () => {
    setStep(1);
    setParsedSheet(null);
    setFileName('');
    setParseError(null);
    setMappings([]);
    setValidationReport(null);
    setActiveResult(null);
    setDryRun(true);
  };

  return (
    <div className="space-y-5">
      {/* Header Controls & Stepper */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">EasySwitch Migration Wizard</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Import user-exported CSV or XLSX spreadsheets safely. No direct external software access or proprietary database reading.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[38px] self-start sm:self-auto shrink-0"
          >
            <History className="w-3.5 h-3.5 text-teal-700" />
            <span>{showHistory ? 'Back to Wizard' : `Import History (${history.length})`}</span>
          </button>
        </div>

        {!showHistory && (
          <div className="overflow-x-auto no-scrollbar">
            <ol className="flex items-center gap-1.5 min-w-max">
              {STEPS.map((label, idx) => {
                const sNum = idx + 1;
                const active = sNum === step;
                const done = sNum < step;
                return (
                  <li key={label} className="flex items-center gap-1.5">
                    <span
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap ${
                        active
                          ? 'bg-teal-700 text-white'
                          : done
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {sNum}. {label}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </div>

      {/* History View */}
      {showHistory ? (
        <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900">Import History (This Pharmacy)</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Metadata and idempotency summaries only — uploaded raw file bytes are never stored.
            </p>
          </div>
          {rollbackMsg && (
            <div className="mx-5 mt-4 p-3 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-900">
              {rollbackMsg}
            </div>
          )}
          {history.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No imports have been run for this pharmacy workspace yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {history.map((h) => (
                <div
                  key={h.importId}
                  className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900">{h.fileName || h.categoryId}</span>
                      <span className="text-slate-400">·</span>
                      <span className="font-medium text-teal-800 capitalize">
                        {h.categoryId.replace(/_/g, ' ')}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-semibold uppercase text-[11px] text-slate-600">
                        {h.status.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 tabular-nums">
                      ID: {h.importId} · Rows: {h.totalRows} · Imported: {h.importedCount} · Skipped:{' '}
                      {h.skippedCount} · Failed: {h.failedCount}
                    </p>
                  </div>
                  {h.rollbackEligible && h.status !== 'rolled_back' && (
                    <button
                      type="button"
                      disabled={rollbackBusyId === h.importId}
                      onClick={() => void handleRollbackExpenseImport(h)}
                      className="px-3 py-1.5 bg-white hover:bg-rose-50 border border-rose-200 text-rose-800 font-semibold rounded-lg inline-flex items-center gap-1.5 min-h-[34px] shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{rollbackBusyId === h.importId ? 'Rolling back...' : 'Void Imported'}</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      ) : (
        <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5">
          {/* STEP 1 — SELECT SOURCE SOFTWARE */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Step 1 — Select source software</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Choose where you exported your spreadsheet from. You remain in full control of exporting your own authorized data — format compatibility depends on your exported columns.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {EASYSWITCH_SOURCES.map((s) => {
                  const selected = s.id === sourceId;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSourceId(s.id)}
                      className={`p-4 rounded-xl border text-left space-y-1 transition-colors ${
                        selected
                          ? 'border-teal-700 bg-teal-50/60'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <p className="text-sm font-bold text-slate-900">{s.label}</p>
                      <p className="text-xs text-slate-600">{s.description}</p>
                      <p className="text-[11px] text-slate-500 pt-1">{s.exportHint}</p>
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[42px]"
                >
                  <span>Continue to Category</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 2 — SELECT RECORD CATEGORY */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Step 2 — Select record category</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Pick one dataset type to import per run. Existing live GST invoices and immutable ledgers are never overwritten.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {EASYSWITCH_CATEGORIES.map((c) => {
                  const selected = c.id === categoryId;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setCategoryId(c.id)}
                      className={`p-4 rounded-xl border text-left space-y-1 transition-colors ${
                        selected
                          ? 'border-teal-700 bg-teal-50/60'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold text-slate-900">{c.label}</p>
                        <span
                          className={`text-[10px] font-semibold ${
                            c.firestoreSupportedDirectly ? 'text-emerald-700' : 'text-amber-800'
                          }`}
                        >
                          {c.firestoreSupportedDirectly ? 'Direct import' : 'Validation / Dry-run'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600">{c.description}</p>
                      {c.backendNote && (
                        <p className="text-[11px] text-amber-800 pt-1">{c.backendNote}</p>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[42px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[42px]"
                >
                  <span>Continue to Upload</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3 — UPLOAD FILE */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Step 3 — Upload authorized export ({sourceDef.label} · {categoryDef.label})
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Supports UTF-8 CSV and Excel .xlsx files (supports Indian currency ₹, commas, DD/MM/YYYY dates, and Hindi text).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      '\uFEFF' + SAMPLE_CSVS[categoryId],
                      `medical-zen-sample-${categoryId}.csv`
                    )
                  }
                  className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-teal-800 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 self-start shrink-0 min-h-[36px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Sample CSV</span>
                </button>
              </div>

              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  void handleFileSelected(e.dataTransfer.files?.[0]);
                }}
                className={`block border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-colors ${
                  dragActive
                    ? 'border-teal-600 bg-teal-50'
                    : 'border-slate-300 bg-slate-50/50 hover:border-teal-500'
                }`}
              >
                <input
                  type="file"
                  accept=".csv,.xlsx,.tsv,.txt"
                  className="sr-only"
                  onChange={(e) => void handleFileSelected(e.target.files?.[0])}
                />
                {parsing ? (
                  <div className="space-y-2">
                    <Loader2 className="w-8 h-8 text-teal-700 animate-spin mx-auto" />
                    <p className="text-xs font-semibold text-slate-800">Reading spreadsheet locally...</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Upload className="w-8 h-8 text-teal-700 mx-auto" />
                    <p className="text-sm font-bold text-slate-900">
                      Drop your .csv or .xlsx file here, or click to browse
                    </p>
                    <p className="text-xs text-slate-500">
                      Parsed locally in your browser — raw uploaded files are never permanently stored on servers.
                    </p>
                  </div>
                )}
              </label>

              {parseError && (
                <div
                  role="alert"
                  className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2"
                >
                  <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{parseError}</span>
                </div>
              )}

              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[42px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 4 — AUTO-SUGGEST SUMMARY */}
          {step === 4 && parsedSheet && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <FileSpreadsheet className="w-6 h-6 text-teal-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Step 4 — Automatic column suggestions ready
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                    Detected <strong>{parsedSheet.headers.length}</strong> columns and{' '}
                    <strong>{parsedSheet.rows.length.toLocaleString('en-IN')}</strong> rows in{' '}
                    <span className="font-mono text-slate-800">{fileName}</span> ({parsedSheet.format.toUpperCase()} · {parsedSheet.sheetName}).
                  </p>
                </div>
              </div>

              {parsedSheet.warnings.length > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
                  {parsedSheet.warnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
                  <p className="text-emerald-800 font-semibold">High-confidence matches</p>
                  <p className="text-xl font-bold text-emerald-900 tabular-nums mt-0.5">
                    {mappings.filter((m) => m.confidence === 'high').length}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200">
                  <p className="text-amber-900 font-semibold">Need your confirmation</p>
                  <p className="text-xl font-bold text-amber-950 tabular-nums mt-0.5">
                    {mappings.filter((m) => m.confidence === 'medium' && !m.confirmed).length}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-slate-700 font-semibold">Unmapped fields</p>
                  <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                    {mappings.filter((m) => !m.sourceHeader).length}
                  </p>
                </div>
              </div>

              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[42px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Change File</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep(5)}
                  className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[42px]"
                >
                  <span>Review &amp; Edit Mappings</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 5 — REVIEW & EDIT MAPPINGS */}
          {step === 5 && parsedSheet && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Step 5 — Review and confirm column mappings</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  All required fields must be mapped and any uncertain (medium-confidence) match must be confirmed before validation.
                </p>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-semibold">Medical Zen Field</th>
                      <th className="text-left px-4 py-2.5 font-semibold">Your File Column</th>
                      <th className="text-left px-4 py-2.5 font-semibold">Status</th>
                      <th className="text-left px-4 py-2.5 font-semibold">Confirm</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {categoryDef.fields.map((field) => {
                      const m = mappings.find((x) => x.fieldKey === field.key) || {
                        fieldKey: field.key,
                        sourceHeader: '',
                        confidence: 'unmapped' as const,
                        confirmed: !field.required,
                      };
                      const sampleVal = m.sourceHeader
                        ? parsedSheet.rows[0]?.cells[m.sourceHeader] || ''
                        : '';
                      return (
                        <tr key={field.key}>
                          <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                            {field.label}
                            {field.required && <span className="text-rose-600 ml-1">*</span>}
                          </td>
                          <td className="px-4 py-3 min-w-[200px]">
                            <select
                              value={m.sourceHeader}
                              onChange={(e) => {
                                const nextHeader = e.target.value;
                                setMappings((prev) =>
                                  prev.map((x) =>
                                    x.fieldKey === field.key
                                      ? {
                                          ...x,
                                          sourceHeader: nextHeader,
                                          confidence: nextHeader ? 'high' : 'unmapped',
                                          confirmed: nextHeader ? true : !field.required,
                                        }
                                      : x
                                  )
                                );
                              }}
                              className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 min-h-[36px]"
                            >
                              <option value="">— Skip / Not mapped —</option>
                              {parsedSheet.headers.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                            {sampleVal && (
                              <span className="text-[11px] text-slate-400 block mt-0.5 truncate max-w-[220px]">
                                Sample: {sampleVal}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`text-[11px] font-semibold ${
                                !m.sourceHeader
                                  ? field.required
                                    ? 'text-rose-700'
                                    : 'text-slate-400'
                                  : m.confidence === 'high'
                                    ? 'text-emerald-700'
                                    : 'text-amber-800'
                              }`}
                            >
                              {!m.sourceHeader
                                ? field.required
                                  ? 'Required'
                                  : 'Optional'
                                : m.confidence === 'high'
                                  ? 'Matched'
                                  : 'Verify match'}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {m.sourceHeader && m.confidence === 'medium' ? (
                              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={m.confirmed}
                                  onChange={(e) =>
                                    setMappings((prev) =>
                                      prev.map((x) =>
                                        x.fieldKey === field.key
                                          ? { ...x, confirmed: e.target.checked }
                                          : x
                                      )
                                    )
                                  }
                                />
                                <span>Confirm</span>
                              </label>
                            ) : m.sourceHeader ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {unconfirmedOrMissingMappings.length > 0 && (
                <p className="text-xs text-amber-800">
                  Please map/confirm: {unconfirmedOrMissingMappings.map((f) => f.label).join(', ')}
                </p>
              )}

              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[42px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  disabled={unconfirmedOrMissingMappings.length > 0}
                  onClick={() => void handleRunValidation()}
                  className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[42px]"
                >
                  <span>Validate Records</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 6 — VALIDATE RECORDS */}
          {step === 6 && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold text-slate-900">Step 6 — Validation &amp; safety checks</h3>
              {validating || !validationReport ? (
                <div className="py-10 text-center space-y-3">
                  <Loader2 className="w-7 h-7 text-teal-700 animate-spin mx-auto" />
                  <p className="text-xs text-slate-700 tabular-nums">
                    Validating row {validationProgress.done.toLocaleString('en-IN')} of{' '}
                    {validationProgress.total.toLocaleString('en-IN')}...
                  </p>
                  <div className="max-w-sm mx-auto h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-teal-700 transition-all"
                      style={{
                        width: `${
                          validationProgress.total > 0
                            ? Math.round((validationProgress.done / validationProgress.total) * 100)
                            : 0
                        }%`,
                      }}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                    <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                      <p className="text-emerald-800 font-semibold">Valid rows</p>
                      <p className="text-xl font-bold text-emerald-900 tabular-nums mt-0.5">
                        {validationReport.validCount.toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                      <p className="text-amber-900 font-semibold">Warnings</p>
                      <p className="text-xl font-bold text-amber-950 tabular-nums mt-0.5">
                        {validationReport.warningCount.toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200">
                      <p className="text-rose-800 font-semibold">Blocked errors</p>
                      <p className="text-xl font-bold text-rose-900 tabular-nums mt-0.5">
                        {validationReport.errorCount.toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                      <p className="text-slate-700 font-semibold">Duplicates / Formulas</p>
                      <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                        {validationReport.duplicateCount} / {validationReport.formulaRowCount}
                      </p>
                    </div>
                  </div>

                  {validationReport.issues.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-slate-800">
                          Showing first {Math.min(25, validationReport.issues.length)} of{' '}
                          {validationReport.issues.length} flagged issues
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            downloadTextFile(
                              buildValidationReportCsv(validationReport),
                              `easyswitch-validation-${validationReport.importId}.csv`
                            )
                          }
                          className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-teal-800 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download Validation Report CSV</span>
                        </button>
                      </div>
                      <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-60 overflow-y-auto">
                        <table className="w-full text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 text-slate-600">
                            <tr>
                              <th className="text-left px-3 py-2 font-semibold">Row</th>
                              <th className="text-left px-3 py-2 font-semibold">Severity</th>
                              <th className="text-left px-3 py-2 font-semibold">Message</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {validationReport.issues.slice(0, 25).map((iss, idx) => (
                              <tr key={idx}>
                                <td className="px-3 py-2 tabular-nums text-slate-700">
                                  #{iss.rowNumber + 1}
                                </td>
                                <td
                                  className={`px-3 py-2 font-semibold uppercase text-[11px] ${
                                    iss.severity === 'error' ? 'text-rose-700' : 'text-amber-800'
                                  }`}
                                >
                                  {iss.severity}
                                </td>
                                <td className="px-3 py-2 text-slate-700">{iss.message}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="flex justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => setStep(5)}
                      className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[42px]"
                    >
                      <ArrowLeft className="w-4 h-4" />
                      <span>Fix Mappings</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStep(7)}
                      className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[42px]"
                    >
                      <span>Preview Import Changes</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* STEP 7 — PREVIEW & DRY-RUN CONTROLS */}
          {step === 7 && validationReport && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Step 7 — Preview changes &amp; safety options</h3>
                <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
                  Import ID: <span className="font-mono text-slate-900">{validationReport.importId}</span> ·{' '}
                  <strong>{importableRows.length}</strong> row(s) eligible for processing.
                </p>
              </div>

              {!categoryDef.firestoreSupportedDirectly && (
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2.5 text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <span>{categoryDef.backendNote}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="p-3.5 rounded-xl border border-slate-200 flex items-start gap-2.5 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={dryRun || !categoryDef.firestoreSupportedDirectly}
                    disabled={!categoryDef.firestoreSupportedDirectly}
                    onChange={(e) => setDryRun(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="text-slate-900 block">Dry-run mode (recommended first)</strong>
                    <span className="text-slate-500">
                      Generates a complete reconciliation report without modifying Firestore records.
                    </span>
                  </span>
                </label>

                <label className="p-3.5 rounded-xl border border-slate-200 flex items-start gap-2.5 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={skipDuplicates}
                    onChange={(e) => setSkipDuplicates(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="text-slate-900 block">Skip existing / previously imported rows</strong>
                    <span className="text-slate-500">
                      Uses idempotency fingerprints to prevent duplicate records on retries.
                    </span>
                  </span>
                </label>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-64 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 text-slate-600">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Row</th>
                      {categoryDef.fields.slice(0, 4).map((f) => (
                        <th key={f.key} className="text-left px-3 py-2 font-semibold">
                          {f.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importableRows.slice(0, 15).map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="px-3 py-2 tabular-nums text-slate-500">#{r.rowNumber + 1}</td>
                        {categoryDef.fields.slice(0, 4).map((f) => {
                          const v = r.normalized[f.key];
                          const display =
                            v === null || v === undefined
                              ? '—'
                              : f.type === 'money' && typeof v === 'number'
                                ? formatPaise(v)
                                : String(v);
                          return (
                            <td key={f.key} className="px-3 py-2 text-slate-800 whitespace-nowrap">
                              {display}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(6)}
                  className="px-4 py-2.5 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[42px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExecuteImport()}
                  className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 min-h-[42px]"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {dryRun || !categoryDef.firestoreSupportedDirectly
                      ? 'Run Dry-Run Check'
                      : `Confirm & Import ${importableRows.length} Record(s)`}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 8 — PROGRESS */}
          {step === 8 && (
            <div className="py-12 text-center space-y-4">
              <Loader2 className="w-8 h-8 text-teal-700 animate-spin mx-auto" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900">
                  Step 8 — {dryRun ? 'Running dry-run reconciliation...' : 'Importing records safely...'}
                </h3>
                <p className="text-xs text-slate-600 tabular-nums">
                  Processed {importProgress.done.toLocaleString('en-IN')} of{' '}
                  {importProgress.total.toLocaleString('en-IN')} eligible row(s)
                </p>
              </div>
              <div className="max-w-md mx-auto h-2.5 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-teal-700 transition-all"
                  style={{
                    width: `${
                      importProgress.total > 0
                        ? Math.round((importProgress.done / importProgress.total) * 100)
                        : 100
                    }%`,
                  }}
                />
              </div>
              <button
                type="button"
                disabled={!importing}
                onClick={() => {
                  cancelRef.current = true;
                }}
                className="px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-semibold rounded-xl min-h-[38px]"
              >
                Stop safely after current row
              </button>
            </div>
          )}

          {/* STEP 9 — RECONCILIATION REPORT */}
          {step === 9 && activeResult && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Step 9 — Reconciliation report ({activeResult.status.replace('_', ' ')})
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono">
                    Import ID: {activeResult.importId}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-slate-600">Total rows</p>
                  <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                    {activeResult.totalRows.toLocaleString('en-IN')}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-emerald-800">Imported</p>
                  <p className="text-xl font-bold text-emerald-900 tabular-nums mt-0.5">
                    {activeResult.importedCount.toLocaleString('en-IN')}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                  <p className="text-amber-900">
                    {activeResult.dryRun ? 'Skipped (duplicates)' : 'Skipped'}
                  </p>
                  <p className="text-xl font-bold text-amber-950 tabular-nums mt-0.5">
                    {activeResult.skippedCount.toLocaleString('en-IN')}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200">
                  <p className="text-rose-800">
                    {activeResult.dryRun ? 'Blocked (errors)' : 'Failed / Blocked'}
                  </p>
                  <p className="text-xl font-bold text-rose-900 tabular-nums mt-0.5">
                    {activeResult.failedCount.toLocaleString('en-IN')}
                  </p>
                </div>
              </div>
              {activeResult.dryRun && (
                <p className="text-xs text-slate-600 tabular-nums">
                  Eligible for live import:{' '}
                  <strong className="text-slate-900">
                    {Math.max(
                      0,
                      activeResult.totalRows - activeResult.skippedCount - activeResult.failedCount
                    ).toLocaleString('en-IN')}
                  </strong>{' '}
                  of {activeResult.totalRows.toLocaleString('en-IN')} row(s) (0 records written during dry-run).
                </p>
              )}

              {activeResult.errorSample && (
                <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl p-3">
                  Note: {activeResult.errorSample}
                </p>
              )}

              {rollbackMsg && (
                <p className="text-xs text-teal-900 bg-teal-50 border border-teal-200 rounded-xl p-3">
                  {rollbackMsg}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex flex-wrap gap-2">
                  {validationReport && validationReport.issues.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          buildValidationReportCsv(validationReport),
                          `easyswitch-issues-${activeResult.importId}.csv`
                        )
                      }
                      className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[40px]"
                    >
                      <Download className="w-3.5 h-3.5 text-teal-700" />
                      <span>Download Issues CSV</span>
                    </button>
                  )}
                  {activeResult.rollbackEligible && activeResult.status !== 'rolled_back' && (
                    <button
                      type="button"
                      disabled={rollbackBusyId === activeResult.importId}
                      onClick={() => void handleRollbackExpenseImport(activeResult)}
                      className="px-3.5 py-2 bg-white hover:bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[40px]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Rollback Imported Expenses</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleResetWizard}
                  className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl min-h-[42px]"
                >
                  Start Another Import
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
