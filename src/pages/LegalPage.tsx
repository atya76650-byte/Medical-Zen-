import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ShieldCheck, FileText, Lock } from 'lucide-react';

interface LegalPageProps {
  document: 'privacy' | 'terms';
}

export const LegalPage: React.FC<LegalPageProps> = ({ document }) => {
  const navigate = useNavigate();
  const isPrivacy = document === 'privacy';

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b border-slate-200 px-4 sm:px-8 h-14 flex items-center justify-between gap-3 sticky top-0 z-10">
        <button
          type="button"
          onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}
          className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-slate-700 hover:text-teal-700 transition min-h-[44px] px-2 rounded-xl"
        >
          <ArrowLeft className="w-4 h-4 shrink-0" />
          <span>Back</span>
        </button>

        <Link to="/" className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center font-bold text-xs shadow-xs">
            MZ
          </div>
          <span className="font-bold text-slate-900 text-sm tracking-tight">Medical Zen</span>
        </Link>

        <div className="flex items-center gap-2 text-xs font-semibold">
          <Link
            to={isPrivacy ? '/terms' : '/privacy'}
            className="text-teal-700 hover:underline px-2 py-2 min-h-[44px] flex items-center"
          >
            {isPrivacy ? 'Terms of Service' : 'Privacy Policy'}
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        <article className="bg-white border border-slate-200 rounded-2xl shadow-xs p-6 sm:p-10 space-y-8">
          <div className="space-y-3 border-b border-slate-100 pb-6">
            <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center">
              {isPrivacy ? <ShieldCheck className="w-5 h-5" /> : <FileText className="w-5 h-5" />}
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
            </h1>
            <p className="text-xs text-slate-500">
              Effective date: December 2026 &bull; Medical Zen Pharmacy Management Platform
            </p>
          </div>

          {isPrivacy ? (
            <div className="space-y-6 text-sm text-slate-700 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">1. Account &amp; Pharmacy Information</h2>
                <p>
                  When you register with Medical Zen using Google Sign-In or email and password, we store
                  your verified authentication identifier (UID), email address, display name, and the
                  pharmacy details you submit during onboarding (pharmacy name, contact phone, business
                  address, state, PIN code, and optional GSTIN and drug licence number).
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">2. Strict Multi-Tenant Data Isolation</h2>
                <p>
                  Every pharmacy operates inside an isolated workspace bound to its verified Pharmacy
                  Owner account. Firestore Security Rules and server-side token verification prevent any
                  other pharmacy account from reading or modifying your inventory, sales, customer Udhaar
                  ledgers, suppliers, expenses, or reports.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">3. Security &amp; Credentials</h2>
                <p>
                  Passwords are handled directly by Firebase Authentication and are never stored in
                  application databases or logs. Protected API requests require verified session tokens,
                  and browser preferences are scoped per project, database, and signed-in account.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">4. Data Retention &amp; Regulatory Records</h2>
                <p>
                  Operational records such as invoices, batches, and Schedule H dispense logs remain
                  associated with your pharmacy workspace so you can maintain continuity of records. You
                  are responsible for verifying state-specific Drugs &amp; Cosmetics Act and GST retention
                  requirements with your licensed pharmacist or accountant.
                </p>
              </section>

              <div className="p-4 rounded-xl bg-teal-50/70 border border-teal-200 flex items-start gap-2.5 text-xs text-teal-900">
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-teal-700" />
                <span>
                  Medical Zen does not sell customer or pharmacy business records to third parties.
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-6 text-sm text-slate-700 leading-relaxed">
              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">1. Authorized Pharmacy Accounts</h2>
                <p>
                  Each Medical Zen pharmacy workspace is operated under a verified Pharmacy Owner account.
                  You agree to provide accurate business details during registration and to keep your
                  login credentials secure.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">2. Free Trial &amp; Subscription Terms</h2>
                <p>
                  Eligible new pharmacies automatically receive the configured 30-day free trial upon
                  verified onboarding. Trial start and expiry dates are enforced by database security
                  rules and server validation. No paid plan is activated automatically without explicit
                  billing confirmation. After a trial or subscription lapses, historical records remain
                  available read-only until renewed.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">3. Compliance Responsibility</h2>
                <p>
                  Medical Zen provides workflow tools for POS billing, batch/expiry tracking, GST
                  summaries, and Schedule H registers. Licensed pharmacy owners remain responsible for
                  prescription verification, statutory filings, and compliance with applicable Indian
                  laws and regulations.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">4. Acceptable Use</h2>
                <p>
                  You must not attempt to access another pharmacy&apos;s workspace, bypass subscription or
                  security controls, abuse public APIs, or use automated tools to register duplicate
                  trial workspaces.
                </p>
              </section>
            </div>
          )}
        </article>
      </main>

      <footer className="py-5 text-center text-xs text-slate-400 border-t border-slate-200 bg-white">
        &copy; {new Date().getFullYear()} Medical Zen &bull;{' '}
        <Link to="/privacy" className="hover:text-teal-700 underline-offset-2 hover:underline">
          Privacy Policy
        </Link>{' '}
        &bull;{' '}
        <Link to="/terms" className="hover:text-teal-700 underline-offset-2 hover:underline">
          Terms of Service
        </Link>
      </footer>
    </div>
  );
};
