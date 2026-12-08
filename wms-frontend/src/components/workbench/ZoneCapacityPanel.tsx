import React from 'react';
import { AppstoreOutlined } from '@ant-design/icons';
import {
  WORKBENCH_COPY,
  type OperationStatus,
  type ZoneCapacityItem,
} from '../../types/workbench';

export interface ZoneCapacityPanelProps {
  readonly zones: readonly ZoneCapacityItem[];
  readonly className?: string;
}

const BAR_FILL_CLASS: Record<OperationStatus, string> = {
  inbound: 'bg-wms-inbound',
  picking: 'bg-wms-picking',
  outbound: 'bg-wms-outbound',
  exception: 'bg-wms-accent',
};

const TEXT_RATE_CLASS: Record<OperationStatus, string> = {
  inbound: 'text-wms-inbound',
  picking: 'text-wms-picking',
  outbound: 'text-wms-outbound',
  exception: 'text-wms-accent',
};

export const ZoneCapacityPanel: React.FC<ZoneCapacityPanelProps> = ({
  zones,
  className = '',
}) => {
  return (
    <section
      aria-label={WORKBENCH_COPY.zoneTitle}
      className={`rounded-[6px] bg-wms-surface border border-wms-border-strong p-4 ${className}`}
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-wms-border">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-6 w-6 rounded-[4px] bg-wms-accent-tint text-wms-accent inline-flex items-center justify-center shrink-0">
            <AppstoreOutlined className="text-[13px]" />
          </span>
          <h2 className="m-0 text-[14px] font-bold tracking-tight text-wms-ink truncate">
            {WORKBENCH_COPY.zoneTitle}
          </h2>
        </div>
        <span className="wms-mono px-2 py-0.5 rounded-[4px] bg-wms-sunken border border-wms-border text-[11px] text-wms-ink-muted whitespace-nowrap">
          {zones.length} 个库区
        </span>
      </div>

      <div className="mt-3.5 space-y-3.5">
        {zones.length === 0 ? (
          <div className="py-6 text-center rounded-[4px] bg-wms-sunken border border-wms-border text-[12px] text-wms-ink-muted">
            当前仓库暂无有效库位数据
          </div>
        ) : zones.map((zone) => {
          const clampedRate = Math.min(100, Math.max(0, zone.rate));
          return (
            <div key={zone.id} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2 text-[12px]">
                <span className="font-semibold text-wms-ink truncate">
                  {zone.zoneName}
                </span>
                <div className="flex items-baseline gap-1.5 shrink-0">
                  <span className={`wms-mono font-bold ${TEXT_RATE_CLASS[zone.tone]}`}>
                    {zone.rate.toFixed(1)}%
                  </span>
                  <span className="wms-mono text-[11px] text-wms-ink-muted">
                    ({zone.occupied.toLocaleString()} / {zone.total.toLocaleString()})
                  </span>
                </div>
              </div>
              <div
                role="progressbar"
                aria-valuenow={zone.rate}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${zone.zoneName} 容量占用 ${zone.rate}%`}
                className="h-2 w-full rounded-[3px] bg-wms-sunken border border-wms-border overflow-hidden"
              >
                <div
                  className={`h-full rounded-[2px] transition-transform duration-200 origin-left ${BAR_FILL_CLASS[zone.tone]}`}
                  style={{ width: `${clampedRate}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

export default ZoneCapacityPanel;
