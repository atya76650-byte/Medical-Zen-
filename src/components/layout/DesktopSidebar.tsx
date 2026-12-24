import React, { useMemo } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { Store, Shield, LogOut, LogIn } from 'lucide-react';
import { usePharmacy } from '../../services/store.tsx';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';
import { useI18n } from '../../i18n/index.tsx';
import { getSidebarNavigationGroups } from '../../domain/navigation.ts';
import { computeNavigationAlertCount } from '../../domain/alertsEngine.ts';
import { NavDestinationIcon } from './NavIcons.tsx';

export const DesktopSidebar: React.FC = () => {
  const {
    currentPharmacy,
    pharmacies,
    switchPharmacy,
    currentRole,
    isPlatformAdmin,
    subscriptionAccess,
    batches,
    products,
    generalItems,
    branches,
    selectedBranchId,
    pharmacySettings,
  } = usePharmacy();
  const { firebaseUser, authBusy, signIn, signOut } = useFirebaseAuth();
  const { t } = useI18n();
  const location = useLocation();
  const currentTab = new URLSearchParams(location.search).get('tab');

  const isNavItemActive = (item: { id: string; path: string; end?: boolean }, routerActive: boolean): boolean => {
    if (item.id === 'customers') {
      return location.pathname === '/sales' && currentTab === 'customers';
    }
    if (item.id === 'sales') {
      return (location.pathname === '/sales' && currentTab !== 'customers') || location.pathname.startsWith('/sales/');
    }
    return routerActive;
  };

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

  const groups = useMemo(
    () => getSidebarNavigationGroups(currentRole, { isPlatformAdmin, showBilling }),
    [currentRole, isPlatformAdmin, showBilling]
  );

  return (
    <aside
      aria-label="Workspace sidebar"
      className="no-print hidden md:flex md:flex-col md:w-[76px] lg:w-64 md:shrink-0 bg-white border-r border-slate-200 sticky top-0 h-screen z-30 select-none"
    >
      {/* Brand + Pharmacy Context */}
      <div className="h-14 px-3 lg:px-4 border-b border-slate-200 flex items-center justify-center lg:justify-between gap-2 shrink-0">
        <NavLink to="/" className="flex items-center gap-2.5 min-w-0 group">
          <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center font-bold text-sm tracking-tight shadow-xs group-hover:bg-teal-800 transition shrink-0">
            MZ
          </div>
          <div className="hidden lg:block min-w-0">
            <span className="text-sm font-bold tracking-tight text-slate-900 block truncate">
              {t('app.name')}
            </span>
            <span className="text-[10px] font-medium text-slate-500 block truncate">
              {currentPharmacy?.name || 'Pharmacy Workspace'}
            </span>
          </div>
        </NavLink>
      </div>

      {/* Multi-Pharmacy Selector (Desktop expanded) */}
      {pharmacies.length > 1 && currentPharmacy && (
        <div className="hidden lg:block px-3 pt-3">
          <div className="flex items-center gap-2 px-2.5 py-2 rounded-xl bg-slate-50 border border-slate-200">
            <Store className="w-3.5 h-3.5 text-teal-700 shrink-0" />
            <select
              aria-label={t('nav.activePharmacy')}
              value={currentPharmacy.pharmacyId}
              onChange={(e) => switchPharmacy(e.target.value)}
              className="w-full text-xs font-semibold text-slate-800 bg-transparent border-none focus:ring-0 cursor-pointer truncate"
            >
              {pharmacies.map((p) => (
                <option key={p.pharmacyId} value={p.pharmacyId}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Navigation Links */}
      <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-2 lg:px-3 py-2 lg:py-3 space-y-2.5 lg:space-y-4">
        {groups.map((grp) => (
          <div key={grp.group} className="space-y-1">
            <div className="hidden lg:block px-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {t(grp.labelKey)}
            </div>
            <div className="space-y-0.5">
              {grp.items.map((item) => (
                <NavLink
                  key={item.id}
                  to={item.path}
                  end={item.end}
                  title={t(item.labelKey)}
                  className={({ isActive }) => {
                    const active = isNavItemActive(item, isActive);
                    return `relative flex flex-col lg:flex-row items-center lg:justify-between justify-center gap-0.5 lg:gap-2.5 px-1.5 lg:px-3 py-1.5 lg:py-2 rounded-xl transition min-h-[38px] lg:min-h-[44px] ${
                      active
                        ? 'bg-teal-50 text-teal-800 font-semibold border border-teal-200/80'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50 border border-transparent'
                    }`;
                  }}
                >
                  <div className="flex flex-col lg:flex-row items-center gap-0.5 lg:gap-2.5 min-w-0">
                    <NavDestinationIcon id={item.id} className="w-[18px] h-[18px] shrink-0" />
                    <span className="text-[10px] lg:text-[13px] leading-tight truncate max-w-[64px] lg:max-w-none">
                      <span className="lg:hidden">
                        {t(item.shortLabelKey || item.labelKey)}
                      </span>
                      <span className="hidden lg:inline">{t(item.labelKey)}</span>
                    </span>
                  </div>
                  {item.id === 'alerts' && alertCount > 0 && (
                    <span className="lg:static absolute top-1 right-1.5 bg-red-600 text-white font-bold text-[9px] px-1.5 min-w-[18px] h-[18px] rounded-full flex items-center justify-center tabular-nums">
                      {alertCount > 99 ? '99+' : alertCount}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* Account & Role Footer */}
      <div className="p-2 lg:p-3 border-t border-slate-200 space-y-2 shrink-0 bg-slate-50">
        {currentRole && (
          <div className="hidden lg:flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] font-semibold text-slate-700 capitalize">
            <span className="flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-teal-700" />
              <span>{currentRole}</span>
            </span>
            <span className="text-[10px] text-slate-400 font-normal truncate max-w-[100px]">
              {firebaseUser?.displayName?.split(' ')[0] || firebaseUser?.email?.split('@')[0] || ''}
            </span>
          </div>
        )}

        {firebaseUser ? (
          <button
            type="button"
            onClick={() => void signOut()}
            disabled={authBusy}
            title={t('nav.signOut')}
            className="w-full px-2.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center justify-center gap-2 min-h-[40px] transition"
          >
            <LogOut className="w-4 h-4 text-slate-500 shrink-0" />
            <span className="hidden lg:inline">{t('nav.signOut')}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void signIn()}
            disabled={authBusy}
            className="w-full px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-2 min-h-[40px] transition"
          >
            <LogIn className="w-4 h-4 shrink-0" />
            <span className="hidden lg:inline">{authBusy ? t('nav.signingIn') : t('nav.signIn')}</span>
          </button>
        )}
      </div>
    </aside>
  );
};
