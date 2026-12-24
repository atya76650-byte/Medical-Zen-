import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Upload } from 'lucide-react';
import { PageHeader } from '../components/ui/Primitives.tsx';
import { EasySwitchWizard } from '../components/easyswitch/EasySwitchWizard.tsx';

export const EasySwitchPage: React.FC = () => {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-6 space-y-5">
      <PageHeader
        title="EasySwitch Data Migration Centre"
        subtitle="Import existing pharmacy spreadsheets securely with validation, preview, and reconciliation reports."
        icon={Upload}
        actions={
          <Link
            to="/settings"
            className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[40px] whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-teal-700" />
            <span>Back to Settings</span>
          </Link>
        }
      />

      <EasySwitchWizard />
    </div>
  );
};
