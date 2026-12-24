import React from 'react';
import { ArrowRight, CheckCircle2, Shield, Zap, BarChart3, Package, ScanBarcode } from 'lucide-react';

interface LandingHeroProps {
  onGetStarted: () => void;
  onExploreFeatures: () => void;
}

export const LandingHero: React.FC<LandingHeroProps> = ({ onGetStarted, onExploreFeatures }) => {
  return (
    <section className="relative overflow-hidden bg-gradient-to-b from-slate-900 via-slate-900 to-teal-950 text-white pt-12 sm:pt-20 pb-16 sm:pb-28">
      {/* Background glow effects */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-teal-500/10 rounded-full blur-3xl pointer-events-none" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
        <div className="text-center max-w-3xl mx-auto space-y-6">
          {/* Tagline */}
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-teal-500/10 border border-teal-500/20 text-teal-300 text-xs font-semibold tracking-wide">
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span>Medical Zen · Every Rupee Accounted For.</span>
          </div>

          {/* Heading */}
          <h1 className="text-3xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight leading-tight">
            Know Where Your <span className="text-teal-400">Pharmacy&apos;s Money Goes.</span>
          </h1>

          {/* Subtitle */}
          <p className="text-base sm:text-lg text-slate-300 leading-relaxed max-w-2xl mx-auto">
            Bring billing, inventory, customer credit and financial visibility together in one intelligent workspace.
          </p>

          {/* CTAs */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3.5 pt-4">
            <button
              type="button"
              onClick={onGetStarted}
              className="w-full sm:w-auto px-8 py-3.5 bg-teal-600 hover:bg-teal-500 text-white font-bold rounded-xl shadow-lg transition flex items-center justify-center gap-2 text-base"
            >
              <span>Get Started Free</span>
              <ArrowRight className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={onExploreFeatures}
              className="w-full sm:w-auto px-8 py-3.5 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl border border-slate-700 transition text-base"
            >
              Explore Features
            </button>
          </div>

          {/* Trust bullets */}
          <div className="flex flex-wrap items-center justify-center gap-6 pt-6 text-xs text-slate-400 font-medium">
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400" />
              <span>GST &amp; Schedule H Workflow Ready</span>
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400" />
              <span>ZenShield Financial Intelligence</span>
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-teal-400" />
              <span>Verified Owner-Only Access</span>
            </div>
          </div>
        </div>

        {/* Product Architecture Preview (zero fabricated proof metrics) */}
        <div className="mt-14 max-w-5xl mx-auto rounded-2xl bg-slate-800/80 border border-slate-700 p-3 sm:p-5 shadow-2xl backdrop-blur-md">
          <div className="bg-slate-900 rounded-xl overflow-hidden border border-slate-800">
            {/* Window bar */}
            <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-rose-500 shrink-0" />
                <div className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-amber-500 shrink-0" />
                <div className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-emerald-500 shrink-0" />
                <span className="ml-1.5 sm:ml-2 text-xs font-mono text-slate-400 truncate">medical-zen.app/zenshield</span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] sm:text-xs text-teal-400 font-mono bg-teal-950/60 px-2.5 py-1 rounded-md border border-teal-800/50 shrink-0">
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span>Capability Overview</span>
              </div>
            </div>

            {/* Preview Content */}
            <div className="p-4 sm:p-6 grid grid-cols-1 md:grid-cols-3 gap-4 text-left">
              <div className="bg-slate-800/60 p-4 rounded-xl border border-slate-700/60 space-y-2">
                <div className="flex items-center justify-between text-slate-400 text-xs">
                  <span>ZenShield</span>
                  <BarChart3 className="w-4 h-4 text-teal-400" />
                </div>
                <div className="text-base font-bold text-white">Financial Visibility</div>
                <div className="text-[11px] text-slate-400">
                  Separate receivables, confirmed losses, stock risk, and expenses cleanly
                </div>
              </div>

              <div className="bg-slate-800/60 p-4 rounded-xl border border-slate-700/60 space-y-2">
                <div className="flex items-center justify-between text-slate-400 text-xs">
                  <span>ZenPulse &amp; ZenScore</span>
                  <Package className="w-4 h-4 text-teal-400" />
                </div>
                <div className="text-base font-bold text-white">Daily Summaries</div>
                <div className="text-[11px] text-slate-400">
                  English &amp; Hindi briefings plus transparent 0–100 record health tracking
                </div>
              </div>

              <div className="bg-slate-800/60 p-4 rounded-xl border border-slate-700/60 space-y-2">
                <div className="flex items-center justify-between text-slate-400 text-xs">
                  <span>EasySwitch</span>
                  <ScanBarcode className="w-4 h-4 text-teal-400" />
                </div>
                <div className="text-base font-bold text-white">CSV &amp; XLSX Import</div>
                <div className="text-[11px] text-slate-400">
                  Dry-run validation, column mapping, and reconciliation reports
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
