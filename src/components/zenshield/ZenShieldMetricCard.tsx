import React from 'react';
import { ArrowRight, HelpCircle, TrendingDown, TrendingUp } from 'lucide-react';
import type { PeriodComparison } from '../../domain/zenshield.ts';
import { formatPaise } from '../../domain/rules.ts';

interface ZenShieldMetricCardProps {
  label: string;
  valuePaise: number | null;
  valueDisplayOverride?: string;
  subtitle: string;
  comparison?: PeriodComparison;
  invertDeltaTone?: boolean; // true for expenses / losses where lower is better
  lastSyncLabel: string;
  targetLabel: string;
  unavailable?: boolean;
  tone?: 'neutral' | 'emerald' | 'teal' | 'amber' | 'rose';
  onNavigate: () => void;
  onExplain: () => void;
}

const VALUE_TONE_CLASS: Record<NonNullable<ZenShieldMetricCardProps['tone']>, string> = {
  neutral: 'text-slate-900',
  emerald: 'text-emerald-800',
  teal: 'text-teal-900',
  amber: 'text-amber-900',
  rose: 'text-rose-800',
};

export const ZenShieldMetricCard: React.FC<ZenShieldMetricCardProps> = ({
  label,
  valuePaise,
  valueDisplayOverride,
  subtitle,
  comparison,
  invertDeltaTone = false,
  lastSyncLabel,
  targetLabel,
  unavailable = false,
  tone = 'neutral',
  onNavigate,
  onExplain,
}) => {
  const showUnavailable = unavailable || (valuePaise === null && !valueDisplayOverride);

  const renderDeltaText = () => {
    if (showUnavailable || !comparison || comparison.direction === 'unavailable') return null;
    if (comparison.deltaValue === 0 || comparison.direction === 'flat') {
      return <span className="text-slate-500">Unchanged vs prior period</span>;
    }

    const isUp = comparison.direction === 'up';
    const isGood = invertDeltaTone ? !isUp : isUp;
    const toneClass = isGood ? 'text-emerald-700' : 'text-rose-700';
    const Icon = isUp ? TrendingUp : TrendingDown;
    const pctText =
      comparison.percentChange !== null
        ? `${comparison.percentChange > 0 ? '+' : ''}${comparison.percentChange}%`
        : `${(comparison.deltaValue || 0) > 0 ? '+' : ''}${formatPaise(comparison.deltaValue || 0)}`;

    return (
      <span className={`inline-flex items-center gap-1 font-medium tabular-nums ${toneClass}`}>
        <Icon className="w-3 h-3 shrink-0" />
        <span>
          {pctText} vs prior period
        </span>
      </span>
    );
  };

  return (
    <article className="bg-white rounded-2xl border border-slate-200 hover:border-teal-400 transition-colors p-4 flex flex-col gap-2.5 min-w-0">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-semibold text-slate-600 leading-snug">{label}</span>
        <button
          type="button"
          onClick={onExplain}
          aria-label={`Explain ${label} calculation`}
          className="text-slate-400 hover:text-teal-700 p-1 -m-1 rounded-lg transition-colors shrink-0 min-h-[32px] min-w-[32px] flex items-center justify-center"
        >
          <HelpCircle className="w-4 h-4" />
        </button>
      </div>

      <button
        type="button"
        onClick={onNavigate}
        className="text-left group space-y-1 focus-visible:outline-2 focus-visible:outline-teal-700 rounded-lg"
      >
        <div
          className={`text-xl sm:text-2xl font-bold tabular-nums tracking-tight truncate ${
            showUnavailable ? 'text-slate-400' : VALUE_TONE_CLASS[tone]
          }`}
        >
          {showUnavailable
            ? 'Unavailable'
            : valueDisplayOverride ?? formatPaise(valuePaise ?? 0)}
        </div>
        <div className="text-[11px] text-slate-500 leading-snug">
          {showUnavailable ? 'Required dataset failed to load — retry sync' : subtitle}
        </div>
      </button>

      <div className="mt-auto pt-2.5 border-t border-slate-100 flex flex-col gap-1.5 text-[11px]">
        {comparison && !showUnavailable && (
          <div className="min-h-[16px] flex items-center">{renderDeltaText()}</div>
        )}
        <div className="flex items-center justify-between gap-2 text-slate-500">
          <span className="truncate">Sync {lastSyncLabel}</span>
          <button
            type="button"
            onClick={onNavigate}
            className="text-teal-700 hover:text-teal-800 font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[28px]"
          >
            <span>{targetLabel}</span>
            <ArrowRight className="w-3 h-3 shrink-0" />
          </button>
        </div>
      </div>
    </article>
  );
};
