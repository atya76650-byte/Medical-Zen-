import React from 'react';
import { ShieldCheck, MessageSquareText, Upload, Gauge, Receipt, Lock } from 'lucide-react';

export const LandingTrust: React.FC = () => {
  const benefits = [
    {
      icon: ShieldCheck,
      title: 'ZenShield',
      description: 'Financial visibility and business monitoring — separate customer receivables, confirmed losses, stock exposure, and operating expenses cleanly.',
    },
    {
      icon: MessageSquareText,
      title: 'ZenPulse',
      description: 'Daily business summaries in English and Hindi with deterministic insights and local answers backed by verified store records.',
    },
    {
      icon: Upload,
      title: 'EasySwitch',
      description: 'Simplified data migration from user-provided CSV and XLSX exports with column mapping, dry-run checks, and reconciliation reports.',
    },
    {
      icon: Gauge,
      title: 'ZenScore',
      description: 'Transparent 0–100 business health tracking focused on record completeness, receivables follow-up, and reconciliation — never a credit rating.',
    },
    {
      icon: Receipt,
      title: 'Everyday Billing & Batch Control',
      description: 'Fast POS billing with GST calculations, split tenders, FEFO expiry tracking, customer Udhaar ledgers, and thermal/A4 receipts.',
    },
    {
      icon: Lock,
      title: 'Tenant Isolation & Owner Privacy',
      description: 'Verified Pharmacy Owner authentication and Firestore security rules keep financial intelligence private to your workspace.',
    },
  ];

  return (
    <section id="features" className="py-20 bg-slate-50 border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto space-y-3 mb-16">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-700">Platform Capabilities</h2>
          <h3 className="text-3xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
            Every Rupee Accounted For.
          </h3>
          <p className="text-sm sm:text-base text-slate-600">
            Built for independent retail pharmacies in India with transparent calculations and zero fabricated metrics.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 sm:gap-8">
          {benefits.map((b, idx) => {
            const Icon = b.icon;
            return (
              <div
                key={idx}
                className="bg-white p-6 sm:p-8 rounded-2xl border border-slate-200/80 shadow-xs hover:shadow-md transition space-y-4"
              >
                <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center border border-teal-100">
                  <Icon className="w-6 h-6" />
                </div>
                <h4 className="text-base font-bold text-slate-900">{b.title}</h4>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">{b.description}</p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
