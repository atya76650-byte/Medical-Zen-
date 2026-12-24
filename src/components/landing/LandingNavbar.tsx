import React, { useEffect, useRef, useState } from 'react';
import { Store, LogIn, ArrowRight, Menu, X } from 'lucide-react';

interface LandingNavbarProps {
  onSignIn: () => void;
  onGetStarted: () => void;
}

export const LandingNavbar: React.FC<LandingNavbarProps> = ({ onSignIn, onGetStarted }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const header = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const dismiss = (event: Event) => {
      if (!header.current?.contains(event.target as Node)) setMobileMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [mobileMenuOpen]);

  const scrollToSection = (id: string) => {
    setMobileMenuOpen(false);
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <header ref={header} className="sticky top-0 z-50 bg-white/90 backdrop-blur-md border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        {/* Brand Logo */}
        <button
          type="button"
          onClick={() => { setMobileMenuOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
          aria-label="Medical Zen — back to top"
          className="flex items-center gap-2.5 cursor-pointer shrink-0 text-left rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-600/40"
        >
          <div className="w-10 h-10 rounded-xl bg-teal-700 text-white flex items-center justify-center font-bold text-base shadow-sm shrink-0">
            MZ
          </div>
          <div className="whitespace-nowrap">
            <span className="text-base font-bold tracking-tight text-slate-900 block">Medical Zen</span>
            <span className="text-[10px] font-semibold text-teal-700 tracking-wider uppercase block -mt-1">Pharmacy SaaS</span>
          </div>
        </button>

        {/* Desktop Nav Links */}
        <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600">
          <button type="button" onClick={() => scrollToSection('features')} className="hover:text-teal-700 transition whitespace-nowrap">
            Features
          </button>
          <button type="button" onClick={() => scrollToSection('how-it-works')} className="hover:text-teal-700 transition whitespace-nowrap">
            How It Works
          </button>
          <button type="button" onClick={() => scrollToSection('audience')} className="hover:text-teal-700 transition whitespace-nowrap">
            Solutions
          </button>
          <button type="button" onClick={() => scrollToSection('pricing')} className="hover:text-teal-700 transition whitespace-nowrap">
            Pricing
          </button>
          <button type="button" onClick={() => scrollToSection('faq')} className="hover:text-teal-700 transition whitespace-nowrap">
            FAQ
          </button>
        </nav>

        {/* Action Buttons */}
        <div className="hidden lg:flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onSignIn}
            className="px-4 py-2 text-slate-700 hover:text-slate-900 text-sm font-semibold transition min-h-[44px] flex items-center gap-1.5 whitespace-nowrap"
          >
            <LogIn className="w-4 h-4 text-slate-500" />
            <span>Login</span>
          </button>
          <button
            type="button"
            onClick={onGetStarted}
            className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold rounded-xl shadow-sm transition flex items-center gap-1.5 min-h-[44px] whitespace-nowrap"
          >
            <span>Get Started</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>

        {/* Mobile / Tablet Menu Toggle */}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          ref={toggle}
          aria-controls={mobileMenuOpen ? 'landing-menu' : undefined}
          aria-expanded={mobileMenuOpen}
          className="lg:hidden min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-slate-700 hover:text-slate-900 hover:bg-slate-100 transition"
          aria-label="Toggle menu"
        >
          {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>

      {/* Mobile / Tablet Dropdown Menu */}
      {mobileMenuOpen && (
        <div id="landing-menu" className="absolute inset-x-0 top-full max-h-[calc(100dvh-4.1rem)] overflow-y-auto overscroll-contain lg:hidden bg-white border-b border-slate-200 px-4 pt-2 pb-6 space-y-1.5 shadow-lg">
          <button
            type="button"
            onClick={() => scrollToSection('features')}
            className="flex items-center w-full text-left px-3 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-slate-700 hover:text-teal-700 hover:bg-slate-50"
          >
            Features
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('how-it-works')}
            className="flex items-center w-full text-left px-3 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-slate-700 hover:text-teal-700 hover:bg-slate-50"
          >
            How It Works
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('audience')}
            className="flex items-center w-full text-left px-3 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-slate-700 hover:text-teal-700 hover:bg-slate-50"
          >
            Solutions
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('pricing')}
            className="flex items-center w-full text-left px-3 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-slate-700 hover:text-teal-700 hover:bg-slate-50"
          >
            Pricing
          </button>
          <button
            type="button"
            onClick={() => scrollToSection('faq')}
            className="flex items-center w-full text-left px-3 py-2.5 min-h-[44px] rounded-xl text-sm font-medium text-slate-700 hover:text-teal-700 hover:bg-slate-50"
          >
            FAQ
          </button>
          <div className="pt-3 border-t border-slate-100 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onSignIn();
              }}
              className="w-full py-2.5 min-h-[44px] bg-slate-100 hover:bg-slate-200 text-slate-800 text-sm font-semibold rounded-xl text-center"
            >
              Login
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onGetStarted();
              }}
              className="w-full py-2.5 min-h-[44px] bg-teal-700 hover:bg-teal-800 text-white text-sm font-semibold rounded-xl text-center shadow-sm"
            >
              Get Started
            </button>
          </div>
        </div>
      )}
    </header>
  );
};
