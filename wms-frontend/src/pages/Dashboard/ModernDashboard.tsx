import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import request from '../../utils/request';
import { useDashboardResource } from './useDashboardResource';
import { useWorkbenchSearch } from '../../layouts/modern/ModernAppLayout';
import { useTabStore } from '../../store/tabs';
import type {
  ExceptionTicketItem,
  KpiMetricItem,
  OperationStatus,
  OrderWaveRecord,
  ZoneCapacityItem,
} from '../../types/workbench';
import KpiTelemetryMatrix from '../../components/workbench/KpiTelemetryMatrix';
import OrderWaveMonitorTable, {
  type StatusFilterKey,
} from '../../components/workbench/OrderWaveMonitorTable';
import ZoneCapacityPanel from '../../components/workbench/ZoneCapacityPanel';
import ExceptionTicketsPanel from '../../components/workbench/ExceptionTicketsPanel';
import QuickOrderModal from '../../components/workbench/QuickOrderModal';

interface LiveStats {
  todayInbound: number;
  todayOutbound: number;
  pendingOrders: number;
  pendingSignout: number;
  totalSkus: number;
  exceptionCount: number;
}

interface LiveZone {
  zone: string;
  total: number;
  occupied: number;
  reserved: number;
  empty: number;
  utilizationRate: number;
}

interface LiveCapacity {
  total: number;
  occupied: number;
  reserved: number;
  empty: number;
  utilizationRate: number;
  zones?: LiveZone[];
}

interface LiveTodo {
  id: string;
  type: string;
  title: string;
  count: number;
}

interface LiveKpi {
  windowDays: number;
  shippedOrderCount: number;
  fulfillmentCycleHours: number | null;
  sameDayShipRate: number | null;
  dockToStockHours: number | null;
  iraLocationRate: number | null;
  iraSkuRate: number | null;
  inventoryAdjustRate: number | null;
  adjustTxCount: number;
  postShipExceptionCount: number;
  returnOrderCount: number;
  returnAvgCycleHours: number | null;
}

export interface ModernDashboardProps {
  readonly className?: string;
}

function mapOutboundStatus(raw: string): OperationStatus {
  if (raw === 'EXCEPTION') return 'exception';
  if (raw === 'SHIPPED' || raw === 'SIGNED') return 'outbound';
  return 'picking';
}

