import React, { useMemo, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  MoreHorizontal,
  Printer,
  Languages,
  LogOut,
  Store,
  Shield,
} from 'lucide-react';
import { usePharmacy } from '../../services/store.tsx';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';
import { useI18n } from '../../i18n/index.tsx';
import { computeNavigationAlertCount } from '../../domain/alertsEngine.ts';
import {
  getMobilePrimaryTabs,
  getMoreSheetDestinations,
} from '../../domain/navigation.ts';
import { NavDestinationIcon } from './NavIcons.tsx';
import { AccessibleDialog } from '../common/AccessibleDialog.tsx';
import { PrinterSettingsPanel } from '../printing/PrinterSettingsPanel.tsx';
import { PrintPreviewModal } from '../printing/PrintPreviewModal.tsx';
import { buildTestPrintDocument } from '../../lib/printDocuments.ts';
import { PWAInstallButton } from '../pwa/PWAInstallButton.tsx';

export const BottomNav: React.FC = () => {
  const {
    batches,
    products,
    generalItems,
    branches,
    selectedBranchId,
    pharmacySettings,
    currentRole,
    currentPharmacy,
    pharmacies,
    switchPharmacy,
    isPlatformAdmin,
    subscriptionAccess,
  } = usePharmacy();
  const { firebaseUser, authBusy, signOut } = useFirebaseAuth();
  const { locale, setLocale, availableLocales, t } = useI18n();
  const navigate = useNavigate();

  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [isPrinterSetupOpen, setIsPrinterSetupOpen] = useState(false);
  const [isTestPreviewOpen, setIsTestPreviewOpen] = useState(false);

  const alertCount = useMemo(
    () =>
      computeNavigationAlertCount({
        products,
        batches,
        generalItems,
        branches,
        branchId: selectedBranchId,
        pharmacySettings,
      }),
    [products, batches, generalItems, branches, selectedBranchId, pharmacySettings]
  );

  const showBilling =
    currentRole === 'owner' ||
    !subscriptionAccess.isOperational ||
    (subscriptionAccess.daysRemaining !== null && subscriptionAccess.daysRemaining <= 7);

  const primaryTabs = useMemo(() => getMobilePrimaryTabs(currentRole), [currentRole]);
  const moreDestinations = useMemo(
    () => getMoreSheetDestinations(currentRole, { isPlatformAdmin, showBilling }),
    [currentRole, isPlatformAdmin, showBilling]
  );

  const colCount = primaryTabs.length + 1;
  const gridColsClass =
    colCount === 3
      ? 'grid-cols-3'
      : colCount === 4
      ? 'grid-cols-4'
      : 'grid-cols-5';

  const openRouteFromMore = (path: string) => {
    setIsMoreOpen(false);
    navigate(path);
  };

  return (
    <>
      <nav
        aria-label="Mobile bottom navigation"
        className="no-print md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
      >
        <div className={`grid ${gridColsClass} items-center h-[58px] max-w-lg mx-auto px-1`}>
          {primaryTabs.map((tab) => (
            <NavLink
              key={tab.id}
              to={tab.path}
              end={tab.end}
              className={({ isActive }) =>
                `relative flex flex-col items-center justify-center min-h-[44px] py-1 transition ${
                  isActive ? 'text-teal-700 font-semibold' : 'text-slate-600 hover:text-slate-900'
                }`
              }
            >
              <NavDestinationIcon id={tab.id} className="w-5 h-5" />
              <span className="text-[10px] tracking-tight mt-0.5 truncate max-w-full px-1">
                {t(tab.shortLabelKey || tab.labelKey)}
              </span>
            </NavLink>
          ))}

          <button
            type="button"
            onClick={() => setIsMoreOpen(true)}
            aria-expanded={isMoreOpen}
            aria-label={t('nav.more')}
            className="relative flex flex-col items-center justify-center min-h-[44px] py-1 text-slate-600 hover:text-slate-900 transition"
          >
            <div className="relative">
              <MoreHorizontal className="w-5 h-5" />
              {alertCount > 0 && (
                <span className="absolute -top-1 -right-1.5 bg-red-600 text-white font-bold text-[8px] w-3.5 h-3.5 rounded-full flex items-center justify-center">
                  {alertCount > 9 ? '9+' : alertCount}
                </span>
              )}
            </div>
            <span className="text-[10px] tracking-tight mt-0.5 truncate max-w-full px-1">
              {t('nav.more')}
            </span>
          </button>
        </div>
      </nav>

      {/* Mobile More Bottom Sheet */}
      <AccessibleDialog
        open={isMoreOpen}
        onClose={() => setIsMoreOpen(false)}
        title={t('nav.moreMenuTitle')}
        subtitle={currentPharmacy?.name}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-xs">
          {/* Pharmacy Switcher if multi-store */}
          {pharmacies.length > 1 && currentPharmacy && (
            <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <Store className="w-4 h-4 text-teal-700 shrink-0" />
              <select
                aria-label={t('nav.activePharmacy')}
                value={currentPharmacy.pharmacyId}
                onChange={(e) => {
                  switchPharmacy(e.target.value);
                  setIsMoreOpen(false);
                }}
                className="w-full text-xs font-semibold text-slate-800 bg-transparent border-none focus:ring-0"
              >
                {pharmacies.map((p) => (
                  <option key={p.pharmacyId} value={p.pharmacyId}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Destinations Grid */}
          <div className="grid grid-cols-2 gap-2.5">
            {moreDestinations.map((dest) => (
              <button
                key={dest.id}
                type="button"
                onClick={() => openRouteFromMore(dest.path)}
                className="relative p-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 font-semibold flex items-center gap-2.5 min-h-[48px] text-left"
              >
                <NavDestinationIcon id={dest.id} className="w-4 h-4 text-teal-700 shrink-0" />
                <span className="truncate">{t(dest.labelKey)}</span>
                {dest.id === 'alerts' && alertCount > 0 && (
                  <span className="ml-auto bg-red-600 text-white font-bold text-[10px] px-1.5 py-0.5 rounded-full tabular-nums">
                    {alertCount > 99 ? '99+' : alertCount}
                  </span>
                )}
              </button>
            ))}

            <button
              type="button"
              onClick={() => {
                setIsMoreOpen(false);
                setIsPrinterSetupOpen(true);
              }}
              className="p-3 rounded-xl border border-teal-200 bg-teal-50 hover:bg-teal-100 text-teal-900 font-semibold flex items-center gap-2.5 min-h-[48px] text-left"
            >
              <Printer className="w-4 h-4 text-teal-700 shrink-0" />
              <span className="truncate">{t('nav.printerSetup')}</span>
            </button>
          </div>

          {/* Mobile Language Selector */}
          <div className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2">
            <div className="flex items-center gap-2 font-semibold text-slate-700">
              <Languages className="w-4 h-4 text-teal-700" />
              <span>{t('nav.language')}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {availableLocales.map((loc) => (
                <button
                  key={loc.code}
                  type="button"
                  onClick={() => setLocale(loc.code)}
                  className={`py-2.5 px-3 rounded-xl border font-semibold min-h-[44px] transition ${
                    locale === loc.code
                      ? 'bg-teal-700 border-teal-700 text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {loc.nativeName} ({loc.shortLabel})
                </button>
              ))}
            </div>
          </div>

          {/* Install + Account / Sign Out */}
          <div className="pt-2 border-t border-slate-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {currentRole && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-semibold capitalize text-[11px]">
                  <Shield className="w-3.5 h-3.5 text-teal-700" />
                  <span>{currentRole}</span>
                </span>
              )}
              <PWAInstallButton />
            </div>

            {firebaseUser && (
              <button
                type="button"
                onClick={() => {
                  setIsMoreOpen(false);
                  void signOut();
                }}
                disabled={authBusy}
                className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-semibold flex items-center gap-1.5 min-h-[44px]"
              >
                <LogOut className="w-4 h-4 text-slate-500" />
                <span>{t('nav.signOut')}</span>
              </button>
            )}
          </div>
        </div>
      </AccessibleDialog>

      {/* Mobile Printer Setup Modal */}
      <AccessibleDialog
        open={isPrinterSetupOpen}
        onClose={() => setIsPrinterSetupOpen(false)}
        title={t('nav.printerSetup')}
        maxWidthClass="max-w-2xl"
      >
        <PrinterSettingsPanel
          pharmacy={currentPharmacy}
          onOpenTestPreview={() => {
            setIsPrinterSetupOpen(false);
            setIsTestPreviewOpen(true);
          }}
        />
      </AccessibleDialog>

      <PrintPreviewModal
        open={isTestPreviewOpen}
        onClose={() => setIsTestPreviewOpen(false)}
        document={buildTestPrintDocument(currentPharmacy)}
        pharmacy={currentPharmacy}
        defaultFormat="thermal80"
      />
    </>
  );
};
