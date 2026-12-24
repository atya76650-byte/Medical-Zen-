import React from 'react';
import { Loader2, type LucideIcon } from 'lucide-react';

interface PageHeaderProps {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
}

export const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  subtitle,
  icon: Icon,
  badge,
  actions,
}) => (
  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        {Icon && <Icon className="w-5 h-5 text-teal-700 shrink-0" />}
        <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight truncate">
          {title}
        </h1>
        {badge}
      </div>
      {subtitle && (
        <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{subtitle}</p>
      )}
    </div>
    {actions && (
      <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
    )}
  </div>
);

type StatTone = 'neutral' | 'teal' | 'amber' | 'rose' | 'emerald';

const STAT_TONE_CLASSES: Record<StatTone, string> = {
  neutral: 'bg-white border-slate-200 text-slate-900',
  teal: 'bg-white border-teal-200 text-teal-900',
  amber: 'bg-white border-amber-200 text-amber-900',
  rose: 'bg-white border-rose-200 text-rose-900',
  emerald: 'bg-white border-emerald-200 text-emerald-900',
};

const STAT_ICON_CLASSES: Record<StatTone, string> = {
  neutral: 'bg-slate-100 text-slate-600',
  teal: 'bg-teal-50 text-teal-700',
  amber: 'bg-amber-50 text-amber-700',
  rose: 'bg-rose-50 text-rose-700',
  emerald: 'bg-emerald-50 text-emerald-700',
};

interface StatCardProps {
  label: string;
  value: string;
  sublabel?: string;
  icon?: LucideIcon;
  tone?: StatTone;
  onClick?: () => void;
}

export const StatCard: React.FC<StatCardProps> = ({
  label,
  value,
  sublabel,
  icon: Icon,
  tone = 'neutral',
  onClick,
}) => {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick } : {})}
      className={`text-left w-full p-3.5 sm:p-4 rounded-2xl border shadow-xs transition ${
        STAT_TONE_CLASSES[tone]
      } ${onClick ? 'hover:border-teal-400 active:scale-[0.99] cursor-pointer' : ''}`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide truncate">
          {label}
        </span>
        {Icon && (
          <span
            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${STAT_ICON_CLASSES[tone]}`}
          >
            <Icon className="w-3.5 h-3.5" />
          </span>
        )}
      </div>
      <div className="text-lg sm:text-xl font-bold tabular-nums tracking-tight truncate">
        {value}
      </div>
      {sublabel && (
        <div className="text-[11px] text-slate-500 font-medium mt-0.5 truncate tabular-nums">
          {sublabel}
        </div>
      )}
    </Tag>
  );
};

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon: Icon,
  title,
  description,
  action,
}) => (
  <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-2.5">
    <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
      <Icon className="w-5 h-5" />
    </div>
    <h3 className="text-sm font-bold text-slate-800">{title}</h3>
    {description && (
      <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">{description}</p>
    )}
    {action && <div className="pt-1 flex justify-center">{action}</div>}
  </div>
);

export const LoadingState: React.FC<{ label?: string }> = ({ label = 'Loading...' }) => (
  <div className="min-h-[45vh] flex flex-col items-center justify-center p-8 gap-3 text-slate-500">
    <Loader2 className="w-6 h-6 animate-spin text-teal-700" />
    <p className="text-xs font-medium">{label}</p>
  </div>
);
