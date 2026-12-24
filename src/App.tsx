import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation, useNavigate } from 'react-router-dom';
import { I18nProvider, useI18n } from './i18n/index.tsx';
import { PharmacyProvider, usePharmacy } from './services/store.tsx';
import { FirebaseAuthProvider } from './services/firebaseAuth.tsx';
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx';
import { Navbar } from './components/layout/Navbar.tsx';
import { DesktopSidebar } from './components/layout/DesktopSidebar.tsx';
import { BottomNav } from './components/layout/BottomNav.tsx';
import { PWAUpdateBanner } from './components/pwa/PWAUpdateBanner.tsx';
import { AuthGate } from './components/auth/AuthGate.tsx';
import { PharmacyOnboarding } from './components/auth/PharmacyOnboarding.tsx';
import { LoadingState } from './components/ui/Primitives.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { POSPage } from './pages/POSPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { SalesPage } from './pages/SalesPage.tsx';
import { AlertsPage } from './pages/AlertsPage.tsx';
import { canAccessRoute } from './domain/rules.ts';
import { getSubscriptionBlockCopy } from './domain/subscription.ts';
import { LegalPage } from './pages/LegalPage.tsx';
import { AlertCircle, RefreshCw, WifiOff, Loader2, ShieldAlert, LogOut, CreditCard } from 'lucide-react';
import { useFirebaseAuth } from './services/firebaseAuth.tsx';

const PurchasesPage = lazy(() =>
  import('./pages/PurchasesPage.tsx').then((m) => ({ default: m.PurchasesPage }))
);
const InvoiceDetailPage = lazy(() =>
  import('./pages/InvoiceDetailPage.tsx').then((m) => ({ default: m.InvoiceDetailPage }))
);
const PublicSharePage = lazy(() =>
  import('./pages/PublicSharePage.tsx').then((m) => ({ default: m.PublicSharePage }))
);
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage.tsx').then((m) => ({ default: m.ReportsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage }))
);
const MedicineSearchPage = lazy(() =>
  import('./pages/MedicineSearchPage.tsx').then((m) => ({ default: m.MedicineSearchPage }))
);
const BillingPage = lazy(() =>
  import('./pages/BillingPage.tsx').then((m) => ({ default: m.BillingPage }))
);
const AdminDashboardPage = lazy(() =>
  import('./pages/AdminDashboardPage.tsx').then((m) => ({ default: m.AdminDashboardPage }))
);
const ZenShieldPage = lazy(() =>
  import('./pages/ZenShieldPage.tsx').then((m) => ({ default: m.ZenShieldPage }))
);
const EasySwitchPage = lazy(() =>
  import('./pages/EasySwitchPage.tsx').then((m) => ({ default: m.EasySwitchPage }))
);

const ScheduleHRegisterPanel = lazy(() =>
  import('./components/reports/ScheduleHRegisterPanel.tsx').then((m) => ({
    default: m.ScheduleHRegisterPanel,
  }))
);

