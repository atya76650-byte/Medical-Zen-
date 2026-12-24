import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  MailCheck,
  RefreshCw,
  Languages,
  AlertCircle,
  CheckCircle2,
  Send,
  Loader2,
  LogOut,
} from 'lucide-react';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';
import { useI18n } from '../../i18n/index.tsx';
import { LandingPage } from '../../pages/LandingPage.tsx';
import { LoginPage } from '../../pages/LoginPage.tsx';
import { OTP_POLICY_CONSTANTS, parseAuthActionParams } from '../../domain/passwordPolicy.ts';

export const AuthGate: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    firebaseUser,
    authBusy,
    authError,
    authNotice,
    refreshEmailVerification,
    resendVerification,
    verifyEmailActionCode,
    signIn,
    signOut,
    clearAuthError,
    clearAuthNotice,
  } = useFirebaseAuth();
  const { locale, setLocale, availableLocales, t } = useI18n();

  const [resendCooldown, setResendCooldown] = useState(0);
  const [applyingEmailCode, setApplyingEmailCode] = useState(false);
  const appliedCodeRef = useRef<string | null>(null);

  const actionParams = parseAuthActionParams(location.search);
  const isSignupRoute = location.pathname === '/signup' || location.pathname === '/register';
  const isAuthRoute =
    location.pathname === '/login' ||
    location.pathname === '/signin' ||
    isSignupRoute ||
    actionParams.mode === 'resetPassword';

  useLayoutEffect(() => {
    if (isAuthRoute) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [isAuthRoute]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  // Handle Firebase email verification links (?mode=verifyEmail&oobCode=...)
  useEffect(() => {
    if (actionParams.mode !== 'verifyEmail' || !actionParams.oobCode) return;
    if (appliedCodeRef.current === actionParams.oobCode) return;
    appliedCodeRef.current = actionParams.oobCode;
    setApplyingEmailCode(true);
    void verifyEmailActionCode(actionParams.oobCode)
      .then((ok) => {
        if (ok) {
          navigate('/', { replace: true });
        } else if (!firebaseUser) {
          navigate('/login', { replace: true });
        } else {
          navigate('/', { replace: true });
        }
      })
      .finally(() => {
        setApplyingEmailCode(false);
      });
  }, [actionParams.mode, actionParams.oobCode, verifyEmailActionCode, navigate, firebaseUser]);

  const handleResend = async () => {
    if (resendCooldown > 0 || authBusy) return;
    const ok = await resendVerification();
    if (ok) {
      setResendCooldown(OTP_POLICY_CONSTANTS.resendCooldownSeconds);
    }
  };

  const languageBar = (
    <div className="flex items-center justify-end gap-1.5">
      <Languages className="w-3.5 h-3.5 text-slate-400" />
      <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200">
        {availableLocales.map((loc) => (
          <button
            key={loc.code}
            type="button"
            onClick={() => setLocale(loc.code)}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md min-h-[32px] transition ${
              locale === loc.code
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {loc.nativeName}
          </button>
        ))}
      </div>
    </div>
  );

  if (applyingEmailCode) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6 gap-3 text-slate-600">
        <Loader2 className="w-7 h-7 animate-spin text-teal-700" />
        <p className="text-sm font-medium">Verifying your email address...</p>
      </div>
    );
  }

  // Handle password reset link even if a user session exists
  if (actionParams.mode === 'resetPassword' && actionParams.oobCode) {
    return (
      <LoginPage
        initialMode="signin"
        resetActionCode={actionParams.oobCode}
        onResetComplete={() => navigate('/login', { replace: true })}
        onBackToHome={() => navigate('/', { replace: true })}
      />
    );
  }

  // Signed in, awaiting email verification (works for Email/Password & Google)
  if (firebaseUser && !firebaseUser.emailVerified) {
    const hasPasswordProvider = firebaseUser.providerData.some((p) => p?.providerId === 'password');

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-lg p-6 sm:p-8 space-y-5">
          {languageBar}
          <div className="w-12 h-12 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center">
            <MailCheck className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-slate-900">Verify Your Email Address</h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              We sent a verification link to{' '}
              <span className="font-semibold text-slate-900 break-all">
                {firebaseUser.email || 'your email'}
              </span>
              . Open the link in your inbox (or spam folder), then continue below to set up your
              pharmacy and activate your free trial.
            </p>
          </div>

          {authError && (
            <div
              role="alert"
              className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
              <button
                type="button"
                onClick={clearAuthError}
                className="font-semibold hover:underline shrink-0"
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
                <span>{authNotice}</span>
              </div>
              <button
                type="button"
                onClick={clearAuthNotice}
                className="font-semibold hover:underline shrink-0"
              >
                {t('shell.dismiss')}
              </button>
            </div>
          )}

          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={() => void refreshEmailVerification()}
              disabled={authBusy}
              className="w-full px-4 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition min-h-[44px]"
            >
              {authBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              <span>I&apos;ve Verified My Email</span>
            </button>

            <button
              type="button"
              onClick={() => void handleResend()}
              disabled={authBusy || resendCooldown > 0}
              className="w-full px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 text-slate-800 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition min-h-[44px]"
            >
              <Send className="w-4 h-4" />
              <span>
                {resendCooldown > 0
                  ? `Resend Verification Email (${resendCooldown}s)`
                  : 'Resend Verification Email'}
              </span>
            </button>

            {!hasPasswordProvider && (
              <button
                type="button"
                onClick={() => void signIn(firebaseUser.email || undefined)}
                disabled={authBusy}
                className="w-full px-4 py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-sm font-semibold rounded-xl transition min-h-[44px]"
              >
                Continue with Verified Google Account
              </button>
            )}

            <button
              type="button"
              onClick={() => void signOut()}
              disabled={authBusy}
              className="w-full px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition min-h-[44px]"
            >
              <LogOut className="w-4 h-4" />
              <span>Use a Different Account</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isAuthRoute) {
    return (
      <LoginPage
        initialMode={isSignupRoute ? 'signup' : 'signin'}
        onBackToHome={() => {
          if (location.state?.fromLanding) navigate(-1);
          else navigate('/', { replace: true });
        }}
      />
    );
  }

  const openSignIn = () =>
    navigate('/login', { state: { fromLanding: location.pathname === '/' } });
  const openSignUp = () =>
    navigate('/signup', { state: { fromLanding: location.pathname === '/' } });
  return <LandingPage onSignIn={openSignIn} onGetStarted={openSignUp} />;
};
