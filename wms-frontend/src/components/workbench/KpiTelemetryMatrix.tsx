import React from 'react';
import {
  InboxOutlined,
  RocketOutlined,
  CheckSquareOutlined,
  DatabaseOutlined,
} from '@ant-design/icons';
import type { KpiMetricItem, OperationStatus } from '../../types/workbench';

export interface KpiTelemetryMatrixProps {
  readonly items: readonly KpiMetricItem[];
  readonly className?: string;
}

const TOP_BAR_CLASS: Record<OperationStatus, string> = {
  inbound: 'bg-wms-inbound',
  picking: 'bg-wms-picking',
  outbound: 'bg-wms-outbound',
  exception: 'bg-wms-accent',
};

const ICON_MAP: Record<KpiMetricItem['id'], React.ReactNode> = {
  inbound: <InboxOutlined />,
  picking: <RocketOutlined />,
  outbound: <CheckSquareOutlined />,
  utilization: <DatabaseOutlined />,
};

export const KpiTelemetryMatrix: React.FC<KpiTelemetryMatrixProps> = ({
  items,
  className = '',
}) => {
  return (
    <section
      aria-label="核心运营指标矩阵"
      className={`grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 ${className}`}
    >
      {items.map((metric) => {
        const isUrgent = metric.deltaTone === 'urgent';
        return (
          <article
            key={metric.id}
            className="relative overflow-hidden rounded-[6px] bg-wms-surface border border-wms-border-strong p-4 flex flex-col justify-between transition-colors hover:border-wms-accent/60"
          >
            {/* Top 2px semantic status hairline */}
            <span
              aria-hidden="true"
              className={`absolute top-0 left-0 right-0 h-[2px] ${TOP_BAR_CLASS[metric.accentKind]}`}
            />

            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="m-0 text-[10px] font-semibold uppercase tracking-[0.09em] text-wms-ink-muted wms-mono">
                  {metric.eyebrow}
                </p>
                <h3 className="m-0 mt-1 text-[13px] font-semibold text-wms-ink-secondary">
                  {metric.title}
                </h3>
              </div>

              <span
                className={`wms-mono shrink-0 px-2 py-0.5 rounded-[4px] text-[11px] font-semibold whitespace-nowrap ${
                  isUrgent
                    ? 'bg-wms-accent-tint text-wms-accent border border-wms-accent/35'
                    : 'wms-badge-outbound'
                }`}
              >
                {metric.deltaLabel}
              </span>
            </div>

            <div className="mt-3 flex items-baseline justify-between gap-2">
              <div className="flex items-baseline gap-1.5 min-w-0">
                <span
                  className={`wms-mono text-[30px] leading-[1.1] font-bold tracking-tight ${
                    isUrgent ? 'text-wms-accent' : 'text-wms-ink'
                  }`}
                >
                  {metric.value}
                </span>
                {metric.unit && (
                  <span className="text-[12px] font-medium text-wms-ink-muted">
                    {metric.unit}
                  </span>
                )}
              </div>
              <span className="text-[16px] text-wms-ink-muted opacity-80">
                {ICON_MAP[metric.id]}
              </span>
            </div>

            <div className="mt-3 pt-2.5 border-t border-wms-border flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                  metric.subtitleAccent
                    ? 'bg-wms-accent wms-led-pulse'
                    : TOP_BAR_CLASS[metric.accentKind]
                }`}
              />
              <span
                className={`text-[12px] truncate ${
                  metric.subtitleAccent
                    ? 'text-wms-accent font-semibold wms-mono'
                    : 'text-wms-ink-muted'
                }`}
              >
                {metric.subtitle}
              </span>
            </div>
          </article>
        );
      })}
    </section>
  );
};

export default KpiTelemetryMatrix;
