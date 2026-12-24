import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  HelpCircle,
  Lock,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { ZenScoreResult } from '../../domain/zenscore.ts';
import { AccessibleDialog } from '../common/AccessibleDialog.tsx';

interface ZenScorePanelProps {
  result: ZenScoreResult;
  locale?: 'en' | 'hi';
}

export const ZenScorePanel: React.FC<ZenScorePanelProps> = ({ result, locale = 'en' }) => {
  const navigate = useNavigate();
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [lang, setLang] = useState<'en' | 'hi'>(locale);
  const isHi = lang === 'hi';

  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  const scoreVal = result.status === 'ready' && result.score !== null ? result.score : 0;
  const dashOffset = circumference - (scoreVal / 100) * circumference;

  const ringColor =
    result.band === 'excellent'
      ? '#059669'
      : result.band === 'good'
        ? '#0f766e'
        : result.band === 'needs_attention'
          ? '#d97706'
          : '#be123c';

  const bandTextClass =
    result.band === 'excellent'
      ? 'text-emerald-700'
      : result.band === 'good'
        ? 'text-teal-700'
        : result.band === 'needs_attention'
          ? 'text-amber-800'
          : 'text-rose-700';

  const readyTrend = result.trend.filter((p) => p.status === 'ready' && p.score !== null);

  return (
    <div className="space-y-4">
      {/* Main Score Overview Card */}
      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {isHi ? 'ZenScore बिजनेस हेल्थ' : 'ZenScore Business Health'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>
                {isHi
                  ? 'केवल फ़ार्मेसी स्वामी के लिए निजी आंतरिक संकेतक'
                  : 'Private to verified Pharmacy Owner · Internal operational indicator'}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold min-h-[32px] ${
                  lang === 'en' ? 'bg-white text-teal-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('hi')}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold min-h-[32px] ${
                  lang === 'hi' ? 'bg-white text-teal-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                हिं
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowDetailsModal(true)}
              className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 min-h-[36px] whitespace-nowrap"
            >
              <HelpCircle className="w-3.5 h-3.5 text-teal-700" />
              <span>{isHi ? 'गणना विवरण' : 'Calculation Details'}</span>
            </button>
          </div>
        </div>

        {/* Score Ring + Summary */}
        {result.status === 'unavailable' ? (
          <div className="py-10 text-center space-y-2">
            <AlertTriangle className="w-8 h-8 text-rose-600 mx-auto" />
            <p className="text-sm font-bold text-slate-900">
              {isHi ? 'ZenScore अभी उपलब्ध नहीं है' : 'ZenScore is currently unavailable'}
            </p>
            <p className="text-xs text-slate-600 max-w-md mx-auto">
              {isHi
                ? 'आवश्यक वित्तीय डेटासेट लोड नहीं हो सके। अधूरे डेटा के आधार पर शून्य स्कोर नहीं दिखाया जाता।'
                : 'Required financial collections could not load. ZenScore never substitutes zero when data is unavailable.'}
            </p>
            <p className="text-xs text-slate-500 tabular-nums pt-1">
              {isHi ? 'डेटा कवरेज:' : 'Data coverage:'} <strong>{result.dataCoveragePercent}%</strong>
            </p>
          </div>
        ) : result.status === 'insufficient_data' ? (
          <div className="py-10 text-center space-y-2.5">
            <div className="w-24 h-24 rounded-full border-4 border-dashed border-slate-200 mx-auto flex items-center justify-center text-slate-400 text-lg font-bold">
              —
            </div>
            <p className="text-sm font-bold text-slate-900 max-w-md mx-auto">
              {isHi ? result.insufficientDataMessageHi : result.insufficientDataMessageEn}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {isHi
                ? 'नए या खाली स्टोर को कभी काल्पनिक 100 अंक नहीं दिए जाते। बिक्री, ग्राहक या खर्च रिकॉर्ड दर्ज होते ही स्कोर तैयार होगा।'
                : 'New or empty pharmacies are never awarded an artificial 100. Add real sales, customer, or expense records to activate scoring.'}
            </p>
            <p className="text-xs text-slate-500 tabular-nums">
              {isHi ? 'मॉड्यूल डेटा कवरेज:' : 'Module data coverage:'}{' '}
              <strong>{result.dataCoveragePercent}%</strong>
            </p>
          </div>
        ) : (
          <div className="pt-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            {/* Circular SVG Progress Indicator */}
            <div className="lg:col-span-4 flex flex-col items-center text-center">
              <div className="relative w-36 h-36">
                <svg viewBox="0 0 140 140" className="w-full h-full -rotate-90" role="img" aria-label={`ZenScore ${result.score} out of 100`}>
                  <circle
                    cx="70"
                    cy="70"
                    r={radius}
                    fill="none"
                    stroke="#e2e8f0"
                    strokeWidth="12"
                  />
                  <circle
                    cx="70"
                    cy="70"
                    r={radius}
                    fill="none"
                    stroke={ringColor}
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                    className="transition-all duration-700 ease-out"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-3xl font-extrabold text-slate-900 tabular-nums leading-none">
                    {result.score}
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 mt-1">/ 100</span>
                </div>
              </div>

              <p className={`text-sm font-bold mt-2 ${bandTextClass}`}>
                {isHi ? result.bandLabelHi : result.bandLabelEn}
              </p>

              {result.scoreDelta !== null && (
                <p
                  className={`text-xs font-semibold mt-1 inline-flex items-center gap-1 tabular-nums ${
                    result.scoreDelta > 0
                      ? 'text-emerald-700'
                      : result.scoreDelta < 0
                        ? 'text-rose-700'
                        : 'text-slate-600'
                  }`}
                >
                  {result.scoreDelta > 0 ? (
                    <TrendingUp className="w-3.5 h-3.5" />
                  ) : result.scoreDelta < 0 ? (
                    <TrendingDown className="w-3.5 h-3.5" />
                  ) : null}
                  <span>
                    {result.scoreDelta > 0 ? `+${result.scoreDelta}` : result.scoreDelta}{' '}
                    {isHi ? 'पिछले माह से' : 'vs last month'}
                  </span>
                </p>
              )}

              <p className="text-[11px] text-slate-500 mt-1.5 tabular-nums">
                {isHi ? 'डेटा कवरेज:' : 'Data coverage:'}{' '}
                <strong className="text-slate-700">{result.dataCoveragePercent}%</strong>
              </p>
            </div>

            {/* Category Breakdown Bars */}
            <div className="lg:col-span-8 space-y-3.5">
              <p className="text-xs text-slate-600 leading-relaxed">
                {isHi ? result.deltaExplanationHi : result.deltaExplanationEn}
              </p>

              <div className="space-y-3">
                {result.categories.map((cat) => {
                  const pct =
                    cat.score !== null && cat.maxScore > 0
                      ? Math.round((cat.score / cat.maxScore) * 100)
                      : 0;
                  return (
                    <div key={cat.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-800">
                          {isHi ? cat.labelHi : cat.labelEn}
                        </span>
                        <span className="font-bold text-slate-900 tabular-nums shrink-0">
                          {cat.score !== null ? `${cat.score} / ${cat.maxScore}` : '—'}
                        </span>
                      </div>
                      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{
                            width: `${pct}%`,
                            backgroundColor:
                              pct >= 85 ? '#059669' : pct >= 65 ? '#0f766e' : pct >= 40 ? '#d97706' : '#be123c',
                          }}
                        />
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {isHi ? cat.detailHi : cat.detailEn}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        <p className="mt-5 pt-3.5 border-t border-slate-100 text-[11px] text-slate-500 leading-relaxed">
          {isHi ? result.disclaimerHi : result.disclaimerEn}
        </p>
      </section>

      {/* Bottom Grid: 4-Month Trend + Improvement Checklist */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Monthly Historical Trend */}
        <section className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {isHi ? 'मासिक ZenScore रुझान' : 'Historical Monthly Trend'}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isHi ? 'पिछले 4 कैलेंडर महीने (IST)' : 'Past 4 calendar months (IST)'}
            </p>
          </div>

          {readyTrend.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              {isHi
                ? 'मासिक रुझान पर्याप्त डेटा आने पर दिखाई देगा।'
                : 'Historical trend will appear once monthly records are sufficient.'}
            </p>
          ) : (
            <div className="grid grid-cols-4 gap-2 pt-3 items-end h-36">
              {result.trend.map((pt) => {
                const heightPct = pt.status === 'ready' && pt.score !== null ? Math.max(10, pt.score) : 0;
                return (
                  <div key={pt.monthKey} className="flex flex-col items-center justify-end h-full gap-1.5">
                    <span className="text-[11px] font-bold text-slate-800 tabular-nums">
                      {pt.status === 'ready' && pt.score !== null ? pt.score : '—'}
                    </span>
                    <div className="w-full max-w-[44px] h-20 bg-slate-100 rounded-lg overflow-hidden flex items-end">
                      {pt.status === 'ready' && pt.score !== null ? (
                        <div
                          className="w-full rounded-t-md bg-teal-700 transition-all duration-500"
                          style={{ height: `${heightPct}%` }}
                        />
                      ) : null}
                    </div>
                    <span className="text-[11px] text-slate-500 whitespace-nowrap">{pt.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Actionable Improvement Checklist */}
        <section className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900">
              {isHi ? 'सुधार चेकलिस्ट' : 'Improvement Checklist'}
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {isHi
                ? 'स्कोर सुधारने के लिए केवल वास्तविक रिकॉर्ड पूरे करें या मिलान करें।'
                : 'Complete or reconcile real records to improve operational visibility.'}
            </p>
          </div>

          {result.checklist.length === 0 ? (
            <div className="p-8 text-center space-y-1.5">
              <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto" />
              <p className="text-xs font-bold text-slate-900">
                {result.status === 'ready'
                  ? isHi
                    ? 'कोई खुला सुधार कार्य नहीं'
                    : 'No open improvement items right now'
                  : isHi
                    ? 'पर्याप्त रिकॉर्ड जुड़ने पर सुझाव दिखेंगे'
                    : 'Recommendations appear once sufficient records exist'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {result.checklist.map((item) => (
                <div
                  key={item.id}
                  className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span
                        className={`font-semibold text-[11px] ${
                          item.priority === 'high'
                            ? 'text-rose-700'
                            : item.priority === 'medium'
                              ? 'text-amber-800'
                              : 'text-slate-500'
                        }`}
                      >
                        {item.priority === 'high'
                          ? isHi
                            ? 'उच्च'
                            : 'High'
                          : item.priority === 'medium'
                            ? isHi
                              ? 'मध्यम'
                              : 'Medium'
                            : isHi
                              ? 'सामान्य'
                              : 'Low'}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="font-bold text-slate-900">
                        {isHi ? item.titleHi : item.titleEn}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{isHi ? item.descHi : item.descEn}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate(item.actionPath)}
                    className="text-xs font-semibold text-teal-700 hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 min-h-[34px]"
                  >
                    <span>{isHi ? item.actionLabelHi : item.actionLabelEn}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Calculation Transparency Modal */}
      <AccessibleDialog
        open={showDetailsModal}
        onClose={() => setShowDetailsModal(false)}
        title={isHi ? 'ZenScore गणना पद्धति' : 'ZenScore Calculation Methodology'}
        subtitle={
          isHi
            ? 'पारदर्शी 100-अंक आंतरिक सूत्र (क्रेडिट स्कोर नहीं)'
            : 'Transparent 100-point internal formula (not a credit rating)'
        }
        maxWidthClass="max-w-xl"
      >
        <div className="space-y-4 text-xs text-slate-700">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1">
            <p className="font-bold text-slate-900">
              {isHi ? 'आंतरिक श्रेणी सीमाएँ' : 'Internal Band Thresholds'}
            </p>
            <p className="tabular-nums">
              85–100: <strong>{isHi ? 'उत्कृष्ट' : 'Excellent'}</strong> · 70–84:{' '}
              <strong>{isHi ? 'अच्छा' : 'Good'}</strong> · 50–69:{' '}
              <strong>{isHi ? 'ध्यान आवश्यक' : 'Needs attention'}</strong> · &lt;50:{' '}
              <strong>{isHi ? 'समीक्षा अनुशंसित' : 'Review recommended'}</strong>
            </p>
          </div>

          <div className="space-y-2.5">
            {result.categories.length > 0 ? (
              result.categories.map((cat) => (
                <div key={cat.id} className="p-3 border border-slate-200 rounded-xl space-y-1">
                  <div className="flex justify-between font-bold text-slate-900">
                    <span>{isHi ? cat.labelHi : cat.labelEn}</span>
                    <span className="tabular-nums">{cat.maxScore} pts</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">
                    {isHi ? cat.formulaHi : cat.formulaEn}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-slate-600 leading-relaxed">
                {isHi
                  ? 'वजन: वित्तीय रिकॉर्ड पूर्णता (25), बकाया प्रबंधन (20), खाता मिलान (20), खर्च रिकॉर्ड पूर्णता (15), और डेटा एकरूपता (20)। कम बिक्री या वैध खर्च से कभी अंक नहीं कटते।'
                  : 'Weights: Financial record completeness (25), Receivables management (20), Accounting reconciliation (20), Expense record completeness (15), and Business data consistency (20). Low revenue or legitimate operating expenses never reduce your score.'}
              </p>
            )}
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            {isHi ? result.disclaimerHi : result.disclaimerEn}
          </p>
        </div>
      </AccessibleDialog>
    </div>
  );
};
