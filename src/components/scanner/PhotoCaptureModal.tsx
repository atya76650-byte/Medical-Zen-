import React, { useState, useRef, useMemo } from 'react';
import { Camera, AlertTriangle, CheckCircle, Sparkles, X, ChevronRight, ShieldAlert } from 'lucide-react';
import { usePharmacy } from '../../services/store.tsx';
import { Product, DosageForm } from '../../types/pharmacy.ts';
import { parseRupeesToPaise, formatPaise } from '../../domain/rules.ts';
import { detectDuplicateBarcode } from '../../domain/medicineMatcher.ts';
import { apiFetch } from '../../lib/apiClient.ts';

interface PhotoCaptureModalProps {
  open: boolean;
  onClose: () => void;
  pendingBarcode?: string | null;
  onProductConfirmed?: (product: Product) => void;
}

export const PhotoCaptureModal: React.FC<PhotoCaptureModalProps> = ({
  open,
  onClose,
  pendingBarcode,
  onProductConfirmed,
}) => {
  const { currentPharmacy, products, productBarcodes, upsertProduct, linkBarcode } = usePharmacy();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Form states extracted from photo
  const [brandName, setBrandName] = useState('');
  const [genericName, setGenericName] = useState('');
  const [strength, setStrength] = useState('');
  const [dosageForm, setDosageForm] = useState<DosageForm>('tablet');
  const [manufacturer, setManufacturer] = useState('');
  const [packSize, setPackSize] = useState('10 tablets');
  const [unitsPerPack, setUnitsPerPack] = useState(10);
  const [mrpInput, setMrpInput] = useState('');
  const [gstPercent, setGstPercent] = useState<0 | 5 | 12 | 18>(12);
  const [isScheduleH, setIsScheduleH] = useState(false);
  const [unreadableFields, setUnreadableFields] = useState<string[]>([]);
  const [ocrWarnings, setOcrWarnings] = useState<string[]>([]);
  const [extractedDataVisible, setExtractedDataVisible] = useState(false);

  // Compress image to < 4MB, max long edge 1600px, JPEG quality 0.8
  const processImageFile = async (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          const maxEdge = 1600;
          if (width > maxEdge || height > maxEdge) {
            if (width > height) {
              height = Math.round((height * maxEdge) / width);
              width = maxEdge;
            } else {
              width = Math.round((width * maxEdge) / height);
              height = maxEdge;
            }
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) return reject(new Error('Canvas context failed'));
          ctx.drawImage(img, 0, 0, width, height);

          const compressedBase64 = canvas.toDataURL('image/jpeg', 0.8);
          resolve(compressedBase64);
        };
        img.onerror = () => reject(new Error('Failed to load image'));
        img.src = e.target?.result as string;
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setIsLoading(true);

    if (!currentPharmacy?.pharmacyId) {
      setError('No active pharmacy selected.');
      setIsLoading(false);
      return;
    }

    try {
      const compressedDataUrl = await processImageFile(file);
      setImagePreview(compressedDataUrl);

      const res = await apiFetch('/api/identifyFromPhoto', {
        method: 'POST',
        body: JSON.stringify({
          pharmacyId: currentPharmacy.pharmacyId,
          imageBase64: compressedDataUrl,
          mimeType: 'image/jpeg',
        }),
      });

      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.message || 'Could not extract text from this photo. Please enter manually.');
      }

      const data = json.data || {};
      setBrandName(data.brand_name || '');
      setGenericName(data.generic_name || '');
      setStrength(data.strength || '');
      if (['tablet', 'capsule', 'syrup', 'injection', 'cream', 'drops', 'other'].includes(data.dosage_form)) {
        setDosageForm(data.dosage_form as DosageForm);
      }
      setManufacturer(data.manufacturer || '');
      setUnreadableFields(data.unreadable_fields || []);
      setOcrWarnings(Array.isArray(data.warnings) ? data.warnings : []);

      if (data.mrp_text) {
        const cleanMrp = data.mrp_text.replace(/[^0-9.]/g, '');
        if (cleanMrp) setMrpInput(cleanMrp);
      }

      setExtractedDataVisible(true);
    } catch (err: any) {
      setError(err.message || 'Failed to analyze image. Please try again or type manually.');
    } finally {
      setIsLoading(false);
    }
  };

  const duplicateBarcodeWarning = useMemo(() => {
    if (!pendingBarcode) return null;
    const check = detectDuplicateBarcode(
      pendingBarcode,
      productBarcodes.map((b) => ({
        productId: b.productId,
        productName: products.find((p) => p.productId === b.productId)?.name,
        barcode: b.barcode,
      }))
    );
    return check.hasConflict ? check.warning : null;
  }, [pendingBarcode, productBarcodes, products]);

  // Find matching existing products by brand/strength to prevent duplicates
  const matchingExisting = products.filter((p) => {
    if (!brandName) return false;
    const bMatch = p.name.toLowerCase().includes(brandName.toLowerCase()) || brandName.toLowerCase().includes(p.name.toLowerCase());
    return bMatch && p.status === 'active';
  });

  const handleSelectExisting = async (prod: Product) => {
    if (pendingBarcode && !duplicateBarcodeWarning) {
      await linkBarcode(prod.productId, pendingBarcode);
    }
    if (onProductConfirmed) onProductConfirmed(prod);
    onClose();
  };

  const handleConfirmAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!brandName || !strength || !mrpInput) {
      setError('Product name, strength, and MRP are required');
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const mrpPaise = parseRupeesToPaise(mrpInput);
      const product = await upsertProduct({
        name: brandName,
        genericName: genericName || undefined,
        strength,
        dosageForm,
        manufacturer: manufacturer || undefined,
        packSize,
        unitsPerPack: Number(unitsPerPack),
        mrpPaise,
        gstPercent,
        isScheduleH,
        source: 'pharmacist_confirmed_photo',
        verified: true,
      });

      if (pendingBarcode) {
        await linkBarcode(product.productId, pendingBarcode);
      }

      if (onProductConfirmed) onProductConfirmed(product);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to save product');
    } finally {
      setIsSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4 sm:p-6 overflow-y-auto">
      <div className="relative w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200 my-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 bg-slate-900 text-white">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-teal-400" />
            <h3 className="font-semibold text-sm">Take Photo of Medicine Pack</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Close photo capture"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Camera Trigger */}
          {!imagePreview && (
            <div className="space-y-4 text-center py-6">
              <div className="w-16 h-16 rounded-full bg-teal-50 text-teal-700 flex items-center justify-center mx-auto border border-teal-100">
                <Camera className="w-8 h-8" />
              </div>
              <div>
                <h4 className="text-base font-semibold text-slate-900">Capture Medicine Packaging</h4>
                <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
                  Position the medicine box, foil strip, or bottle clearly in good light. The AI will read printed text only.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isLoading}
                  className="px-5 py-3 bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition min-h-[48px]"
                >
                  <Camera className="w-4 h-4" />
                  <span>Open Camera / Upload</span>
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>
          )}

          {/* Loading analysis state */}
          {isLoading && (
            <div className="py-8 text-center space-y-3">
              <Sparkles className="w-8 h-8 text-teal-600 animate-spin mx-auto" />
              <p className="text-sm font-medium text-slate-700">Reading printed medicine text with Gemini AI...</p>
              <p className="text-xs text-slate-400">Extracting brand, strength, manufacturer, and batch details</p>
            </div>
          )}

          {/* Extracted Details Confirmation Form */}
          {imagePreview && extractedDataVisible && !isLoading && (
            <form onSubmit={handleConfirmAndSave} className="space-y-4">
              <div className="flex items-center justify-between p-3 bg-teal-50 border border-teal-200 rounded-xl">
                <div className="flex items-center gap-2 text-teal-800 text-xs font-semibold">
                  <Sparkles className="w-4 h-4 text-teal-600" />
                  <span>AI Suggestions from Photo (Pharmacist Must Verify)</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setImagePreview(null);
                    setExtractedDataVisible(false);
                  }}
                  className="text-xs text-teal-700 hover:underline"
                >
                  Retake photo
                </button>
              </div>

              {ocrWarnings.length > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>OCR Verification Notes</span>
                  </div>
                  {ocrWarnings.map((w, idx) => (
                    <p key={idx} className="text-[11px]">• {w}</p>
                  ))}
                </div>
              )}

              {duplicateBarcodeWarning && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-900 text-xs flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{duplicateBarcodeWarning}</span>
                </div>
              )}

              {/* Duplicate check warning */}
              {matchingExisting.length > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-800">
                    <AlertTriangle className="w-4 h-4" />
                    <span>Matching product found in catalogue</span>
                  </div>
                  <p className="text-xs text-amber-700">
                    Instead of adding a duplicate, you can map the barcode to an existing item:
                  </p>
                  <div className="space-y-1">
                    {matchingExisting.map((p) => (
                      <button
                        key={p.productId}
                        type="button"
                        onClick={() => handleSelectExisting(p)}
                        className="w-full text-left p-2 rounded-lg bg-white border border-amber-200 hover:bg-amber-100/50 flex items-center justify-between text-xs transition"
                      >
                        <div>
                          <span className="font-semibold text-slate-800">{p.name}</span>
                          <span className="text-slate-500 ml-1.5">({p.strength} · {formatPaise(p.mrpPaise)})</span>
                        </div>
                        <span className="text-teal-700 font-semibold flex items-center">
                          Use This <ChevronRight className="w-3.5 h-3.5 ml-0.5" />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Editable Fields with unreadable highlights */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    Product / Brand Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    placeholder="e.g. Dolo 650"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      !brandName || unreadableFields.includes('brand_name')
                        ? 'border-amber-400 bg-amber-50/50'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                  {(!brandName || unreadableFields.includes('brand_name')) && (
                    <span className="text-[11px] text-amber-600 mt-1 block font-medium">
                      Not readable. Please type it.
                    </span>
                  )}
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Generic Name</label>
                  <input
                    type="text"
                    value={genericName}
                    onChange={(e) => setGenericName(e.target.value)}
                    placeholder="e.g. Paracetamol"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl min-h-[44px]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Strength *</label>
                  <input
                    type="text"
                    required
                    value={strength}
                    onChange={(e) => setStrength(e.target.value)}
                    placeholder="e.g. 650 mg"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      !strength || unreadableFields.includes('strength')
                        ? 'border-amber-400 bg-amber-50/50'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                  {(!strength || unreadableFields.includes('strength')) && (
                    <span className="text-[11px] text-amber-600 mt-1 block font-medium">
                      Not readable. Please type it.
                    </span>
                  )}
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Dosage Form</label>
                  <select
                    value={dosageForm}
                    onChange={(e) => setDosageForm(e.target.value as DosageForm)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl min-h-[44px] bg-white"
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
                  <label className="block font-semibold text-slate-700 mb-1">Manufacturer</label>
                  <input
                    type="text"
                    value={manufacturer}
                    onChange={(e) => setManufacturer(e.target.value)}
                    placeholder="e.g. Micro Labs"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl min-h-[44px]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Pack Size (text)</label>
                  <input
                    type="text"
                    value={packSize}
                    onChange={(e) => setPackSize(e.target.value)}
                    placeholder="e.g. 15 tablets"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl min-h-[44px]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Units per Pack *</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={unitsPerPack}
                    onChange={(e) => setUnitsPerPack(Math.max(1, parseInt(e.target.value) || 1))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl min-h-[44px]"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">MRP (₹, tax-incl.) *</label>
                  <input
                    type="text"
                    required
                    value={mrpInput}
                    onChange={(e) => setMrpInput(e.target.value)}
                    placeholder="e.g. 34.00"
                    className={`w-full px-3 py-2 border rounded-xl min-h-[44px] ${
                      !mrpInput || unreadableFields.includes('mrp_text')
                        ? 'border-amber-400 bg-amber-50/50'
                        : 'border-slate-300 bg-white'
                    }`}
                  />
                  {(!mrpInput || unreadableFields.includes('mrp_text')) && (
                    <span className="text-[11px] text-amber-600 mt-1 block font-medium">
                      Not readable. Please type it.
                    </span>
                  )}
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">GST Rate *</label>
                  <select
                    value={gstPercent}
                    onChange={(e) => setGstPercent(Number(e.target.value) as any)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl min-h-[44px] bg-white"
                  >
                    <option value={0}>0% (Exempt)</option>
                    <option value={5}>5%</option>
                    <option value={12}>12% (Standard Medicines)</option>
                    <option value={18}>18%</option>
                  </select>
                </div>
              </div>

              {/* Schedule H toggle */}
              <div className="flex items-center gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
                <input
                  id="schedule-h-photo"
                  type="checkbox"
                  checked={isScheduleH}
                  onChange={(e) => setIsScheduleH(e.target.checked)}
                  className="w-5 h-5 rounded text-teal-600 focus:ring-teal-500"
                />
                <label htmlFor="schedule-h-photo" className="text-xs text-slate-700 font-medium">
                  <strong>Schedule H Drug:</strong> Requires prescriber verification at Point of Sale.
                </label>
              </div>

              <div className="pt-2 flex gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-100 min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="flex-2 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 text-white text-xs font-semibold flex items-center justify-center gap-1.5 min-h-[44px] shadow-sm"
                >
                  <CheckCircle className="w-4 h-4" />
                  <span>{isSaving ? 'Saving to Catalogue...' : 'Confirm and Save to Catalogue'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
