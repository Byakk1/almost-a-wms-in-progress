import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import request from '../../utils/request';
import { useDashboardResource } from './useDashboardResource';
import { useTabStore } from '../../store/tabs';
import { useRole } from '../../router/permissions';
import { useI18n } from '../../i18n';
import QuickOrderModal from '../../components/workbench/QuickOrderModal';
import {
  V4Card,
  V4DataTable,
  V4DonutChart,
  V4KpiCard,
  V4Segmented,
  V4SplineChart,
  V4StatusPill,
  IconAlert,
  IconInbound,
  IconOutbound,
  IconRefresh,
  IconWarehouse,
  type SplinePoint,
  type V4Column,
  type V4Tone,
} from '../../components/v4';

interface LiveStats {
  todayInbound: number;
  todayOutbound: number;
  pendingOrders: number;
  pendingSignout: number;
  totalSkus: number;
  exceptionCount: number;
}

interface LiveTrend {
  labels: string[];
  inbound: number[];
  outbound: number[];
}

interface LiveCapacity {
  total: number;
  occupied: number;
  reserved: number;
  empty: number;
  utilizationRate: number;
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

interface ShipmentFeedRow {
  id: string;
  sourceType: 'outbound' | 'receiving';
  orderNo: string;
  customer: string;
  carrierOrType: string;
  skuCount: number;
  qty: number;
  status: string;
  createdAt: string;
}

interface AlertCardItem {
  id: string;
  title: string;
  code: string;
  detail: string;
  qtyLabel: string;
  tone: V4Tone;
  targetPath: string;
}

function statusToTone(raw: string): V4Tone {
  if (raw === 'EXCEPTION' || raw === 'CANCELLED') return 'red';
  if (raw === 'SHIPPED' || raw === 'SIGNED' || raw === 'PUTAWAY_COMPLETED') return 'green';
  if (raw === 'PICKING' || raw === 'PACKING' || raw === 'RECEIVING') return 'amber';
  return 'primary';
}

const Dashboard: React.FC = () => {
  const { tr } = useI18n();
  const role = useRole();
  const navigate = useNavigate();
  const addTab = useTabStore((s) => s.addTab);

  const [trendDays, setTrendDays] = useState<'7' | '30'>('7');
  const [feedFilter, setFeedFilter] = useState<'all' | 'outbound' | 'receiving' | 'exception'>('all');
  const [show30DayKpis, setShow30DayKpis] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [snapshotGapDays, setSnapshotGapDays] = useState<string[]>([]);

  useEffect(() => {
    if (role !== 'SUPER_ADMIN' && role !== 'WAREHOUSE_ADMIN' && role !== 'FINANCE') return;
    request
      .get('/storage-snapshots/gaps', { params: { days: 7 }, silentError: true } as any)
      .then((res: any) => {
        const missing = res?.data?.missingDays;
        setSnapshotGapDays(Array.isArray(missing) ? missing : []);
      })
      .catch(() => {
        // Non-blocking ops banner
      });
  }, [role]);

  const [feedRows, setFeedRows] = useState<ShipmentFeedRow[]>([]);
  const [alertItems, setAlertItems] = useState<AlertCardItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);

  const stats = useDashboardResource<LiveStats>('/dashboard/stats');
  const trend = useDashboardResource<LiveTrend>(`/dashboard/trend?days=${trendDays}`);
  const capacity = useDashboardResource<LiveCapacity>('/dashboard/warehouse-utilization');
  const todos = useDashboardResource<LiveTodo[]>('/dashboard/todos');
  const kpi = useDashboardResource<LiveKpi>('/dashboard/kpi?days=30');

  const openPage = useCallback(
    (path: string, title: string) => {
      addTab({ key: path, title, path, isModified: false });
      navigate(path);
    },
    [addTab, navigate]
  );

