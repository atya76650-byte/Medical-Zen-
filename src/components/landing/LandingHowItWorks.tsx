import React from 'react';
import { Store, UserPlus, Sliders, PlayCircle } from 'lucide-react';

interface LandingHowItWorksProps {
  onGetStarted: () => void;
}

export const LandingHowItWorks: React.FC<LandingHowItWorksProps> = ({ onGetStarted }) => {
  const steps = [
    {
      num: '01',
      icon: Store,
      title: 'Create Your Account',
      description: 'Sign in securely with your Google account, and register your pharmacy store name, address, and GSTIN.',
    },
    {
      num: '02',
      icon: Sliders,
      title: 'Configure Your Store',
      description: 'Set your tax classification rules, low-stock thresholds, thermal receipt format, and branch locations.',
    },
    {
      num: '03',
      icon: UserPlus,
      title: 'Verified Owner Workspace',
      description: 'Every pharmacy runs in its own isolated owner-verified workspace with strict backend security rules.',
    },
    {
      num: '04',
      icon: PlayCircle,
      title: 'Start Operating',
      description: 'Scan barcodes, inward stock batches, generate lightning-fast POS bills, and view real-time reports.',
    },
  ];

  return (
    <section id="how-it-works" className="py-24 bg-slate-900 text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16">
        <div className="text-center max-w-2xl mx-auto space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-400">Simple Deployment</h2>
          <h3 className="text-3xl sm:text-4xl font-extrabold tracking-tight">How Medical Zen Works</h3>
          <p className="text-sm sm:text-base text-slate-300">
            Get your pharmacy fully operational in under 5 minutes with zero complicated IT setup.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 sm:gap-8">
          {steps.map((s, idx) => {
            const Icon = s.icon;
            return (
              <div
                key={idx}
                className="bg-slate-800/80 border border-slate-700/80 p-6 sm:p-8 rounded-2xl relative space-y-4"
              >
                <div className="flex items-center justify-between">
                  <div className="w-12 h-12 rounded-xl bg-teal-500/10 text-teal-400 flex items-center justify-center border border-teal-500/20">
                    <Icon className="w-6 h-6" />
                  </div>
                  <span className="text-2xl font-black text-slate-600 font-mono">{s.num}</span>
                </div>
                <h4 className="text-lg font-bold text-white">{s.title}</h4>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">{s.description}</p>
              </div>
            );
          })}
        </div>

        <div className="text-center pt-4">
          <button
            type="button"
            onClick={onGetStarted}
            className="px-8 py-3.5 bg-teal-600 hover:bg-teal-500 text-white font-bold rounded-xl shadow-lg transition text-base inline-flex items-center gap-2"
          >
            <span>Create Your Pharmacy Account</span>
          </button>
        </div>
      </div>
    </section>
  );
};
