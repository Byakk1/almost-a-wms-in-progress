import React from 'react';
import { EyeOutlined, ApartmentOutlined, UnorderedListOutlined } from '@ant-design/icons';
import {
  STATUS_FILTER_TABS,
  WORKBENCH_COPY,
  type OrderWaveRecord,
  type OperationStatus,
} from '../../types/workbench';
import StatusBadge from './StatusBadge';

export type StatusFilterKey = 'all' | OperationStatus;

export interface OrderWaveMonitorTableProps {
  readonly records: readonly OrderWaveRecord[];
  readonly activeStatus: StatusFilterKey;
  readonly statusCounts: Readonly<Record<StatusFilterKey, number>>;
  readonly totalLiveCount?: number;
  readonly loading?: boolean;
  readonly onChangeStatus: (status: StatusFilterKey) => void;
  readonly onOpenOrder: (record: OrderWaveRecord) => void;
  readonly onOpenWave: (record: OrderWaveRecord) => void;
  readonly className?: string;
}

export const OrderWaveMonitorTable: React.FC<OrderWaveMonitorTableProps> = ({
  records,
  activeStatus,
  statusCounts,
  totalLiveCount,
  loading = false,
  onChangeStatus,
  onOpenOrder,
  onOpenWave,
  className = '',
}) => {
  const displayTotal = totalLiveCount ?? records.length;
  return (
    <section
      aria-label={WORKBENCH_COPY.monitorTitle}
      className={`rounded-[6px] bg-wms-surface border border-wms-border-strong overflow-hidden flex flex-col ${className}`}
    >
      {/* Panel Header + Segmented Status Filter Bar */}
      <div className="px-4 py-3 border-b border-wms-border-strong flex flex-wrap items-center justify-between gap-3 bg-wms-surface">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="h-7 w-7 rounded-[4px] bg-wms-accent-tint text-wms-accent inline-flex items-center justify-center shrink-0">
            <UnorderedListOutlined className="text-[14px]" />
          </span>
          <h2 className="m-0 text-[15px] font-bold tracking-tight text-wms-ink whitespace-nowrap">
            {WORKBENCH_COPY.monitorTitle}
          </h2>
          <span className="wms-mono px-2 py-0.5 rounded-[4px] bg-wms-sunken border border-wms-border text-[11px] font-medium text-wms-ink-secondary whitespace-nowrap">
            {loading ? '同步中...' : `共 ${displayTotal} 条实时单据`}
          </span>
        </div>

        {/* Segmented Filter Tabs */}
        <div
          role="tablist"
          aria-label="订单状态筛选"
          className="inline-flex items-center gap-1 p-0.5 rounded-[4px] bg-wms-sunken border border-wms-border-strong overflow-x-auto"
        >
          {STATUS_FILTER_TABS.map((tab) => {
            const isActive = activeStatus === tab.key;
            const count = statusCounts[tab.key];
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onChangeStatus(tab.key)}
                className={`px-2.5 py-1 rounded-[3px] text-[12px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer border ${
                  isActive
                    ? 'bg-wms-accent text-white border-wms-accent font-semibold'
                    : 'bg-transparent text-wms-ink-secondary border-transparent hover:text-wms-ink hover:bg-wms-surface'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`wms-mono text-[10px] px-1 rounded-[2px] ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-wms-surface text-wms-ink-muted border border-wms-border'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* High-Density Hairline Data Table */}
      <div className="w-full overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="bg-wms-sunken border-b border-wms-border-strong text-[11px] font-semibold uppercase tracking-[0.04em] text-wms-ink-muted">
              <th className="py-2.5 pl-4 pr-3 whitespace-nowrap">单号 / 波次号</th>
              <th className="py-2.5 px-3 whitespace-nowrap">状态</th>
              <th className="py-2.5 px-3 whitespace-nowrap">作业摘要 / 客户</th>
              <th className="py-2.5 px-3 whitespace-nowrap">SKU &amp; 库位</th>
              <th className="py-2.5 px-3 whitespace-nowrap">SLA 时效</th>
              <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">快捷操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-wms-border text-[13px]">
            {records.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="py-10 text-center text-[13px] text-wms-ink-muted"
                >
                  当前筛选条件下暂无实时作业单据
                </td>
              </tr>
            ) : (
              records.map((row) => {
                const highlightAlert = row.isOverdue || row.status === 'exception';
                return (
                  <tr
                    key={row.id}
                    className={`transition-colors ${
                      highlightAlert
                        ? 'bg-wms-accent-tint/60 hover:bg-wms-accent-tint'
                        : 'hover:bg-wms-sunken/70'
                    }`}
                  >
                    {/* Order / Wave No with left 3px alert accent stripe */}
                    <td
                      className={`py-3 pl-4 pr-3 align-middle whitespace-nowrap ${
                        highlightAlert
                          ? 'border-l-[3px] border-l-wms-accent'
                          : 'border-l-[3px] border-l-transparent'
                      }`}
                    >
                      <div
                        className={`wms-mono text-[12px] font-semibold leading-snug ${
                          highlightAlert ? 'text-wms-accent' : 'text-wms-ink'
                        }`}
                      >
                        {row.orderNo}
                      </div>
                      <div className="wms-mono text-[11px] text-wms-ink-muted mt-0.5">
                        {row.waveOrDock}
                      </div>
                    </td>

                    {/* Status LED Badge — strictly single-line */}
                    <td className="py-3 px-3 align-middle whitespace-nowrap">
                      <StatusBadge status={row.status} />
                    </td>

                    {/* Customer & Carrier */}
                    <td className="py-3 px-3 align-middle min-w-[170px]">
                      <div className="font-medium text-wms-ink text-[13px] leading-snug">
                        {row.customer}
                      </div>
                      <div className="text-[11px] text-wms-ink-muted mt-0.5 wms-mono">
                        {row.carrier}
                      </div>
                    </td>

                    {/* SKU Count & Bin Location */}
                    <td className="py-3 px-3 align-middle whitespace-nowrap">
                      <div className="wms-mono text-[12px] font-medium text-wms-ink">
                        {row.skuCount} SKU · {row.unitCount} 件
                      </div>
                      <div className="wms-mono text-[11px] text-wms-ink-muted mt-0.5">
                        {row.binLocation}
                      </div>
                    </td>

                    {/* SLA Timer / Overdue Warning Pill */}
                    <td className="py-3 px-3 align-middle whitespace-nowrap">
                      {row.isOverdue ? (
                        <span className="wms-mono inline-flex items-center px-2 py-0.5 rounded-[4px] bg-wms-accent text-white text-[11px] font-bold">
                          {row.slaText}
                        </span>
                      ) : (
                        <span
                          className={`wms-mono text-[12px] font-medium ${
                            row.isUrgentSla
                              ? 'text-wms-picking font-semibold'
                              : 'text-wms-ink-secondary'
                          }`}
                        >
                          {row.slaText}
                        </span>
                      )}
                    </td>

                    {/* Inline One-Click Actions */}
                    <td className="py-3 pl-3 pr-4 align-middle text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenOrder(row)}
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded-[4px] border border-wms-border-strong bg-wms-surface text-[12px] font-medium text-wms-ink hover:border-wms-accent hover:text-wms-accent active:translate-y-[1px] transition-all cursor-pointer whitespace-nowrap"
                        >
                          <EyeOutlined className="text-[11px]" />
                          <span>{WORKBENCH_COPY.openDetailText}</span>
                        </button>
                        {row.sourceType === 'outbound' && (
                          <button
                            type="button"
                            onClick={() => onOpenWave(row)}
                            className={`h-7 px-2.5 inline-flex items-center gap-1 rounded-[4px] border text-[12px] font-medium active:translate-y-[1px] transition-all cursor-pointer whitespace-nowrap ${
                              highlightAlert
                                ? 'bg-wms-accent text-white border-wms-accent hover:bg-wms-accent-hover'
                                : 'bg-wms-sunken text-wms-ink border-wms-border-strong hover:border-wms-accent hover:text-wms-accent'
                            }`}
                          >
                            <ApartmentOutlined className="text-[11px]" />
                            <span>{WORKBENCH_COPY.waveActionText}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};

export default OrderWaveMonitorTable;
