import React from 'react';
import { ShieldCheck, Lock, Database, UserCheck } from 'lucide-react';

export const LandingSecurity: React.FC = () => {
  const items = [
    {
      icon: UserCheck,
      title: 'Verified Owner Accounts',
      description: 'Every pharmacy is tied directly to a single verified owner account with no shared passwords or delegated staff tokens.',
    },
    {
      icon: Lock,
      title: 'Tenant Isolation',
      description: 'Firestore security rules guarantee that one pharmacy can never access or read another pharmacy data.',
    },
    {
      icon: Database,
      title: 'Secure Cloud Architecture',
      description: 'Built on Google Cloud Firebase with encrypted data in transit, strict Firestore Security Rules, and tenant-level access validation.',
    },
    {
      icon: ShieldCheck,
      title: 'Role-Based Permissions',
      description: 'Strict two-role backend enforcement separates Super Admin platform controls from verified Pharmacy Owners.',
    },
  ];

  return (
    <section className="py-24 bg-slate-900 text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-16">
        <div className="text-center max-w-2xl mx-auto space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-widest text-teal-400">Enterprise Security</h2>
          <h3 className="text-3xl sm:text-4xl font-extrabold tracking-tight">
            Your Pharmacy Operations Deserve Responsible Technology
          </h3>
          <p className="text-sm sm:text-base text-slate-300">
            Medical Zen is engineered to protect your business records with institutional-grade cloud security standards.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {items.map((item, idx) => {
            const Icon = item.icon;
            return (
              <div key={idx} className="bg-slate-800/80 border border-slate-700 p-6 rounded-2xl space-y-3">
                <div className="w-10 h-10 rounded-xl bg-teal-500/10 text-teal-400 flex items-center justify-center border border-teal-500/20">
                  <Icon className="w-5 h-5" />
                </div>
                <h4 className="text-base font-bold text-white">{item.title}</h4>
                <p className="text-xs text-slate-300 leading-relaxed">{item.description}</p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
