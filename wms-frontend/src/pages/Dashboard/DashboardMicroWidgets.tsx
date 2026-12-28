import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { V4StatusPill, type V4Tone } from '../../components/v4';
import { useI18n } from '../../i18n';

/** Inline SVG arrow-up-right (↗) icon without external dependency or emoji. */
export const ArrowUpRightIcon: React.FC<{ size?: number; className?: string }> = ({
  size = 14,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M5 11L11 5" />
    <path d="M6 5h5v5" />
  </svg>
);

/**
 * 180ms requestAnimationFrame ease-out numeric tween with tabular-nums stability.
 * Set `instant` during pointer scrubbing so KPI hover feedback stays zero-latency.
 */
export const AnimatedNumber: React.FC<{
  value: number | null | undefined;
  instant?: boolean;
  suffix?: string;
  className?: string;
}> = ({ value, instant = false, suffix = '', className = '' }) => {
  const [display, setDisplay] = useState<number>(value ?? 0);
  const fromRef = useRef<number>(value ?? 0);

  useEffect(() => {
    if (value == null) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;
    if (instant || reduced || fromRef.current === value) {
      fromRef.current = value;
      rafId = requestAnimationFrame(() => setDisplay(value));
      return () => cancelAnimationFrame(rafId);
    }

    const startVal = fromRef.current;
    const diff = value - startVal;
    const duration = 180;
    const startTs = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTs) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(startVal + diff * eased);
      setDisplay(next);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        fromRef.current = value;
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      fromRef.current = value;
    };
  }, [value, instant]);

  if (value == null) return <span className={`tabular-nums ${className}`}>—</span>;
  return (
    <span className={`tabular-nums ${className}`}>
      {display.toLocaleString()}
      {suffix}
    </span>
  );
};

/** V4 pill-shaped sliding segmented control with 160ms spring-like ease indicator. */
export interface SlidingSegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number;
}

