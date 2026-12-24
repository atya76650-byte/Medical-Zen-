import React from 'react';
import { Crown, Stethoscope, ShoppingBag } from 'lucide-react';

export const LandingAudience: React.FC = () => {
  const roles = [
    {
      icon: Crown,
      role: 'Independent Pharmacy Owners',
      badge: 'Full Administration',
      description: 'Manage store profiles, configure GST tax rules, control customer Udhaar credit limits, track stock batches, and review financial P&L and audit reports.',
    },
    {
      icon: Stethoscope,
      role: 'Dispensing & Inventory Control',
      badge: 'Batch & Expiry',
      description: 'Perform batch inward entries, monitor expiry alerts, manage supplier purchases, handle General Items, and conduct stock reconciliations from one workspace.',
    },
    {
      icon: ShoppingBag,
      role: 'Counter POS & Udhaar Dues',
      badge: 'POS Billing',
      description: 'Access lightning-fast counter POS billing, scan product barcodes, accept split tenders or credit sales, print receipts, and track customer repayments.',
    },
  ];

  return (
    <section id="audience" className="py-24 bg-slate-50 border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16">
        <div className="text-center max-w-2xl mx-auto space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-700">Tailored Solutions</h2>
          <h3 className="text-3xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
            Built for Every Workflow in Your Pharmacy
          </h3>
          <p className="text-sm sm:text-base text-slate-600">
            Strict owner-verified authentication and backend-enforced tenant isolation keep every pharmacy record under direct owner control.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {roles.map((r, idx) => {
            const Icon = r.icon;
            return (
              <div
                key={idx}
                className="bg-white p-8 rounded-2xl border border-slate-200 shadow-xs hover:shadow-md transition space-y-5"
              >
                <div className="flex items-center justify-between">
                  <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center border border-teal-100">
                    <Icon className="w-6 h-6" />
                  </div>
                  <span className="text-[11px] font-bold uppercase tracking-wider bg-teal-50 text-teal-800 px-2.5 py-1 rounded-md border border-teal-200">
                    {r.badge}
                  </span>
                </div>
                <h4 className="text-xl font-bold text-slate-900">{r.role}</h4>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">{r.description}</p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
