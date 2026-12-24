import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePharmacy } from '../services/store.tsx';
import {
  CatalogueMedicine,
  createManualMedicineApi,
} from '../lib/catalogueApi.ts';
import { searchUnifiedCatalogue } from '../services/medicineCatalogService.ts';
import { findExistingPharmacyProduct } from '../domain/cataloguePricing.ts';
import type { Product } from '../types/pharmacy.ts';
import { AddFromCatalogueDialog } from './AddFromCatalogueDialog.tsx';
import { parseRupeesToPaise } from '../domain/rules.ts';
import {
  Search,
  ShieldCheck,
  CheckCircle,
  PlusCircle,
  ArrowLeft,
  X,
  Package,
  ExternalLink,
  Plus,
  Loader2,
  AlertCircle,
  AlertTriangle,
  FileQuestion,
  Sparkles,
  Database,
} from 'lucide-react';
import { useI18n } from '../i18n/index.tsx';
import { VoiceSearchControl } from '../components/ai/VoiceSearchControl.tsx';
import { CatalogueAssistModal } from '../components/ai/CatalogueAssistModal.tsx';

export const MedicineSearchPage: React.FC = () => {
  const navigate = useNavigate();
  const { t } = useI18n();
  const { currentPharmacy, currentRole, products, isDemoMode, upsertProduct, linkBarcode } = usePharmacy();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchWarnings, setSearchWarnings] = useState<string[]>([]);
  const [totalIndexed, setTotalIndexed] = useState<number>(253973);
  const [results, setResults] = useState<CatalogueMedicine[]>([]);

  // Dialog & Manual modal states
  const [selectedMedicine, setSelectedMedicine] = useState<CatalogueMedicine | null>(null);
  const [selectedExistingProduct, setSelectedExistingProduct] = useState<Product | null>(null);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [isAssistModalOpen, setIsAssistModalOpen] = useState(false);

  // Manual medicine form state
  const [manualName, setManualName] = useState('');
  const [manualGeneric, setManualGeneric] = useState('');
  const [manualStrength, setManualStrength] = useState('');
  const [manualDosageForm, setManualDosageForm] = useState<
    'tablet' | 'capsule' | 'syrup' | 'injection' | 'cream' | 'drops' | 'other'
  >('tablet');
  const [manualManufacturer, setManualManufacturer] = useState('');
  const [manualPackSize, setManualPackSize] = useState('10 tablets per strip');
  const [manualUnitsPerPack, setManualUnitsPerPack] = useState(10);
  const [manualMrp, setManualMrp] = useState('');
  const [manualGst, setManualGst] = useState<0 | 5 | 12 | 18>(12);
  const [manualLowStock, setManualLowStock] = useState(10);
  const [manualScheduleH, setManualScheduleH] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Success toast/banner
  const [addedNotice, setAddedNotice] = useState<{ productId: string; name: string } | null>(null);

  // Debounce query by 300ms
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 300);

    return () => clearTimeout(handler);
  }, [query]);

  // Execute search when debouncedQuery changes
  useEffect(() => {
    if (!debouncedQuery || debouncedQuery.length < 2) {
      setResults([]);
      setSearchWarnings([]);
      setIsSearching(false);
      setSearchError(null);
      return;
    }

    let isCancelled = false;
    setIsSearching(true);
    setSearchError(null);

    searchUnifiedCatalogue(currentPharmacy?.pharmacyId, debouncedQuery, 25)
      .then((res) => {
        if (!isCancelled) {
          setTotalIndexed(res.totalIndexed || 253973);
          setSearchWarnings(res.warnings || []);
          const updated = res.results.map((item) => {
            if (item.productId) return { ...item, mrpPaise: null };
            const existingInStore = findExistingPharmacyProduct(
              products,
              currentPharmacy?.pharmacyId || '',
              item
            );
            return {
              ...item,
              mrpPaise: null,
              productId: existingInStore ? existingInStore.productId : null,
            };
          });
          setResults(updated);
        }
      })
      .catch((err: any) => {
        if (!isCancelled) {
          setSearchError(err.message || 'Failed to search medicine catalogue');
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setIsSearching(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [debouncedQuery, currentPharmacy, products]);

  const handleOpenAddDialog = (medicine: CatalogueMedicine, existing: Product | null = null) => {
    setSelectedMedicine(medicine);
    setSelectedExistingProduct(existing);
    setIsAddDialogOpen(true);
  };

  const handleAddSuccess = (productId: string, productName: string) => {
    setAddedNotice({ productId, name: productName });
    setResults((prev) =>
      prev.map((item) =>
        item.catalogueId === selectedMedicine?.catalogueId ? { ...item, productId } : item
      )
    );
  };

  const handleAddStockNow = (productId: string) => {
    navigate(`/inventory?tab=batches&productId=${productId}`);
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPharmacy) return;
    setManualError(null);

    let mrpPaise: number;
    try {
      mrpPaise = parseRupeesToPaise(manualMrp);
    } catch (err: any) {
      setManualError(err.message || 'Please enter a valid MRP in rupees (e.g. 50.00)');
      return;
    }

    const barcodes: string[] = [];
    if (manualBarcode.trim()) {
      if (!/^\d{8,14}$/.test(manualBarcode.trim())) {
        setManualError('Barcode must be digits only (8 to 14 characters)');
        return;
      }
      barcodes.push(manualBarcode.trim());
    }

    setManualSubmitting(true);
    try {
      if (isDemoMode) {
        const created = await upsertProduct({
          name: manualName.trim(),
          genericName: manualGeneric.trim() || undefined,
          strength: manualStrength.trim(),
          dosageForm: manualDosageForm,
          manufacturer: manualManufacturer.trim() || undefined,
          packSize: manualPackSize.trim(),
          unitsPerPack: manualUnitsPerPack,
          mrpPaise,
          gstPercent: manualGst,
          lowStockThreshold: manualLowStock,
          isScheduleH: manualScheduleH,
          source: 'pharmacy_entered',
          verified: true,
        });
        for (const b of barcodes) {
          await linkBarcode(created.productId, b);
        }
        setIsManualModalOpen(false);
        setAddedNotice({ productId: created.productId, name: manualName.trim() });
      } else {
        const res = await createManualMedicineApi(currentPharmacy.pharmacyId, {
          name: manualName.trim(),
          genericName: manualGeneric.trim(),
          strength: manualStrength.trim(),
          dosageForm: manualDosageForm,
          manufacturer: manualManufacturer.trim(),
          packSize: manualPackSize.trim(),
          unitsPerPack: manualUnitsPerPack,
          mrpPaise,
          gstPercent: manualGst,
          lowStockThreshold: manualLowStock,
          isScheduleH: manualScheduleH,
          barcodes,
        });

        setIsManualModalOpen(false);
        setAddedNotice({ productId: res.productId, name: manualName.trim() });
      }
    } catch (err: any) {
      setManualError(err.message || 'Failed to create manual medicine');
    } finally {
      setManualSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 pb-6 md:pb-8">
      {/* Top Header */}
      <div className="flex items-center gap-3 mb-6">
        <button
          type="button"
          onClick={() => navigate('/inventory')}
          className="p-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
          aria-label="Back to Inventory"
          title="Back to Inventory"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <span>{t('catalogue.title')}</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-100 text-teal-800 uppercase tracking-wider">
              {totalIndexed.toLocaleString()}+ Indexed
            </span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Search the authoritative global catalogue and Indian reference database, then add medicines to your pharmacy inventory
          </p>
        </div>
      </div>

      {/* Added notice banner */}
      {addedNotice && (
        <div className="mb-6 p-4 bg-emerald-50 border border-emerald-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm animate-in fade-in duration-300">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
              <CheckCircle className="w-5 h-5" />
            </div>
            <div>
              <p className="text-xs font-bold text-emerald-900">
                &ldquo;{addedNotice.name}&rdquo; added to your catalogue!
              </p>
              <p className="text-[11px] text-emerald-700">
                You can now receive stock and enter batch/expiry via purchases.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {currentRole === 'owner' && (
              <button
                type="button"
                onClick={() => handleAddStockNow(addedNotice.productId)}
                className="py-1.5 px-3 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold rounded-xl flex items-center gap-1 shadow-sm"
              >
                <span>Add stock now</span>
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss added notice"
              onClick={() => setAddedNotice(null)}
              className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Search Input Box */}
      <div className="relative mb-6">
        <div className="relative flex items-center">
          <Search className="absolute left-4 w-5 h-5 text-slate-400 pointer-events-none" />
          <input
            type="text"
            aria-label="Search medicine catalogue"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by brand, generic, composition, manufacturer, strength, form, or barcode..."
            className="w-full pl-11 pr-10 py-3.5 bg-white border border-slate-200 rounded-2xl text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 shadow-sm transition-all"
            autoFocus
          />
          {query && (
            <button
              type="button"
              aria-label="Clear medicine search"
              onClick={() => setQuery('')}
              className="absolute right-3.5 p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-2.5 text-[11px] text-slate-400">
          <span>Minimum 2 characters • Debounced 300ms</span>
          <div className="flex flex-wrap items-center gap-2">
            <VoiceSearchControl
              pharmacyId={currentPharmacy?.pharmacyId}
              onConfirmQuery={(confirmed) => setQuery(confirmed)}
            />
            {currentRole === 'owner' && (
              <>
                <button
                  type="button"
                  onClick={() => setIsAssistModalOpen(true)}
                  className="px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[40px]"
                >
                  <Sparkles className="w-3.5 h-3.5 text-teal-700" />
                  <span>{t('ai.catalogue.assistBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsManualModalOpen(true)}
                  className="text-teal-700 font-semibold hover:underline flex items-center gap-1 min-h-[40px]"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>Not in the list? Add manually</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* State Displays */}
      {isSearching && (
        <div className="py-16 text-center">
          <Loader2 className="w-8 h-8 text-teal-600 animate-spin mx-auto mb-2" />
          <p className="text-sm font-semibold text-slate-700">Searching…</p>
          <p className="text-xs text-slate-400 mt-0.5">Scanning shared medicine catalogue</p>
        </div>
      )}

      {!isSearching && searchError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl flex items-start gap-3 text-red-700 text-xs">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Search error</p>
            <p className="mt-0.5">{searchError}</p>
          </div>
        </div>
      )}

      {!isSearching && !searchError && debouncedQuery.length >= 2 && results.length === 0 && (
        <div className="py-16 text-center bg-white border border-slate-200/80 rounded-2xl p-6 shadow-sm">
          <div className="w-12 h-12 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
            <FileQuestion className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-800">No medicine found</h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
            No matches found for &ldquo;{debouncedQuery}&rdquo; in the shared catalogue.
          </p>
          {currentRole === 'owner' && (
            <div className="mt-5">
              <button
                type="button"
                onClick={() => {
                  setManualName(query);
                  setIsManualModalOpen(true);
                }}
                className="py-2.5 px-5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 shadow-sm shadow-teal-700/20 transition-colors"
              >
                <PlusCircle className="w-4 h-4" />
                <span>Not in the list? Add manually</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!isSearching && debouncedQuery.length < 2 && (
        <div className="py-12 text-center bg-slate-100/50 rounded-2xl border border-dashed border-slate-200 p-6">
          <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center mx-auto mb-2">
            <Sparkles className="w-5 h-5" />
          </div>
          <p className="text-xs font-bold text-slate-700">Explore Read-Only Master Medicine Catalogue</p>
          <p className="text-[11px] text-slate-500 mt-1 max-w-md mx-auto">
            Search by brand (&ldquo;dolo&rdquo;), generic/composition (&ldquo;clavulanic acid&rdquo;), manufacturer (&ldquo;micro labs&rdquo;), strength (&ldquo;500mg&rdquo;), dosage form (&ldquo;syrup&rdquo;), or barcode. Prices are always entered by your pharmacy.
          </p>
        </div>
      )}

      {/* Results List */}
      {!isSearching && results.length > 0 && (
        <div className="space-y-3">
          {searchWarnings.length > 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {searchWarnings.map((w, idx) => (
                  <p key={idx}>{w}</p>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-slate-500 px-1">
            <span>Found {results.length} ranked matches</span>
            <span>Ranked by exact brand, strength &amp; dosage form</span>
          </div>

          {results.map((med) => {
            const existingProduct = findExistingPharmacyProduct(
              products,
              currentPharmacy?.pharmacyId || '',
              med
            );
            const hasProduct = Boolean(existingProduct || med.productId);

            return (
              <div
                key={med.catalogueId}
                className="bg-white border border-slate-200/80 hover:border-slate-300 rounded-2xl p-4 shadow-sm transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                {/* Details Column (Strictly Identification Only — No Catalogue Prices) */}
                <div className="space-y-1.5 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-slate-900 leading-tight">
                      {med.name}
                    </h3>
                    {med.verified ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800">
                        <ShieldCheck className="w-3 h-3" />
                        Verified
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-600">
                        <Database className="w-3 h-3" />
                        {med.origin === 'reference_index' ? 'Indian Med Index' : 'Shared Catalogue'}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-slate-100 text-slate-600 uppercase">
                      {med.dosageForm}
                    </span>
                    {med.isDiscontinued && (
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-red-100 text-red-700">
                        Discontinued
                      </span>
                    )}
                  </div>

                  <p className="text-xs font-mono text-slate-500">
                    <span className="text-slate-700 font-medium">
                      {med.composition || med.genericName || 'Salt unspecified'}
                    </span>{' '}
                    • <span>{med.strength || 'Standard'}</span>
                  </p>

                  <div className="flex items-center gap-4 text-xs text-slate-500 pt-0.5 flex-wrap">
                    {med.manufacturer && (
                      <div>
                        <span className="text-slate-400">Mfr:</span>{' '}
                        <span className="font-medium text-slate-700">{med.manufacturer}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-slate-400">Pack:</span>{' '}
                      <span className="font-medium text-slate-700">{med.packSize}</span>
                    </div>
                    {med.barcodes && med.barcodes.length > 0 && (
                      <div className="font-mono text-[11px]">
                        <span className="text-slate-400 font-sans">Barcode:</span>{' '}
                        <span className="text-slate-700">{med.barcodes[0]}</span>
                      </div>
                    )}
                    <div className="text-[11px] text-slate-400 italic">
                      Price set by your pharmacy on add
                    </div>
                  </div>
                </div>

                {/* Action Column */}
                <div className="flex items-center sm:self-center shrink-0">
                  {hasProduct ? (
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                        In your inventory
                      </span>
                      {currentRole === 'owner' && (
                        <button
                          type="button"
                          onClick={() => handleOpenAddDialog(med, existingProduct)}
                          className="py-2 px-3 bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold rounded-xl transition-colors min-h-[44px]"
                        >
                          Add batch
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Open product in inventory"
                        onClick={() => navigate('/inventory')}
                        className="p-2 text-teal-700 hover:bg-teal-50 rounded-xl transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center"
                        title="Open product in inventory"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    currentRole === 'owner' && (
                      <button
                        type="button"
                        onClick={() => handleOpenAddDialog(med, null)}
                        className="w-full sm:w-auto py-2 px-4 bg-teal-700 hover:bg-teal-800 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 shadow-sm shadow-teal-700/20 transition-colors min-h-[44px]"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Add to inventory</span>
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}

          {/* Footer fallback button */}
          {currentRole === 'owner' && (
            <div className="pt-4 text-center">
              <button
                type="button"
                onClick={() => {
                  setManualName(query);
                  setIsManualModalOpen(true);
                }}
                className="text-xs text-slate-500 hover:text-teal-700 font-semibold transition-colors"
              >
                Don&apos;t see what you need? <span className="underline">Add manually</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Add From Catalogue Dialog */}
      {selectedMedicine && (
        <AddFromCatalogueDialog
          isOpen={isAddDialogOpen}
          medicine={selectedMedicine}
          existingProduct={selectedExistingProduct}
          pharmacyId={currentPharmacy?.pharmacyId || ''}
          onClose={() => {
            setIsAddDialogOpen(false);
            setSelectedExistingProduct(null);
          }}
          onSuccess={handleAddSuccess}
          onAddStockNow={handleAddStockNow}
        />
      )}

      <CatalogueAssistModal
        open={isAssistModalOpen}
        onClose={() => setIsAssistModalOpen(false)}
        pharmacyId={currentPharmacy?.pharmacyId}
        initialQuery={query}
        onSelectReferenceCandidate={(hit) => setQuery(hit.brandName)}
      />

      {/* Manual Medicine Creation Modal */}
      {isManualModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setIsManualModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Add Medicine Manually"
            className="bg-white rounded-t-3xl sm:rounded-2xl max-w-lg w-full shadow-2xl border border-slate-100 sm:my-8 max-h-[92dvh] overflow-y-auto pb-safe sm:pb-0"
          >
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-100 flex items-center justify-between sticky top-0 z-10">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-teal-100 text-teal-800 flex items-center justify-center font-bold">
                  <Package className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">Add Medicine Manually</h3>
                  <p className="text-xs text-slate-500">Custom pharmacy-entered product (not shared)</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close manual medicine modal"
                onClick={() => setIsManualModalOpen(false)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 min-h-[44px] min-w-[44px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateManual} noValidate className="p-5 space-y-3.5">

              <div>
                <label htmlFor="manual-med-name" className="text-xs font-bold text-slate-700 block mb-1">
                  Brand / Trade Name <span className="text-red-500">*</span>
                </label>
                <input
                  id="manual-med-name"
                  type="text"
                  required
                  placeholder="e.g. Dolo 650 Tablet"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="manual-med-generic" className="text-xs font-bold text-slate-700 block mb-1">
                    Generic Salt Formula <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manual-med-generic"
                    type="text"
                    required
                    placeholder="e.g. Paracetamol"
                    value={manualGeneric}
                    onChange={(e) => setManualGeneric(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label htmlFor="manual-med-strength" className="text-xs font-bold text-slate-700 block mb-1">
                    Strength <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manual-med-strength"
                    type="text"
                    required
                    placeholder="e.g. 650 mg"
                    value={manualStrength}
                    onChange={(e) => setManualStrength(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="manual-med-form" className="text-xs font-bold text-slate-700 block mb-1">
                    Dosage Form <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="manual-med-form"
                    value={manualDosageForm}
                    onChange={(e) => setManualDosageForm(e.target.value as any)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  >
                    <option value="tablet">Tablet</option>
                    <option value="capsule">Capsule</option>
                    <option value="syrup">Syrup</option>
                    <option value="injection">Injection</option>
                    <option value="cream">Cream / Ointment</option>
                    <option value="drops">Drops</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="manual-med-mfr" className="text-xs font-bold text-slate-700 block mb-1">
                    Manufacturer / Marketer <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manual-med-mfr"
                    type="text"
                    required
                    placeholder="e.g. Micro Labs Limited"
                    value={manualManufacturer}
                    onChange={(e) => setManualManufacturer(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="manual-med-pack" className="text-xs font-bold text-slate-700 block mb-1">
                    Packaging <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manual-med-pack"
                    type="text"
                    required
                    placeholder="e.g. 15 tablets per strip"
                    value={manualPackSize}
                    onChange={(e) => setManualPackSize(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label htmlFor="manual-med-units" className="text-xs font-bold text-slate-700 block mb-1">
                    Units per Pack <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manual-med-units"
                    type="number"
                    min="1"
                    required
                    value={manualUnitsPerPack}
                    onChange={(e) => setManualUnitsPerPack(parseInt(e.target.value, 10) || 1)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="manual-med-mrp" className="text-xs font-bold text-slate-700 block mb-1">
                    Selling MRP (₹) <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manual-med-mrp"
                    type="text"
                    required
                    inputMode="decimal"
                    placeholder="e.g. 34.00"
                    value={manualMrp}
                    onChange={(e) => setManualMrp(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
                <div>
                  <label htmlFor="manual-med-gst" className="text-xs font-bold text-slate-700 block mb-1">
                    GST Rate
                  </label>
                  <select
                    id="manual-med-gst"
                    value={manualGst}
                    onChange={(e) => setManualGst(parseInt(e.target.value, 10) as any)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  >
                    <option value={0}>0% (Exempt)</option>
                    <option value={5}>5%</option>
                    <option value={12}>12% (Standard)</option>
                    <option value={18}>18%</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="manual-med-barcode" className="text-xs font-bold text-slate-700 block mb-1">
                    Barcode (Optional)
                  </label>
                  <input
                    id="manual-med-barcode"
                    type="text"
                    placeholder="8-14 digits"
                    value={manualBarcode}
                    onChange={(e) => setManualBarcode(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600"
                  />
                </div>
                <div className="flex items-center pt-5">
                  <label htmlFor="manual-med-schedule-h" className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      id="manual-med-schedule-h"
                      type="checkbox"
                      checked={manualScheduleH}
                      onChange={(e) => setManualScheduleH(e.target.checked)}
                      className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500 border-slate-300"
                    />
                    <span className="text-xs font-bold text-slate-700">Schedule H Prescription</span>
                  </label>
                </div>
              </div>

              {manualError && (
                <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl flex items-center gap-2 text-xs text-red-700">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{manualError}</span>
                </div>
              )}

              <div className="flex items-center gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsManualModalOpen(false)}
                  disabled={manualSubmitting}
                  className="py-2.5 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={manualSubmitting}
                  className="flex-1 py-2.5 px-4 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white font-bold rounded-xl text-xs shadow-sm shadow-teal-700/20 transition-all flex items-center justify-center gap-1.5 min-h-[44px]"
                >
                  {manualSubmitting ? 'Creating Product...' : 'Create Pharmacy Product'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
