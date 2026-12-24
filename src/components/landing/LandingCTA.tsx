import React from 'react';
import { ArrowRight, LogIn } from 'lucide-react';

interface LandingCTAProps {
  onGetStarted: () => void;
  onSignIn: () => void;
}

export const LandingCTA: React.FC<LandingCTAProps> = ({ onGetStarted, onSignIn }) => {
  return (
    <section className="py-24 bg-gradient-to-b from-teal-950 to-slate-950 text-white text-center relative overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-teal-500/10 via-transparent to-transparent pointer-events-none" />

      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 space-y-8">
        <h2 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight leading-tight">
          Bring Your Pharmacy Operations Together.
        </h2>
        <p className="text-base sm:text-lg text-slate-300 max-w-2xl mx-auto leading-relaxed">
          Start organising your pharmacy inventory, billing, and customer Udhaar workflows with Medical Zen today.
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3.5 pt-2">
          <button
            type="button"
            onClick={onGetStarted}
            className="w-full sm:w-auto px-8 py-4 bg-teal-600 hover:bg-teal-500 text-white font-bold rounded-xl shadow-lg transition flex items-center justify-center gap-2 text-base"
          >
            <span>Create Your Pharmacy Account</span>
            <ArrowRight className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={onSignIn}
            className="w-full sm:w-auto px-8 py-4 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl border border-slate-700 transition text-base flex items-center justify-center gap-2"
          >
            <LogIn className="w-5 h-5" />
            <span>Sign In</span>
          </button>
        </div>
      </div>
    </section>
  );
};
