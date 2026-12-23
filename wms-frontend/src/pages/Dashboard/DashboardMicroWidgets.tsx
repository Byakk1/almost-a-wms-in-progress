import React, { useMemo, useState } from 'react';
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

/** Compact semantic trend delta badge (e.g. "+14%" green, "-6%" red, "0%" neutral). */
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

/** Lightweight SVG sparkline with area fade for KPI cards. */
export const MiniSparkline: React.FC<{
  values: readonly number[];
  strokeColor?: string;
  height?: number;
}> = ({ values, strokeColor = 'var(--text-heading)', height = 40 }) => {
  const safe = values.length > 1 ? values : [0, values[0] ?? 0];
  const W = 160;
  const H = height;
  const pad = 4;
  const max = Math.max(1, ...safe);
  const stepX = (W - pad * 2) / (safe.length - 1);

  const pts = safe.map((v, i) => ({
    x: pad + i * stepX,
    y: H - pad - ((v / max) * (H - pad * 2)),
  }));

  let line = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const cx = (pts[i].x + pts[i + 1].x) / 2;
    line += ` C ${cx} ${pts[i].y}, ${cx} ${pts[i + 1].y}, ${pts[i + 1].x} ${pts[i + 1].y}`;
  }
  const area = `${line} L ${pts[pts.length - 1].x} ${H} L ${pts[0].x} ${H} Z`;
  const last = pts[pts.length - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} aria-hidden="true">
      <defs>
        <linearGradient id="dashMiniSparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.16" />
          <stop offset="100%" stopColor={strokeColor} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#dashMiniSparkFill)" />
      <path
        d={line}
        fill="none"
        stroke={strokeColor}
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="3" fill={strokeColor} />
    </svg>
  );
};

/** 7-bar monochrome vertical mini bar chart for KPI cards. */
export const MiniBarSpark: React.FC<{
  values: readonly number[];
  height?: number;
}> = ({ values, height = 40 }) => {
  const safe = values.length > 0 ? values.slice(-10) : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(1, ...safe);
  const W = 160;
  const H = height;
  const gap = 5;
  const barW = Math.max(6, (W - gap * (safe.length - 1)) / safe.length);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} aria-hidden="true">
      {safe.map((v, i) => {
        const isLast = i === safe.length - 1;
        const barH = Math.max(4, (v / max) * (H - 4));
        const x = i * (barW + gap);
        const y = H - barH;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={barW}
            height={barH}
            rx="3"
            fill={isLast ? 'var(--text-heading)' : 'var(--border-strong, var(--border-subtle))'}
            opacity={isLast ? 0.92 : 0.72}
          />
        );
      })}
    </svg>
  );
};

/** 4x10 dot-matrix waffle grid visualizing bin capacity occupancy (occupied / reserved / empty). */
export const MiniWaffleGrid: React.FC<{
  occupied: number;
  reserved: number;
  total: number;
}> = ({ occupied, reserved, total }) => {
  const cols = 10;
  const rows = 4;
  const cells = cols * rows;
  const denom = Math.max(1, total);
  const occCells = Math.min(cells, Math.round((occupied / denom) * cells));
  const resCells = Math.min(cells - occCells, Math.round((reserved / denom) * cells));

  return (
    <div
      className="grid gap-[4px]"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
      aria-hidden="true"
    >
      {Array.from({ length: cells }, (_, idx) => {
        let bg = 'var(--border-subtle)';
        let opacity = 0.55;
        if (idx < occCells) {
          bg = 'var(--text-heading)';
          opacity = 0.9;
        } else if (idx < occCells + resCells) {
          bg = 'var(--status-amber)';
          opacity = 0.85;
        }
        return (
          <span
            key={idx}
            className="block h-[7px] rounded-[2px]"
            style={{ backgroundColor: bg, opacity }}
          />
        );
      })}
    </div>
  );
};

/** Multi-segment horizontal indicator bar for compact KPI cards. */
export const MiniSegmentedBar: React.FC<{
  segments: ReadonlyArray<{ value: number; color: string }>;
}> = ({ segments }) => {
  const total = Math.max(
    1,
    segments.reduce((sum, s) => sum + Math.max(0, s.value), 0),
  );
  return (
    <div
      className="flex h-[8px] w-full overflow-hidden rounded-full gap-[2px]"
      style={{ backgroundColor: 'var(--bg-elevated)' }}
      aria-hidden="true"
    >
      {segments.map((seg, i) => {
        const pct = (Math.max(0, seg.value) / total) * 100;
        if (pct <= 0) return null;
        return (
          <span
            key={i}
            className="h-full rounded-full transition-all duration-150"
            style={{ width: `${pct}%`, backgroundColor: seg.color }}
          />
        );
      })}
    </div>
  );
};

export interface ComboDayPoint {
  readonly label: string;
  readonly outbound: number;
  readonly inbound: number;
}