export function SlidingSegmented<T extends string>({
  value,
  onChange,
  options,
  size = 'sm',
}: {
  value: T;
  onChange: (next: T) => void;
  options: readonly SlidingSegmentedOption<T>[];
  size?: 'sm' | 'md';
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pill, setPill] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = () => {
    const activeBtn = btnRefs.current[value];
    if (!activeBtn) return;
    setPill({
      left: activeBtn.offsetLeft,
      width: activeBtn.offsetWidth,
      ready: true,
    });
  };

  useLayoutEffect(() => {
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, options.length, options.map((o) => `${o.label}:${o.count ?? ''}`).join('|')]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const padCls = size === 'sm' ? 'h-7 px-3 text-[11.5px]' : 'h-8 px-3.5 text-[12px]';

  return (
    <div
      ref={containerRef}
      className="relative inline-flex items-center rounded-full p-[3px] border select-none"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {pill.ready && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-[3px] bottom-[3px] rounded-full"
          style={{
            left: 0,
            width: pill.width,
            transform: `translate3d(${pill.left}px, 0, 0)`,
            backgroundColor: 'var(--bg-card)',
            border: '1px solid var(--card-border)',
            boxShadow: 'var(--row-shadow)',
            transition:
              'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), width 160ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              btnRefs.current[opt.value] = node;
            }}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`relative z-10 inline-flex items-center gap-1.5 rounded-full border-0 bg-transparent font-semibold cursor-pointer transition-colors duration-120 ${padCls}`}
            style={{
              color: active ? 'var(--primary)' : 'var(--text-secondary)',
            }}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span
                className="tabular-nums text-[10.5px] font-bold"
                style={{ opacity: active ? 0.9 : 0.6 }}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Compact semantic trend delta badge (e.g. "+14%" green, "-6%" red, "Flat" neutral). */
export const DeltaPill: React.FC<{ current: number; previous: number }> = ({
  current,
  previous,
}) => {
  const { tr } = useI18n();
  if (previous <= 0 && current <= 0) {
    return (
      <span
        className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
      >
        {tr('Flat', '持平')}
      </span>
    );
  }
  if (previous <= 0 && current > 0) {
    return (
      <span
        className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
        style={{ backgroundColor: 'var(--status-green-bg)', color: 'var(--status-green)' }}
      >
        +{current}
      </span>
    );
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) {
    return (
      <span
        className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
        style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
      >
        0%
      </span>
    );
  }
  const positive = pct > 0;
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums"
      style={{
        backgroundColor: positive ? 'var(--status-green-bg)' : 'var(--status-red-bg)',
        color: positive ? 'var(--status-green)' : 'var(--status-red)',
      }}
    >
      {positive ? `+${pct}%` : `${pct}%`}
    </span>
  );
};

/** Interactive V4 SVG sparkline using --chart-1 / --primary-glow that scrubs parent KPI on hover. */
export const MiniSparkline: React.FC<{
  values: readonly number[];
  hoveredIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
  strokeColor?: string;
  height?: number;
}> = ({ values, hoveredIdx, onHoverIdx, strokeColor = 'var(--chart-1)', height = 42 }) => {
  const safe = values.length > 1 ? values : [0, values[0] ?? 0];
  const W = 180;
  const H = height;
  const padX = 6;
  const padY = 5;
  const max = Math.max(1, ...safe);
  const stepX = (W - padX * 2) / (safe.length - 1);

  const pts = safe.map((v, i) => ({
    x: padX + i * stepX,
    y: H - padY - (v / max) * (H - padY * 2),
  }));

  let line = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const cx = (pts[i].x + pts[i + 1].x) / 2;
    line += ` C ${cx} ${pts[i].y}, ${cx} ${pts[i + 1].y}, ${pts[i + 1].x} ${pts[i + 1].y}`;
  }
  const area = `${line} L ${pts[pts.length - 1].x} ${H} L ${pts[0].x} ${H} Z`;
  const focusIdx = hoveredIdx !== null ? Math.min(hoveredIdx, pts.length - 1) : pts.length - 1;
  const focusPt = pts[focusIdx];
  const hitW = W / pts.length;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full overflow-visible"
      style={{ height }}
      onMouseLeave={() => onHoverIdx(null)}
      role="img"
      aria-label="7-day trend sparkline"
    >
      <defs>
        <linearGradient id="dashMiniSparkFillV47" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.24" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#dashMiniSparkFillV47)" />
      <path
        d={line}
        fill="none"
        stroke={strokeColor}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {hoveredIdx !== null && (
        <line
          x1={focusPt.x}
          y1={2}
          x2={focusPt.x}
          y2={H}
          stroke="var(--chart-2)"
          strokeWidth="1.1"
          strokeDasharray="2 2"
        />
      )}
      <circle
        cx={focusPt.x}
        cy={focusPt.y}
        r={hoveredIdx !== null ? 4.4 : 3.2}
        fill="var(--bg-card)"
        stroke={strokeColor}
        strokeWidth="2.4"
        style={{
          filter: hoveredIdx !== null ? 'drop-shadow(0 0 6px var(--primary-glow))' : undefined,
          transition: 'cx 120ms ease, cy 120ms ease, r 120ms ease',
        }}
      />
      {pts.map((p, idx) => (
        <rect
          key={idx}
          x={Math.max(0, p.x - hitW / 2)}
          y={0}
          width={hitW}
          height={H}
          fill="transparent"
          style={{ cursor: 'crosshair' }}
          onMouseEnter={() => onHoverIdx(idx)}
        />
      ))}
    </svg>
  );
};

/** Interactive 7-bar V4 mini bar chart using --chart-1 (active) & --chart-3 (inactive). */
export const MiniBarSpark: React.FC<{
  values: readonly number[];
  hoveredIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
  height?: number;
}> = ({ values, hoveredIdx, onHoverIdx, height = 42 }) => {
  const safe = values.length > 0 ? values.slice(-10) : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(1, ...safe);
  const W = 180;
  const H = height;
  const gap = 5;
  const slotW = W / safe.length;
  const barW = Math.max(8, (W - gap * (safe.length - 1)) / safe.length);

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full"
      style={{ height }}
      onMouseLeave={() => onHoverIdx(null)}
      role="img"
      aria-label="7-day volume bars"
    >
      {safe.map((v, i) => {
        const isFocus = hoveredIdx !== null ? i === hoveredIdx : i === safe.length - 1;
        const barH = Math.max(4, (v / max) * (H - 4));
        const x = i * (barW + gap);
        const y = H - barH;
        return (
          <g
            key={i}
            style={{ cursor: 'crosshair' }}
            onMouseEnter={() => onHoverIdx(i)}
          >
            <rect x={i * slotW} y={0} width={slotW} height={H} fill="transparent" />
            <rect
              x={x}
              y={y}
              width={barW}
              height={barH}
              rx="3.5"
              fill={isFocus ? 'var(--chart-1)' : 'var(--chart-3)'}
              opacity={isFocus ? 1 : hoveredIdx !== null ? 0.5 : 0.85}
              style={{
                filter: isFocus && hoveredIdx !== null ? 'drop-shadow(0 0 6px var(--primary-glow))' : undefined,
                transition: 'fill 120ms ease, opacity 120ms ease, height 150ms ease, y 150ms ease',
              }}
            />
          </g>
        );
      })}
    </svg>
  );
};

