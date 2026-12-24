import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  LogIn,
  Upload,
  X,
} from 'lucide-react';
import {
  CsvColumnMapping,
  mapCsvRowsToCatalogItems,
  normalizeDosageForm,
  parseMedicineCsv,
} from '../../domain/gs1Parser.ts';
import { parsePackUnits } from '../../domain/medicineMatcher.ts';
import {
  BulkImportProductRow,
  bulkImportPharmacyProductsApi,
} from '../../lib/catalogueApi.ts';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';
import { usePharmacy } from '../../services/store.tsx';

interface BulkImportCsvModalProps {
  open: boolean;
  onClose: () => void;
  onImported?: (count: number) => void;
}

function autoDetectColumn(headers: string[], candidates: string[]): string {
  for (const candidate of candidates) {
    const exact = headers.find((h) => h.toLowerCase().trim() === candidate);
    if (exact) return exact;
  }
  for (const candidate of candidates) {
    const partial = headers.find((h) => h.toLowerCase().includes(candidate));
    if (partial) return partial;
  }
  return '';
}

const SAMPLE_CSV = `Brand Name,Salt Composition,Manufacturer,Pack Size,MRP,Barcode,Strength,Dosage Form,Category
Dolo 650,Paracetamol 650mg,Micro Labs Ltd,15 tablets per strip,34.00,8901030386763,650 mg,tablet,Analgesic
Pan-D,Pantoprazole 40mg + Domperidone 30mg,Alkem Laboratories,15 capsules per strip,210.00,8901425001025,40 mg / 30 mg,capsule,Gastrointestinal
Montair LC,Montelukast 10mg + Levocetirizine 5mg,Cipla Ltd,15 tablets per strip,318.00,8901148007089,10 mg / 5 mg,tablet,Respiratory`;