function mapReceivingStatus(raw: string): OperationStatus {
  if (raw === 'EXCEPTION') return 'exception';
  return 'inbound';
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
  const diffMin = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60_000));
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr} 小时前`;
  return `${Math.floor(diffHr / 24)} 天前`;
}

function zoneTone(rate: number): OperationStatus {
  if (rate >= 85) return 'exception';
  if (rate >= 65) return 'picking';
  if (rate >= 35) return 'outbound';
  return 'inbound';
}

export const ModernDashboard: React.FC<ModernDashboardProps> = ({
  className = '',
}) => {
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [activeStatus, setActiveStatus] = useState<StatusFilterKey>('all');
  const [liveRecords, setLiveRecords] = useState<OrderWaveRecord[]>([]);
  const [liveTickets, setLiveTickets] = useState<ExceptionTicketItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  const navigate = useNavigate();
  const addTab = useTabStore((s) => s.addTab);
  const { globalSearchQuery } = useWorkbenchSearch();

  const stats = useDashboardResource<LiveStats>('/dashboard/stats');
  const capacity = useDashboardResource<LiveCapacity>('/dashboard/warehouse-utilization');
  const todos = useDashboardResource<LiveTodo[]>('/dashboard/todos');
  const kpi = useDashboardResource<LiveKpi>('/dashboard/kpi?days=30');

  const loadOperationalFeed = useCallback(async () => {
    setFeedLoading(true);
    try {
      const [obRes, rxRes, exRes] = await Promise.allSettled([
        request.get('/outbound-orders', { params: { page: 1, pageSize: 15 } }),
        request.get('/receiving-orders', { params: { page: 1, pageSize: 10 } }),
        request.get('/outbound-exceptions'),
      ]);

      const rows: OrderWaveRecord[] = [];

      if (obRes.status === 'fulfilled') {
        const list = Array.isArray((obRes.value as any)?.data) ? (obRes.value as any).data : [];
        for (const o of list) {
          const st = String(o.status ?? 'PENDING');
          const items = Array.isArray(o.items) ? o.items : [];
          const unitCount = items.reduce((s: number, it: any) => s + Number(it.requiredQty ?? 0), 0);
          rows.push({
            id: `ob:${o.id}`,
            sourceType: 'outbound',
            rawStatus: st,
            orderNo: o.orderNo || o.id,
            waveOrDock: o.trackingNo || o.customerRef || st,
            customer: o.customer?.name || o.customerName || '—',
            carrier: o.carrier || '未指定承运商',
            skuCount: items.length,
            unitCount: unitCount || Number(o.totalQuantity ?? 0),
            binLocation: o.warehouse?.code || o.warehouseCode || '—',
            status: mapOutboundStatus(st),
            slaText: formatShortTime(o.createdAt),
            isOverdue: st === 'EXCEPTION',
            isUrgentSla: st === 'PICKING' || st === 'PACKING',
          });
        }
      }

      if (rxRes.status === 'fulfilled') {
        const list = Array.isArray((rxRes.value as any)?.data) ? (rxRes.value as any).data : [];
        for (const r of list) {
          const st = String(r.status ?? 'PENDING');
          if (st === 'PUTAWAY_COMPLETED' || st === 'EXCEPTION_CLOSED') continue;
          const items = Array.isArray(r.items) ? r.items : [];
          rows.push({
            id: `rx:${r.id}`,
            sourceType: 'receiving',
            rawStatus: st,
            orderNo: r.receivingNo || r.id,
            waveOrDock: r.storageType || st,
            customer: r.customer?.name || r.customerName || '—',
            carrier: '入库收货',
            skuCount: items.length,
            unitCount: Number(r.expectedQuantity ?? r.actualQuantity ?? 0),
            binLocation: r.warehouse?.code || r.warehouseCode || '—',
            status: mapReceivingStatus(st),
            slaText: formatShortTime(r.createdAt),
            isOverdue: st === 'EXCEPTION',
            isUrgentSla: st === 'RECEIVING' || st === 'PUTAWAY_PENDING',
          });
        }
      }

      setLiveRecords(rows);

      if (exRes.status === 'fulfilled') {
        const list = Array.isArray((exRes.value as any)?.data) ? (exRes.value as any).data : [];
        const openOnly = list
          .filter((ex: any) => ex.status === 'OPEN')
          .slice(0, 6)
          .map((ex: any): ExceptionTicketItem => ({
            id: ex.id,
            code: ex.exceptionNo || ex.id,
            title: `${ex.stage === 'POST_SHIP' ? '发运后异常' : '发运前异常'} · ${ex.type || '异常'}`,
            orderRef: ex.orderNo || ex.outboundOrder?.orderNo || '—',
            detail: ex.reason || '待仓库处理',
            elapsed: formatShortTime(ex.createdAt),
            severity: ex.stage === 'POST_SHIP' ? 'critical' : 'high',
          }));
        setLiveTickets(openOnly);
      } else {
        setLiveTickets([]);
      }
    } finally {
      setFeedLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOperationalFeed();
  }, [loadOperationalFeed]);

  const todoMap = useMemo(() => {
    const m: Record<string, number> = {};
    for (const t of todos.data ?? []) {
      m[t.type] = t.count;
    }
    return m;
  }, [todos.data]);

  const kpiItems: readonly KpiMetricItem[] = useMemo(() => {
    const s = stats.data;
    const c = capacity.data;
    const pendingReceiving = todoMap.receiving ?? 0;
    const pendingPutaway = todoMap.putaway ?? 0;
    const lowStock = todoMap.inventory ?? 0;
    const excCount = s?.exceptionCount ?? 0;

    return [
      {
        id: 'inbound',
        eyebrow: 'INBOUND & PUTAWAY',
        title: '今日实收 / 待入库',
        value: s ? String(s.todayInbound) : '—',
        unit: '件',
        deltaLabel: `待收货 ${pendingReceiving} 单`,
        deltaTone: pendingReceiving > 0 ? 'neutral' : 'positive',
        subtitle: `待上架任务 ${pendingPutaway} 笔`,
        accentKind: 'inbound',
      },
      {
        id: 'picking',
        eyebrow: 'OUTBOUND PACKING',
        title: '今日打包 / 待签出',
        value: s ? String(s.todayOutbound) : '—',
        unit: '件',
        deltaLabel: `待签出 ${s?.pendingSignout ?? 0} 单`,
        deltaTone: 'neutral',
        subtitle: `在途收货待办 ${s?.pendingOrders ?? 0} · 在库 SKU ${s?.totalSkus ?? 0}`,
        accentKind: 'picking',
      },
      {
        id: 'outbound',
        eyebrow: 'ALERTS & LOW STOCK',
        title: '异常单据 / 安全库存',
        value: s ? String(excCount) : '—',
        unit: '单',
        deltaLabel: excCount > 0 ? `${excCount} 项异常` : '无积压异常',
        deltaTone: excCount > 0 ? 'urgent' : 'positive',
        subtitle: lowStock > 0 ? `低库存预警 ${lowStock} 个 SKU` : '全部 SKU 高于安全库存线',
        subtitleAccent: lowStock > 0,
        accentKind: excCount > 0 || lowStock > 0 ? 'exception' : 'outbound',
      },
      {
        id: 'utilization',
        eyebrow: 'WAREHOUSE CAPACITY',
        title: '库位实时利用率',
        value: c ? `${c.utilizationRate.toFixed(1)}%` : '—',
        unit: '',
        deltaLabel: c ? `空闲 ${c.empty} 位` : '同步中',
        deltaTone: c && c.utilizationRate >= 85 ? 'urgent' : 'positive',
        subtitle: c
          ? `已占用 ${c.occupied} · 已保留 ${c.reserved} / 总计 ${c.total}`
          : '读取库位实时状态...',
        accentKind: 'outbound',
      },
    ];
  }, [stats.data, capacity.data, todoMap]);

  const liveZones: readonly ZoneCapacityItem[] = useMemo(() => {
    const rawZones = capacity.data?.zones ?? [];
    return rawZones.map((z) => ({
      id: z.zone,
      zoneName: z.zone === '未分区' ? '未分区库位' : `${z.zone} 区`,
      occupied: z.occupied + z.reserved,
      reserved: z.reserved,
      empty: z.empty,
      total: z.total,
      rate: z.utilizationRate,
      tone: zoneTone(z.utilizationRate),
    }));
  }, [capacity.data]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilterKey, number> = {
      all: liveRecords.length,
      inbound: 0,
      picking: 0,
      outbound: 0,
      exception: 0,
    };
    for (const row of liveRecords) {
      counts[row.status] += 1;
    }
    return counts;
  }, [liveRecords]);

  const filteredRecords = useMemo(() => {
    const q = globalSearchQuery.trim().toLowerCase();
    return liveRecords.filter((row) => {
      if (activeStatus !== 'all' && row.status !== activeStatus) return false;
      if (!q) return true;
      return (
        row.orderNo.toLowerCase().includes(q) ||
        row.waveOrDock.toLowerCase().includes(q) ||
        row.customer.toLowerCase().includes(q) ||
        row.carrier.toLowerCase().includes(q) ||
        row.binLocation.toLowerCase().includes(q)
      );
    });
  }, [liveRecords, activeStatus, globalSearchQuery]);

  const handleRefresh = () => {
    stats.reload();
    capacity.reload();
    todos.reload();
    kpi.reload();
    loadOperationalFeed();
  };

  const handleQuickNavigate = (path: string, title: string) => {
    addTab({ key: path, title, path, isModified: false });
    navigate(path);
  };

  const kpiCards = [
    {
      label: '平均履约周期',
      value: kpi.data?.fulfillmentCycleHours != null ? `${kpi.data.fulfillmentCycleHours} h` : '—',
      sub: `近 30 天发运 ${kpi.data?.shippedOrderCount ?? 0} 单`,
    },
    {
      label: '当日发运率',
      value: kpi.data?.sameDayShipRate != null ? `${kpi.data.sameDayShipRate}%` : '—',
      sub: '按仓库本地时区口径',
    },
    {
      label: 'Dock-to-Stock',
      value: kpi.data?.dockToStockHours != null ? `${kpi.data.dockToStockHours} h` : '—',
      sub: '到仓至整单上架完成',
    },
    {
      label: '库位 IRA / SKU 准确率',
      value:
        kpi.data?.iraLocationRate != null
          ? `${kpi.data.iraLocationRate}% / ${kpi.data.iraSkuRate ?? '—'}%`
          : '—',
      sub: '已审批盘点单统计',
    },
    {
      label: '调库率 / 次数',
      value: kpi.data?.inventoryAdjustRate != null ? `${kpi.data.inventoryAdjustRate}%` : '—',
      sub: `近 30 天调库 ${kpi.data?.adjustTxCount ?? 0} 次`,
    },
    {
      label: '发运后异常 / 退货',
      value: `${kpi.data?.postShipExceptionCount ?? 0} / ${kpi.data?.returnOrderCount ?? 0}`,
      sub:
        kpi.data?.returnAvgCycleHours != null
          ? `退货均耗 ${kpi.data.returnAvgCycleHours} h`
          : '近 30 天逆向记录',
    },
  ];

  const isBusy = stats.loading || capacity.loading || todos.loading || kpi.loading || feedLoading;

  return (
    <div className={`p-4 lg:p-5 max-w-[1680px] mx-auto space-y-4 ${className}`}>
      {/* Compact Workspace Sub-Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <h1 className="m-0 text-[18px] font-bold tracking-tight text-wms-ink">
            仓储调度实时工作台
          </h1>
          <span className="wms-mono text-[11px] px-2 py-0.5 rounded-[4px] bg-wms-surface border border-wms-border text-wms-ink-muted">
            {stats.updatedAt
              ? `已同步 ${stats.updatedAt.toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}`
              : '实时同步中'}
          </span>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          className="h-8 px-3 inline-flex items-center gap-1.5 rounded-[4px] border border-wms-border-strong bg-wms-surface text-[12px] font-medium text-wms-ink hover:border-wms-accent hover:text-wms-accent active:translate-y-[1px] transition-all cursor-pointer"
        >
          <ReloadOutlined className={isBusy ? 'animate-spin' : ''} />
          <span>刷新数据</span>
        </button>
      </div>

      {/* Top 4-Column Live KPI Telemetry Matrix */}
      <KpiTelemetryMatrix items={kpiItems} />

      {/* Rolling 30-Day Operational KPI Strip (/dashboard/kpi?days=30) */}
      <section
        aria-label="近30天履约与质量KPI"
        className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5"
      >
        {kpiCards.map((card) => (
          <div
            key={card.label}
            className="rounded-[6px] bg-wms-surface border border-wms-border-strong px-3 py-2.5"
          >
            <div className="text-[11px] font-medium text-wms-ink-muted truncate">{card.label}</div>
            <div className="wms-mono text-[16px] font-bold text-wms-ink mt-1">{card.value}</div>
            <div className="text-[11px] text-wms-ink-muted mt-0.5 truncate">{card.sub}</div>
          </div>
        ))}
      </section>

      {/* Main Asymmetric 70% / 30% Operational Split */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,7fr)_minmax(310px,3fr)] gap-4 items-start">
        {/* Left 70%: Live Order & Receiving Monitoring Table */}
        <OrderWaveMonitorTable
          records={filteredRecords}
          activeStatus={activeStatus}
          statusCounts={statusCounts}
          totalLiveCount={liveRecords.length}
          loading={feedLoading}
          onChangeStatus={setActiveStatus}
          onOpenOrder={(row) =>
            row.sourceType === 'receiving'
              ? handleQuickNavigate('/inbound/receiving', '收货列表')
              : row.status === 'exception'
                ? handleQuickNavigate('/outbound/exception', '出货异常')
                : handleQuickNavigate('/outbound/picking', '出库列表')
          }
          onOpenWave={() => handleQuickNavigate('/outbound/wave', '波次管理')}
        />

        {/* Right 30%: Live Zone Capacity + Live Exception Tickets + Primary CTA */}
        <div className="flex flex-col gap-4 min-w-0">
          <ZoneCapacityPanel zones={liveZones} />

          <ExceptionTicketsPanel
            tickets={liveTickets}
            onResolveTicket={() => handleQuickNavigate('/outbound/exception', '出货异常')}
          />

          <button
            type="button"
            onClick={() => setCreateModalOpen(true)}
            className="w-full h-[44px] px-4 rounded-[6px] border-0 bg-wms-accent hover:bg-wms-accent-hover active:bg-wms-accent-active active:translate-y-[1px] text-white text-[14px] font-bold tracking-wide inline-flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <PlusOutlined className="text-[15px]" />
            <span>快速进入作业工作台</span>
          </button>
        </div>
      </div>

      <QuickOrderModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onNavigate={handleQuickNavigate}
      />
    </div>
  );
};

export default ModernDashboard;