export type CapacityBucket = 'occupied' | 'reserved' | 'empty';

/** Interactive 4x10 V4 waffle grid (--chart-1 occupied / --chart-2 reserved / --chart-track empty). */
export const MiniWaffleGrid: React.FC<{
  occupied: number;
  reserved: number;
  empty: number;
  total: number;
  activeBucket: CapacityBucket | null;
  onHoverBucket: (bucket: CapacityBucket | null) => void;
}> = ({ occupied, reserved, empty, total, activeBucket, onHoverBucket }) => {
  const { tr } = useI18n();
  const cols = 10;
  const rows = 4;
  const cells = cols * rows;
  const denom = Math.max(1, total);
  const occCells = Math.min(cells, Math.round((occupied / denom) * cells));
  const resCells = Math.min(cells - occCells, Math.round((reserved / denom) * cells));

  const bucketInfo: Record<CapacityBucket, { label: string; count: number; pct: number }> = {
    occupied: {
      label: tr('Occupied', '已占用'),
      count: occupied,
      pct: Math.round((occupied / denom) * 100),
    },
    reserved: {
      label: tr('Reserved', '预留'),
      count: reserved,
      pct: Math.round((reserved / denom) * 100),
    },
    empty: {
      label: tr('Available', '空闲'),
      count: empty,
      pct: Math.round((empty / denom) * 100),
    },
  };

  return (
    <div className="relative" onMouseLeave={() => onHoverBucket(null)}>
      {activeBucket && (
        <div
          className="pointer-events-none absolute -top-8 right-0 z-20 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold tabular-nums whitespace-nowrap"
          style={{
            backgroundColor: 'var(--tooltip-bg)',
            color: 'var(--tooltip-text)',
            boxShadow: 'var(--popover-shadow)',
          }}
        >
          {bucketInfo[activeBucket].label}: {bucketInfo[activeBucket].count} ({bucketInfo[activeBucket].pct}%)
        </div>
      )}
      <div
        className="grid gap-[4px]"
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: cells }, (_, idx) => {
          const bucket: CapacityBucket =
            idx < occCells ? 'occupied' : idx < occCells + resCells ? 'reserved' : 'empty';
          const bg =
            bucket === 'occupied'
              ? 'var(--chart-1)'
              : bucket === 'reserved'
                ? 'var(--chart-2)'
                : 'var(--chart-track)';
          const highlighted = activeBucket === null || activeBucket === bucket;
          const opacity = highlighted ? 1 : 0.25;

          return (
            <span
              key={idx}
              onMouseEnter={() => onHoverBucket(bucket)}
              className="block h-[8px] rounded-[2.5px] cursor-crosshair"
              style={{
                backgroundColor: bg,
                opacity,
                transform: activeBucket === bucket ? 'scale(1.09)' : 'scale(1)',
                boxShadow:
                  activeBucket === bucket && bucket === 'occupied'
                    ? '0 0 6px var(--primary-glow)'
                    : undefined,
                transition: 'opacity 120ms ease, transform 120ms ease',
              }}
            />
          );
        })}
      </div>
    </div>
  );
};

/** Interactive V4 segmented bar with dark tooltip bubble on hover. */
export const MiniSegmentedBar: React.FC<{
  segments: ReadonlyArray<{ key: string; label: string; value: number; color: string }>;
}> = ({ segments }) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const total = Math.max(
    1,
    segments.reduce((sum, s) => sum + Math.max(0, s.value), 0),
  );
  const activeSeg = segments.find((s) => s.key === hoveredKey);

  return (
    <div className="relative" onMouseLeave={() => setHoveredKey(null)}>
      {activeSeg && (
        <div
          className="pointer-events-none absolute -top-8 right-0 z-20 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold tabular-nums whitespace-nowrap"
          style={{
            backgroundColor: 'var(--tooltip-bg)',
            color: 'var(--tooltip-text)',
            boxShadow: 'var(--popover-shadow)',
          }}
        >
          {activeSeg.label}: {activeSeg.value.toLocaleString()} ({Math.round((activeSeg.value / total) * 100)}%)
        </div>
      )}
      <div
        className="flex h-[9px] w-full overflow-hidden rounded-full gap-[2px]"
        style={{ backgroundColor: 'var(--chart-track)' }}
      >
        {segments.map((seg) => {
          const pct = (Math.max(0, seg.value) / total) * 100;
          if (pct <= 0) return null;
          const dimmed = hoveredKey !== null && hoveredKey !== seg.key;
          return (
            <span
              key={seg.key}
              onMouseEnter={() => setHoveredKey(seg.key)}
              className="h-full rounded-full cursor-crosshair"
              style={{
                width: `${pct}%`,
                backgroundColor: seg.color,
                opacity: dimmed ? 0.35 : 0.96,
                transition: 'width 180ms ease, opacity 120ms ease',
              }}
            />
          );
        })}
      </div>
    </div>
  );
};

