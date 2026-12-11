import React, { useMemo, useState } from 'react';
import { useUiStore } from '../../store/ui';

export interface SplinePoint {
  readonly label: string;
  readonly outbound: number;
  readonly inbound: number;
}

export interface V4SplineChartProps {
  readonly points: readonly SplinePoint[];
  readonly primaryLabel?: string;
  readonly secondaryLabel?: string;
  readonly height?: number;
}

function buildSmoothPath(pts: ReadonlyArray<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const cx = (p0.x + p1.x) / 2;
    d += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
  }
  return d;
}

export const V4SplineChart: React.FC<V4SplineChartProps> = ({
  points,
  primaryLabel = 'Outbound',
  secondaryLabel = 'Inbound',
  height = 246,
}) => {
  const themeMode = useUiStore((s) => s.themeMode);
  const [selectedIdx, setSelectedIdx] = useState<number>(() => Math.max(0, points.length - 2));

  const isDark = themeMode === 'dark';
  const safePoints = useMemo(
    () =>
      points.length > 0
        ? points
        : [{ label: '—', outbound: 0, inbound: 0 }],
    [points]
  );

  const activeIdx = Math.min(selectedIdx, safePoints.length - 1);
  const W = 720;
  const H = 240;
  const padL = 46;
  const padR = 26;
  const padT = 44;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = useMemo(() => {
    const rawMax = Math.max(
      10,
      ...safePoints.map((p) => Math.max(p.outbound, p.inbound))
    );
    const mag = Math.pow(10, Math.floor(Math.log10(rawMax)));
    return Math.ceil(rawMax / mag) * mag;
  }, [safePoints]);

  const stepX = safePoints.length > 1 ? plotW / (safePoints.length - 1) : 0;

  const outPts = safePoints.map((p, i) => ({
    ...p,
    x: safePoints.length > 1 ? padL + i * stepX : padL + plotW / 2,
    y: padT + plotH * (1 - p.outbound / maxVal),
  }));

  const inPts = safePoints.map((p, i) => ({
    x: safePoints.length > 1 ? padL + i * stepX : padL + plotW / 2,
    y: padT + plotH * (1 - p.inbound / maxVal),
  }));

  const pathOut = buildSmoothPath(outPts);
  const areaOut =
    outPts.length > 1
      ? `${pathOut} L ${outPts[outPts.length - 1].x} ${padT + plotH} L ${outPts[0].x} ${padT + plotH} Z`
      : '';
  const pathIn = buildSmoothPath(inPts);

  const sel = outPts[activeIdx];
  const tipW = 136;
  const tipX = Math.max(padL + tipW / 2, Math.min(W - padR - tipW / 2, sel.x));
  const tipY = Math.max(4, sel.y - 54);

  const yTicks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div style={{ width: '100%', height }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        height="100%"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`${primaryLabel} vs ${secondaryLabel}`}
      >
        <defs>
          <linearGradient id="v4LineStroke" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--chart-2)" />
            <stop offset="55%" stopColor="var(--chart-1)" />
            <stop offset="100%" stopColor="var(--chart-2)" />
          </linearGradient>
          <linearGradient id="v4AreaFill" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={isDark ? 0.28 : 0.16} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0" />
          </linearGradient>
          <filter id="v4NeonGlow" x="-10%" y="-20%" width="120%" height="140%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {yTicks.map((ratio) => {
          const y = padT + plotH * (1 - ratio);
          const v = Math.round(maxVal * ratio);
          return (
            <g key={ratio}>
              <line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <text
                x={padL - 10}
                y={y + 4}
                textAnchor="end"
                fill="var(--text-secondary)"
                fontSize="11"
                fontWeight="500"
              >
                {v.toLocaleString()}
              </text>
            </g>
          );
        })}

        {outPts.map((p, idx) => {
          // Avoid crowded x labels on 30-day series
          const step = outPts.length > 12 ? Math.ceil(outPts.length / 8) : 1;
          if (idx % step !== 0 && idx !== outPts.length - 1) return null;
          return (
            <text
              key={`${p.label}-${idx}`}
              x={p.x}
              y={H - 6}
              textAnchor="middle"
              fill="var(--text-secondary)"
              fontSize="11"
              fontWeight="500"
            >
              {p.label}
            </text>
          );
        })}

        {areaOut && <path d={areaOut} fill="url(#v4AreaFill)" />}
        {pathIn && (
          <path
            d={pathIn}
            fill="none"
            stroke="var(--chart-3)"
            strokeWidth="2"
            strokeDasharray="4 4"
          />
        )}
        {pathOut && (
          <path
            d={pathOut}
            fill="none"
            stroke="url(#v4LineStroke)"
            strokeWidth="3.2"
            strokeLinecap="round"
            filter={isDark ? 'url(#v4NeonGlow)' : undefined}
          />
        )}

        <line
          x1={sel.x}
          y1={sel.y}
          x2={sel.x}
          y2={padT + plotH}
          stroke="var(--chart-1)"
          strokeWidth="1.3"
          strokeDasharray="4 4"
          opacity="0.55"
        />

        {outPts.map((p, idx) => (
          <g
            key={`${p.label}-dot-${idx}`}
            style={{ cursor: 'pointer' }}
            onClick={() => setSelectedIdx(idx)}
            onMouseEnter={() => setSelectedIdx(idx)}
          >
            <circle cx={p.x} cy={p.y} r="14" fill="transparent" />
            <circle
              cx={p.x}
              cy={p.y}
              r={idx === activeIdx ? 6 : 4.2}
              fill="var(--bg-card)"
              stroke="var(--chart-1)"
              strokeWidth={idx === activeIdx ? 3 : 2.2}
            />
          </g>
        ))}

        <g transform={`translate(${tipX - tipW / 2}, ${tipY})`}>
          <rect width={tipW} height="42" rx="12" fill="var(--tooltip-bg)" />
          <text
            x={tipW / 2}
            y="16"
            textAnchor="middle"
            fill="var(--tooltip-text)"
            fontSize="10"
            opacity="0.72"
          >
            {sel.label} · {secondaryLabel} {sel.inbound.toLocaleString()}
          </text>
          <text
            x={tipW / 2}
            y="33"
            textAnchor="middle"
            fill="var(--tooltip-text)"
            fontSize="12.5"
            fontWeight="700"
          >
            {primaryLabel} {sel.outbound.toLocaleString()}
          </text>
        </g>
      </svg>
    </div>
  );
};

