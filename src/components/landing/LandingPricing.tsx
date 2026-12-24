import React from 'react';
import { Check, ArrowRight } from 'lucide-react';

interface LandingPricingProps {
  onGetStarted: () => void;
}

export const LandingPricing: React.FC<LandingPricingProps> = ({ onGetStarted }) => {
  const plans = [
    {
      name: 'Starter',
      price: '₹399',
      period: '/ month',
      description: 'Ideal for single independent retail medical stores starting out with cloud billing.',
      features: [
        '1 Pharmacy Store',
        'Verified Single-Owner Workspace',
        'Unlimited POS Billing',
        'Medicine Catalogue Search',
        'Batch & Expiry Alerts',
        'Email Support',
      ],
      popular: false,
    },
    {
      name: 'Professional',
      price: '₹999',
      period: '/ month',
      description: 'For busy pharmacies needing advanced GST reporting, Udhaar credit ledger, and inventory ERP.',
      features: [
        '1 Pharmacy Store',
        'Verified Owner Access Control',
        'Customer Udhaar & Credit Statements',
        'Advanced GST Reports & B2B/B2C Summaries',
        'Schedule H Compliance Registers',
        'Priority Support',
      ],
      popular: true,
    },
    {
      name: 'Enterprise / Multi-Branch',
      price: 'Custom',
      period: '',
      description: 'Designed for multi-branch pharmacy chains and large medical distributors.',
      features: [
        'Unlimited Pharmacy Branches',
        'Single Verified Owner Governance',
        'Centralized Inventory & Stock Transfers',
        'Dedicated Account Manager',
        'Custom ERP Integrations',
        '24/7 Phone & WhatsApp Support',
      ],
      popular: false,
    },
  ];

  return (
    <section id="pricing" className="py-24 bg-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16">
        <div className="text-center max-w-2xl mx-auto space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-700">Transparent Pricing</h2>
          <h3 className="text-3xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
            Simple Plans for Every Pharmacy
          </h3>
          <p className="text-sm sm:text-base text-slate-600">
            No hidden setup fees. Cancel or upgrade your plan anytime.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-8 items-stretch">
          {plans.map((p, idx) => (
            <div
              key={idx}
              className={`bg-white rounded-2xl p-8 flex flex-col justify-between border transition ${
                p.popular
                  ? 'border-teal-600 ring-2 ring-teal-600/20 shadow-xl relative'
                  : 'border-slate-200 shadow-xs hover:shadow-md'
              }`}
            >
              {p.popular && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-teal-600 text-white text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-full shadow-xs">
                  Most Popular
                </div>
              )}

              <div className="space-y-6">
                <div>
                  <h4 className="text-lg font-bold text-slate-900">{p.name}</h4>
                  <p className="text-xs text-slate-500 mt-1">{p.description}</p>
                </div>

                <div className="flex items-baseline gap-1">
                  <span className="text-4xl font-extrabold text-slate-900 tabular-nums">{p.price}</span>
                  <span className="text-xs text-slate-500 font-medium">{p.period}</span>
                </div>

                <div className="space-y-3 pt-2 border-t border-slate-100">
                  <div className="text-xs font-bold text-slate-900 uppercase tracking-wider">What's included:</div>
                  <ul className="space-y-2 text-xs text-slate-600">
                    {p.features.map((feat, fIdx) => (
                      <li key={fIdx} className="flex items-center gap-2">
                        <Check className="w-4 h-4 text-teal-600 shrink-0" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="pt-8">
                <button
                  type="button"
                  onClick={onGetStarted}
                  className={`w-full py-3 rounded-xl font-bold text-sm transition flex items-center justify-center gap-2 min-h-[44px] ${
                    p.popular
                      ? 'bg-teal-700 hover:bg-teal-800 text-white shadow-sm'
                      : 'bg-slate-900 hover:bg-slate-800 text-white'
                  }`}
                >
                  <span>Get Started</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
