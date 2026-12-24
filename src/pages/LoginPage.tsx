import React from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Languages,
  ArrowLeft,
} from 'lucide-react';
import { useFirebaseAuth } from '../services/firebaseAuth.tsx';
import { useI18n } from '../i18n/index.tsx';

interface LoginPageProps {
  onBackToHome: () => void;
}

const GoogleGlyph: React.FC = () => (
  <svg
    version="1.1"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 48 48"
    className="w-5 h-5 shrink-0 block"
    aria-hidden="true"
  >
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
    <path fill="none" d="M0 0h48v48H0z" />
  </svg>
);

export const LoginPage: React.FC<LoginPageProps> = ({ onBackToHome }) => {
  const {
    authBusy,
    authError,
    authNotice,
    signIn,
    clearAuthError,
    clearAuthNotice,
  } = useFirebaseAuth();
  const { locale, setLocale, availableLocales, t } = useI18n();

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      {/* Top Navigation */}
      <header className="bg-white border-b border-slate-200 px-3 sm:px-8 h-14 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBackToHome}
          className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-slate-700 hover:text-teal-700 transition min-h-[44px] px-2 rounded-xl"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">{t('auth.home')}</span>
          <span className="sm:hidden">{t('auth.back')}</span>
        </button>

        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center font-bold text-xs shadow-xs">
            MZ
          </div>
          <span className="font-bold text-slate-900 text-sm tracking-tight hidden sm:inline">
            Medical Zen
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Languages className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
          <div className="inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200">
            {availableLocales.map((loc) => (
              <button
                key={loc.code}
                type="button"
                aria-pressed={locale === loc.code}
                aria-label={loc.nativeName}
                onClick={() => setLocale(loc.code)}
                className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition min-h-[36px] ${
                  locale === loc.code
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {loc.shortLabel}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Main Google-Only Sign-In Card */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 sm:p-8 space-y-5 transition-all">
          <div className="space-y-1.5 text-center">
            <div className="w-11 h-11 rounded-2xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center mx-auto mb-2 shadow-xs">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
              {t('auth.title')}
            </h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              {t('auth.signinSubheading')}
            </p>
          </div>

          {authError && (
            <div
              role="alert"
              className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{authError}</span>
              </div>
              <button
                type="button"
                onClick={clearAuthError}
                className="text-rose-600 font-semibold hover:underline shrink-0"
              >
                {t('shell.dismiss')}
              </button>
            </div>
          )}

          {authNotice && (
            <div
              role="status"
              className="p-3 bg-teal-50 border border-teal-200 rounded-xl text-xs text-teal-900 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{authNotice}</span>
              </div>
              <button
                type="button"
                onClick={clearAuthNotice}
                className="text-teal-700 font-semibold hover:underline shrink-0"
              >
                {t('shell.dismiss')}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void signIn()}
            disabled={authBusy}
            className="w-full py-3.5 px-4 bg-white hover:bg-slate-50 active:scale-[0.99] border border-slate-300 disabled:opacity-60 text-slate-900 font-semibold text-sm rounded-xl flex items-center justify-center gap-3 shadow-xs transition min-h-[48px]"
          >
            <GoogleGlyph />
            <span>{authBusy ? t('nav.signingIn') : t('auth.googleSignIn')}</span>
          </button>

          <p className="text-xs text-slate-500 text-center leading-relaxed">
            {t('auth.setup')}
          </p>

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            {t('auth.legalAgreePrefix')}{' '}
            <Link to="/terms" className="text-teal-700 font-semibold hover:underline">
              {t('auth.termsOfService')}
            </Link>{' '}
            {t('auth.legalAnd')}{' '}
            <Link to="/privacy" className="text-teal-700 font-semibold hover:underline">
              {t('auth.privacyPolicy')}
            </Link>
            .
          </p>

          <div className="pt-3 border-t border-slate-100 flex items-center gap-2 text-xs text-teal-800 bg-teal-50/60 border border-teal-100 rounded-xl px-3 py-2.5 font-medium">
            <ShieldCheck className="w-4 h-4 shrink-0 text-teal-700" />
            <span>{t('auth.privateWorkspaceNote')}</span>
          </div>
        </div>
      </main>

      <footer className="py-4 text-center text-xs text-slate-400 border-t border-slate-200 bg-white space-x-2">
        <span>&copy; {new Date().getFullYear()} {t('auth.footerRights')}</span>
        <span>&bull;</span>
        <Link to="/privacy" className="hover:text-teal-700 hover:underline">
          {t('auth.footerPrivacy')}
        </Link>
        <span>&bull;</span>
        <Link to="/terms" className="hover:text-teal-700 hover:underline">
          {t('auth.footerTerms')}
        </Link>
      </footer>
    </div>
  );
};
