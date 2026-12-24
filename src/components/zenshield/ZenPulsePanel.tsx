import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Calendar,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  WifiOff,
  AlertTriangle,
} from 'lucide-react';
import {
  answerZenPulseQuery,
  getYesterdayIstDateString,
  ZENPULSE_SUGGESTED_QUESTIONS,
  type ZenPulseBriefing,
  type ZenPulseLocale,
  type ZenPulseQueryAnswer,
} from '../../domain/zenpulse.ts';
import { formatPaise } from '../../domain/rules.ts';
import { summarizeInsightsWithAiApi } from '../../lib/aiApi.ts';

interface ZenPulsePanelProps {
  briefing: ZenPulseBriefing;
  variant: 'compact' | 'full';
  selectedDateIst: string;
  onDateChange: (dateIst: string) => void;
  pharmacyId?: string | null;
  initialLocale?: ZenPulseLocale;
  onOpenFullView?: () => void;
}

interface QueryTurn {
  id: string;
  question: string;
  answer: ZenPulseQueryAnswer;
}

const LOCALE_STORAGE_KEY = 'mz_zenpulse_locale';

function readStoredLocale(fallback: ZenPulseLocale): ZenPulseLocale {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return val === 'hi' ? 'hi' : val === 'en' ? 'en' : fallback;
  } catch {
    return fallback;
  }
}