  const loadFeeds = useCallback(async () => {
    setFeedLoading(true);
    try {
      const [obRes, rxRes, exRes, invRes] = await Promise.allSettled([
        request.get('/outbound-orders', { params: { page: 1, pageSize: 12 } }),
        request.get('/receiving-orders', { params: { page: 1, pageSize: 8 } }),
        request.get('/outbound-exceptions'),
        request.get('/inventory', { params: { page: 1, pageSize: 8, lowStockOnly: 'true' } }),
      ]);

      const rows: ShipmentFeedRow[] = [];

      if (obRes.status === 'fulfilled') {
        const list = Array.isArray((obRes.value as any)?.data) ? (obRes.value as any).data : [];
        for (const o of list) {
          const items = Array.isArray(o.items) ? o.items : [];
          const qty = items.reduce((sum: number, it: any) => sum + Number(it.requiredQty ?? 0), 0);
          rows.push({
            id: `ob:${o.id}`,
            sourceType: 'outbound',
            orderNo: o.orderNo || o.id,
            customer: o.customer?.name || o.customerName || '—',
            carrierOrType: o.carrier || tr('Unassigned Carrier', '待指定承运商'),
            skuCount: items.length,
            qty: qty || Number(o.totalQuantity ?? 0),
            status: String(o.status ?? 'PENDING'),
            createdAt: o.createdAt ? String(o.createdAt).slice(0, 16).replace('T', ' ') : '—',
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
            orderNo: r.receivingNo || r.id,
            customer: r.customer?.name || r.customerName || '—',
            carrierOrType: tr('Inbound Receiving', '入库收货'),
            skuCount: items.length,
            qty: Number(r.expectedQuantity ?? r.actualQuantity ?? 0),
            status: st,
            createdAt: r.createdAt ? String(r.createdAt).slice(0, 16).replace('T', ' ') : '—',
          });
        }
      }

      setFeedRows(rows);

      const alerts: AlertCardItem[] = [];
      if (exRes.status === 'fulfilled') {
        const list = Array.isArray((exRes.value as any)?.data) ? (exRes.value as any).data : [];
        for (const ex of list.filter((e: any) => e.status === 'OPEN').slice(0, 3)) {
          alerts.push({
            id: `ex:${ex.id}`,
            title: ex.reason || ex.type || tr('Open Exception', '待处理异常'),
            code: ex.orderNo || ex.exceptionNo || ex.id,
            detail: ex.stage === 'POST_SHIP' ? tr('Post-Ship Issue', '发运后异常') : tr('Pre-Ship Issue', '发运前异常'),
            qtyLabel: tr('Action', '待处理'),
            tone: 'red',
            targetPath: '/outbound/exception',
          });
        }
      }

      if (invRes.status === 'fulfilled') {
        const list = Array.isArray((invRes.value as any)?.data) ? (invRes.value as any).data : [];
        for (const inv of list.slice(0, Math.max(0, 5 - alerts.length))) {
          const avail = Number(inv.availableQty ?? inv.quantity ?? 0);
          alerts.push({
            id: `inv:${inv.id}`,
            title: inv.product?.nameEn || inv.product?.nameZh || inv.productName || inv.sku || 'SKU',
            code: `${inv.sku || inv.product?.sku || '—'} · ${inv.locationCode || inv.location?.code || 'Bin'}`,
            detail: tr('Low stock alert', '低库存预警'),
            qtyLabel: `${avail} pcs`,
            tone: avail <= 10 ? 'red' : 'amber',
            targetPath: '/warehouse/inventory',
          });
        }
      }

      setAlertItems(alerts);
    } finally {
      setFeedLoading(false);
    }
  }, [tr]);

  useEffect(() => {
    void loadFeeds();
  }, [loadFeeds]);

  const handleRefreshAll = () => {
    stats.reload();
    trend.reload();
    capacity.reload();
    todos.reload();
    kpi.reload();
    void loadFeeds();
  };

  const splinePoints: SplinePoint[] = useMemo(() => {
    const t = trend.data;
    if (!t || !Array.isArray(t.labels) || t.labels.length === 0) return [];
    return t.labels.map((label, idx) => ({
      label,
      inbound: Number(t.inbound?.[idx] ?? 0),
      outbound: Number(t.outbound?.[idx] ?? 0),
    }));
  }, [trend.data]);

