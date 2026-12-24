import React, { useMemo, useState } from 'react';
import type { ZenShieldTrendPoint } from '../../domain/zenshield.ts';
import { formatPaise } from '../../domain/rules.ts';

interface SeriesConfig {
  key: 'revenuePaise' | 'cashCollectedPaise' | 'operatingExpensesPaise';
  label: string;
  color: string;
}

interface ZenShieldTrendChartProps {
  title: string;
  subtitle: string;
  data: ZenShieldTrendPoint[];
  series: SeriesConfig[];
  unavailable?: boolean;
  emptyLabel: string;
}

function formatCompactInr(paise: number): string {
  const rupees = Math.abs(paise) / 100;
  const sign = paise < 0 ? '-' : '';
  if (rupees >= 10_000_000) return `${sign}₹${(rupees / 10_000_000).toFixed(1)}Cr`;
  if (rupees >= 100_000) return `${sign}₹${(rupees / 100_000).toFixed(1)}L`;
  if (rupees >= 1_000) return `${sign}₹${(rupees / 1_000).toFixed(rupees >= 10_000 ? 0 : 1)}k`;
  return `${sign}₹${Math.round(rupees)}`;
}

export const ZenShieldTrendChart: React.FC<ZenShieldTrendChartProps> = ({
  title,
  subtitle,
  data,
  series,
  unavailable = false,
  emptyLabel,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const hasData = useMemo(
    () =>
      data.some((pt) =>
        series.some((s) => Math.abs(Number(pt[s.key] || 0)) > 0)
      ),
    [data, series]
  );

  const { maxAbs, minVal } = useMemo(() => {
    let max = 0;
    let min = 0;
    for (const pt of data) {
      for (const s of series) {
        const val = Number(pt[s.key] || 0);
        if (val > max) max = val;
        if (val < min) min = val;
      }
    }
    if (max === 0 && min === 0) return { maxAbs: 10000, minVal: 0 };
    return { maxAbs: Math.max(max, Math.abs(min), 1), minVal: min };
  }, [data, series]);

  const width = 640;
  const height = 220;
  const padLeft = 56;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 34;
  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const hasNegative = minVal < 0;
  const rangeMax = Math.max(maxAbs, 1);
  const rangeMin = hasNegative ? -rangeMax : 0;
  const totalRange = rangeMax - rangeMin;
  const yZero = padTop + ((rangeMax - 0) / totalRange) * chartH;

  const xStep = data.length > 0 ? chartW / data.length : chartW;
  const groupW = Math.min(xStep * 0.72, 34);
  const barW = Math.max(3, (groupW - (series.length - 1) * 2) / Math.max(series.length, 1));
  const labelStride = Math.max(1, Math.ceil(data.length / 7));

  const yTicks = hasNegative ? [rangeMax, 0, rangeMin] : [rangeMax, Math.round(rangeMax / 2), 0];

  const activePoint = hoveredIdx !== null && data[hoveredIdx] ? data[hoveredIdx] : null;

  return (
    <section className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 flex flex-col gap-3 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-600 shrink-0">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                aria-hidden="true"
                className="w-2.5 h-2.5 rounded-xs shrink-0"
                style={{ backgroundColor: s.color }}
              />
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      </div>

      {unavailable ? (
        <div className="h-[200px] rounded-xl bg-rose-50/60 border border-rose-200 flex items-center justify-center px-4 text-center text-xs text-rose-800">
          Chart unavailable until the underlying records load successfully.
        </div>
      ) : !hasData ? (
        <div className="h-[200px] rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-center px-4 text-center text-xs text-slate-500">
          {emptyLabel}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="relative w-full overflow-x-auto no-scrollbar">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label={`${title}. ${subtitle}`}
              className="w-full h-[200px] sm:h-[220px] min-w-[320px] block"
              onMouseLeave={() => setHoveredIdx(null)}
            >
              {/* Horizontal gridlines */}
              {yTicks.map((val, idx) => {
                const y = padTop + ((rangeMax - val) / totalRange) * chartH;
                return (
                  <g key={idx}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={width - padRight}
                      y2={y}
                      stroke={val === 0 ? '#cbd5e1' : '#e2e8f0'}
                      strokeWidth={val === 0 ? 1.2 : 1}
                      strokeDasharray={val === 0 ? undefined : '3 3'}
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 4}
                      textAnchor="end"
                      className="fill-slate-500 text-[10px] font-mono"
                    >
                      {formatCompactInr(val)}
                    </text>
                  </g>
                );
              })}

              {/* Bars */}
              {data.map((pt, idx) => {
                const cx = padLeft + idx * xStep + xStep / 2;
                const groupLeft = cx - groupW / 2;
                const isHovered = hoveredIdx === idx;
                return (
                  <g
                    key={pt.key}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onClick={() => setHoveredIdx(hoveredIdx === idx ? null : idx)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={padLeft + idx * xStep}
                      y={padTop}
                      width={xStep}
                      height={chartH}
                      fill={isHovered ? '#f1f5f9' : 'transparent'}
                      rx={4}
                    />
                    {series.map((s, sIdx) => {
                      const val = Number(pt[s.key] || 0);
                      const yVal = padTop + ((rangeMax - val) / totalRange) * chartH;
                      const barY = Math.min(yVal, yZero);
                      const barH = Math.max(Math.abs(yZero - yVal), val !== 0 ? 2 : 0);
                      const x = groupLeft + sIdx * (barW + 2);
                      return (
                        <rect
                          key={s.key}
                          x={x}
                          y={barY}
                          width={barW}
                          height={barH}
                          rx={2}
                          fill={val < 0 ? '#be123c' : s.color}
                          opacity={hoveredIdx === null || isHovered ? 0.92 : 0.45}
                        />
                      );
                    })}
                    {(idx % labelStride === 0 || idx === data.length - 1) && (
                      <text
                        x={cx}
                        y={height - 10}
                        textAnchor="middle"
                        className="fill-slate-500 text-[10px] font-mono"
                      >
                        {pt.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          <div
            aria-live="polite"
            className="min-h-[28px] px-3 py-1.5 rounded-lg bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600"
          >
            {activePoint ? (
              <>
                <span className="font-semibold text-slate-900">{activePoint.label} (IST)</span>
                <div className="flex flex-wrap items-center gap-3 tabular-nums font-mono">
                  {series.map((s) => (
                    <span key={s.key}>
                      <span className="text-slate-500 font-sans mr-1">{s.label}:</span>
                      <span className="font-semibold text-slate-900">
                        {formatPaise(Number(activePoint[s.key] || 0))}
                      </span>
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <span className="text-slate-500">
                Hover or tap any bar to inspect exact INR values for that period (Asia/Kolkata).
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
