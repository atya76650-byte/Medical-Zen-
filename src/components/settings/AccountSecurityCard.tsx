import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { useFirebaseAuth } from '../../services/firebaseAuth.tsx';

export const AccountSecurityCard: React.FC = () => {
  const { firebaseUser } = useFirebaseAuth();

  if (!firebaseUser) {
    return null;
  }

  return (
    <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
        <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
          <ShieldCheck className="w-4 h-4 text-teal-700" />
          <span>Account Security &amp; Sign-In Method</span>
        </div>
        <span
          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
            firebaseUser.emailVerified
              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              : 'bg-amber-50 text-amber-800 border border-amber-200'
          }`}
        >
          {firebaseUser.emailVerified ? 'Google Verified' : 'Verification Pending'}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-0.5">
          <div className="text-[11px] text-slate-500">Account Email</div>
          <div className="font-semibold text-slate-900 break-all">{firebaseUser.email || '—'}</div>
        </div>
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-0.5">
          <div className="text-[11px] text-slate-500">Active Sign-In Method</div>
          <div className="pt-0.5">
            <span className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700 font-semibold text-[11px]">
              Google Account
            </span>
          </div>
        </div>
      </div>

      <p className="text-[11px] text-slate-500 leading-relaxed">
        Sign-in for this workspace is managed exclusively through your verified Google account.
      </p>
    </div>
  );
};
