export type OperationStatus = 'inbound' | 'picking' | 'outbound' | 'exception';

export interface WarehouseOption {
  readonly id?: string;
  readonly code: string;
  readonly name: string;
  readonly timezone?: string | null;
}

export interface KpiMetricItem {
  readonly id: 'inbound' | 'picking' | 'outbound' | 'utilization';
  readonly eyebrow: string;
  readonly title: string;
  readonly value: string;
  readonly unit: string;
  readonly deltaLabel: string;
  readonly deltaTone: 'positive' | 'urgent' | 'neutral';
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly accentKind: OperationStatus;
}

export interface OrderWaveRecord {
  readonly id: string;
  readonly sourceType: 'outbound' | 'receiving';
  readonly rawStatus: string;
  readonly orderNo: string;
  readonly waveOrDock: string;
  readonly customer: string;
  readonly carrier: string;
  readonly skuCount: number;
  readonly unitCount: number;
  readonly binLocation: string;
  readonly status: OperationStatus;
  readonly slaText: string;
  readonly isOverdue: boolean;
  readonly isUrgentSla?: boolean;
}

export interface ZoneCapacityItem {
  readonly id: string;
  readonly zoneName: string;
  readonly occupied: number;
  readonly reserved?: number;
  readonly empty?: number;
  readonly total: number;
  readonly rate: number;
  readonly tone: OperationStatus;
}

export interface ExceptionTicketItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly orderRef: string;
  readonly detail: string;
  readonly elapsed: string;
  readonly severity: 'critical' | 'high';
}

export const STATUS_FILTER_TABS: readonly {
  readonly key: 'all' | OperationStatus;
  readonly label: string;
}[] = [
  { key: 'all', label: '全部' },
  { key: 'inbound', label: '入库' },
  { key: 'picking', label: '拣货/作业中' },
  { key: 'outbound', label: '已发运' },
  { key: 'exception', label: '异常预警' },
];

export const STATUS_LABEL_MAP: Record<OperationStatus, string> = {
  inbound: '入库',
  picking: '作业中',
  outbound: '已发运',
  exception: '异常预警',
};

export const WORKBENCH_COPY = {
  searchPlaceholder: '搜索单号 / 跟踪号 / 客户 / 承运商 (按 / 聚焦)',
  monitorTitle: '实时作业监控',
  zoneTitle: '库区容量分布',
  exceptionTitle: '待处理出库异常',
  openDetailText: '查看单据',
  waveActionText: '波次管理',
  handleNowText: '前往处理',
} as const;
