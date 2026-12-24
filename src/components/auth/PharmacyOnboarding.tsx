import React, { useRef, useState } from 'react';
import { Store, LogOut, AlertCircle, Download, ShieldCheck, Sparkles, Loader2 } from 'lucide-react';
import { updateProfile } from 'firebase/auth';
import { auth } from '../../firebase.ts';
import { usePharmacy } from '../../services/store.tsx';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';
import { useI18n } from '../../i18n/index.tsx';
import { isValidGstin, isValidPincode } from '../../domain/rules.ts';
import { BackendCallError } from '../../domain/callableErrors.ts';
import { syncUserProfileRemote } from '../../services/repositories/userRepository.ts';

export const PharmacyOnboarding: React.FC = () => {
  const {
    currentUser,
    createPharmacy,
    legacySessionSummary,
    exportLegacySession,
    clearLegacySession,
  } = usePharmacy();
  const { firebaseUser, signOut } = useFirebaseAuth();
  const { t } = useI18n();

  const [name, setName] = useState('');
  const [ownerName, setOwnerName] = useState(() => firebaseUser?.displayName || '');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [pincode, setPincode] = useState('');
  const [phone, setPhone] = useState('');
  const [gstin, setGstin] = useState('');
  const [drugLicenceNo, setDrugLicenceNo] = useState('');
  const [invoicePrefix, setInvoicePrefix] = useState('MZ');

  const [submitting, setSubmitting] = useState(false);
  const [createdRedirecting, setCreatedRedirecting] = useState(false);
  const [importExisting, setImportExisting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const requestIdRef = useRef<string | null>(null);

  const getOrCreateRequestId = () => {
    if (!requestIdRef.current) {
      requestIdRef.current =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '')
          : `req_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    }
    return requestIdRef.current;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || createdRedirecting) return;
    setError(null);

    const cleanName = name.trim();
    const cleanOwnerName = ownerName.trim();
    const cleanAddress = addressLine.trim();
    const cleanCity = city.trim();
    const cleanState = state.trim();
    const cleanPincode = pincode.trim();
    const cleanPhone = phone.trim().replace(/\s+/g, '');
    const cleanGstin = gstin.trim().toUpperCase();
    const cleanDl = drugLicenceNo.trim();
    const cleanPrefix = invoicePrefix.trim().toUpperCase();

    if (cleanName.length < 2 || cleanName.length > 100) {
      setError(t('onboarding.errName'));
      return;
    }
    if (cleanOwnerName.length < 2 || cleanOwnerName.length > 120) {
      setError(t('onboarding.errOwner'));
      return;
    }
    if (cleanAddress.length < 3 || cleanAddress.length > 200) {
      setError(t('onboarding.errAddress'));
      return;
    }
    if (cleanCity.length < 2 || cleanCity.length > 50) {
      setError(t('onboarding.errCity'));
      return;
    }
    if (cleanState.length < 2 || cleanState.length > 50) {
      setError(t('onboarding.errState'));
      return;
    }
    if (!isValidPincode(cleanPincode)) {
      setError(t('onboarding.errPincode'));
      return;
    }
    if (cleanPhone.length < 10 || cleanPhone.length > 15) {
      setError(t('onboarding.errPhone'));
      return;
    }
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      setError(t('onboarding.errGstin'));
      return;
    }
    if (cleanDl.length > 50) {
      setError(t('onboarding.errDl'));
      return;
    }
    if (!/^[A-Z]{2,6}$/.test(cleanPrefix)) {
      setError(t('onboarding.errPrefix'));
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const pharmacyId = await createPharmacy({
        name: cleanName,
        addressLine: cleanAddress,
        city: cleanCity,
        state: cleanState,
        pincode: cleanPincode,
        phone: cleanPhone,
        gstin: cleanGstin || null,
        drugLicenceNo: cleanDl || null,
        invoicePrefix: cleanPrefix,
        requestId: getOrCreateRequestId(),
      } as any);

      // Persist owner display name in Firebase Auth & /users/{uid} profile without widening pharmacy schema
      const activeUser = auth.currentUser;
      if (activeUser) {
        if (activeUser.displayName !== cleanOwnerName) {
          await updateProfile(activeUser, { displayName: cleanOwnerName }).catch(() => {});
        }
        await syncUserProfileRemote({
          uid: activeUser.uid,
          email: activeUser.email,
          emailVerified: activeUser.emailVerified,
          displayName: cleanOwnerName,
          photoURL: activeUser.photoURL,
          providerIds: activeUser.providerData.map((p) => p?.providerId),
          activePharmacyId: pharmacyId,
          activeRole: 'owner',
        }).catch(() => {});
      }

      requestIdRef.current = null;
      try {
        if (importExisting) {
          window.sessionStorage.setItem('mz_open_easyswitch_after_onboarding', '1');
        } else {
          window.sessionStorage.removeItem('mz_open_easyswitch_after_onboarding');
        }
      } catch {
        // Ignore storage restrictions
      }
      setCreatedRedirecting(true);
    } catch (err: any) {
      setError(
        err instanceof BackendCallError && err.message
          ? err.message
          : t('onboarding.errFailed')
      );
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4 sm:px-6">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0">
              <Store className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-slate-900">{t('onboarding.title')}</h1>
              <p className="text-xs text-slate-500 truncate">
                {t('onboarding.signedInAs', { email: currentUser?.email || '' })}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg flex items-center gap-1.5 min-h-[44px] shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t('nav.signOut')}</span>
          </button>
        </div>

        {/* Automatic 30-day trial highlight */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="bg-teal-50/80 border border-teal-200 rounded-2xl p-4 flex items-start gap-3">
            <Sparkles className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-teal-950">{t('onboarding.trialBadgeTitle')}</p>
              <p className="text-xs text-teal-900/80 leading-relaxed">
                {t('onboarding.trialBadgeDesc')}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-slate-900">{t('onboarding.privateBadgeTitle')}</p>
              <p className="text-xs text-slate-600 leading-relaxed">
                {t('onboarding.privateBadgeDesc')}
              </p>
            </div>
          </div>
        </div>

        {legacySessionSummary.hasData && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-2">
            <p className="text-xs font-bold text-amber-900">
              {t('onboarding.legacyTitle', {
                products: legacySessionSummary.productsCount,
                batches: legacySessionSummary.batchesCount,
              })}
            </p>
            <p className="text-xs text-amber-800">{t('onboarding.legacyDesc')}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={exportLegacySession}
                className="px-3 py-1.5 bg-amber-900 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 min-h-[36px]"
              >
                <Download className="w-3.5 h-3.5" />
                {t('onboarding.legacyExport')}
              </button>
              <button
                type="button"
                onClick={clearLegacySession}
                className="px-3 py-1.5 bg-white border border-amber-300 text-amber-900 text-xs font-semibold rounded-lg min-h-[36px]"
              >
                {t('onboarding.legacyDismiss')}
              </button>
            </div>
          </div>
        )}

        {/* Create New Pharmacy Form */}
        <form
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
          className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-xs"
        >
          <div>
            <h2 className="text-base font-bold text-slate-900">{t('onboarding.registerTitle')}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{t('onboarding.registerDesc')}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="ob-name" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelPharmacyName')}
              </label>
              <input
                id="ob-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('onboarding.phPharmacyName')}
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-owner" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelOwnerName')}
              </label>
              <input
                id="ob-owner"
                type="text"
                required
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder={t('onboarding.phOwnerName')}
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-email" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelVerifiedEmail')}
              </label>
              <input
                id="ob-email"
                type="email"
                readOnly
                value={currentUser?.email || ''}
                className="w-full px-3 py-2.5 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-xl min-h-[44px] cursor-not-allowed"
              />
            </div>

            <div>
              <label htmlFor="ob-phone" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelPhone')}
              </label>
              <input
                id="ob-phone"
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="9820012345"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-prefix" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelPrefix')}
              </label>
              <input
                id="ob-prefix"
                type="text"
                required
                maxLength={6}
                value={invoicePrefix}
                onChange={(e) => setInvoicePrefix(e.target.value.toUpperCase())}
                placeholder="MZ"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 uppercase min-h-[44px]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="ob-address" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelAddress')}
              </label>
              <input
                id="ob-address"
                type="text"
                required
                value={addressLine}
                onChange={(e) => setAddressLine(e.target.value)}
                placeholder={t('onboarding.phAddress')}
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-city" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelCity')}
              </label>
              <input
                id="ob-city"
                type="text"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Mumbai"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-state" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelState')}
              </label>
              <input
                id="ob-state"
                type="text"
                required
                value={state}
                onChange={(e) => setState(e.target.value)}
                placeholder="Maharashtra"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-pincode" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelPincode')}
              </label>
              <input
                id="ob-pincode"
                type="text"
                required
                maxLength={6}
                inputMode="numeric"
                value={pincode}
                onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))}
                placeholder="400053"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="ob-gstin" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelGstin')}
              </label>
              <input
                id="ob-gstin"
                type="text"
                maxLength={15}
                value={gstin}
                onChange={(e) => setGstin(e.target.value.toUpperCase())}
                placeholder="27AABCU9603R1ZM"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 uppercase min-h-[44px]"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="ob-dl" className="block text-xs font-semibold text-slate-700 mb-1">
                {t('onboarding.labelDl')}
              </label>
              <input
                id="ob-dl"
                type="text"
                maxLength={50}
                value={drugLicenceNo}
                onChange={(e) => setDrugLicenceNo(e.target.value)}
                placeholder="e.g. MH-MZ-2026-20B/21B"
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
              />
            </div>
          </div>

          <div className="p-4 rounded-xl bg-teal-50/70 border border-teal-200 space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label className="flex items-start gap-2.5 text-xs text-teal-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importExisting}
                  onChange={(e) => setImportExisting(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <strong className="block">
                    Already using another software? Import your existing data.
                  </strong>
                  <span className="text-teal-900/80 block mt-0.5">
                    Open EasySwitch right after creating your pharmacy to bring in CSV/XLSX exports from EasySol, Marg ERP, Vyapar, myBillBook, or Excel.
                  </span>
                </span>
              </label>
              {importExisting && (
                <button
                  type="button"
                  onClick={() => setImportExisting(false)}
                  className="text-xs font-semibold text-teal-800 hover:underline self-start sm:self-center shrink-0"
                >
                  Skip &amp; start fresh
                </button>
              )}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
              <p className="leading-relaxed min-w-0">{error}</p>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || createdRedirecting}
            className="w-full py-3 px-4 bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-semibold rounded-xl shadow-xs flex items-center justify-center gap-2 transition min-h-[48px]"
          >
            {(submitting || createdRedirecting) && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {createdRedirecting
                ? t('onboarding.openingDashboard')
                : submitting
                  ? t('onboarding.creating')
                  : t('onboarding.createPharmacy')}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
};
