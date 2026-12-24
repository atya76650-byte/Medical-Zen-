import React from 'react';
import { Link } from 'react-router-dom';

interface LandingFooterProps {
  onSignIn: () => void;
  onGetStarted: () => void;
}

export const LandingFooter: React.FC<LandingFooterProps> = ({ onSignIn, onGetStarted }) => {
  return (
    <footer className="bg-slate-950 text-slate-400 py-16 border-t border-slate-900">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 md:grid-cols-4 gap-10">
        <div className="space-y-4 md:col-span-1">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-teal-700 text-white flex items-center justify-center font-bold text-sm">
              MZ
            </div>
            <span className="text-white font-bold text-base tracking-tight">Medical Zen</span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Pharmacy management software and POS SaaS platform designed for independent pharmacies and medical stores in India.
          </p>
          <div className="text-[11px] text-slate-600">
            &copy; {new Date().getFullYear()} Medical Zen. All rights reserved.
          </div>
        </div>

        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-white mb-4">Product</h4>
          <ul className="space-y-2 text-xs">
            <li>
              <a href="#features" className="hover:text-teal-400 transition">
                Features &amp; POS
              </a>
            </li>
            <li>
              <a href="#how-it-works" className="hover:text-teal-400 transition">
                How It Works
              </a>
            </li>
            <li>
              <a href="#pricing" className="hover:text-teal-400 transition">
                Pricing Plans
              </a>
            </li>
            <li>
              <a href="#faq" className="hover:text-teal-400 transition">
                FAQ
              </a>
            </li>
          </ul>
        </div>

        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-white mb-4">Solutions</h4>
          <ul className="space-y-2 text-xs">
            <li>
              <button type="button" className="hover:text-teal-400 transition text-left" onClick={onGetStarted}>
                Pharmacy Owners
              </button>
            </li>
            <li>
              <button type="button" className="hover:text-teal-400 transition text-left" onClick={onGetStarted}>
                Inventory &amp; Batches
              </button>
            </li>
            <li>
              <button type="button" className="hover:text-teal-400 transition text-left" onClick={onGetStarted}>
                POS &amp; Udhaar Ledger
              </button>
            </li>
            <li>
              <button type="button" className="hover:text-teal-400 transition text-left" onClick={onGetStarted}>
                Multi-Branch Stores
              </button>
            </li>
          </ul>
        </div>

        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-white mb-4">Access</h4>
          <ul className="space-y-2 text-xs">
            <li>
              <button type="button" onClick={onSignIn} className="hover:text-teal-400 transition">
                Login to Dashboard
              </button>
            </li>
            <li>
              <button type="button" onClick={onGetStarted} className="hover:text-teal-400 transition">
                Create Pharmacy Account
              </button>
            </li>
            <li>
              <Link to="/privacy" className="hover:text-teal-400 transition">
                Privacy Policy
              </Link>
            </li>
            <li>
              <Link to="/terms" className="hover:text-teal-400 transition">
                Terms of Service
              </Link>
            </li>
            <li className="pt-2 text-[11px] text-slate-600">
              Secure Cloud SaaS &bull; Firebase Auth &amp; Firestore
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
};