const RequireRole: React.FC<{ path: string; children: React.ReactNode }> = ({ path, children }) => {
  const { currentRole } = usePharmacy();
  const { t } = useI18n();
  const navigate = useNavigate();

  if (!canAccessRoute(currentRole, path)) {
    return (
      <div className="max-w-lg mx-auto px-4 py-16">
        <div className="bg-white border border-red-200 rounded-2xl shadow-xs p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto border border-red-200">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-bold text-slate-900">{t('shell.accessDeniedTitle')}</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              {t('shell.accessDeniedBody', { role: currentRole || 'unassigned' })}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/', { replace: true })}
            className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl min-h-[44px]"
          >
            {t('nav.home')}
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

const ScheduleHRegisterRoutePage: React.FC = () => {
  const { currentPharmacy, sales, products, branches, pharmacySettings, selectedBranchId } = usePharmacy();
  const defaultBranchId =
    pharmacySettings?.defaultBranchId || branches.find((b) => b.isDefault)?.branchId || null;

  return (
    <ScheduleHRegisterPanel
      standalone
      pharmacy={currentPharmacy}
      sales={sales}
      products={products}
      branches={branches}
      defaultBranchId={defaultBranchId}
      selectedBranchId={selectedBranchId || 'ALL'}
    />
  );
};

const AppLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const { t } = useI18n();
  const { signOut } = useFirebaseAuth();
  const {
    authReady,
    currentUser,
    currentPharmacy,
    revokedMembership,
    isPlatformAdmin,
    adminCheckLoading,
    pharmacyLoading,
    dataLoading,
    dataSyncStatus,
    failedCollections,
    syncError,
    lastMutationError,
    clearMutationError,
    retrySync,
    isOnline,
    isDemoMode,
    subscriptionAccess,
  } = usePharmacy();

  const isPublicShareRoute = location.pathname.startsWith('/i/');
  const isLegalRoute = location.pathname === '/privacy' || location.pathname === '/terms';
  const isAdminRoute = location.pathname.startsWith('/admin');
  const isBillingRoute = location.pathname.startsWith('/billing');

  if (isPublicShareRoute || isLegalRoute) {
    return <main>{children}</main>;
  }

  if (!authReady && !isDemoMode) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 gap-3 text-slate-600">
        <Loader2 className="w-7 h-7 animate-spin text-teal-700" />
        <p className="text-sm font-medium">{t('shell.checkingSession')}</p>
      </div>
    );
  }

  if (!isDemoMode && (!currentUser || !currentUser.emailVerified)) {
    return <AuthGate />;
  }

  if (isAdminRoute && (!currentPharmacy || isDemoMode)) {
    return (
      <div className="min-h-screen bg-slate-50 flex">
        <DesktopSidebar />
        <div className="flex-1 min-w-0 flex flex-col">
          <Navbar />
          <main className="flex-1 pb-[calc(72px+env(safe-area-inset-bottom,0px))] md:pb-8">
            {children}
          </main>
          <BottomNav />
        </div>
      </div>
    );
  }

  if (!isDemoMode && pharmacyLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 gap-3 text-slate-600">
        <Loader2 className="w-7 h-7 animate-spin text-teal-700" />
        <p className="text-sm font-medium">{t('shell.loadingPharmacy')}</p>
      </div>
    );
  }

  if (!isDemoMode && !currentPharmacy && syncError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white border border-rose-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-rose-700 font-bold text-base">
            <AlertCircle className="w-5 h-5" />
            <span>{t('shell.connectionErrorTitle')}</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">{syncError.message}</p>
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={retrySync}
              className="w-full py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 min-h-[44px]"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{t('shell.retryConnection')}</span>
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 min-h-[44px]"
            >
              <LogOut className="w-4 h-4" />
              <span>{t('nav.signOut')}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isDemoMode && !currentPharmacy && isPlatformAdmin && !isAdminRoute) {
    return <Navigate to="/admin" replace />;
  }

  if (!isDemoMode && !adminCheckLoading && !currentPharmacy && revokedMembership && !isAdminRoute) {
    const legacyRoleLabel = revokedMembership.role || 'legacy staff';
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-lg w-full bg-white border border-rose-200 rounded-2xl shadow-xs p-6 sm:p-8 text-center space-y-5">
          <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-slate-900">
              Access Revoked — Pharmacy Owner Account Required
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Your previous <span className="font-semibold text-slate-900">{legacyRoleLabel}</span>{' '}
              membership (<span className="font-mono text-xs">{currentUser?.email || 'account'}</span>)
              is no longer active. Medical Zen operates with a strict two-role model: Super Admin and
              Pharmacy Owner only. Staff invitations and secondary staff accounts have been removed.
            </p>
            <p className="text-xs text-slate-500">
              All historical pharmacy records and audit logs remain preserved read-only. Sign in with
              the registered Pharmacy Owner account to access this store.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full py-2.5 px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 min-h-[44px]"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    );
  }

  if (!isDemoMode && !currentPharmacy) {
    if (location.pathname !== '/onboarding') {
      return <Navigate to="/onboarding" replace />;
    }
    return <PharmacyOnboarding />;
  }

  const readOnlyCopy =
    !isDemoMode && currentPharmacy && !subscriptionAccess.isOperational && !isAdminRoute
      ? getSubscriptionBlockCopy(subscriptionAccess.blockReason)
      : null;

  return (
    <div className="min-h-screen bg-slate-50 flex">
      <DesktopSidebar />

      <div className="flex-1 min-w-0 flex flex-col">
        <Navbar />

        {!isOnline && (
          <div
            role="status"
            aria-live="polite"
            className="no-print bg-amber-500 text-slate-950 px-4 py-1.5 text-xs font-semibold flex items-center justify-center gap-2"
          >
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>{t('shell.offlineBanner')}</span>
          </div>
        )}

        {readOnlyCopy && !isBillingRoute && (
          <div
            role="status"
            className="no-print bg-amber-50 border-b border-amber-200 text-amber-950 px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
              <div className="min-w-0">
                <span className="font-bold">{readOnlyCopy.title} (Read-Only Mode): </span>
                <span className="text-amber-900">
                  {subscriptionAccess.reasonForDenial || readOnlyCopy.description}
                </span>
              </div>
            </div>
            <Link
              to="/billing"
              className="px-3 py-1.5 bg-amber-900 hover:bg-amber-800 text-white rounded-lg font-semibold text-[11px] flex items-center gap-1.5 shrink-0 min-h-[36px]"
            >
              <CreditCard className="w-3.5 h-3.5" />
              <span>Billing &amp; Plan</span>
            </Link>
          </div>
        )}

        {syncError && (
          <div
            role="alert"
            className="no-print bg-rose-600 text-white px-4 py-2 text-xs font-medium flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="truncate sm:whitespace-normal">
                <strong className="font-mono text-[10px] bg-rose-800/70 px-1.5 py-0.5 rounded mr-1.5">
                  {dataSyncStatus === 'permission_denied'
                    ? 'PERMISSION_DENIED'
                    : dataSyncStatus === 'network_unavailable'
                      ? 'NETWORK_UNAVAILABLE'
                      : dataSyncStatus === 'missing_index'
                        ? 'MISSING_INDEX'
                        : syncError.diagnosticCode}
                </strong>
                {syncError.message}
                {failedCollections.length > 1 && (
                  <span className="ml-1.5 text-rose-100">
                    ({failedCollections.length} datasets unavailable)
                  </span>
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={retrySync}
              className="px-2.5 py-1 bg-white text-rose-700 rounded-md font-bold text-[11px] flex items-center gap-1 shrink-0 min-h-[36px]"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{t('shell.retrySync')}</span>
            </button>
          </div>
        )}

        {lastMutationError && (
          <div
            role="alert"
            className="no-print bg-rose-50 border-b border-rose-200 text-rose-900 px-4 py-2 text-xs font-medium flex items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{lastMutationError}</span>
            </div>
            <button
              type="button"
              onClick={clearMutationError}
              className="text-rose-700 font-bold hover:underline shrink-0 min-h-[36px] px-2"
            >
              {t('shell.dismiss')}
            </button>
          </div>
        )}

        {dataLoading ? (
          <main
            aria-busy="true"
            aria-label={t('shell.syncingRecords', { name: currentPharmacy?.name || 'pharmacy' })}
            className="flex-1 min-w-0 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-5 pb-20 md:pb-8"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-2">
                <div className="h-6 w-48 rounded-lg bg-slate-200/80 animate-pulse" />
                <div className="h-3.5 w-64 max-w-full rounded bg-slate-200/60 animate-pulse" />
              </div>
              <div className="h-11 w-full sm:w-40 rounded-xl bg-slate-200/80 animate-pulse" />
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-28 rounded-2xl bg-white border border-slate-200 p-4 flex flex-col justify-between"
                >
                  <div className="flex items-center justify-between">
                    <div className="h-3 w-20 rounded bg-slate-200/70 animate-pulse" />
                    <div className="w-8 h-8 rounded-lg bg-slate-100 animate-pulse" />
                  </div>
                  <div className="space-y-1.5">
                    <div className="h-6 w-24 rounded bg-slate-200/80 animate-pulse" />
                    <div className="h-3 w-28 max-w-full rounded bg-slate-100 animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {[0, 1].map((i) => (
                <div
                  key={i}
                  className="h-56 rounded-2xl bg-white border border-slate-200 p-5 space-y-3"
                >
                  <div className="h-4 w-36 rounded bg-slate-200/80 animate-pulse" />
                  <div className="h-12 w-full rounded-xl bg-slate-100 animate-pulse" />
                  <div className="h-12 w-full rounded-xl bg-slate-100 animate-pulse" />
                  <div className="h-12 w-full rounded-xl bg-slate-100 animate-pulse" />
                </div>
              ))}
            </div>
          </main>
        ) : (
          <main className="flex-1 min-w-0 pb-[calc(72px+env(safe-area-inset-bottom,0px))] md:pb-8">
            {children}
          </main>
        )}

        <BottomNav />
      </div>
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <I18nProvider>
        <FirebaseAuthProvider>
          <PharmacyProvider>
            <BrowserRouter>
              <AppLayout>
                <Suspense fallback={<LoadingState />}>
                  <Routes>
                    <Route path="/" element={<DashboardPage />} />
                    <Route path="/pos" element={<POSPage />} />
                    <Route path="/login" element={<Navigate to="/" replace />} />
                    <Route path="/signin" element={<Navigate to="/" replace />} />
                    <Route path="/signup" element={<Navigate to="/" replace />} />
                    <Route path="/register" element={<Navigate to="/" replace />} />
                    <Route path="/forgot-password" element={<Navigate to="/" replace />} />
                    <Route path="/onboarding" element={<Navigate to="/" replace />} />
                    <Route path="/privacy" element={<LegalPage document="privacy" />} />
                    <Route path="/terms" element={<LegalPage document="terms" />} />
                    <Route path="/billing" element={<BillingPage />} />
                    <Route path="/admin" element={<AdminDashboardPage />} />
                    <Route path="/inventory" element={<InventoryPage />} />
                    <Route path="/catalogue" element={<MedicineSearchPage />} />
                    <Route path="/catalogue/search" element={<MedicineSearchPage />} />
                    <Route
                      path="/purchases"
                      element={
                        <RequireRole path="/purchases">
                          <PurchasesPage />
                        </RequireRole>
                      }
                    />
                    <Route
                      path="/alerts"
                      element={
                        <RequireRole path="/alerts">
                          <AlertsPage />
                        </RequireRole>
                      }
                    />
                    <Route path="/sales" element={<SalesPage />} />
                    <Route path="/sales/:saleId" element={<InvoiceDetailPage />} />
                    <Route path="/i/:token" element={<PublicSharePage />} />
                    <Route
                      path="/zenshield"
                      element={
                        <RequireRole path="/zenshield">
                          <ZenShieldPage />
                        </RequireRole>
                      }
                    />
                    <Route
                      path="/easyswitch"
                      element={
                        <RequireRole path="/easyswitch">
                          <EasySwitchPage />
                        </RequireRole>
                      }
                    />
                    <Route
                      path="/reports"
                      element={
                        <RequireRole path="/reports">
                          <ReportsPage />
                        </RequireRole>
                      }
                    />
                    <Route
                      path="/schedule-h-register"
                      element={
                        <RequireRole path="/schedule-h-register">
                          <ScheduleHRegisterRoutePage />
                        </RequireRole>
                      }
                    />

                    <Route
                      path="/settings"
                      element={
                        <RequireRole path="/settings">
                          <SettingsPage />
                        </RequireRole>
                      }
                    />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </AppLayout>
              <PWAUpdateBanner />
            </BrowserRouter>
          </PharmacyProvider>
        </FirebaseAuthProvider>
      </I18nProvider>
    </ErrorBoundary>
  );
}