export interface DonutSegment {
  readonly label: string;
  readonly value: number;
  readonly color: string;
}

export interface V4DonutChartProps {
  readonly percent: number;
  readonly centerLabel: string;
  readonly segments: readonly DonutSegment[];
}

export const V4DonutChart: React.FC<V4DonutChartProps> = ({
  percent,
  centerLabel,
  segments,
}) => {
  const radius = 72;
  const circ = 2 * Math.PI * radius;
  const total = Math.max(1, segments.reduce((sum, s) => sum + Math.max(0, s.value), 0));
  const gap = 14;

  const computed = segments.reduce<Array<DonutSegment & { drawLen: number; offset: number }>>(
    (acc, seg) => {
      const rawLen = (Math.max(0, seg.value) / total) * circ;
      const drawLen = Math.max(0, rawLen - gap);
      const prev = acc[acc.length - 1];
      const currentOffset = prev ? prev.offset + (Math.max(0, prev.value) / total) * circ : 0;
      acc.push({ ...seg, drawLen, offset: currentOffset });
      return acc;
    },
    []
  );

  return (
    <div className="flex flex-col items-center justify-center gap-5 pt-1">
      <div className="relative flex h-[192px] w-[192px] items-center justify-center">
        <svg viewBox="0 0 200 200" width="192" height="192" role="img" aria-label={`${percent}% ${centerLabel}`}>
          <circle
            cx="100"
            cy="100"
            r={radius}
            fill="none"
            stroke="var(--chart-track)"
            strokeWidth="20"
          />
          {computed.map((seg) =>
            seg.drawLen > 0 ? (
              <circle
                key={seg.label}
                cx="100"
                cy="100"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth="20"
                strokeLinecap="round"
                strokeDasharray={`${seg.drawLen} ${circ}`}
                strokeDashoffset={-seg.offset}
                transform="rotate(-90 100 100)"
              />
            ) : null
          )}
        </svg>
        <div className="pointer-events-none absolute text-center">
          <div className="tabular-nums text-[28px] font-bold leading-none text-v4-heading">
            {Number.isFinite(percent) ? `${percent.toFixed(0)}%` : '0%'}
          </div>
          <div className="mt-1.5 text-[12px] text-v4-muted">{centerLabel}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-4">
        {segments.map((seg) => (
          <span
            key={seg.label}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-v4-muted"
          >
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: seg.color }}
            />
            <span>{seg.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
};

export interface V4MiniRingProps {
  readonly percent: number;
  readonly label: string;
  readonly color?: string;
}

export const V4MiniRing: React.FC<V4MiniRingProps> = ({
  percent,
  label,
  color = 'var(--primary)',
}) => {
  const clamped = Math.max(0, Math.min(100, percent));
  const circ = 2 * Math.PI * 26;

  return (
    <div
      className="flex flex-col items-center gap-2 rounded-[18px] px-3 py-3.5"
      style={{ backgroundColor: 'var(--bg-elevated)' }}
    >
      <svg width="64" height="64" viewBox="0 0 64 64" role="img" aria-label={`${clamped}% ${label}`}>
        <circle cx="32" cy="32" r="26" fill="none" stroke="var(--chart-track)" strokeWidth="6" />
        <circle
          cx="32"
          cy="32"
          r="26"
          fill="none"
          stroke={color}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${(clamped / 100) * circ} ${circ}`}
          transform="rotate(-90 32 32)"
        />
        <text
          x="32"
          y="36"
          textAnchor="middle"
          fill="var(--text-heading)"
          fontSize="13"
          fontWeight="700"
        >
          {Math.round(clamped)}%
        </text>
      </svg>
      <span className="text-[11.5px] font-semibold text-v4-muted text-center">{label}</span>
    </div>
  );
};

export interface V4BarChartProps {
  readonly items: ReadonlyArray<{ label: string; value: number; display?: string }>;
  readonly highlightIndex?: number;
}

export const V4BarChart: React.FC<V4BarChartProps> = ({ items, highlightIndex }) => {
  const max = Math.max(1, ...items.map((i) => i.value));
  const hiIdx =
    highlightIndex ??
    items.reduce((best, cur, idx, arr) => (cur.value > arr[best].value ? idx : best), 0);

  return (
    <div className="flex items-end gap-2">
      {items.map((item, idx) => {
        const isHi = idx === hiIdx;
        const pct = Math.max(10, Math.round((item.value / max) * 100));
        return (
          <div key={item.label} className="flex flex-1 flex-col items-center gap-1.5">
            <div className="flex h-5 items-center">
              {isHi && (
                <span
                  className="tabular-nums rounded-full px-2 py-0.5 text-[10px] font-bold text-white"
                  style={{ backgroundColor: 'var(--primary)' }}
                >
                  {item.display ?? item.value}
                </span>
              )}
            </div>
            <div
              className="flex h-24 w-3.5 items-end overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div
                className="w-full rounded-full transition-all"
                style={{
                  height: `${pct}%`,
                  backgroundColor: isHi ? 'var(--primary)' : 'var(--chart-3)',
                }}
              />
            </div>
            <span className="text-[10.5px] font-medium text-v4-muted">{item.label}</span>
          </div>
        );
      })}
    </div>
  );
};
