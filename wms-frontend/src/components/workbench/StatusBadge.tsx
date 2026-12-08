import React from 'react';
import { STATUS_LABEL_MAP, type OperationStatus } from '../../types/workbench';

export interface StatusBadgeProps {
  readonly status: OperationStatus;
  readonly label?: string;
  readonly className?: string;
}

const BADGE_CLASS_MAP: Record<OperationStatus, string> = {
  inbound: 'wms-badge-inbound',
  picking: 'wms-badge-picking',
  outbound: 'wms-badge-outbound',
  exception: 'wms-badge-exception',
};

const DOT_CLASS_MAP: Record<OperationStatus, string> = {
  inbound: 'bg-wms-inbound',
  picking: 'bg-wms-picking',
  outbound: 'bg-wms-outbound',
  exception: 'bg-wms-exception wms-led-pulse',
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  label,
  className = '',
}) => {
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] text-[11px] font-semibold leading-5 whitespace-nowrap shrink-0 ${BADGE_CLASS_MAP[status]} ${className}`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full shrink-0 ${DOT_CLASS_MAP[status]}`}
      />
      <span>{label ?? STATUS_LABEL_MAP[status]}</span>
    </span>
  );
};

export default StatusBadge;
