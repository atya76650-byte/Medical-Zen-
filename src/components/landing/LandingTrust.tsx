import React from 'react';
import { Package, Receipt, Clock, Truck, Users, BarChart3 } from 'lucide-react';

export const LandingTrust: React.FC = () => {
  const benefits = [
    {
      icon: Package,
      title: 'Organised Medicine Inventory',
      description: 'Search over 250,000+ Indian medicine catalogue SKUs, track stock levels, and manage pack conversions effortlessly.',
    },
    {
      icon: Receipt,
      title: 'Faster Billing Workflows',
      description: 'Lightning-fast POS billing with split tenders, GST calculation, round-offs, and instant thermal receipt printing.',
    },
    {
      icon: Clock,
      title: 'Batch & Expiry Management',
      description: 'First-Expiry-First-Out (FEFO) dispensing, batch inward tracking, and proactive expiry alerts to eliminate dead stock.',
    },
    {
      icon: Truck,
      title: 'Purchases & Suppliers',
      description: 'Manage supplier invoices, purchase returns, free/bonus quantities, and FIFO payable ledger aging.',
    },
    {
      icon: Users,
      title: 'Strict Owner Security',
      description: 'Two-role backend enforcement separates platform Super Admin from verified Pharmacy Owners with full tenant isolation.',
    },
    {
      icon: BarChart3,
      title: 'Business Reporting',
      description: 'Accurate GST summaries (B2B/B2C), sales registers, Schedule H compliance registers, and profit analytics.',
    },
  ];

  return (
    <section id="features" className="py-20 bg-slate-50 border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto space-y-3 mb-16">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-700">Core Capabilities</h2>
          <h3 className="text-3xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
            Everything Your Pharmacy Needs, Connected.
          </h3>
          <p className="text-sm sm:text-base text-slate-600">
            Designed specifically for the day-to-day realities of independent medical stores and retail pharmacies in India.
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