  const filteredFeed = useMemo(() => {
    if (feedFilter === 'all') return feedRows;
    if (feedFilter === 'exception') return feedRows.filter((r) => r.status === 'EXCEPTION');
    return feedRows.filter((r) => r.sourceType === feedFilter);
  }, [feedRows, feedFilter]);

  const capData = capacity.data;
  const capTotal = Math.max(1, capData?.total ?? 0);
  const storedPct = Math.round(((capData?.occupied ?? 0) / capTotal) * 100);
  const reservedPct = Math.round(((capData?.reserved ?? 0) / capTotal) * 100);
  const emptyPct = Math.max(0, 100 - storedPct - reservedPct);

  const columns: V4Column<ShipmentFeedRow>[] = [
    {
      key: 'orderNo',
      title: tr('Order / Tracking No', '单号'),
      dataIndex: 'orderNo',
      sortable: true,
      mono: true,
      render: (r) => (
        <span className="font-semibold text-v4-heading">{r.orderNo}</span>
      ),
    },
    {
      key: 'customer',
      title: tr('Customer', '客户'),
      dataIndex: 'customer',
      sortable: true,
    },
    {
      key: 'carrierOrType',
      title: tr('Channel / Carrier', '承运商 / 类型'),
      dataIndex: 'carrierOrType',
      render: (r) => <span className="text-v4-muted">{r.carrierOrType}</span>,
    },
    {
      key: 'qty',
      title: tr('Qty', '数量'),
      dataIndex: 'qty',
      sortable: true,
      align: 'right',
      render: (r) => (
        <span
          className="tabular-nums inline-flex min-w-[44px] items-center justify-center rounded-full px-2.5 py-0.5 text-[12px] font-bold"
          style={{ backgroundColor: 'var(--primary-tint)', color: 'var(--primary)' }}
        >
          {r.qty}
        </span>
      ),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      dataIndex: 'status',
      sortable: true,
      render: (r) => <V4StatusPill label={r.status} tone={statusToTone(r.status)} />,
    },
  ];

  const isBusy = stats.loading || trend.loading || capacity.loading || feedLoading;

