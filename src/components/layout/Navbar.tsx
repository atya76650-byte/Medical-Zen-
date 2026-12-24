import React, { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { usePharmacy } from '../../services/store.tsx';
import { useI18n } from '../../i18n/index.tsx';
import type { SupportedLocale } from '../../i18n/types.ts';
import { PWAInstallButton } from '../pwa/PWAInstallButton.tsx';
import { ScannerModal } from '../scanner/ScannerModal.tsx';
import {
  MedicineReviewModal,
  MedicineReviewRequest,
} from '../scanner/MedicineReviewModal.tsx';
import {
  WifiOff,
  ScanBarcode,
  MapPin,
  Languages,
  ShoppingCart,
} from 'lucide-react';

export const Navbar: React.FC = () => {
  const {
    currentPharmacy,
    allowedBranches,
    selectedBranchId,
    setSelectedBranchId,
    isOnline,
  } = usePharmacy();

  const { locale, setLocale, availableLocales, t } = useI18n();

  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [reviewRequest, setReviewRequest] = useState<MedicineReviewRequest | null>(null);

  return (
    <>
      <ScannerModal
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScan={(barcode) => {
          setIsScannerOpen(false);
          setReviewRequest({ rawBarcode: barcode });
        }}
        onCaptureStripPhoto={(imageBase64, pendingBarcode) => {
          setIsScannerOpen(false);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            imageBase64,
            mimeType: 'image/jpeg',
          });
        }}
        onSelectMedicine={(selectedRecord, pendingBarcode) => {
          setIsScannerOpen(false);
          setReviewRequest({
            rawBarcode: pendingBarcode,
            selectedRecord,
          });
        }}
      />

      <MedicineReviewModal
        open={Boolean(reviewRequest)}
        request={reviewRequest}
        onClose={() => setReviewRequest(null)}
      />

      <header className="no-print sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200 pt-safe">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-[52px] md:h-14 flex items-center justify-between gap-2 min-w-0">
          {/* Mobile Brand & Store/Branch context */}
          <div className="flex items-center gap-1.5 sm:gap-2 flex-1 min-w-0 overflow-hidden">
            <NavLink to="/" className="md:hidden flex items-center gap-2 shrink-0">
              <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center font-bold text-xs tracking-tight shadow-xs">
                MZ
              </div>
            </NavLink>

            <div className="flex-1 min-w-0 flex items-center gap-1.5 sm:gap-2">
              {currentPharmacy && (
                <span className="md:hidden text-xs font-bold text-slate-900 truncate max-w-[82px] sm:max-w-[140px]">
                  {currentPharmacy.name}
                </span>
              )}

              {allowedBranches.length > 0 && (
                <div className="flex items-center gap-1 pl-1.5 sm:pl-2 border-l border-slate-200 md:border-l-0 md:pl-0 flex-1 min-w-0 max-w-[116px] sm:max-w-[200px]">
                  <MapPin className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  <select
                    aria-label={t('nav.activeBranch')}
                    value={selectedBranchId || ''}
                    onChange={(e) => setSelectedBranchId(e.target.value || null)}
                    className="w-full min-w-0 text-xs font-semibold text-slate-700 bg-transparent border-none py-1 focus:ring-0 cursor-pointer truncate min-h-[36px]"
                  >
                    {allowedBranches.map((b) => (
                      <option key={b.branchId} value={b.branchId}>
                        {b.code} — {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* Right Quick Utilities */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {!isOnline && (
              <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 text-amber-800 text-[11px] font-semibold whitespace-nowrap">
                <WifiOff className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t('nav.offline')}</span>
              </div>
            )}

            <div className="hidden sm:flex items-center gap-1 bg-slate-100 border border-slate-200 rounded-lg px-2 min-h-[36px]">
              <Languages className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <select
                aria-label={t('nav.language')}
                value={locale}
                onChange={(e) => setLocale(e.target.value as SupportedLocale)}
                className="text-[11px] font-bold text-slate-700 bg-transparent border-none py-1 focus:ring-0 cursor-pointer min-h-[36px]"
              >
                {availableLocales.map((loc) => (
                  <option key={loc.code} value={loc.code}>
                    {loc.shortLabel} · {loc.nativeName}
                  </option>
                ))}
              </select>
            </div>

            <PWAInstallButton />

            <NavLink
              to="/pos"
              className="hidden sm:inline-flex px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl items-center gap-1.5 min-h-[36px] whitespace-nowrap transition"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{t('nav.posShort')}</span>
            </NavLink>

            <button
              type="button"
              onClick={() => setIsScannerOpen(true)}
              aria-label={t('nav.scanMedicine')}
              className="px-2.5 sm:px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[38px] md:min-h-[36px] whitespace-nowrap shadow-xs transition"
            >
              <ScanBarcode className="w-4 h-4 shrink-0" />
              <span>{t('nav.scan')}</span>
            </button>
          </div>
        </div>
      </header>
    </>
  );
};
