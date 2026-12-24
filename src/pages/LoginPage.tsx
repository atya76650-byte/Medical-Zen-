import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Languages,
  ArrowLeft,
  Eye,
  EyeOff,
  Mail,
  Lock,
  User as UserIcon,
  Loader2,
  KeyRound,
  Check,
} from 'lucide-react';
import { useFirebaseAuth } from '../services/firebaseAuth.tsx';
import { useI18n } from '../i18n/index.tsx';
import { evaluatePasswordStrength } from '../domain/passwordPolicy.ts';

type AuthMode = 'signin' | 'signup' | 'forgot' | 'reset';

interface LoginPageProps {
  onBackToHome: () => void;
  initialMode?: 'signin' | 'signup';
  resetActionCode?: string | null;
  onResetComplete?: () => void;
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

const STRENGTH_BAR_COLORS = [
  'bg-slate-200',
  'bg-rose-500',
  'bg-amber-500',
  'bg-teal-500',
  'bg-emerald-600',
] as const;

const STRENGTH_TEXT_COLORS = [
  'text-slate-500',
  'text-rose-700',
  'text-amber-700',
  'text-teal-700',
  'text-emerald-700',
] as const;

const PasswordStrengthMeter: React.FC<{ password: string }> = ({ password }) => {
  const strength = evaluatePasswordStrength(password);
  if (!password) return null;

  return (
    <div className="space-y-2 pt-1" aria-live="polite">
      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
        <span className="text-slate-500">Password strength</span>
        <span className={STRENGTH_TEXT_COLORS[strength.score]}>{strength.label}</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {[1, 2, 3, 4].map((segment) => (
          <div
            key={segment}
            className={`h-1.5 rounded-full transition-colors duration-200 ${
              strength.score >= segment ? STRENGTH_BAR_COLORS[strength.score] : 'bg-slate-200'
            }`}
          />
        ))}
      </div>
      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] text-slate-600 pt-0.5">
        {strength.requirements.map((req) => (
          <li
            key={req.id}
            className={`flex items-center gap-1.5 ${req.met ? 'text-emerald-700' : 'text-slate-500'}`}
          >
            <Check className={`w-3 h-3 shrink-0 ${req.met ? 'opacity-100' : 'opacity-30'}`} />
            <span>{req.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

export const LoginPage: React.FC<LoginPageProps> = ({
  onBackToHome,
  initialMode = 'signin',
  resetActionCode = null,
  onResetComplete,
}) => {
  const {
    authBusy,
    authError,
    authNotice,
    signIn,
    signInWithEmail,
    signUpWithEmail,
    sendPasswordReset,
    verifyResetCode,
    confirmPasswordReset,
    clearAuthError,
    clearAuthNotice,
  } = useFirebaseAuth();
  const { locale, setLocale, availableLocales, t } = useI18n();

  const [mode, setMode] = useState<AuthMode>(resetActionCode ? 'reset' : initialMode);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [resetEmailLabel, setResetEmailLabel] = useState<string | null>(null);
  const [resetCodeChecking, setResetCodeChecking] = useState(false);
  const [resetCodeValid, setResetCodeValid] = useState(false);

  useEffect(() => {
    if (resetActionCode) {
      setMode('reset');
      setResetCodeChecking(true);
      setLocalError(null);
      void verifyResetCode(resetActionCode).then((resolvedEmail) => {
        setResetCodeChecking(false);
        if (resolvedEmail) {
          setResetEmailLabel(resolvedEmail);
          setResetCodeValid(true);
        } else {
          setResetCodeValid(false);
        }
      });
    } else {
      setMode(initialMode);
    }
  }, [initialMode, resetActionCode]);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setLocalError(null);
    clearAuthError();
    clearAuthNotice();
    setShowPassword(false);
    setShowConfirmPassword(false);
    if (next !== 'signup') {
      setConfirmPassword('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearAuthError();
    clearAuthNotice();

    if (mode === 'signin') {
      await signInWithEmail(email, password, rememberMe);
      return;
    }

    if (mode === 'signup') {
      const cleanName = fullName.trim();
      if (cleanName.length < 2) {
        setLocalError('Please enter your full name (at least 2 characters).');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match. Please re-enter your password.');
        return;
      }
      await signUpWithEmail(email, password, cleanName);
      return;
    }

    if (mode === 'forgot') {
      await sendPasswordReset(email);
      return;
    }

    if (mode === 'reset' && resetActionCode) {
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match. Please re-enter your new password.');
        return;
      }
      const ok = await confirmPasswordReset(resetActionCode, password);
      if (ok) {
        setPassword('');
        setConfirmPassword('');
        if (onResetComplete) onResetComplete();
        setMode('signin');
      }
    }
  };

  const displayedError = localError || authError;

  const heading =
    mode === 'signup'
      ? 'Create Your Free Account'
      : mode === 'forgot'
        ? 'Reset Your Password'
        : mode === 'reset'
          ? 'Set a New Password'
          : t('auth.title');

  const subheading =
    mode === 'signup'
      ? 'Start with a free 30-day pharmacy trial. No manual approval needed.'
      : mode === 'forgot'
        ? 'Enter your account email and we will send you a secure reset link.'
        : mode === 'reset'
          ? resetEmailLabel
            ? `Choose a strong password for ${resetEmailLabel}.`
            : 'Choose a strong password for your Medical Zen account.'
          : 'Sign in with Google or email and password to manage your pharmacy.';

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

      {/* Main Auth Card */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 sm:p-8 space-y-5 transition-all">
          <div className="space-y-1.5 text-center">
            <div className="w-11 h-11 rounded-2xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center mx-auto mb-2 shadow-xs">
              {mode === 'forgot' || mode === 'reset' ? (
                <KeyRound className="w-5 h-5" />
              ) : (
                <ShieldCheck className="w-5 h-5" />
              )}
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">{heading}</h1>
            <p className="text-xs text-slate-500 leading-relaxed">{subheading}</p>
          </div>

          {/* Sign In / Create Account Tabs */}
          {(mode === 'signin' || mode === 'signup') && (
            <div
              role="tablist"
              aria-label="Authentication mode"
              className="grid grid-cols-2 rounded-xl bg-slate-100 p-1 border border-slate-200"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signin'}
                onClick={() => switchMode('signin')}
                className={`py-2 text-xs sm:text-sm font-semibold rounded-lg transition min-h-[40px] ${
                  mode === 'signin'
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                onClick={() => switchMode('signup')}
                className={`py-2 text-xs sm:text-sm font-semibold rounded-lg transition min-h-[40px] ${
                  mode === 'signup'
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {displayedError && (
            <div
              role="alert"
              className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{displayedError}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  clearAuthError();
                }}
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

          {/* Google Sign-In button */}
          {(mode === 'signin' || mode === 'signup') && (
            <>
              <button
                type="button"
                onClick={() => void signIn(email.trim() || undefined)}
                disabled={authBusy}
                className="w-full py-3 px-4 bg-white hover:bg-slate-50 active:scale-[0.99] border border-slate-300 disabled:opacity-60 text-slate-900 font-semibold text-sm rounded-xl flex items-center justify-center gap-3 shadow-xs transition min-h-[48px]"
              >
                <GoogleGlyph />
                <span>{authBusy ? t('nav.signingIn') : 'Continue with Google'}</span>
              </button>

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-slate-200" />
                <span className="shrink-0 mx-3 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  or with email
                </span>
                <div className="flex-grow border-t border-slate-200" />
              </div>
            </>
          )}

          {/* Password reset verification spinner */}
          {mode === 'reset' && resetCodeChecking ? (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
              <Loader2 className="w-6 h-6 animate-spin text-teal-700" />
              <span>Verifying reset link...</span>
            </div>
          ) : mode === 'reset' && !resetCodeValid ? (
            <div className="space-y-4 text-center">
              <p className="text-xs text-slate-600 leading-relaxed">
                This password reset link is invalid or has expired. Request a new link below.
              </p>
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="w-full py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold rounded-xl transition min-h-[44px]"
              >
                Request New Reset Link
              </button>
            </div>
          ) : (
            <form noValidate onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              {mode === 'signup' && (
                <div>
                  <label
                    htmlFor="auth-fullname"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Owner Full Name
                  </label>
                  <div className="relative">
                    <UserIcon className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="auth-fullname"
                      type="text"
                      autoComplete="name"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="e.g. Rajesh Sharma"
                      className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
                    />
                  </div>
                </div>
              )}

              {mode !== 'reset' && (
                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="auth-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
                    />
                  </div>
                </div>
              )}

              {(mode === 'signin' || mode === 'signup' || mode === 'reset') && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor="auth-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      {mode === 'reset' ? 'New Password' : 'Password'}
                    </label>
                    {mode === 'signin' && (
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-xs font-semibold text-teal-700 hover:underline"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="auth-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={mode === 'signin' ? 'Enter your password' : 'Min 8 characters with letters & numbers'}
                      className="w-full pl-9 pr-11 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {(mode === 'signup' || mode === 'reset') && (
                    <PasswordStrengthMeter password={password} />
                  )}
                </div>
              )}

              {(mode === 'signup' || mode === 'reset') && (
                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="block text-xs font-semibold text-slate-700 mb-1"
                  >
                    Confirm Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="auth-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter your password"
                      className="w-full pl-9 pr-11 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[44px]"
                    />
                    <button
                      type="button"
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      className="absolute right-1 top-1/2 -translate-y-1/2 w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              )}

              {mode === 'signin' && (
                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none min-h-[32px]">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>Remember me on this device</span>
                </label>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-3 px-4 bg-teal-700 hover:bg-teal-800 active:scale-[0.99] disabled:opacity-60 text-white text-sm font-semibold rounded-xl shadow-xs flex items-center justify-center gap-2 transition min-h-[48px]"
              >
                {authBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {mode === 'signin'
                    ? authBusy
                      ? 'Signing In...'
                      : 'Sign In'
                    : mode === 'signup'
                      ? authBusy
                        ? 'Creating Account...'
                        : 'Create Free Account'
                      : mode === 'forgot'
                        ? authBusy
                          ? 'Sending Reset Link...'
                          : 'Send Password Reset Link'
                        : authBusy
                          ? 'Updating Password...'
                          : 'Update Password'}
                </span>
              </button>
            </form>
          )}

          {(mode === 'forgot' || mode === 'reset') && (
            <button
              type="button"
              onClick={() => {
                if (onResetComplete) onResetComplete();
                switchMode('signin');
              }}
              className="w-full py-2 text-xs font-semibold text-teal-700 hover:underline min-h-[36px]"
            >
              Back to Sign In
            </button>
          )}

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            By continuing, you agree to our{' '}
            <Link to="/terms" className="text-teal-700 font-semibold hover:underline">
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link to="/privacy" className="text-teal-700 font-semibold hover:underline">
              Privacy Policy
            </Link>
            .
          </p>

          <div className="pt-3 border-t border-slate-100 flex items-center gap-2 text-xs text-teal-800 bg-teal-50/60 border border-teal-100 rounded-xl px-3 py-2.5 font-medium">
            <ShieldCheck className="w-4 h-4 shrink-0 text-teal-700" />
            <span>Every pharmacy gets a private, isolated workspace.</span>
          </div>
        </div>
      </main>

      <footer className="py-4 text-center text-xs text-slate-400 border-t border-slate-200 bg-white space-x-2">
        <span>&copy; {new Date().getFullYear()} Medical Zen Pharmacy POS</span>
        <span>&bull;</span>
        <Link to="/privacy" className="hover:text-teal-700 hover:underline">
          Privacy
        </Link>
        <span>&bull;</span>
        <Link to="/terms" className="hover:text-teal-700 hover:underline">
          Terms
        </Link>
      </footer>
    </div>
  );
};
