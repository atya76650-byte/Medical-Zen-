import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Download, Printer } from 'lucide-react';
import {
  exportMonthlyValueReportCsv,
  type MonthlyValueReport,
} from '../../domain/monthlyValueReport.ts';
import { formatPaise } from '../../domain/rules.ts';

interface MonthlyValueReportPanelProps {
  report: MonthlyValueReport;
  monthKey: string;
  maxMonthKey: string;
  onMonthChange: (monthKey: string) => void;
  pharmacyName?: string | null;
}

export const MonthlyValueReportPanel: React.FC<MonthlyValueReportPanelProps> = ({
  report,
  monthKey,
  maxMonthKey,
  onMonthChange,
  pharmacyName,
}) => {
  const navigate = useNavigate();
  const [locale, setLocale] = useState<'en' | 'hi'>('en');
  const isHi = locale === 'hi';

  const fmt = (paise: number | null) => {
    if (paise === null) return isHi ? 'उपलब्ध नहीं' : 'Unavailable';
    return formatPaise(paise);
  };

  const fmtDelta = (pct: number | null, prev: number | null) => {
    if (pct !== null) return `${pct > 0 ? '+' : ''}${pct}% ${isHi ? 'पिछले माह से' : 'vs prev month'}`;
    if (prev === 0) return isHi ? 'पिछला आधार ₹0' : 'No prior-month baseline';
    return isHi ? 'तुलना उपलब्ध नहीं' : 'Comparison unavailable';
  };

  const handleDownloadCsv = () => {
    const csv = exportMonthlyValueReportCsv(report, locale, pharmacyName);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `medical-zen-monthly-report-${report.monthKey}-${locale}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="space-y-4 print:space-y-3">
      {/* Toolbar (hidden when printing A4 PDF) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="text-xs font-semibold text-slate-700 inline-flex items-center gap-2">
            <span>{isHi ? 'रिपोर्ट माह (IST):' : 'Report Month (IST):'}</span>
            <input
              type="month"
              value={monthKey}
              max={maxMonthKey}
              onChange={(e) => {
                if (e.target.value) onMonthChange(e.target.value);
              }}
              className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-900 min-h-[38px]"
            />
          </label>

          <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setLocale('en')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold min-h-[32px] ${
                locale === 'en' ? 'bg-white text-teal-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => setLocale('hi')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold min-h-[32px] ${
                locale === 'hi' ? 'bg-white text-teal-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              हिंदी
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="px-3.5 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[38px]"
          >
            <Download className="w-3.5 h-3.5 text-teal-700" />
            <span>{isHi ? 'CSV डाउनलोड करें' : 'Download CSV'}</span>
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 min-h-[38px]"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{isHi ? 'A4 प्रिंट / PDF सेव करें' : 'Print / Save A4 PDF'}</span>
          </button>
        </div>
      </div>

      {/* Printable A4 Report Surface */}
      <article className="bg-white rounded-2xl border border-slate-200 print:border-0 p-5 sm:p-8 space-y-6">
        {/* Report Title Header */}
        <header className="border-b border-slate-200 pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-teal-700">
              Medical Zen · ZenShield Monthly Value Report
            </p>
            <h2 className="text-xl font-extrabold text-slate-900 mt-1">
              {pharmacyName || (isHi ? 'फ़ार्मेसी कार्यक्षेत्र' : 'Pharmacy Workspace')}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              {isHi
                ? `अवधि: ${report.monthLabelHi} (तुलना: ${report.previousMonthKey})`
                : `Period: ${report.monthLabelEn} (Compared with ${report.previousMonthLabelEn})`}
            </p>
          </div>
          <p className="text-[11px] text-slate-500 tabular-nums">
            {isHi ? 'रिपोर्ट तिथि:' : 'Generated:'}{' '}
            {new Date(report.generatedAtIso).toLocaleDateString('en-IN', {
              timeZone: 'Asia/Kolkata',
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}
          </p>
        </header>

        {report.hasSyncIssues && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-center gap-2 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
            <span>
              {isHi
                ? 'कुछ डेटा संग्रह पूरी तरह सिंक नहीं हुए। प्रभावित आंकड़े उपलब्ध नहीं दिख रहे हैं।'
                : 'Some datasets were unavailable during sync. Affected entries display Unavailable instead of zero.'}
            </span>
          </div>
        )}

        {/* 1. Honest Separation of Financial Categories */}
        <section className="space-y-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {isHi ? '1. वित्तीय श्रेणियों का स्पष्ट विभाजन' : '1. Separated Financial Summary'}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isHi ? report.honestyStatementHi : report.honestyStatementEn}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/40">
              <p className="text-[11px] font-medium text-slate-500">
                {isHi ? 'वास्तविक वसूली (उधार + डेबिट नोट)' : 'Actual Recovered Amounts'}
              </p>
              <p className="text-lg font-bold text-emerald-800 tabular-nums mt-1">
                {fmt(report.actualRecoveredPaise)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {isHi ? 'उधार वसूली:' : 'Udhaar:'} {fmt(report.customerOutstandingCollectedPaise)}
                <br />
                {isHi ? 'सप्लायर क्रेडिट:' : 'Debit notes:'} {fmt(report.supplierCreditsReconciledPaise)}
              </p>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/40">
              <p className="text-[11px] font-medium text-slate-500">
                {isHi ? 'पुष्टि किए गए नुकसान (राइट-ऑफ)' : 'Confirmed Losses (Write-Offs)'}
              </p>
              <p className="text-lg font-bold text-rose-800 tabular-nums mt-1">
                {fmt(report.confirmedLossesPaise)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {report.writeOffAdjustmentsCount}{' '}
                {isHi ? 'राइट-ऑफ प्रविष्टियाँ' : `write-off adjustment${report.writeOffAdjustmentsCount === 1 ? '' : 's'}`}
              </p>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/40">
              <p className="text-[11px] font-medium text-slate-500">
                {isHi ? 'अनुमानित स्टॉक जोखिम' : 'Estimated Stock Exposure'}
              </p>
              <p className="text-lg font-bold text-amber-900 tabular-nums mt-1">
                {fmt(report.estimatedExposurePaise)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {isHi ? '30 दिन में एक्सपायरी:' : 'Near-expiry ≤30d:'}{' '}
                {fmt(report.nearExpiry30ExposurePaise)}
              </p>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/40">
              <p className="text-[11px] font-medium text-slate-500">
                {isHi ? 'अनुमानित टाली गई लागत' : 'Estimated Avoided Costs'}
              </p>
              <p className="text-sm font-bold text-slate-600 mt-2">
                {isHi ? 'दावा नहीं किया गया' : 'Not claimed'}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                {isHi ? report.avoidedCostsNoteHi : report.avoidedCostsNoteEn}
              </p>
            </div>
          </div>
        </section>

        {/* 2. Opening & Closing Balances + Revenue & Expense Comparison */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
              {isHi ? '2. प्रारंभिक व अंतिम खाते का बैलेंस' : '2. Opening & Closing Ledger Balances'}
            </div>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'प्रारंभिक ग्राहक बकाया (माह की शुरुआत)' : 'Opening Customer Receivables'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {fmt(report.openingReceivablesPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'अंतिम ग्राहक बकाया (लाइव)' : 'Closing Customer Receivables'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {fmt(report.closingReceivablesPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'सप्लायर देय राशि' : 'Closing Supplier Payables'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {fmt(report.closingPayablesPaise)}
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'सप्लायर क्रेडिट बैलेंस' : 'Closing Supplier Credits'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-teal-800">
                    {fmt(report.closingSupplierCreditsPaise)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
              {isHi ? '3. आय व खर्च की मासिक तुलना' : '3. Revenue & Expense Comparison'}
            </div>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'नेट रेवेन्यू (रिटर्न घटाकर)' : 'Net Revenue (after returns)'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <span className="font-semibold tabular-nums text-slate-900 block">
                      {fmt(report.revenuePaise)}
                    </span>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {fmtDelta(report.revenueComparison.percentChange, report.previousRevenuePaise)}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'परिचालन खर्च (सामान्य व्यवसाय लागत)' : 'Operating Expenses (normal cost)'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <span className="font-semibold tabular-nums text-slate-900 block">
                      {fmt(report.operatingExpensesPaise)}
                    </span>
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {fmtDelta(report.expenseComparison.percentChange, report.previousOperatingExpensesPaise)}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 text-slate-600">
                    {isHi ? 'सकल लाभ (सत्यापित लागत वाली बिक्री)' : 'Gross Profit (cost-verified lines)'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                    {report.grossProfitPaise !== null
                      ? formatPaise(report.grossProfitPaise)
                      : isHi
                        ? 'लागत अनुपलब्ध'
                        : 'Cost unavailable'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* 4. Operations & ZenScore Delta */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3 border-t border-slate-100 pt-4">
          <div className="p-3.5 rounded-xl border border-slate-200">
            <p className="text-[11px] text-slate-500">
              {isHi ? 'समायोजित वित्तीय अंतर' : 'Discrepancies Resolved'}
            </p>
            <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
              {report.discrepanciesResolvedCount}
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200">
            <p className="text-[11px] text-slate-500">
              {isHi ? 'पूर्ण प्रशासनिक कार्य' : 'Admin Tasks Completed'}
            </p>
            <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
              {report.adminTasksCompletedCount}
            </p>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200">
            <p className="text-[11px] text-slate-500">
              {isHi ? 'ZenScore बदलाव' : 'ZenScore Change'}
            </p>
            <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
              {report.zenScoreCurrent !== null ? `${report.zenScoreCurrent}/100` : isHi ? 'पर्याप्त डेटा नहीं' : 'Awaiting data'}
            </p>
            {report.zenScoreDelta !== null && (
              <p className="text-[11px] text-slate-500 tabular-nums">
                {report.zenScoreDelta > 0 ? `+${report.zenScoreDelta}` : report.zenScoreDelta}{' '}
                {isHi ? 'पिछले माह से' : 'vs previous month'}
              </p>
            )}
          </div>
        </section>

        {/* Supporting Links (hidden on print) */}
        <footer className="border-t border-slate-100 pt-4 space-y-2 print:hidden">
          <p className="text-xs font-bold text-slate-800">
            {isHi ? 'सहायक रिकॉर्ड खोलें' : 'Verify Supporting Records'}
          </p>
          <div className="flex flex-wrap gap-2">
            {report.supportingLinks.map((lnk) => (
              <button
                key={lnk.path}
                type="button"
                onClick={() => navigate(lnk.path)}
                className="px-3 py-1.5 bg-slate-50 hover:bg-teal-50 border border-slate-200 hover:border-teal-200 rounded-lg text-xs font-medium text-teal-800 inline-flex items-center gap-1"
              >
                <span>{isHi ? lnk.labelHi : lnk.labelEn}</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            ))}
          </div>
        </footer>
      </article>
    </div>
  );
};