export interface BreakdownSlice {
  readonly label: string;
  readonly qty: number;
  readonly pct: number;
}

export interface ComboDayPoint {
  readonly label: string;
  readonly outbound: number;
  readonly inbound: number;
  readonly breakdown?: readonly BreakdownSlice[];
}

/**
 * V4.6 Magnetic Bar + Line Combo Chart strictly aligned with Cherry WMS V4 Dual Theme:
 * - Light: Deep Navy #122E8A (--chart-1) / Medium Indigo #5C73C4 (--chart-2) / Soft Slate #B7C2E6 (--chart-3)
 * - Dark:  Cherry Pink #E6397C (--chart-1) / Rose #F08AB0 (--chart-2) / Plum #6B2A44 (--chart-3)
 * - Tooltip hidden until hover or click-pin, styled with --tooltip-bg / --tooltip-text / --popover-shadow.
 * - 120ms cubic-bezier(0.22, 1, 0.36, 1) magnetic crosshair & popover glide + Top-4 breakdown bars.
 */
export const ThroughputComboChart: React.FC<{
  points: readonly ComboDayPoint[];
  outboundLabel: string;
  inboundLabel: string;
  breakdownDimension?: 'customer' | 'carrier';
  pinnedDateLabel: string | null;
  onTogglePinDate: (dateLabel: string | null) => void;
  height?: number;
}> = ({
  points,
  outboundLabel,
  inboundLabel,
  breakdownDimension = 'customer',
  pinnedDateLabel,
  onTogglePinDate,
  height = 264,
}) => {
  const { tr } = useI18n();
  const safePoints = useMemo(
    () => (points.length > 0 ? points : [{ label: '—', outbound: 0, inbound: 0, breakdown: [] }]),
    [points],
  );
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [seriesMode, setSeriesMode] = useState<'all' | 'outbound' | 'inbound'>('all');
  const wrapRef = useRef<HTMLDivElement>(null);
  const [wrapWidth, setWrapWidth] = useState<number>(740);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 0) setWrapWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pinnedIdx = useMemo(() => {
    if (!pinnedDateLabel) return null;
    const found = safePoints.findIndex((p) => p.label === pinnedDateLabel);
    return found >= 0 ? found : null;
  }, [safePoints, pinnedDateLabel]);

  const activeIdx = hoveredIdx ?? pinnedIdx;
  const showOverlay = activeIdx !== null;
  const selIdx = activeIdx ?? safePoints.length - 1;

  const W = 740;
  const H = 256;
  const padL = 44;
  const padR = 20;
  const padT = 22;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = useMemo(() => {
    const raw = Math.max(
      10,
      ...safePoints.map((p) => {
        if (seriesMode === 'outbound') return p.outbound;
        if (seriesMode === 'inbound') return p.inbound;
        return Math.max(p.outbound, p.inbound);
      }),
    );
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    return Math.ceil(raw / mag) * mag;
  }, [safePoints, seriesMode]);

  const slotW = plotW / safePoints.length;
  const barW = Math.min(28, Math.max(6, slotW * 0.56));

  const coords = safePoints.map((p, i) => {
    const cx = padL + slotW * i + slotW / 2;
    const outH = (p.outbound / maxVal) * plotH;
    const outY = padT + plotH - outH;
    const inY = padT + plotH - (p.inbound / maxVal) * plotH;
    return { ...p, cx, outH, outY, inY };
  });

  const inboundPath = useMemo(() => {
    if (coords.length === 0) return '';
    let d = `M ${coords[0].cx} ${coords[0].inY}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const midX = (coords[i].cx + coords[i + 1].cx) / 2;
      d += ` C ${midX} ${coords[i].inY}, ${midX} ${coords[i + 1].inY}, ${coords[i + 1].cx} ${coords[i + 1].inY}`;
    }
    return d;
  }, [coords]);

  const sel = coords[Math.min(selIdx, coords.length - 1)];
  const prev = selIdx > 0 ? coords[selIdx - 1] : null;
  const outDelta = prev ? sel.outbound - prev.outbound : 0;
  const inDelta = prev ? sel.inbound - prev.inbound : 0;
  const breakdown = sel.breakdown ?? [];

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const tipWidth = 240;
  const selPxX = (sel.cx / W) * wrapWidth;
  const rawTipLeft =
    selPxX + 18 + tipWidth > wrapWidth
      ? Math.max(8, selPxX - tipWidth - 18)
      : Math.max(8, selPxX + 18);

  const toggleSeries = (target: 'outbound' | 'inbound') => {
    setSeriesMode((cur) => (cur === target ? 'all' : target));
  };

  return (
    <div className="relative select-none" style={{ width: '100%' }}>
      {/* Interactive Legend + Pin Hint */}
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => toggleSeries('outbound')}
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer transition-all duration-120"
            style={{
              borderColor:
                seriesMode === 'outbound' ? 'var(--primary)' : 'var(--border-subtle)',
              backgroundColor:
                seriesMode === 'outbound' ? 'var(--primary-tint)' : 'transparent',
              color:
                seriesMode === 'outbound'
                  ? 'var(--primary)'
                  : seriesMode === 'inbound'
                    ? 'var(--text-secondary)'
                    : 'var(--text-primary)',
              opacity: seriesMode === 'inbound' ? 0.48 : 1,
            }}
          >
            <span
              className="inline-block h-2.5 w-2.5 rounded-[3px]"
              style={{ backgroundColor: 'var(--chart-1)' }}
            />
            <span>{outboundLabel}</span>
          </button>
          <button
            type="button"
            onClick={() => toggleSeries('inbound')}
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-[11.5px] font-semibold cursor-pointer transition-all duration-120"
            style={{
              borderColor:
                seriesMode === 'inbound' ? 'var(--chart-2)' : 'var(--border-subtle)',
              backgroundColor:
                seriesMode === 'inbound' ? 'var(--primary-tint-soft)' : 'transparent',
              color:
                seriesMode === 'inbound'
                  ? 'var(--primary)'
                  : seriesMode === 'outbound'
                    ? 'var(--text-secondary)'
                    : 'var(--text-primary)',
              opacity: seriesMode === 'outbound' ? 0.48 : 1,
            }}
          >
            <span
              className="inline-block h-[2.5px] w-3.5 rounded-full"
              style={{ backgroundColor: 'var(--chart-2)' }}
            />
            <span>{inboundLabel}</span>
          </button>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-v4-muted">
          {pinnedDateLabel ? (
            <button
              type="button"
              onClick={() => onTogglePinDate(null)}
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
              style={{
                borderColor: 'var(--primary)',
                backgroundColor: 'var(--primary-tint)',
                color: 'var(--primary)',
              }}
            >
              <span>{tr(`Pinned: ${pinnedDateLabel}`, `已钉选：${pinnedDateLabel}`)}</span>
              <span>×</span>
            </button>
          ) : (
            <span>
              {tr(
                'Hover to inspect breakdown · Click bar to pin & filter orders',
                '悬停查看 Top 占比 · 单击立柱钉选并联动筛选下方单据',
              )}
            </span>
          )}
        </div>
      </div>

      <div
        ref={wrapRef}
        className="relative"
        style={{ height }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          height="100%"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${outboundLabel} & ${inboundLabel}`}
        >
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
                  strokeDasharray={ratio === 0 ? undefined : '2 3'}
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--text-secondary)"
                  fontSize="10.5"
                  fontWeight="500"
                >
                  {v.toLocaleString()}
                </text>
              </g>
            );
          })}

          {/* Magnetic vertical guide line */}
          <g
            style={{
              transform: `translate3d(${sel.cx}px, 0, 0)`,
              opacity: showOverlay ? 0.9 : 0,
              transition:
                'transform 120ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease',
              pointerEvents: 'none',
            }}
          >
            <line
              x1={0}
              y1={padT}
              x2={0}
              y2={padT + plotH}
              stroke="var(--chart-1)"
              strokeWidth="1.2"
              strokeDasharray="3 3"
              opacity="0.55"
            />
          </g>

          {/* Outbound bars (--chart-1 active / --chart-3 resting) */}
          {coords.map((c, idx) => {
            const isHovered = hoveredIdx === idx;
            const isPinned = pinnedIdx === idx;
            const isFocused = isHovered || isPinned;
            const showBar = seriesMode !== 'inbound';
            const h = showBar ? Math.max(c.outbound > 0 ? 3 : 0, c.outH) : 0;
            const y = padT + plotH - h;
            return (
              <g
                key={`${c.label}-${idx}`}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onClick={() =>
                  onTogglePinDate(pinnedDateLabel === c.label ? null : c.label)
                }
              >
                <rect
                  x={c.cx - slotW / 2}
                  y={padT}
                  width={slotW}
                  height={plotH}
                  fill="transparent"
                />
                <rect
                  x={c.cx - barW / 2}
                  y={y}
                  width={barW}
                  height={h}
                  rx="5"
                  fill={isFocused ? 'var(--chart-1)' : 'var(--chart-3)'}
                  opacity={
                    !showBar
                      ? 0
                      : isFocused
                        ? 1
                        : showOverlay
                          ? 0.48
                          : 0.85
                  }
                  style={{
                    filter: isFocused ? 'drop-shadow(0 0 8px var(--primary-glow))' : undefined,
                    transition:
                      'height 150ms ease, y 150ms ease, fill 150ms ease, opacity 140ms ease',
                  }}
                />
                {isPinned && (
                  <circle
                    cx={c.cx}
                    cy={Math.max(padT + 4, y - 7)}
                    r="3.8"
                    fill="var(--chart-1)"
                  />
                )}
              </g>
            );
          })}

          {/* Inbound smooth line (--chart-2) */}
          {inboundPath && seriesMode !== 'outbound' && (
            <path
              d={inboundPath}
              fill="none"
              stroke="var(--chart-2)"
              strokeWidth={seriesMode === 'inbound' ? '2.8' : '2.2'}
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ transition: 'opacity 140ms ease', pointerEvents: 'none' }}
            />
          )}

          {/* Inbound markers */}
          {seriesMode !== 'outbound' &&
            coords.map((c, idx) => {
              const isFocus = idx === activeIdx;
              if (!isFocus && coords.length > 14) return null;
              return (
                <circle
                  key={`in-${idx}`}
                  cx={c.cx}
                  cy={c.inY}
                  r={isFocus ? 4.8 : 2.8}
                  fill="var(--bg-card)"
                  stroke="var(--chart-2)"
                  strokeWidth={isFocus ? 2.6 : 1.8}
                  style={{ transition: 'r 120ms ease', pointerEvents: 'none' }}
                />
              );
            })}

          {/* X-axis labels */}
          {coords.map((c, idx) => {
            const step = coords.length > 12 ? Math.ceil(coords.length / 8) : 1;
            const isFocus = idx === activeIdx;
            if (idx % step !== 0 && idx !== coords.length - 1 && !isFocus) return null;
            return (
              <text
                key={`lbl-${idx}`}
                x={c.cx}
                y={H - 8}
                textAnchor="middle"
                fill={isFocus ? 'var(--primary)' : 'var(--text-secondary)'}
                fontSize="10.5"
                fontWeight={isFocus ? '700' : '500'}
              >
                {c.label}
              </text>
            );
          })}
        </svg>

        {/* V4 Magnetic Floating Rich Tooltip (--tooltip-bg / --tooltip-text / --popover-shadow) */}
        <div
          className="pointer-events-none absolute top-2 left-0 z-20 rounded-2xl p-3.5"
          style={{
            width: tipWidth,
            transform: `translate3d(${rawTipLeft}px, 0, 0)`,
            opacity: showOverlay ? 1 : 0,
            visibility: showOverlay ? 'visible' : 'hidden',
            backgroundColor: 'var(--tooltip-bg)',
            color: 'var(--tooltip-text)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            boxShadow: 'var(--popover-shadow)',
            transition:
              'transform 120ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease',
          }}
        >
          <div
            className="flex items-center justify-between text-[11px] font-semibold pb-1.5"
            style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.12)' }}
          >
            <span className="tabular-nums flex items-center gap-1.5">
              <span>{sel.label}</span>
              {pinnedIdx === selIdx && (
                <span
                  className="rounded-full px-1.5 py-0.5 text-[9px] font-bold"
                  style={{ backgroundColor: 'var(--primary)', color: '#FFFFFF' }}
                >
                  PIN
                </span>
              )}
            </span>
            <span style={{ opacity: 0.65 }} className="font-normal">
              {prev ? tr(`vs ${prev.label}`, `对比 ${prev.label}`) : tr('Daily', '当日')}
            </span>
          </div>

          <div className="mt-2 space-y-1.5 text-[11.5px]">
            <div className="flex items-center justify-between tabular-nums">
              <span className="inline-flex items-center gap-1.5" style={{ opacity: 0.82 }}>
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: 'var(--chart-1)' }}
                />
                {outboundLabel}
              </span>
              <span className="font-bold">
                {sel.outbound.toLocaleString()}
                {prev && outDelta !== 0 && (
                  <span
                    className="ml-1.5 text-[10.5px] font-semibold"
                    style={{ color: outDelta > 0 ? 'var(--status-green)' : 'var(--status-red)' }}
                  >
                    {outDelta > 0 ? `+${outDelta}` : outDelta}
                  </span>
                )}
              </span>
            </div>
            <div className="flex items-center justify-between tabular-nums">
              <span className="inline-flex items-center gap-1.5" style={{ opacity: 0.82 }}>
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: 'var(--chart-2)' }}
                />
                {inboundLabel}
              </span>
              <span className="font-bold">
                {sel.inbound.toLocaleString()}
                {prev && inDelta !== 0 && (
                  <span
                    className="ml-1.5 text-[10.5px] font-semibold"
                    style={{ color: inDelta > 0 ? 'var(--status-green)' : 'var(--status-red)' }}
                  >
                    {inDelta > 0 ? `+${inDelta}` : inDelta}
                  </span>
                )}
              </span>
            </div>
          </div>

          {/* Mode-Aware Top 4 Breakdown Bars using --chart-1 / --chart-2 */}
          {breakdown.length > 0 && (
            <div
              className="mt-2.5 pt-2 space-y-1.5"
              style={{ borderTop: '1px solid rgba(255, 255, 255, 0.12)' }}
            >
              <div
                className="text-[10px] font-semibold uppercase tracking-wider"
                style={{ opacity: 0.65 }}
              >
                {breakdownDimension === 'customer'
                  ? tr('Top Customers (Outbound)', '出库贡献 Top 货主')
                  : tr('Top Carriers / Channels', '出库贡献 Top 承运商')}
              </div>
              {breakdown.map((b, bIdx) => (
                <div key={b.label} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                    <span className="truncate" style={{ opacity: 0.9 }}>
                      {b.label}
                    </span>
                    <span className="shrink-0 font-semibold">
                      {b.qty.toLocaleString()}
                    </span>
                  </div>
                  <div
                    className="h-[4px] w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'rgba(255, 255, 255, 0.14)' }}
                  >
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(4, b.pct)}%`,
                        backgroundColor: bIdx === 0 ? 'var(--chart-1)' : 'var(--chart-2)',
                        transition: 'width 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export interface PreviewOrderSummary {
  id: string;
  rawId: string;
  sourceType: 'outbound' | 'receiving';
  orderNo: string;
  customer: string;
  carrierOrType: string;
  qty: number;
  status: string;
  createdAt: string;
  dateLabel: string;
}

export interface LazyOrderDetail {
  orderNo: string;
  status: string;
  customerName: string;
  warehouseCode: string;
  carrierOrTracking: string;
  createdAt: string;
  notes?: string | null;
  items: Array<{ sku: string; name: string; qty: number; secondaryQty?: number }>;
}

/** Animated contextual inline preview panel using V4 primary buttons and elevated sub-cards. */
export const OrderPreviewPanel: React.FC<{
  summary: PreviewOrderSummary;
  detail: LazyOrderDetail | null;
  loading: boolean;
  tone: V4Tone;
  hideCustomer?: boolean;
  onClose: () => void;
  onOpenFullPage: () => void;
  onQuickFloorAction?: () => void;
  quickFloorLabel?: string;
}> = ({
  summary,
  detail,
  loading,
  tone,
  hideCustomer,
  onClose,
  onOpenFullPage,
  onQuickFloorAction,
  quickFloorLabel,
}) => {
  const { tr } = useI18n();
  const [enteredId, setEnteredId] = useState<string | null>(null);
  const entered = enteredId === summary.id;

  useEffect(() => {
    const id = requestAnimationFrame(() => setEnteredId(summary.id));
    return () => cancelAnimationFrame(id);
  }, [summary.id]);

  const items = detail?.items ?? [];

  return (
    <div
      className="space-y-3.5"
      style={{
        opacity: entered ? 1 : 0,
        transform: entered ? 'translate3d(0, 0, 0)' : 'translate3d(8px, 0, 0)',
        transition: 'opacity 150ms ease, transform 150ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-v4-border">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-v4-muted">
            {summary.sourceType === 'receiving'
              ? tr('Inbound Receiving Order', '入库收货单预览')
              : tr('Outbound Fulfillment Order', '出库履约单预览')}
          </div>
          <div className="mt-0.5 v4-mono text-[15px] font-bold text-v4-heading truncate">
            {detail?.orderNo || summary.orderNo}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <V4StatusPill label={detail?.status || summary.status} tone={tone} />
          <button
            type="button"
            onClick={onClose}
            className="v4-btn-ghost h-7 px-2.5 text-[11.5px]"
          >
            {tr('Back', '返回')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-[12px]">
        {!hideCustomer && (
          <div className="rounded-[14px] p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
            <div className="text-[11px] text-v4-muted">{tr('Owner / Customer', '归属货主')}</div>
            <div className="mt-0.5 font-semibold text-v4-heading truncate">
              {detail?.customerName || summary.customer}
            </div>
          </div>
        )}
        <div className="rounded-[14px] p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-[11px] text-v4-muted">
            {summary.sourceType === 'receiving'
              ? tr('Tracking / Type', '物流单号 / 类型')
              : tr('Carrier / Tracking', '承运商 / 运单号')}
          </div>
          <div className="mt-0.5 font-semibold text-v4-heading truncate">
            {detail?.carrierOrTracking || summary.carrierOrType}
          </div>
        </div>
        <div className="rounded-[14px] p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-[11px] text-v4-muted">{tr('Warehouse', '所属仓库')}</div>
          <div className="mt-0.5 v4-mono font-semibold text-v4-heading truncate">
            {detail?.warehouseCode || '—'}
          </div>
        </div>
        <div className="rounded-[14px] p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-[11px] text-v4-muted">{tr('Total Qty', '单据总件数')}</div>
          <div className="mt-0.5 tabular-nums font-bold text-v4-heading">{summary.qty} pcs</div>
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold text-v4-heading">
          <span>{tr('Line Items', '商品明细')}</span>
          <span className="text-v4-muted font-normal tabular-nums">
            {loading ? tr('Loading…', '加载中…') : `${items.length} SKU`}
          </span>
        </div>
        {loading ? (
          <div className="space-y-2 py-2">
            <div className="h-8 rounded-xl animate-pulse" style={{ backgroundColor: 'var(--bg-elevated)' }} />
            <div className="h-8 rounded-xl animate-pulse" style={{ backgroundColor: 'var(--bg-elevated)' }} />
          </div>
        ) : items.length === 0 ? (
          <div
            className="rounded-xl px-3 py-4 text-center text-[12px] text-v4-muted"
            style={{ backgroundColor: 'var(--bg-elevated)' }}
          >
            {tr('No line items attached yet', '暂无明细 SKU 记录')}
          </div>
        ) : (
          <div className="max-h-[190px] space-y-1.5 overflow-y-auto pr-0.5">
            {items.slice(0, 8).map((it, idx) => (
              <div
                key={`${it.sku}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-[14px] px-3 py-2 text-[12px]"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="min-w-0">
                  <div className="v4-mono font-semibold text-v4-heading truncate">{it.sku}</div>
                  <div className="text-[11px] text-v4-muted truncate">{it.name}</div>
                </div>
                <span
                  className="shrink-0 tabular-nums rounded-full px-2 py-0.5 text-[11px] font-bold"
                  style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
                >
                  ×{it.qty}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {onQuickFloorAction && quickFloorLabel && (
            <button
              type="button"
              onClick={onQuickFloorAction}
              className="v4-btn-ghost h-8 px-3 text-[11.5px]"
            >
              {quickFloorLabel}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onOpenFullPage}
          className="v4-btn-primary h-8 px-4 text-[12px]"
        >
          <span>
            {summary.sourceType === 'receiving'
              ? tr('Open Receiving', '进入收货作业')
              : tr('Open Fulfillment', '进入出库履约')}
          </span>
          <ArrowUpRightIcon size={13} />
        </button>
      </div>

      {/* Subtle keyboard triage legend */}
      <div
        className="flex items-center justify-between border-t pt-2 text-[10.5px] text-v4-muted"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span className="tabular-nums">{detail?.createdAt || summary.createdAt}</span>
        <span>{tr('↑ ↓ Switch · Enter Open · Esc Close', '↑ ↓ 切单 · Enter 打开 · Esc 返回')}</span>
      </div>
    </div>
  );
};