  return (
    <div className="space-y-6">
      {/* PRD-305: P0 Storage Snapshot Continuity Alert Banner */}
      {snapshotGapDays.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[13px]"
          style={{
            borderColor: 'var(--red)',
            backgroundColor: 'color-mix(in srgb, var(--red) 8%, var(--surface))',
            color: 'var(--heading)',
          }}
        >
          <div className="flex items-center gap-2.5">
            <IconAlert size={18} />
            <span>
              <strong>{tr('Storage Snapshot Gap Detected:', '仓租日快照缺失告警：')}</strong>{' '}
              {tr(
                `Missing ${snapshotGapDays.length} day(s) in the last 7 days (${snapshotGapDays.join(', ')}). Monthly storage billing may be incomplete.`,
                `近 7 天缺少 ${snapshotGapDays.length} 天日快照（${snapshotGapDays.join('、')}），请立即排查定时任务并补跑快照，防止月结仓租漏算。`,
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => openPage('/fee/billing', 'Customer Bills')}
            className="v4-btn-ghost h-8 px-3 text-[12px] font-semibold"
          >
            {tr('Inspect Billing & Snapshots', '前往账单与快照中心')}
          </button>
        </div>
      )}

      {/* Row 1: 4 Live Floating KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
        <V4KpiCard
          icon={<IconWarehouse size={24} />}
          value={stats.data ? `${stats.data.totalSkus.toLocaleString()}+` : '—'}
          label={tr('In-Stock SKUs', '在库活跃 SKU')}
          subtext={tr('Active inventory across stocked bins', '当前各库位在库活跃商品')}
          tone="primary"
          onClick={() => openPage('/warehouse/inventory', 'Inventory Stock')}
        />
        <V4KpiCard
          icon={<IconInbound size={24} />}
          value={stats.data ? `${stats.data.todayInbound.toLocaleString()}` : '—'}
          label={tr("Today's Inbound", '今日入库件数')}
          subtext={tr(
            `${stats.data?.pendingOrders ?? 0} inbound orders in progress`,
            `当前 ${stats.data?.pendingOrders ?? 0} 笔入库单作业中`
          )}
          tone="green"
          onClick={() => openPage('/inbound/receiving', 'Inbound Receiving')}
        />
        <V4KpiCard
          icon={<IconOutbound size={24} />}
          value={stats.data ? `${stats.data.todayOutbound.toLocaleString()}` : '—'}
          label={tr("Today's Outbound", '今日出库件数')}
          subtext={tr(
            `${stats.data?.pendingSignout ?? 0} orders awaiting carrier handover`,
            `待承运商交接签出 ${stats.data?.pendingSignout ?? 0} 单`
          )}
          tone="amber"
          onClick={() => openPage('/outbound/picking', 'Outbound Shipping')}
        />
        <V4KpiCard
          icon={<IconAlert size={24} />}
          value={stats.data ? String(stats.data.exceptionCount) : '—'}
          label={tr('Open Exceptions', '待处理异常单')}
          subtext={
            (stats.data?.exceptionCount ?? 0) > 0
              ? tr('Active alerts requiring warehouse action', '需优先介入处理的异常单据')
              : tr('All warehouse operations running smoothly', '当前仓内各项作业运行平稳')
          }
          tone={(stats.data?.exceptionCount ?? 0) > 0 ? 'red' : 'chart2'}
          onClick={() => openPage('/exception/center', 'Exception Center')}
        />
      </div>

      {/* Row 2: 2:1 Inbound vs Outbound Spline Chart + Warehouse Capacity Donut */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <V4Card
          className="xl:col-span-8"
          title={tr('Inbound & Outbound Throughput Trend', '出入库吞吐量趋势')}
          subtitle={
            stats.updatedAt
              ? tr(
                  `Daily receiving and shipping volume · Updated ${stats.updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
                  `每日收货与发货件数走势 · 更新于 ${stats.updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                )
              : tr('Daily receiving and shipping volume across active warehouses', '每日仓库收货与发货件数走势')
          }
          extra={
            <div className="flex items-center gap-2">
              <V4Segmented
                value={trendDays}
                onChange={setTrendDays}
                options={[
                  { value: '7', label: tr('Last 7 Days', '近 7 日') },
                  { value: '30', label: tr('Last 30 Days', '近 30 日') },
                ]}
              />
              <button
                type="button"
                onClick={handleRefreshAll}
                title={tr('Refresh all metrics', '刷新全部数据')}
                className="v4-btn-ghost h-8 px-3 text-[12px]"
              >
                <IconRefresh className={isBusy ? 'animate-spin' : ''} />
              </button>
            </div>
          }
        >
          <V4SplineChart
            points={splinePoints}
            primaryLabel={tr('Outbound', '出库')}
            secondaryLabel={tr('Inbound', '入库')}
          />
        </V4Card>

        <V4Card
          className="xl:col-span-4"
          title={tr('Warehouse Capacity', '仓库库容利用率')}
          subtitle={
            capData
              ? tr(
                  `${capData.occupied + capData.reserved} of ${capData.total} storage bins allocated`,
                  `已占用与预留 ${capData.occupied + capData.reserved} / 共 ${capData.total} 个库位`
                )
              : tr('Syncing storage bin utilization…', '正在同步库位占用数据…')
          }
          overflowItems={[
            {
              key: 'map',
              label: tr('Open Bin Location Map', '打开库位大屏'),
              onClick: () => openPage('/warehouse/location', 'Bin Location Map'),
            },
            {
              key: 'kpis',
              label: show30DayKpis
                ? tr('Hide 30-Day KPIs', '收起近30天KPI')
                : tr('Show 30-Day KPIs', '展开近30天KPI'),
              onClick: () => setShow30DayKpis((v) => !v),
            },
          ]}
        >
          <V4DonutChart
            percent={capData?.utilizationRate ?? 0}
            centerLabel={tr('Utilized', '库容占用')}
            segments={[
              {
                label: tr(`Stored ${storedPct}%`, `已占用 ${storedPct}%`),
                value: capData?.occupied ?? 0,
                color: 'var(--chart-1)',
              },
              {
                label: tr(`Reserved ${reservedPct}%`, `预留 ${reservedPct}%`),
                value: capData?.reserved ?? 0,
                color: 'var(--chart-2)',
              },
              {
                label: tr(`Available ${emptyPct}%`, `空闲 ${emptyPct}%`),
                value: capData?.empty ?? 1,
                color: 'var(--chart-3)',
              },
            ]}
          />
        </V4Card>
      </div>

      {/* Optional Rolling 30-Day Operational KPI Strip */}
      {show30DayKpis && (
        <V4Card
          title={tr('30-Day Fulfillment & Quality KPIs', '近 30 天履约与库内质量指标')}
          subtitle={tr('Rolling 30-day operational efficiency & inventory accuracy', '滚动近 30 天履约时效与库内盘点准确率统计')}
        >
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {[
              {
                label: tr('Fulfillment Cycle', '平均履约周期'),
                val: kpi.data?.fulfillmentCycleHours != null ? `${kpi.data.fulfillmentCycleHours}h` : '—',
                sub: tr(`${kpi.data?.shippedOrderCount ?? 0} shipped`, `已发运 ${kpi.data?.shippedOrderCount ?? 0} 单`),
              },
              {
                label: tr('Same-Day Ship Rate', '当日发运率'),
                val: kpi.data?.sameDayShipRate != null ? `${kpi.data.sameDayShipRate}%` : '—',
                sub: tr('Local warehouse timezone', '按本地仓库时区'),
              },
              {
                label: 'Dock-to-Stock',
                val: kpi.data?.dockToStockHours != null ? `${kpi.data.dockToStockHours}h` : '—',
                sub: tr('Arrival to putaway', '到仓至整单上架'),
              },
              {
                label: tr('Location / SKU IRA', '库位/SKU 准确率'),
                val:
                  kpi.data?.iraLocationRate != null
                    ? `${kpi.data.iraLocationRate}% / ${kpi.data.iraSkuRate ?? '—'}%`
                    : '—',
                sub: tr('Approved cycle counts', '已审批盘点口径'),
              },
              {
                label: tr('Adjust Rate', '调库率'),
                val: kpi.data?.inventoryAdjustRate != null ? `${kpi.data.inventoryAdjustRate}%` : '—',
                sub: tr(`${kpi.data?.adjustTxCount ?? 0} adjustments`, `调库 ${kpi.data?.adjustTxCount ?? 0} 次`),
              },
              {
                label: tr('Post-Ship / Returns', '发运异常 / 退货'),
                val: `${kpi.data?.postShipExceptionCount ?? 0} / ${kpi.data?.returnOrderCount ?? 0}`,
                sub:
                  kpi.data?.returnAvgCycleHours != null
                    ? tr(`Avg ${kpi.data.returnAvgCycleHours}h`, `退货均耗 ${kpi.data.returnAvgCycleHours}h`)
                    : tr('30-day reverse ops', '近30天逆向记录'),
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-[16px] p-3.5"
                style={{ backgroundColor: 'var(--bg-elevated)' }}
              >
                <div className="text-[11px] font-semibold text-v4-muted truncate">{item.label}</div>
                <div className="mt-1 tabular-nums text-[18px] font-bold text-v4-heading">{item.val}</div>
                <div className="mt-0.5 text-[11px] text-v4-muted truncate">{item.sub}</div>
              </div>
            ))}
          </div>
        </V4Card>
      )}

      {/* Row 3: 2:1 Recent Shipments & Orders Table + Low Stock & Alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <V4Card
          className="xl:col-span-8"
          title={tr('Recent Operations Orders', '近期作业单据')}
          subtitle={tr('Real-time inbound receiving and outbound fulfillment queue', '实时同步的入库收货与出库履约任务队列')}
          extra={
            <V4Segmented
              value={feedFilter}
              onChange={setFeedFilter}
              options={[
                { value: 'all', label: tr('All', '全部'), count: feedRows.length },
                {
                  value: 'outbound',
                  label: tr('Outbound', '出库'),
                  count: feedRows.filter((r) => r.sourceType === 'outbound').length,
                },
                {
                  value: 'receiving',
                  label: tr('Inbound', '入库'),
                  count: feedRows.filter((r) => r.sourceType === 'receiving').length,
                },
                {
                  value: 'exception',
                  label: tr('Exception', '异常'),
                  count: feedRows.filter((r) => r.status === 'EXCEPTION').length,
                },
              ]}
            />
          }
        >
          <V4DataTable
            columns={columns}
            dataSource={filteredFeed.slice(0, 8)}
            rowKey="id"
            loading={feedLoading}
            emptyText={tr('No active orders in this filter', '当前筛选条件下暂无作业单据')}
            rowActions={(row) => [
              {
                key: 'open',
                label:
                  row.sourceType === 'receiving'
                    ? tr('Open Receiving', '进入收货管理')
                    : tr('Open Outbound', '进入出库管理'),
                onClick: () =>
                  openPage(
                    row.sourceType === 'receiving' ? '/inbound/receiving' : '/outbound/picking',
                    row.sourceType === 'receiving' ? 'Receiving Orders' : 'Outbound Orders'
                  ),
              },
              {
                key: 'wave',
                label: tr('Wave Management', '前往波次管理'),
                onClick: () => openPage('/outbound/wave', 'Wave Management'),
              },
            ]}
          />
        </V4Card>

        <V4Card
          className="xl:col-span-4"
          title={tr('Alerts & Low Stock', '异常预警与低库存')}
          subtitle={tr('Priority exceptions and SKUs below safety threshold', '待处理异常单据与低于安全库存阈值的商品')}
          overflowItems={[
            {
              key: 'kpi-toggle',
              label: show30DayKpis
                ? tr('Hide 30-Day KPIs', '收起30天KPI')
                : tr('View 30-Day KPIs', '查看30天KPI'),
              onClick: () => setShow30DayKpis((v) => !v),
            },
            {
              key: 'quick',
              label: tr('Quick Warehouse Action', '快捷作业入口'),
              onClick: () => setQuickOpen(true),
            },
          ]}
        >
          {alertItems.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-v4-muted">
              {tr('All stock levels and shipments are healthy.', '当前所有库存与发运状态均正常。')}
            </div>
          ) : (
            <div className="space-y-3">
              {alertItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openPage(item.targetPath, item.detail)}
                  className="flex w-full items-center justify-between gap-3 rounded-[16px] border-0 p-3 text-left transition-transform hover:-translate-y-0.5 cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px]"
                      style={{
                        backgroundColor:
                          item.tone === 'red' ? 'var(--status-red-bg)' : 'var(--status-amber-bg)',
                        color: item.tone === 'red' ? 'var(--status-red)' : 'var(--status-amber)',
                      }}
                    >
                      <IconAlert size={20} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold text-v4-ink">
                        {item.title}
                      </div>
                      <div className="mt-0.5 truncate v4-mono text-[11px] text-v4-muted">
                        {item.code}
                      </div>
                    </div>
                  </div>
                  <V4StatusPill label={item.qtyLabel} tone={item.tone} showDot={false} />
                </button>
              ))}
            </div>
          )}
        </V4Card>
      </div>

      <QuickOrderModal
        open={quickOpen}
        onClose={() => setQuickOpen(false)}
        onNavigate={openPage}
      />
    </div>
  );
};

export default Dashboard;