/**
 * Monochrome-first Bar + Line Combo Chart with floating hover comparison tooltip.
 * Bars = Outbound volume; Smooth Line = Inbound volume.
 */
export const ThroughputComboChart: React.FC<{
  points: readonly ComboDayPoint[];
  outboundLabel: string;
  inboundLabel: string;
  height?: number;
}> = ({ points, outboundLabel, inboundLabel, height = 256 }) => {
  const { tr } = useI18n();
  const safePoints = useMemo(
    () => (points.length > 0 ? points : [{ label: '—', outbound: 0, inbound: 0 }]),
    [points],
  );
  const [activeIdx, setActiveIdx] = useState<number>(() => Math.max(0, safePoints.length - 1));
  const clampedIdx = Math.min(activeIdx, safePoints.length - 1);

  const W = 740;
  const H = 250;
  const padL = 44;
  const padR = 20;
  const padT = 22;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = useMemo(() => {
    const raw = Math.max(10, ...safePoints.map((p) => Math.max(p.outbound, p.inbound)));
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    return Math.ceil(raw / mag) * mag;
  }, [safePoints]);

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

  const sel = coords[clampedIdx];
  const prev = clampedIdx > 0 ? coords[clampedIdx - 1] : null;
  const outDelta = prev ? sel.outbound - prev.outbound : 0;
  const inDelta = prev ? sel.inbound - prev.inbound : 0;
  const totalDay = Math.max(1, sel.outbound + sel.inbound);
  const outSharePct = Math.round((sel.outbound / totalDay) * 100);
  const inSharePct = 100 - outSharePct;

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const tipPctLeft = Math.min(72, Math.max(4, ((sel.cx / W) * 100) - 14));

  return (
    <div className="relative select-none" style={{ width: '100%' }}>
      {/* Legend strip */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-4 text-v4-muted">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-[3px]"
              style={{ backgroundColor: 'var(--text-heading)' }}
            />
            <span>{outboundLabel}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-[2px] w-4 rounded-full"
              style={{ backgroundColor: 'var(--status-green)' }}
            />
            <span>{inboundLabel}</span>
          </span>
        </div>
        <span className="text-[11.5px] text-v4-muted tabular-nums">
          {tr(`Selected: ${sel.label}`, `当前聚焦：${sel.label}`)}
        </span>
      </div>

      <div className="relative" style={{ height }}>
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

          {/* Vertical focus guide */}
          <line
            x1={sel.cx}
            y1={padT}
            x2={sel.cx}
            y2={padT + plotH}
            stroke="var(--border-strong, var(--border-subtle))"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Outbound bars */}
          {coords.map((c, idx) => {
            const isActive = idx === clampedIdx;
            const h = Math.max(c.outbound > 0 ? 3 : 0, c.outH);
            const y = padT + plotH - h;
            return (
              <g
                key={`${c.label}-${idx}`}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => setActiveIdx(idx)}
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
                  rx="4"
                  fill={isActive ? 'var(--text-heading)' : 'var(--border-strong, var(--border-subtle))'}
                  opacity={isActive ? 0.92 : 0.62}
                />
              </g>
            );
          })}

          {/* Inbound trend line */}
          {inboundPath && (
            <path
              d={inboundPath}
              fill="none"
              stroke="var(--status-green)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
          )}

          {/* Inbound node markers */}
          {coords.map((c, idx) => {
            const isActive = idx === clampedIdx;
            if (!isActive && coords.length > 14) return null;
            return (
              <circle
                key={`in-${idx}`}
                cx={c.cx}
                cy={c.inY}
                r={isActive ? 4.5 : 2.8}
                fill="var(--bg-card)"
                stroke="var(--status-green)"
                strokeWidth={isActive ? 2.5 : 1.8}
                pointerEvents="none"
              />
            );
          })}

          {/* X-axis labels */}
          {coords.map((c, idx) => {
            const step = coords.length > 12 ? Math.ceil(coords.length / 8) : 1;
            if (idx % step !== 0 && idx !== coords.length - 1) return null;
            return (
              <text
                key={`lbl-${idx}`}
                x={c.cx}
                y={H - 8}
                textAnchor="middle"
                fill={idx === clampedIdx ? 'var(--text-heading)' : 'var(--text-secondary)'}
                fontSize="10.5"
                fontWeight={idx === clampedIdx ? '700' : '500'}
              >
                {c.label}
              </text>
            );
          })}
        </svg>

        {/* Floating monochrome comparison popover */}
        <div
          className="pointer-events-none absolute top-2 z-10 w-[215px] rounded-xl border p-3 shadow-md transition-all duration-150"
          style={{
            left: `${tipPctLeft}%`,
            backgroundColor: 'var(--bg-card)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold text-v4-heading pb-1.5 border-b border-v4-border">
            <span className="tabular-nums">{sel.label}</span>
            <span className="text-v4-muted font-normal">
              {prev ? tr(`vs ${prev.label}`, `对比 ${prev.label}`) : tr('Daily total', '当日汇总')}
            </span>
          </div>
          <div className="mt-2 space-y-2 text-[11.5px]">
            <div>
              <div className="flex items-center justify-between tabular-nums">
                <span className="text-v4-muted">{outboundLabel}</span>
                <span className="font-bold text-v4-heading">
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
              <div className="mt-1 h-[4px] w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                <div className="h-full rounded-full" style={{ width: `${outSharePct}%`, backgroundColor: 'var(--text-heading)' }} />
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between tabular-nums">
                <span className="text-v4-muted">{inboundLabel}</span>
                <span className="font-bold text-v4-heading">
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
              <div className="mt-1 h-[4px] w-full rounded-full overflow-hidden" style={{ backgroundColor: 'var(--bg-elevated)' }}>
                <div className="h-full rounded-full" style={{ width: `${inSharePct}%`, backgroundColor: 'var(--status-green)' }} />
              </div>
            </div>
          </div>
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

/** Right-hand contextual inline preview panel loaded lazily when a Dashboard table row is clicked. */
export const OrderPreviewPanel: React.FC<{
  summary: PreviewOrderSummary;
  detail: LazyOrderDetail | null;
  loading: boolean;
  tone: V4Tone;
  hideCustomer?: boolean;
  onClose: () => void;
  onOpenFullPage: () => void;
}> = ({ summary, detail, loading, tone, hideCustomer, onClose, onOpenFullPage }) => {
  const { tr } = useI18n();
  const items = detail?.items ?? [];

  return (
    <div className="space-y-3.5">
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
            className="v4-btn-ghost h-7 px-2 text-[11.5px]"
          >
            {tr('Back', '返回预警')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 text-[12px]">
        {!hideCustomer && (
          <div className="rounded-lg p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
            <div className="text-[11px] text-v4-muted">{tr('Owner / Customer', '归属货主')}</div>
            <div className="mt-0.5 font-semibold text-v4-heading truncate">
              {detail?.customerName || summary.customer}
            </div>
          </div>
        )}
        <div className="rounded-lg p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-[11px] text-v4-muted">
            {summary.sourceType === 'receiving' ? tr('Tracking / Type', '物流单号 / 类型') : tr('Carrier / Tracking', '承运商 / 运单号')}
          </div>
          <div className="mt-0.5 font-semibold text-v4-heading truncate">
            {detail?.carrierOrTracking || summary.carrierOrType}
          </div>
        </div>
        <div className="rounded-lg p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
          <div className="text-[11px] text-v4-muted">{tr('Warehouse', '所属仓库')}</div>
          <div className="mt-0.5 v4-mono font-semibold text-v4-heading truncate">
            {detail?.warehouseCode || '—'}
          </div>
        </div>
        <div className="rounded-lg p-2.5" style={{ backgroundColor: 'var(--bg-elevated)' }}>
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
            <div className="h-8 rounded-lg animate-pulse" style={{ backgroundColor: 'var(--bg-elevated)' }} />
            <div className="h-8 rounded-lg animate-pulse" style={{ backgroundColor: 'var(--bg-elevated)' }} />
          </div>
        ) : items.length === 0 ? (
          <div
            className="rounded-lg px-3 py-4 text-center text-[12px] text-v4-muted"
            style={{ backgroundColor: 'var(--bg-elevated)' }}
          >
            {tr('No line items attached yet', '暂无明细 SKU 记录')}
          </div>
        ) : (
          <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-0.5">
            {items.slice(0, 8).map((it, idx) => (
              <div
                key={`${it.sku}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-[12px]"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-card)' }}
              >
                <div className="min-w-0">
                  <div className="v4-mono font-semibold text-v4-heading truncate">{it.sku}</div>
                  <div className="text-[11px] text-v4-muted truncate">{it.name}</div>
                </div>
                <span className="shrink-0 tabular-nums font-bold text-v4-heading">
                  ×{it.qty}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="pt-1 flex items-center justify-between gap-2">
        <span className="text-[11px] text-v4-muted tabular-nums">
          {detail?.createdAt || summary.createdAt}
        </span>
        <button
          type="button"
          onClick={onOpenFullPage}
          className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12px] font-semibold transition-opacity hover:opacity-90 cursor-pointer border-0"
          style={{ backgroundColor: 'var(--text-heading)', color: 'var(--bg-card)' }}
        >
          <span>
            {summary.sourceType === 'receiving'
              ? tr('Open Receiving Workspace', '进入收货作业')
              : tr('Open Outbound Workspace', '进入出库履约')}
          </span>
          <ArrowUpRightIcon size={13} />
        </button>
      </div>
    </div>
  );
};