export const BulkImportCsvModal: React.FC<BulkImportCsvModalProps> = ({
  open,
  onClose,
  onImported,
}) => {
  const { firebaseUser, signIn, authBusy } = useFirebaseAuth();
  const {
    currentPharmacy,
    currentRole,
    productBarcodes,
    isDemoMode,
    upsertProduct,
    linkBarcode,
  } = usePharmacy();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);

  const [mapping, setMapping] = useState<CsvColumnMapping>({
    brandName: '',
    genericSalt: '',
    manufacturer: '',
    packSize: '',
    mrp: '',
    barcode: '',
    strength: '',
    dosageForm: '',
    category: '',
  });

  const [isImporting, setIsImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadCsvText = (text: string, name: string) => {
    setError(null);
    setSuccessMsg(null);
    const parsed = parseMedicineCsv(text);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      setError('CSV file has no headers or data rows.');
      return;
    }

    setFileName(name);
    setHeaders(parsed.headers);
    setRows(parsed.rows);

    setMapping({
      brandName: autoDetectColumn(parsed.headers, ['brand name', 'brand', 'medicine', 'name', 'product']),
      genericSalt: autoDetectColumn(parsed.headers, ['salt composition', 'salt', 'generic', 'composition']),
      manufacturer: autoDetectColumn(parsed.headers, ['manufacturer', 'company', 'mfg', 'maker']),
      packSize: autoDetectColumn(parsed.headers, ['pack size', 'pack', 'packaging', 'size']),
      mrp: autoDetectColumn(parsed.headers, ['mrp', 'price', 'rate']),
      barcode: autoDetectColumn(parsed.headers, ['barcode', 'ean', 'gtin', 'upc']),
      strength: autoDetectColumn(parsed.headers, ['strength', 'dose', 'dosage']),
      dosageForm: autoDetectColumn(parsed.headers, ['dosage form', 'form', 'type']),
      category: autoDetectColumn(parsed.headers, ['category', 'therapeutic', 'class']),
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      loadCsvText(String(ev.target?.result || ''), file.name);
    };
    reader.onerror = () => setError('Could not read the CSV file.');
    reader.readAsText(file);
  };

  const previewItems = useMemo(() => {
    if (!mapping.brandName || rows.length === 0) return [];
    const existingBarcodeSet = new Set(productBarcodes.map((b) => b.barcode));
    const seenInCsv = new Set<string>();

    return mapCsvRowsToCatalogItems(rows, mapping).map((item) => {
      const cleanBarcode = item.barcode.replace(/[\s-]/g, '').trim();
      const hasBarcode = /^\d{8,14}$/.test(cleanBarcode);
      const mrpPaise = item.mrp > 0 ? Math.round(item.mrp * 100) : 0;
      const isDuplicateExisting = hasBarcode && existingBarcodeSet.has(cleanBarcode);
      const isDuplicateCsv = hasBarcode && seenInCsv.has(cleanBarcode);
      if (hasBarcode) seenInCsv.add(cleanBarcode);

      let issue: string | null = null;
      if (mrpPaise <= 0) issue = 'Missing positive MRP';
      else if (isDuplicateExisting) issue = 'Barcode already exists in pharmacy';
      else if (isDuplicateCsv) issue = 'Duplicate barcode in CSV';

      return {
        ...item,
        cleanBarcode: hasBarcode ? cleanBarcode : undefined,
        mrpPaise,
        unitsPerPack: parsePackUnits(item.packSize) || 1,
        dosageFormNormalized: normalizeDosageForm(String(item.dosageForm || 'tablet')),
        issue,
      };
    });
  }, [rows, mapping, productBarcodes]);

  const validImportRows = useMemo(
    () => previewItems.filter((item) => !item.issue && item.mrpPaise > 0),
    [previewItems]
  );

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!currentPharmacy) {
      setError('No active pharmacy selected.');
      return;
    }
    if (currentRole !== 'owner') {
      setError('Only the pharmacy owner can bulk import products.');
      return;
    }
    if (!mapping.brandName) {
      setError('Please select a column for Brand Name.');
      return;
    }
    if (validImportRows.length === 0) {
      setError('No valid rows ready to import (ensure each row has a positive MRP and non-duplicate barcode).');
      return;
    }
    if (!isDemoMode && !firebaseUser) {
      setError('Please sign in with Google before importing pharmacy products.');
      return;
    }

    setIsImporting(true);
    try {
      if (isDemoMode) {
        let importedCount = 0;
        for (const item of validImportRows) {
          const prod = await upsertProduct({
            name: item.brandName,
            genericName: item.genericSalt || undefined,
            strength: item.strength || 'Standard',
            dosageForm: item.dosageFormNormalized,
            manufacturer: item.manufacturer || undefined,
            packSize: item.packSize || '1 strip',
            unitsPerPack: item.unitsPerPack,
            mrpPaise: item.mrpPaise,
            gstPercent: 12,
            lowStockThreshold: 10,
            isScheduleH: false,
            source: 'imported',
            verified: true,
          });
          if (item.cleanBarcode) {
            await linkBarcode(prod.productId, item.cleanBarcode);
          }
          importedCount++;
        }
        setSuccessMsg(`Imported ${importedCount} medicines into ${currentPharmacy.name} products.`);
        onImported?.(importedCount);
      } else {
        const payloadRows: BulkImportProductRow[] = validImportRows.map((item) => ({
          name: item.brandName,
          genericName: item.genericSalt || '',
          strength: item.strength || 'Standard',
          dosageForm: item.dosageFormNormalized,
          manufacturer: item.manufacturer || '',
          packSize: item.packSize || '1 strip',
          unitsPerPack: item.unitsPerPack,
          mrpPaise: item.mrpPaise,
          gstPercent: 12,
          isScheduleH: false,
          lowStockThreshold: 10,
          barcode: item.cleanBarcode,
        }));

        const res = await bulkImportPharmacyProductsApi(currentPharmacy.pharmacyId, payloadRows);
        const skippedNote =
          res.skippedDuplicates.length > 0
            ? ` (${res.skippedDuplicates.length} duplicate barcode rows skipped)`
            : '';
        setSuccessMsg(
          `Imported ${res.importedCount} medicines into ${currentPharmacy.name} inventory.${skippedNote}`
        );
        onImported?.(res.importedCount);
      }
    } catch (err: any) {
      setError(err?.message || 'Bulk CSV import failed.');
    } finally {
      setIsImporting(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 overflow-y-auto">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        onChange={handleFileChange}
        className="hidden"
      />

      <div className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden my-auto">
        <div className="flex items-center justify-between px-5 py-4 bg-slate-900 text-white">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-teal-400" />
            <div>
              <h3 className="font-semibold text-sm">Bulk Import Pharmacy Products (CSV)</h3>
              <p className="text-[11px] text-slate-400">
                Upload medicine CSV to create scoped inventory SKUs &amp; barcodes for{' '}
                {currentPharmacy?.name || 'your pharmacy'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Close bulk import modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleImportSubmit} className="p-5 max-h-[82vh] overflow-y-auto space-y-4 text-xs">
          {/* Upload Zone */}
          <div className="p-4 bg-slate-50 border border-dashed border-slate-300 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900">
                {fileName ? `Loaded: ${fileName} (${rows.length} rows)` : 'Select a CSV file of medicines'}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Supports Brand Name, Salt Composition, Manufacturer, Pack Size, MRP, Strength &amp; Barcode
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => loadCsvText(SAMPLE_CSV, 'sample_indian_medicines.csv')}
                className="px-3 py-2 border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold rounded-xl min-h-[40px]"
              >
                Load Sample CSV
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-xl flex items-center gap-1.5 min-h-[40px]"
              >
                <Upload className="w-4 h-4" />
                <span>Choose CSV</span>
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 font-semibold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {previewItems.length > 500 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                All 2,53,973+ Indian medicines are already searchable in Global Catalogue Search without importing here. Only import SKUs your pharmacy actively stocks.
              </span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Column Mapping */}
          {headers.length > 0 && (
            <div className="space-y-2.5">
              <div className="font-bold text-slate-900">Map CSV Columns</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {[
                  { key: 'brandName', label: 'Brand Name *', required: true },
                  { key: 'genericSalt', label: 'Salt Composition', required: false },
                  { key: 'manufacturer', label: 'Manufacturer', required: false },
                  { key: 'packSize', label: 'Pack Size', required: false },
                  { key: 'mrp', label: 'MRP (₹) *', required: false },
                  { key: 'barcode', label: 'Barcode (optional)', required: false },
                  { key: 'strength', label: 'Strength (optional)', required: false },
                  { key: 'dosageForm', label: 'Dosage Form (optional)', required: false },
                  { key: 'category', label: 'Category (optional)', required: false },
                ].map((field) => (
                  <div key={field.key}>
                    <label className="block font-semibold text-slate-700 mb-1">{field.label}</label>
                    <select
                      value={(mapping as any)[field.key] || ''}
                      required={field.required}
                      onChange={(e) =>
                        setMapping((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-xl bg-white min-h-[38px]"
                    >
                      <option value="">-- Not mapped --</option>
                      {headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              {/* Preview Table */}
              {previewItems.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between font-semibold text-slate-700">
                    <span>
                      Preview ({validImportRows.length} valid of {previewItems.length} rows ready)
                    </span>
                    {validImportRows.length < previewItems.length && (
                      <span className="text-amber-700 text-[11px]">
                        {previewItems.length - validImportRows.length} row(s) flagged &amp; skipped
                      </span>
                    )}
                  </div>
                  <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-44">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="py-2 px-3">Brand Name</th>
                          <th className="py-2 px-3">Strength / Salt</th>
                          <th className="py-2 px-3">Barcode</th>
                          <th className="py-2 px-3 text-right">MRP</th>
                          <th className="py-2 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewItems.slice(0, 10).map((item, idx) => (
                          <tr key={idx} className={item.issue ? 'bg-amber-50/50' : ''}>
                            <td className="py-1.5 px-3 font-semibold text-slate-900">{item.brandName}</td>
                            <td className="py-1.5 px-3 text-slate-600">
                              {item.strength || 'Standard'} · {item.genericSalt || '—'}
                            </td>
                            <td className="py-1.5 px-3 font-mono text-slate-600">
                              {item.cleanBarcode || '—'}
                            </td>
                            <td className="py-1.5 px-3 text-right tabular-nums font-semibold">
                              ₹{item.mrp.toFixed(2)}
                            </td>
                            <td className="py-1.5 px-3">
                              {item.issue ? (
                                <span className="text-amber-700 font-semibold">{item.issue}</span>
                              ) : (
                                <span className="text-emerald-700 font-semibold">Ready</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Auth / Submit Footer */}
          {!isDemoMode && !firebaseUser ? (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3">
              <span className="text-slate-700 font-medium">
                Sign in with Google to import products into your pharmacy inventory.
              </span>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void signIn()}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-semibold flex items-center gap-2 min-h-[40px] shrink-0"
              >
                <LogIn className="w-4 h-4" />
                <span>{authBusy ? 'Signing in...' : 'Sign in with Google'}</span>
              </button>
            </div>
          ) : (
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 min-h-[44px]"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={isImporting || validImportRows.length === 0}
                className="flex-2 py-2.5 px-5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white font-semibold flex items-center justify-center gap-2 min-h-[44px]"
              >
                {isImporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Importing Products...</span>
                  </>
                ) : (
                  <span>Import {validImportRows.length} Products to Pharmacy</span>
                )}
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
