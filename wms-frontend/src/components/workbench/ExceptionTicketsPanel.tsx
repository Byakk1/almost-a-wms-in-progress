import React from 'react';
import { WarningOutlined, ArrowRightOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { WORKBENCH_COPY, type ExceptionTicketItem } from '../../types/workbench';

export interface ExceptionTicketsPanelProps {
  readonly tickets: readonly ExceptionTicketItem[];
  readonly onResolveTicket: (ticket: ExceptionTicketItem) => void;
  readonly className?: string;
}

export const ExceptionTicketsPanel: React.FC<ExceptionTicketsPanelProps> = ({
  tickets,
  onResolveTicket,
  className = '',
}) => {
  return (
    <section
      aria-label={WORKBENCH_COPY.exceptionTitle}
      className={`rounded-[6px] bg-wms-surface border border-wms-border-strong p-4 flex flex-col ${className}`}
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-wms-border">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-6 w-6 rounded-[4px] bg-wms-accent-tint text-wms-accent inline-flex items-center justify-center shrink-0">
            <WarningOutlined className="text-[13px]" />
          </span>
          <h2 className="m-0 text-[14px] font-bold tracking-tight text-wms-ink truncate">
            {WORKBENCH_COPY.exceptionTitle}
          </h2>
        </div>
        <span className="wms-mono px-2 py-0.5 rounded-[4px] bg-wms-accent-tint border border-wms-accent/35 text-[11px] font-bold text-wms-accent whitespace-nowrap">
          {tickets.length} 项紧急
        </span>
      </div>

      <div className="mt-3 space-y-2.5">
        {tickets.length === 0 ? (
          <div className="py-6 text-center rounded-[4px] bg-wms-sunken border border-wms-border text-[12px] text-wms-ink-muted">
            当前全部异常工单已接单处理完毕
          </div>
        ) : (
          tickets.map((ticket) => (
            <div
              key={ticket.id}
              className="rounded-[4px] bg-wms-sunken border border-wms-border border-l-[3px] border-l-wms-accent p-3 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-wms-accent wms-led-pulse shrink-0"
                  />
                  <span className="text-[12px] font-bold text-wms-ink truncate">
                    {ticket.title}
                  </span>
                  <span className="wms-mono text-[11px] text-wms-accent font-semibold shrink-0">
                    {ticket.code}
                  </span>
                </div>
                <span className="wms-mono text-[11px] text-wms-ink-muted shrink-0">
                  {ticket.elapsed}
                </span>
              </div>

              <p className="m-0 text-[12px] leading-relaxed text-wms-ink-secondary">
                {ticket.detail}
              </p>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="wms-mono text-[11px] text-wms-ink-muted truncate">
                  {ticket.orderRef}
                </span>
                <button
                  type="button"
                  onClick={() => onResolveTicket(ticket)}
                  className="h-6 px-2.5 rounded-[4px] border border-wms-accent/55 bg-wms-surface text-[11px] font-semibold text-wms-accent hover:bg-wms-accent hover:text-white active:translate-y-[1px] transition-all cursor-pointer whitespace-nowrap"
                >
                  {WORKBENCH_COPY.handleNowText}
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="mt-3 pt-2.5 border-t border-wms-border flex justify-end">
        <Link
          to="/outbound/exception"
          className="inline-flex items-center gap-1 text-[12px] font-medium text-wms-ink-secondary hover:text-wms-accent no-underline transition-colors"
        >
          <span>进入出库异常处理</span>
          <ArrowRightOutlined className="text-[10px]" />
        </Link>
      </div>
    </section>
  );
};

export default ExceptionTicketsPanel;