export const ZenPulsePanel: React.FC<ZenPulsePanelProps> = ({
  briefing,
  variant,
  selectedDateIst,
  onDateChange,
  pharmacyId,
  initialLocale = 'en',
  onOpenFullView,
}) => {
  const navigate = useNavigate();
  const [locale, setLocaleState] = useState<ZenPulseLocale>(() => readStoredLocale(initialLocale));
  const [expandedSummary, setExpandedSummary] = useState(variant === 'full');
  const [showAskBox, setShowAskBox] = useState(variant === 'full');
  const [questionInput, setQuestionInput] = useState('');
  const [turns, setTurns] = useState<QueryTurn[]>([]);
  const [activeCalcId, setActiveCalcId] = useState<string | null>(null);
  const [aiPolishing, setAiPolishing] = useState(false);
  const [aiNarrative, setAiNarrative] = useState<string | null>(null);
  const [aiStatusNote, setAiStatusNote] = useState<string | null>(null);

  const setLocale = (next: ZenPulseLocale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    setAiNarrative(null);
    setAiStatusNote(null);
  }, [selectedDateIst, locale]);

  const maxDateIst = useMemo(() => briefing.todayIst || getYesterdayIstDateString(), [briefing.todayIst]);
  const isHi = locale === 'hi';

  const fmtVal = (paise: number | null) => {
    if (paise === null) return isHi ? 'उपलब्ध नहीं' : 'Unavailable';
    return formatPaise(paise);
  };

  const handleAsk = (rawQuestion: string) => {
    const q = rawQuestion.trim();
    if (!q) return;
    const answer = answerZenPulseQuery(q, briefing);
    setTurns((prev) => [
      { id: `${Date.now()}_${prev.length}`, question: q, answer },
      ...prev.slice(0, 9),
    ]);
    setQuestionInput('');
  };

  const handlePolishWithAi = async () => {
    if (aiPolishing || briefing.isOffline) return;
    setAiPolishing(true);
    setAiStatusNote(null);
    try {
      const agg = briefing.sanitizedAiAggregate;
      const revInr = Number((agg.totalRevenuePaise / 100).toFixed(2));
      const gpInr = Number((agg.grossProfitPaise / 100).toFixed(2));
      const marginPct = revInr > 0 ? Number(((gpInr / revInr) * 100).toFixed(1)) : 0;
      const res = await summarizeInsightsWithAiApi({
        pharmacyId,
        language: locale,
        payload: {
          branchLabel: 'All branches',
          rangeLabel: agg.periodLabel,
          metrics: {
            todaySalesInr: Number(((briefing.dayMetrics.revenuePaise ?? 0) / 100).toFixed(2)),
            periodNetSalesInr: revInr,
            grossMarginPercent: marginPct,
            expiredStockLossInr: Number((agg.expiredLossPaise / 100).toFixed(2)),
            nearExpiry30CostInr: Number((agg.nearExpiry30Paise / 100).toFixed(2)),
            stockoutCount: 0,
            lowStockCount: agg.lowStockCount,
            slowMovingCount: 0,
            reorderUrgentCount: agg.reconcileAlertCount,
            delayedSupplierCount: 0,
          },
          findings: briefing.topInsights.map((ins) => ({
            category: ins.tone,
            title: isHi ? ins.titleHi : ins.titleEn,
            summary: isHi ? ins.summaryHi : ins.summaryEn,
            evidence: isHi ? ins.calculationHi : ins.calculationEn,
          })),
        },
      });
      setAiNarrative(res.narrative);
      setAiStatusNote(
        res.aiUsed
          ? isHi
            ? 'केवल अ-व्यक्तिगत कुल आंकड़ों से भाषा को परिष्कृत किया गया — सभी गणनाएँ सत्यापित स्थानीय इंजन से हैं।'
            : 'Wording refined using sanitized non-PII aggregates only. All figures remain verified local calculations.'
          : isHi
            ? 'स्थानीय सारांश उपयोग किया गया (बाहरी AI उपलब्ध नहीं था)।'
            : 'Used local deterministic summary (optional AI service unavailable).'
      );
    } catch {
      setAiStatusNote(
        isHi
          ? 'वैकल्पिक AI सेवा अभी उपलब्ध नहीं है। ऊपर दिए गए सत्यापित स्थानीय आंकड़े देखें।'
          : 'Optional AI polish is currently unavailable. Verified local figures above remain accurate.'
      );
    } finally {
      setAiPolishing(false);
    }
  };

  const insightsToShow = variant === 'compact' ? briefing.topInsights : briefing.insights;
  const greeting = isHi ? briefing.ownerGreetingHi : briefing.ownerGreetingEn;

  const toneText = (tone: ZenPulseBriefing['insights'][number]['tone']) => {
    if (tone === 'positive') return 'text-emerald-700';
    if (tone === 'warning') return 'text-rose-700';
    if (tone === 'caution') return 'text-amber-800';
    return 'text-slate-600';
  };

  return (
    <section
      aria-label={isHi ? 'ZenPulse बिजनेस असिस्टेंट' : 'ZenPulse Business Assistant'}
      className="bg-white rounded-2xl border border-slate-200 overflow-hidden"
    >
      {/* Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h2 className="text-sm font-bold text-slate-900">
              {greeting}
            </h2>
            <span aria-hidden="true" className="text-slate-300 text-xs">
              ·
            </span>
            <span className="text-xs font-semibold text-teal-700">
              ZenPulse {isHi ? 'दैनिक सारांश' : 'Daily Briefing'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
            {isHi
              ? `दिनांक ${selectedDateIst} (IST) के सत्यापित रिकॉर्ड`
              : `Verified workspace records for ${selectedDateIst} (IST)`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Date Selector */}
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="sr-only">{isHi ? 'सारांश दिनांक' : 'Briefing date'}</span>
            <input
              type="date"
              value={selectedDateIst}
              max={maxDateIst}
              onChange={(e) => {
                if (e.target.value) onDateChange(e.target.value);
              }}
              className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 min-h-[36px]"
            />
          </label>

          {/* EN / HI Toggle */}
          <div
            role="group"
            aria-label={isHi ? 'भाषा चुनें' : 'Select language'}
            className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg"
          >
            <button
              type="button"
              onClick={() => setLocale('en')}
              aria-pressed={locale === 'en'}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold min-h-[32px] transition-colors ${
                locale === 'en' ? 'bg-white text-teal-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLocale('hi')}
              aria-pressed={locale === 'hi'}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold min-h-[32px] transition-colors ${
                locale === 'hi' ? 'bg-white text-teal-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              हिं
            </button>
          </div>

          {variant === 'compact' && (
            <button
              type="button"
              onClick={() => setShowAskBox((v) => !v)}
              className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 min-h-[36px] whitespace-nowrap transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>{isHi ? 'ZenPulse से पूछें' : 'Ask ZenPulse'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Offline / Sync Warnings */}
      {(briefing.isOffline || briefing.hasSyncIssues) && (
        <div
          role="alert"
          className="px-4 sm:px-5 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs text-amber-900"
        >
          {briefing.isOffline ? (
            <WifiOff className="w-4 h-4 shrink-0 text-amber-700" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
          )}
          <span>
            {briefing.isOffline
              ? isHi
                ? 'आप ऑफ़लाइन हैं — दिखाए गए आंकड़े अंतिम सिंक किए गए कैश से हो सकते हैं।'
                : 'You are offline — briefing reflects the latest cached records.'
              : isHi
                ? 'कुछ डेटासेट लोड नहीं हो सके। प्रभावित मान शून्य के बजाय उपलब्ध नहीं दिखेंगे।'
                : 'Some datasets could not sync. Affected metrics display Unavailable rather than zero.'}
          </span>
        </div>
      )}

      {/* Key Day Metrics Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-y md:divide-y-0 divide-slate-100 border-b border-slate-100">
        <div className="p-3.5 sm:px-5">
          <span className="text-[11px] font-medium text-slate-500 block">
            {isHi ? 'चयनित दिन का रेवेन्यू' : 'Day Revenue'}
          </span>
          <span className="text-base font-bold text-slate-900 tabular-nums mt-0.5 block">
            {fmtVal(briefing.dayMetrics.revenuePaise)}
          </span>
          <span className="text-[11px] text-slate-500 tabular-nums">
            {briefing.dayMetrics.completedInvoicesCount !== null
              ? isHi
                ? `${briefing.dayMetrics.completedInvoicesCount} पूरे बिल`
                : `${briefing.dayMetrics.completedInvoicesCount} completed bill${
                    briefing.dayMetrics.completedInvoicesCount === 1 ? '' : 's'
                  }`
              : isHi
                ? 'उपलब्ध नहीं'
                : 'Unavailable'}
          </span>
        </div>

        <div className="p-3.5 sm:px-5">
          <span className="text-[11px] font-medium text-slate-500 block">
            {isHi ? 'वसूली (नकद/डिजिटल)' : 'Amount Collected'}
          </span>
          <span className="text-base font-bold text-emerald-800 tabular-nums mt-0.5 block">
            {fmtVal(briefing.dayMetrics.amountCollectedPaise)}
          </span>
          <span className="text-[11px] text-slate-500">
            {isHi ? 'रिफंड व रिवर्सल घटाकर' : 'Net of refunds/reversals'}
          </span>
        </div>

        <div className="p-3.5 sm:px-5">
          <span className="text-[11px] font-medium text-slate-500 block">
            {isHi ? 'ग्राहक बकाया (उधार)' : 'Customer Receivables'}
          </span>
          <span className="text-base font-bold text-slate-900 tabular-nums mt-0.5 block">
            {fmtVal(briefing.balances.receivablesPaise)}
          </span>
          <span
            className={`text-[11px] tabular-nums ${
              (briefing.balances.overdueReceivablesPaise || 0) > 0
                ? 'text-rose-700 font-medium'
                : 'text-slate-500'
            }`}
          >
            {briefing.balances.overdueReceivablesPaise !== null
              ? isHi
                ? `${formatPaise(briefing.balances.overdueReceivablesPaise)} ओवरड्यू`
                : `${formatPaise(briefing.balances.overdueReceivablesPaise)} overdue`
              : isHi
                ? 'उपलब्ध नहीं'
                : 'Unavailable'}
          </span>
        </div>

        <div className="p-3.5 sm:px-5">
          <span className="text-[11px] font-medium text-slate-500 block">
            {isHi ? 'मासिक खर्च' : 'Month Expenses'}
          </span>
          <span className="text-base font-bold text-slate-900 tabular-nums mt-0.5 block">
            {fmtVal(briefing.monthSummary.expensesPaise)}
          </span>
          <span className="text-[11px] text-slate-500 tabular-nums">
            {isHi
              ? `सप्लायर क्रेडिट: ${fmtVal(briefing.balances.supplierCreditsPaise)}`
              : `Supplier credits: ${fmtVal(briefing.balances.supplierCreditsPaise)}`}
          </span>
        </div>
      </div>

      {/* Expandable Full Summary (Week / Month / Issues) */}
      {variant === 'compact' && (
        <div className="px-4 sm:px-5 py-2 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/50">
          <button
            type="button"
            onClick={() => setExpandedSummary((v) => !v)}
            className="text-xs font-semibold text-slate-700 hover:text-teal-800 inline-flex items-center gap-1 min-h-[34px]"
          >
            {expandedSummary ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>
              {expandedSummary
                ? isHi
                  ? 'विस्तृत सारांश छिपाएं'
                  : 'Hide daily summary details'
                : isHi
                  ? 'विस्तृत दैनिक व साप्ताहिक सारांश देखें'
                  : 'Expand daily & weekly summary'}
            </span>
          </button>
          {onOpenFullView && (
            <button
              type="button"
              onClick={onOpenFullView}
              className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 min-h-[34px] whitespace-nowrap"
            >
              <span>{isHi ? 'पूर्ण ZenPulse खोलें' : 'Open full ZenPulse'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {expandedSummary && (
        <div className="px-4 sm:px-5 py-3.5 bg-slate-50/50 border-b border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div>
            <p className="text-[11px] font-semibold text-slate-500">
              {isHi ? '7-दिन का प्रदर्शन' : '7-Day Performance'}
            </p>
            <p className="text-slate-900 font-semibold mt-0.5 tabular-nums">
              {fmtVal(briefing.weekSummary.revenuePaise)} ·{' '}
              {briefing.weekSummary.completedInvoicesCount ?? '—'}{' '}
              {isHi ? 'बिल' : 'bills'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {briefing.weekSummary.revenueComparison.percentChange !== null
                ? `${briefing.weekSummary.revenueComparison.percentChange > 0 ? '+' : ''}${briefing.weekSummary.revenueComparison.percentChange}% ${
                    isHi ? 'पिछले 7 दिनों से' : 'vs prior 7 days'
                  }`
                : isHi
                  ? 'पिछले 7 दिनों का आधार नहीं'
                  : 'No prior 7-day baseline'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold text-slate-500">
              {isHi ? 'सकल लाभ (सत्यापित लागत)' : 'Gross Profit (Cost-Verified)'}
            </p>
            <p className="text-slate-900 font-semibold mt-0.5 tabular-nums">
              {briefing.monthSummary.grossProfitPaise !== null
                ? formatPaise(briefing.monthSummary.grossProfitPaise)
                : isHi
                  ? 'लागत डेटा अनुपलब्ध'
                  : 'Cost data unavailable'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {isHi ? 'कोई अनुमानित मार्जिन नहीं जोड़ा जाता' : 'No assumed margins applied'}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold text-slate-500">
              {isHi ? 'लंबित प्रशासनिक कार्य' : 'Unresolved Admin Issues'}
            </p>
            <p className="text-slate-900 font-semibold mt-0.5 tabular-nums">
              {briefing.balances.attentionTasksCount}{' '}
              {isHi ? 'सक्रिय आइटम' : `active item${briefing.balances.attentionTasksCount === 1 ? '' : 's'}`}
            </p>
            <button
              type="button"
              onClick={() => navigate('/zenshield?tab=attention')}
              className="text-[11px] font-semibold text-teal-700 hover:underline mt-0.5 inline-flex items-center gap-1"
            >
              <span>{isHi ? 'अटेंशन सेंटर देखें' : 'Review Attention Centre'}</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {/* Smart Insights List */}
      <div className="divide-y divide-slate-100">
        {insightsToShow.map((ins) => {
          const isCalcOpen = activeCalcId === ins.id;
          return (
            <div key={ins.id} className="px-4 sm:px-5 py-3.5 space-y-1.5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-start gap-2">
                    <span className={`text-xs font-bold leading-snug ${toneText(ins.tone)}`}>
                      {isHi ? ins.titleHi : ins.titleEn}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveCalcId(isCalcOpen ? null : ins.id)}
                      aria-label={isHi ? 'गणना विवरण' : 'How this was calculated'}
                      className="text-slate-400 hover:text-teal-700 shrink-0 mt-0.5"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {isHi ? ins.summaryHi : ins.summaryEn}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate(ins.sourcePath)}
                  className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 shrink-0 whitespace-nowrap min-h-[30px]"
                >
                  <span>{isHi ? ins.sourceLabelHi : ins.sourceLabelEn}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              {isCalcOpen && (
                <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  <strong className="text-slate-700">{isHi ? 'गणना:' : 'Calculation:'}</strong>{' '}
                  {isHi ? ins.calculationHi : ins.calculationEn}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Optional Sanitized AI Narrative Polish (never replaces verified numbers) */}
      {variant === 'full' && (
        <div className="px-4 sm:px-5 py-3.5 bg-slate-50/70 border-t border-slate-100 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-600">
              {isHi
                ? 'सभी इनसाइट्स स्थानीय नियम-आधारित इंजन से बिना किसी बाहरी AI के बनती हैं।'
                : 'All insights are calculated locally without requiring an external AI API.'}
            </p>
            <button
              type="button"
              disabled={aiPolishing || briefing.isOffline}
              onClick={() => void handlePolishWithAi()}
              className="px-3 py-1.5 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-200 text-slate-800 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 min-h-[36px]"
            >
              {aiPolishing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-teal-700" />
              )}
              <span>{isHi ? 'सारांश भाषा निखारें (वैकल्पिक AI)' : 'Polish wording (optional AI)'}</span>
            </button>
          </div>
          {aiNarrative && (
            <div className="p-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 leading-relaxed whitespace-pre-line">
              {aiNarrative}
            </div>
          )}
          {aiStatusNote && <p className="text-[11px] text-slate-500">{aiStatusNote}</p>}
        </div>
      )}

      {/* Ask ZenPulse Interactive Query Interface */}
      {showAskBox && (
        <div className="px-4 sm:px-5 py-4 border-t border-slate-200 space-y-3 bg-white">
          <div className="space-y-1">
            <h3 className="text-xs font-bold text-slate-900">
              {isHi ? 'ZenPulse से व्यावसायिक प्रश्न पूछें (हिंदी / English)' : 'Ask ZenPulse (English / Hindi)'}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isHi
                ? 'स्थानीय सत्यापित डेटा पर आधारित। ग्राहक नाम या निजी जानकारी किसी बाहरी सेवा को नहीं भेजी जाती।'
                : 'Runs locally against verified store records. Zero customer names, phones, or private data leave your device.'}
            </p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAsk(questionInput);
            }}
            className="flex flex-col sm:flex-row gap-2"
          >
            <label htmlFor="zenpulse-query-input" className="sr-only">
              {isHi ? 'प्रश्न लिखें' : 'Enter business question'}
            </label>
            <input
              id="zenpulse-query-input"
              type="text"
              value={questionInput}
              onChange={(e) => setQuestionInput(e.target.value)}
              placeholder={
                isHi
                  ? 'उदाहरण: कल मेरा रेवेन्यू कितना था? या कितना पैसा बकाया है?'
                  : 'e.g. What was my revenue yesterday? or How much money is outstanding?'
              }
              className="flex-1 min-w-0 px-3.5 py-2.5 bg-white border border-slate-300 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600 min-h-[42px]"
            />
            <button
              type="submit"
              disabled={!questionInput.trim()}
              className="px-4 py-2.5 bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 min-h-[42px] whitespace-nowrap shrink-0 transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isHi ? 'पूछें' : 'Ask'}</span>
            </button>
          </form>

          {/* Quick Suggested Questions */}
          <div className="flex flex-wrap gap-1.5">
            {ZENPULSE_SUGGESTED_QUESTIONS.map((q) => {
              const label = isHi ? q.hi : q.en;
              return (
                <button
                  key={q.en}
                  type="button"
                  onClick={() => handleAsk(label)}
                  className="px-2.5 py-1.5 bg-slate-50 hover:bg-teal-50 hover:text-teal-900 hover:border-teal-200 border border-slate-200 rounded-lg text-[11px] font-medium text-slate-700 transition-colors text-left"
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Answers History */}
          {turns.length > 0 && (
            <div className="space-y-2.5 pt-1">
              {turns.map((turn) => (
                <div
                  key={turn.id}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5"
                >
                  <p className="text-[11px] font-semibold text-slate-500">
                    “{turn.question}”
                  </p>
                  <p className="text-xs font-bold text-slate-900">
                    {isHi ? turn.answer.headlineHi : turn.answer.headlineEn}
                  </p>
                  <p className="text-xs text-slate-700 leading-relaxed">
                    {isHi ? turn.answer.answerHi : turn.answer.answerEn}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500">
                    <span>
                      <strong>{isHi ? 'सूत्र:' : 'Basis:'}</strong>{' '}
                      {isHi ? turn.answer.calculationHi : turn.answer.calculationEn}
                    </span>
                    <button
                      type="button"
                      onClick={() => navigate(turn.answer.sourcePath)}
                      className="font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <span>{isHi ? turn.answer.sourceLabelHi : turn.answer.sourceLabelEn}</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
