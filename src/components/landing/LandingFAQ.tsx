import React, { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';

export const LandingFAQ: React.FC = () => {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  const faqs = [
    {
      q: 'What is Medical Zen?',
      a: 'Medical Zen is a cloud-based pharmacy management and POS SaaS platform designed specifically for independent pharmacies, retail medical stores, and multi-branch pharmacy chains in India.',
    },
    {
      q: 'Who can use Medical Zen?',
      a: 'Medical Zen enforces a strict two-role model: Super Admin for platform administration and verified Pharmacy Owners for full store operations.',
    },
    {
      q: 'Can I manage my pharmacy inventory?',
      a: 'Yes. You can search over 250,000+ Indian medicine catalogue SKUs, track stock levels, set low-stock thresholds, and import bulk stock via CSV.',
    },
    {
      q: 'Does Medical Zen support POS billing?',
      a: 'Yes. Our POS billing engine supports multi-item cart management, split tenders (Cash + UPI + Card + Credit), GST tax calculations, and thermal ESC/POS receipt printing.',
    },
    {
      q: 'Can I invite employees or assign staff roles?',
      a: 'No. Medical Zen uses a simplified, high-security two-role architecture: only the verified Pharmacy Owner can access a pharmacy workspace, and Super Admin handles platform administration.',
    },
    {
      q: 'Does Medical Zen support customer Udhaar and credit sales?',
      a: 'Yes. Pharmacy owners can enable Udhaar globally and per customer, set credit limits and due periods, record partial or full repayments, and generate printable statements and payment receipts.',
    },
    {
      q: 'Can I manage batches and expiry dates?',
      a: 'Yes. Medical Zen supports batch tracking, FEFO (First-Expiry-First-Out) dispensing prioritisation, and proactive expiry alert windows.',
    },
    {
      q: 'Does Medical Zen support mobile devices?',
      a: 'Yes. Medical Zen features a fully responsive mobile-first design, bottom navigation for phones, and PWA installability.',
    },
    {
      q: 'Can I manage multiple pharmacy branches?',
      a: 'Yes. You can enable multi-branch mode in settings and switch between branch locations effortlessly.',
    },
    {
      q: 'How do I get started?',
      a: 'Click "Get Started", sign in with your Google account, and register your pharmacy store profile in under 2 minutes.',
    },
  ];

  return (
    <section id="faq" className="py-24 bg-white">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
        <div className="text-center space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-700">FAQ</h2>
          <h3 className="text-3xl font-extrabold text-slate-950 tracking-tight">Frequently Asked Questions</h3>
          <p className="text-sm text-slate-600">Everything you need to know about switching to Medical Zen.</p>
        </div>

        <div className="space-y-3">
          {faqs.map((faq, idx) => {
            const isOpen = openIdx === idx;
            return (
              <div key={idx} className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/50">
                <button
                  type="button"
                  onClick={() => setOpenIdx(isOpen ? null : idx)}
                  className="w-full px-6 py-4 text-left font-bold text-slate-900 flex items-center justify-between gap-4 min-h-[48px]"
                >
                  <span className="text-sm sm:text-base">{faq.q}</span>
                  {isOpen ? <ChevronUp className="w-5 h-5 text-teal-700 shrink-0" /> : <ChevronDown className="w-5 h-5 text-slate-400 shrink-0" />}
                </button>
                {isOpen && (
                  <div className="px-6 pb-4 text-xs sm:text-sm text-slate-600 leading-relaxed border-t border-slate-100 pt-3">
                    {faq.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
