import React from 'react';
import { LandingNavbar } from '../components/landing/LandingNavbar.tsx';
import { LandingHero } from '../components/landing/LandingHero.tsx';
import { LandingTrust } from '../components/landing/LandingTrust.tsx';
import { LandingFeatures } from '../components/landing/LandingFeatures.tsx';
import { LandingHowItWorks } from '../components/landing/LandingHowItWorks.tsx';
import { LandingAudience } from '../components/landing/LandingAudience.tsx';
import { LandingPricing } from '../components/landing/LandingPricing.tsx';
import { LandingSecurity } from '../components/landing/LandingSecurity.tsx';
import { LandingFAQ } from '../components/landing/LandingFAQ.tsx';
import { LandingCTA } from '../components/landing/LandingCTA.tsx';
import { LandingFooter } from '../components/landing/LandingFooter.tsx';

interface LandingPageProps {
  onSignIn: () => void;
  onGetStarted: () => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({ onSignIn, onGetStarted }) => {
  const exploreFeatures = () => {
    const el = document.getElementById('features');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-white text-slate-900 font-sans selection:bg-teal-100 selection:text-teal-900">
      <LandingNavbar onSignIn={onSignIn} onGetStarted={onGetStarted} />
      <LandingHero onGetStarted={onGetStarted} onExploreFeatures={exploreFeatures} />
      <LandingTrust />
      <LandingFeatures />
      <LandingHowItWorks onGetStarted={onGetStarted} />
      <LandingAudience />
      <LandingPricing onGetStarted={onGetStarted} />
      <LandingSecurity />
      <LandingFAQ />
      <LandingCTA onGetStarted={onGetStarted} onSignIn={onSignIn} />
      <LandingFooter onSignIn={onSignIn} onGetStarted={onGetStarted} />
    </div>
  );
};
