import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import request from '../../utils/request';
import { useDashboardResource } from './useDashboardResource';
import { useTabStore } from '../../store/tabs';
import { useRole } from '../../router/permissions';
import { useSystemModules } from '../../contexts/SystemModulesContext';
import { useI18n } from '../../i18n';
import QuickOrderModal from '../../components/workbench/QuickOrderModal';
import {
  V4Card,
  V4DataTable,
  V4DonutChart,
  V4StatusPill,
  IconAlert,
  IconInbound,
  IconOutbound,
  IconRefresh,
  IconWarehouse,
  type V4Column,
  type V4Tone,
} from '../../components/v4';
import {
  AnimatedNumber,
  ArrowUpRightIcon,
  DeltaPill,
  MiniBarSpark,
  MiniSegmentedBar,
  MiniSparkline,
  MiniWaffleGrid,
  OrderPreviewPanel,
  SlidingSegmented,
  ThroughputComboChart,
  type BreakdownSlice,
  type CapacityBucket,
  type ComboDayPoint,
  type LazyOrderDetail,
  type PreviewOrderSummary,
} from './DashboardMicroWidgets';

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
  breakdownDimension?: 'customer' | 'carrier';
  topBreakdown?: BreakdownSlice[][];
}

interface LiveZoneCapacity {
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
  zones?: LiveZoneCapacity[];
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

interface ShipmentFeedRow extends PreviewOrderSummary {
  skuCount: number;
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
  if (raw === 'EXCEPTION' || raw === 'CANCELLED' || raw === 'ON_HOLD_FUNDS' || raw === 'ON_HOLD_PRICING') return 'red';
  if (raw === 'SHIPPED' || raw === 'SIGNED' || raw === 'PUTAWAY_COMPLETED') return 'green';
  if (raw === 'PICKING' || raw === 'PACKING' || raw === 'RECEIVING') return 'amber';
  return 'primary';
}

const Dashboard: React.FC = () => {
  const { tr } = useI18n();
  const role = useRole();
  const { billingEnabled } = useSystemModules();
  const navigate = useNavigate();
  const addTab = useTabStore((s) => s.addTab);

  const [trendDays, setTrendDays] = useState<'7' | '30'>('7');
  const [feedFilter, setFeedFilter] = useState<'all' | 'outbound' | 'receiving' | 'exception'>('all');
  const [pinnedDateLabel, setPinnedDateLabel] = useState<string | null>(null);
  const [show30DayKpis, setShow30DayKpis] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [snapshotGapDays, setSnapshotGapDays] = useState<string[]>([]);

  // Interactive micro-chart hover states (live-scrub KPI headlines & bidirectional capacity highlight)
  const [hoverOutIdx, setHoverOutIdx] = useState<number | null>(null);
  const [hoverInIdx, setHoverInIdx] = useState<number | null>(null);
  const [activeCapBucket, setActiveCapBucket] = useState<CapacityBucket | null>(null);
  const [hoveredZone, setHoveredZone] = useState<string | null>(null);

  // Lazy-loaded right-hand order preview state + in-memory cache (zero N+1 on initial load)
  const [selectedOrder, setSelectedOrder] = useState<ShipmentFeedRow | null>(null);
  const [previewDetail, setPreviewDetail] = useState<LazyOrderDetail | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const detailCacheRef = useRef<Map<string, LazyOrderDetail>>(new Map());
  const ordersSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!billingEnabled) {
      setSnapshotGapDays([]);
      return;
    }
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
  }, [role, billingEnabled]);

  const [feedRows, setFeedRows] = useState<ShipmentFeedRow[]>([]);
  const [alertItems, setAlertItems] = useState<AlertCardItem[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);

  const stats = useDashboardResource<LiveStats>('/dashboard/stats');
  // Dedicated 7-day trend for KPI live-scrub sparklines & yesterday baselines
  const trend7 = useDashboardResource<LiveTrend>('/dashboard/trend?days=7');
  const trend30 = useDashboardResource<LiveTrend>(trendDays === '30' ? '/dashboard/trend?days=30' : null);
  const capacity = useDashboardResource<LiveCapacity>('/dashboard/warehouse-utilization');
  const todos = useDashboardResource<LiveTodo[]>('/dashboard/todos');
  const kpi = useDashboardResource<LiveKpi>(show30DayKpis ? '/dashboard/kpi?days=30' : null);

  const activeTrend = trendDays === '30' && trend30.data ? trend30 : trend7;

  const openPage = useCallback(
    (path: string, title: string) => {
      addTab({ key: path, title, path, isModified: false });
      navigate(path);
    },
    [addTab, navigate],
  );

  const scrollToOrders = useCallback(() => {
    ordersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const loadFeeds = useCallback(async () => {
    setFeedLoading(true);
    try {
      const [obRes, rxRes, exRes, invRes] = await Promise.allSettled([
        request.get('/outbound-orders', { params: { page: 1, pageSize: 16 } }),
        request.get('/receiving-orders', { params: { page: 1, pageSize: 10 } }),
        request.get('/outbound-exceptions'),
        request.get('/inventory', { params: { page: 1, pageSize: 8, lowStockOnly: 'true' } }),
      ]);

      const rows: ShipmentFeedRow[] = [];

      if (obRes.status === 'fulfilled') {
        const list = Array.isArray((obRes.value as any)?.data) ? (obRes.value as any).data : [];
        for (const o of list) {
          const items = Array.isArray(o.items) ? o.items : [];
          const qty = items.reduce((sum: number, it: any) => sum + Number(it.requiredQty ?? 0), 0);
          const iso = o.createdAt ? String(o.createdAt) : '';
          rows.push({
            id: `ob:${o.id}`,
            rawId: String(o.id),
            sourceType: 'outbound',
            orderNo: o.orderNo || o.id,
            customer: o.customer?.name || o.customerName || '—',
            carrierOrType: o.carrier || tr('Unassigned Carrier', '待指定承运商'),
            skuCount: items.length,
            qty: qty || Number(o.totalQuantity ?? 0),
            status: String(o.status ?? 'PENDING'),
            createdAt: iso ? iso.slice(0, 16).replace('T', ' ') : '—',
            dateLabel: iso.length >= 10 ? iso.slice(5, 10) : '',
          });
        }
      }

      if (rxRes.status === 'fulfilled') {
        const list = Array.isArray((rxRes.value as any)?.data) ? (rxRes.value as any).data : [];
        for (const r of list) {
          const st = String(r.status ?? 'PENDING');
          if (st === 'PUTAWAY_COMPLETED' || st === 'EXCEPTION_CLOSED') continue;
          const items = Array.isArray(r.items) ? r.items : [];
          const iso = r.createdAt ? String(r.createdAt) : '';
          rows.push({
            id: `rx:${r.id}`,
            rawId: String(r.id),
            sourceType: 'receiving',
            orderNo: r.receivingNo || r.id,
            customer: r.customer?.name || r.customerName || '—',
            carrierOrType: r.trackingNo || tr('Inbound Receiving', '入库收货'),
            skuCount: items.length,
            qty: Number(r.expectedQuantity ?? r.actualQuantity ?? 0),
            status: st,
            createdAt: iso ? iso.slice(0, 16).replace('T', ' ') : '—',
            dateLabel: iso.length >= 10 ? iso.slice(5, 10) : '',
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

  const loadOrderPreview = useCallback(
    async (row: ShipmentFeedRow) => {
      setSelectedOrder(row);

      const cached = detailCacheRef.current.get(row.id);
      if (cached) {
        setPreviewDetail(cached);
        setPreviewLoading(false);
        return;
      }

      setPreviewDetail(null);
      setPreviewLoading(true);
      try {
        const endpoint =
          row.sourceType === 'receiving'
            ? `/receiving-orders/${row.rawId}`
            : `/outbound-orders/${row.rawId}`;
        const res: any = await request.get(endpoint, { silentError: true } as any);
        const d = res?.data;
        if (!d) return;

        const mapped: LazyOrderDetail =
          row.sourceType === 'receiving'
            ? {
                orderNo: d.receivingNo || row.orderNo,
                status: String(d.status || row.status),
                customerName: d.customer?.name || row.customer,
                warehouseCode: d.warehouse?.code || d.warehouse?.name || '—',
                carrierOrTracking: d.trackingNo || tr('ASN Receiving', '入库预报'),
                createdAt: d.createdAt ? String(d.createdAt).slice(0, 16).replace('T', ' ') : row.createdAt,
                notes: d.notes ?? null,
                items: (Array.isArray(d.items) ? d.items : []).map((it: any) => ({
                  sku: it.product?.sku || it.sku || '—',
                  name: it.product?.nameZh || it.product?.nameEn || it.product?.name || '',
                  qty: Number(it.expectedQty ?? it.receivedQty ?? 0),
                })),
              }
            : {
                orderNo: d.orderNo || row.orderNo,
                status: String(d.status || row.status),
                customerName: d.customer?.name || row.customer,
                warehouseCode: d.warehouse?.code || d.warehouse?.name || '—',
                carrierOrTracking: [d.carrier, d.trackingNo].filter(Boolean).join(' · ') || row.carrierOrType,
                createdAt: d.createdAt ? String(d.createdAt).slice(0, 16).replace('T', ' ') : row.createdAt,
                notes: d.notes ?? null,
                items: (Array.isArray(d.items) ? d.items : []).map((it: any) => ({
                  sku: it.product?.sku || it.sku || '—',
                  name: it.product?.nameZh || it.product?.nameEn || it.product?.name || '',
                  qty: Number(it.requiredQty ?? it.packedQty ?? 0),
                })),
              };

        detailCacheRef.current.set(row.id, mapped);
        setPreviewDetail(mapped);
      } catch {
        // Fallback smoothly to summary data already on screen
      } finally {
        setPreviewLoading(false);
      }
    },
    [tr],
  );

  const handleSelectOrderRow = useCallback(
    async (row: ShipmentFeedRow) => {
      if (selectedOrder?.id === row.id) {
        setSelectedOrder(null);
        setPreviewDetail(null);
        return;
      }
      await loadOrderPreview(row);
    },
    [selectedOrder?.id, loadOrderPreview],
  );

  const handleRefreshAll = () => {
    detailCacheRef.current.clear();
    stats.reload();
    trend7.reload();
    if (trendDays === '30') trend30.reload();
    capacity.reload();
    todos.reload();
    if (show30DayKpis) kpi.reload();
    void loadFeeds();
  };

  const comboPoints: ComboDayPoint[] = useMemo(() => {
    const t = activeTrend.data;
    if (!t || !Array.isArray(t.labels) || t.labels.length === 0) return [];
    return t.labels.map((label, idx) => ({
      label,
      inbound: Number(t.inbound?.[idx] ?? 0),
      outbound: Number(t.outbound?.[idx] ?? 0),
      breakdown: t.topBreakdown?.[idx] ?? [],
    }));
  }, [activeTrend.data]);

  // 7-day micro-chart series + live-scrubbed headline values
  const labels7 = useMemo(() => trend7.data?.labels ?? [], [trend7.data]);
  const out7Series = useMemo(() => trend7.data?.outbound ?? [], [trend7.data]);
  const in7Series = useMemo(() => trend7.data?.inbound ?? [], [trend7.data]);

  const outScrubbing = hoverOutIdx !== null && out7Series[hoverOutIdx] !== undefined;
  const outDisplayVal = outScrubbing
    ? Number(out7Series[hoverOutIdx] ?? 0)
    : stats.data?.todayOutbound;
  const outComparePrev = outScrubbing
    ? (hoverOutIdx > 0 ? Number(out7Series[hoverOutIdx - 1] ?? 0) : 0)
    : (out7Series.length >= 2 ? Number(out7Series[out7Series.length - 2] ?? 0) : 0);
  const outSubLabel = outScrubbing
    ? `${labels7[hoverOutIdx] ?? ''} · ${tr('vs', '较')} ${outComparePrev.toLocaleString()}`
    : `/ ${outComparePrev.toLocaleString()} ${tr('prev day', '昨日')}`;

  const inScrubbing = hoverInIdx !== null && in7Series[hoverInIdx] !== undefined;
  const inDisplayVal = inScrubbing
    ? Number(in7Series[hoverInIdx] ?? 0)
    : stats.data?.todayInbound;
  const inComparePrev = inScrubbing
    ? (hoverInIdx > 0 ? Number(in7Series[hoverInIdx - 1] ?? 0) : 0)
    : (in7Series.length >= 2 ? Number(in7Series[in7Series.length - 2] ?? 0) : 0);
  const inSubLabel = inScrubbing
    ? `${labels7[hoverInIdx] ?? ''} · ${tr('vs', '较')} ${inComparePrev.toLocaleString()}`
    : `/ ${inComparePrev.toLocaleString()} ${tr('prev day', '昨日')}`;

  // Todo counts for top 4 "Priority Actions Today" cards
  const todoMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const t of todos.data ?? []) {
      map[t.type] = Number(t.count ?? 0);
    }
    return map;
  }, [todos.data]);

  const priorityActions = useMemo(
    () => [
      {
        key: 'exceptions',
        title: tr('Open Exceptions', '待处理异常单'),
        count: stats.data?.exceptionCount ?? 0,
        summary:
          (stats.data?.exceptionCount ?? 0) > 0
            ? tr('Filter exception orders below, or click ↗ for center.', '点击卡片原地筛选下方异常单，点 ↗ 进入异常中心。')
            : tr('No blocked orders across active warehouses.', '当前仓内无异常阻断单据，运行平稳。'),
        tone: ((stats.data?.exceptionCount ?? 0) > 0 ? 'red' : 'green') as V4Tone,
        icon: <IconAlert size={16} />,
        onCardClick: () => {
          setPinnedDateLabel(null);
          setFeedFilter('exception');
          scrollToOrders();
        },
        onJumpClick: () => openPage('/exception/center', 'Exception Center'),
      },
      {
        key: 'low-stock',
        title: tr('Low Stock Alerts', '低于安全库存'),
        count: todoMap.inventory ?? 0,
        summary:
          (todoMap.inventory ?? 0) > 0
            ? tr('View SKUs below threshold on right, or ↗ for stock.', '点击定位下方低库存预警列表，点 ↗ 进入实时库存。')
            : tr('All tracked SKUs above safety threshold.', '全部已设安全线商品库存充足。'),
        tone: ((todoMap.inventory ?? 0) > 0 ? 'amber' : 'green') as V4Tone,
        icon: <IconWarehouse size={16} />,
        onCardClick: () => {
          setSelectedOrder(null);
          setPreviewDetail(null);
          scrollToOrders();
        },
        onJumpClick: () => openPage('/warehouse/inventory', 'Inventory Stock'),
      },
      {
        key: 'receiving',
        title: tr('Pending Receiving', '待完成收货单'),
        count: todoMap.receiving ?? 0,
        summary:
          (todoMap.receiving ?? 0) > 0
            ? tr('Filter active inbound ASNs below, or ↗ for dock.', '点击卡片原地筛选下方待收货单，点 ↗ 进入收货页。')
            : tr('Dock receiving queue is completely clear.', '当前月台无积压待收货单据。'),
        tone: ((todoMap.receiving ?? 0) > 0 ? 'primary' : 'green') as V4Tone,
        icon: <IconInbound size={16} />,
        onCardClick: () => {
          setPinnedDateLabel(null);
          setFeedFilter('receiving');
          scrollToOrders();
        },
        onJumpClick: () => openPage('/inbound/receiving', 'Inbound Receiving'),
      },
      {
        key: 'putaway',
        title: tr('Pending Putaway', '待上架任务'),
        count: todoMap.putaway ?? 0,
        summary:
          (todoMap.putaway ?? 0) > 0
            ? tr('Received stock waiting to be shelved into bins.', '已收货库存待分配库位并扫码上架。')
            : tr('All received cartons have been shelved.', '全部已收货物均已上架归位。'),
        tone: ((todoMap.putaway ?? 0) > 0 ? 'amber' : 'green') as V4Tone,
        icon: <IconOutbound size={16} />,
        onCardClick: () => openPage('/inbound/putaway', 'Putaway Tasks'),
        onJumpClick: () => openPage('/inbound/putaway', 'Putaway Tasks'),
      },
    ],
    [stats.data?.exceptionCount, todoMap, tr, openPage, scrollToOrders],
  );

  const filteredFeed = useMemo(() => {
    let base = feedRows;
    if (feedFilter === 'exception') {
      base = base.filter((r) => r.status === 'EXCEPTION');
    } else if (feedFilter !== 'all') {
      base = base.filter((r) => r.sourceType === feedFilter);
    }
    if (pinnedDateLabel) {
      base = base.filter((r) => r.dateLabel === pinnedDateLabel);
    }
    return base;
  }, [feedRows, feedFilter, pinnedDateLabel]);

  const displayedFeed = useMemo(() => filteredFeed.slice(0, 8), [filteredFeed]);

  // Linear-style keyboard navigation (↑ / ↓ / Enter / Esc) when previewing orders
  useEffect(() => {
    if (!selectedOrder) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        setSelectedOrder(null);
        setPreviewDetail(null);
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        openPage(
          selectedOrder.sourceType === 'receiving' ? '/inbound/receiving' : '/outbound/picking',
          selectedOrder.sourceType === 'receiving' ? 'Receiving Orders' : 'Outbound Orders',
        );
        return;
      }

      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && displayedFeed.length > 0) {
        e.preventDefault();
        const curIdx = displayedFeed.findIndex((r) => r.id === selectedOrder.id);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          curIdx === -1
            ? 0
            : (curIdx + delta + displayedFeed.length) % displayedFeed.length;
        const nextRow = displayedFeed[nextIdx];
        if (nextRow && nextRow.id !== selectedOrder.id) {
          void loadOrderPreview(nextRow);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedOrder, displayedFeed, loadOrderPreview, openPage]);

  const capData = capacity.data;
  const capTotal = Math.max(1, capData?.total ?? 0);
  const capUsed = (capData?.occupied ?? 0) + (capData?.reserved ?? 0);
  const storedPct = Math.round(((capData?.occupied ?? 0) / capTotal) * 100);
  const reservedPct = Math.round(((capData?.reserved ?? 0) / capTotal) * 100);
  const emptyPct = Math.max(0, 100 - storedPct - reservedPct);
  const topZones = (capData?.zones ?? []).slice(0, 4);

  const columns: V4Column<ShipmentFeedRow>[] = useMemo(
    () => [
      {
        key: 'orderNo',
        title: tr('Order No', '单号'),
        dataIndex: 'orderNo',
        sortable: true,
        mono: true,
        render: (r) => {
          const isSelected = selectedOrder?.id === r.id;
          return (
            <div
              className="flex items-center gap-2 pl-2 -ml-2 transition-all duration-120"
              style={{
                borderLeft: isSelected
                  ? '3px solid var(--text-heading)'
                  : '3px solid transparent',
              }}
            >
              <span
                className="inline-block h-1.5 w-1.5 rounded-full shrink-0"
                style={{
                  backgroundColor:
                    r.sourceType === 'receiving' ? 'var(--status-green)' : 'var(--text-heading)',
                }}
              />
              <span className="font-semibold text-v4-heading">{r.orderNo}</span>
            </div>
          );
        },
      },
      ...(billingEnabled
        ? [
            {
              key: 'customer',
              title: tr('Customer', '货主'),
              dataIndex: 'customer' as const,
              sortable: true,
            },
          ]
        : []),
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
          <span className="tabular-nums font-semibold text-v4-heading">{r.qty}</span>
        ),
      },
      {
        key: 'status',
        title: tr('Status', '状态'),
        dataIndex: 'status',
        sortable: true,
        render: (r) => <V4StatusPill label={r.status} tone={statusToTone(r.status)} />,
      },
    ],
    [billingEnabled, selectedOrder?.id, tr],
  );

  // Contextual quick floor shortcut for the currently previewed order
  const quickFloorShortcut = useMemo(() => {
    if (!selectedOrder) return null;
    const st = previewDetail?.status || selectedOrder.status;
    if (st === 'EXCEPTION') {
      return {
        label: tr('Resolve Exception', '处理异常'),
        onClick: () => openPage('/outbound/exception', 'Exception Handling'),
      };
    }
    if (selectedOrder.sourceType === 'receiving') {
      return {
        label: tr('Open PDA Receive', 'PDA 扫码收货'),
        onClick: () => openPage('/pda', 'PDA Scanner'),
      };
    }
    if (st === 'PICKED' || st === 'PACKING') {
      return {
        label: tr('S2 Pack Station', 'S2 打包工位'),
        onClick: () => openPage('/floor/pack-by-sku', 'Pack Station'),
      };
    }
    if (st === 'ALLOCATED' || st === 'WAVE_ASSIGNED' || st === 'PICKING') {
      return {
        label: tr('Pick Workbench', '拣货工作台'),
        onClick: () => openPage('/outbound/pick-workbench', 'Pick Workbench'),
      };
    }
    return null;
  }, [selectedOrder, previewDetail?.status, tr, openPage]);

  const isBusy = stats.loading || activeTrend.loading || capacity.loading || feedLoading;
  const totalOutPeriod = useMemo(
    () => comboPoints.reduce((sum, p) => sum + p.outbound, 0),
    [comboPoints],
  );
  const totalInPeriod = useMemo(
    () => comboPoints.reduce((sum, p) => sum + p.inbound, 0),
    [comboPoints],
  );

  return (
    <div className="space-y-5">
      {/* Compact Monochrome Operations Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="m-0 text-[20px] font-bold tracking-tight text-v4-heading">
              {tr('Operations Overview', '仓内运营总览')}
            </h1>
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium"
              style={{
                borderColor: 'var(--border-subtle)',
                backgroundColor: 'var(--bg-card)',
                color: 'var(--text-secondary)',
              }}
            >
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--status-green)' }}
              />
              {stats.updatedAt
                ? tr(
                    `Live · ${stats.updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
                    `已同步 · ${stats.updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
                  )
                : tr('Syncing…', '同步中…')}
            </span>
          </div>
          <p className="mt-1 mb-0 text-[12.5px] text-v4-muted">
            {tr(
              'Real-time receiving, fulfillment velocity, bin occupancy, and priority exceptions across active warehouses.',
              '实时掌握入库收货、出库履约吞吐、库位利用率与今日优先处理事项。',
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SlidingSegmented
            value={trendDays}
            onChange={(next) => {
              setTrendDays(next);
              setPinnedDateLabel(null);
            }}
            options={[
              { value: '7', label: tr('7 Days', '近 7 日') },
              { value: '30', label: tr('30 Days', '近 30 日') },
            ]}
          />
          <button
            type="button"
            onClick={() => setShow30DayKpis((v) => !v)}
            className="v4-btn-ghost h-8 px-3 text-[12px]"
          >
            {show30DayKpis ? tr('Hide 30d KPIs', '收起 30 天指标') : tr('30d KPIs', '30 天履约指标')}
          </button>
          <button
            type="button"
            onClick={handleRefreshAll}
            title={tr('Refresh all metrics', '刷新全部数据')}
            className="v4-btn-ghost h-8 px-2.5 text-[12px]"
          >
            <IconRefresh className={isBusy ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={() => setQuickOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3.5 text-[12px] font-semibold transition-opacity hover:opacity-90 cursor-pointer border-0"
            style={{ backgroundColor: 'var(--text-heading)', color: 'var(--bg-card)' }}
          >
            <span>{tr('Quick Action', '快捷作业')}</span>
            <ArrowUpRightIcon size={13} />
          </button>
        </div>
      </div>

      {/* PRD-305: Storage Snapshot Continuity Alert Banner (3PL Billing Mode Only) */}
      {billingEnabled && snapshotGapDays.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-[12.5px]"
          style={{
            borderColor: 'var(--status-red)',
            backgroundColor: 'var(--status-red-bg)',
            color: 'var(--text-heading)',
          }}
        >
          <div className="flex items-center gap-2.5">
            <IconAlert size={16} />
            <span>
              <strong>{tr('Storage Snapshot Gap:', '仓租日快照缺失告警：')}</strong>{' '}
              {tr(
                `Missing ${snapshotGapDays.length} day(s) (${snapshotGapDays.join(', ')}). Monthly storage billing may be incomplete.`,
                `近 7 天缺少 ${snapshotGapDays.length} 天快照（${snapshotGapDays.join('、')}），请及时补跑防止月结漏算。`,
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => openPage('/fee/billing', 'Customer Bills')}
            className="v4-btn-ghost h-7 px-3 text-[11.5px] font-semibold"
          >
            {tr('Inspect Snapshots', '前往账单快照')}
          </button>
        </div>
      )}

      {/* Row 1: Priority Actions Today (Card Body = In-Place Filter, ↗ Button = Direct Jump) */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[12px] font-semibold uppercase tracking-wider text-v4-muted">
            {tr('Priority Actions Today', '今日优先处理')}
          </span>
          <span className="text-[11.5px] text-v4-muted">
            {tr('Click card to filter in place · Click ↗ to open full page', '点卡片原地聚焦筛选 · 点右上角 ↗ 直达完整页面')}
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          {priorityActions.map((card) => (
            <div
              key={card.key}
              role="button"
              tabIndex={0}
              onClick={card.onCardClick}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  card.onCardClick();
                }
              }}
              className="group flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all duration-150 hover:-translate-y-[1px] hover:shadow-sm cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                    style={{
                      backgroundColor:
                        card.tone === 'red'
                          ? 'var(--status-red-bg)'
                          : card.tone === 'amber'
                            ? 'var(--status-amber-bg)'
                            : card.tone === 'green'
                              ? 'var(--status-green-bg)'
                              : 'var(--bg-elevated)',
                      color:
                        card.tone === 'red'
                          ? 'var(--status-red)'
                          : card.tone === 'amber'
                            ? 'var(--status-amber)'
                            : card.tone === 'green'
                              ? 'var(--status-green)'
                              : 'var(--text-heading)',
                    }}
                  >
                    {card.icon}
                  </span>
                  <span className="text-[13px] font-semibold text-v4-heading truncate">
                    {card.title}
                  </span>
                </div>
                <span className="flex items-center gap-1.5 shrink-0">
                  <V4StatusPill label={String(card.count)} tone={card.tone} showDot={false} />
                  <button
                    type="button"
                    title={tr('Open full workspace', '进入完整工作台')}
                    onClick={(e) => {
                      e.stopPropagation();
                      card.onJumpClick();
                    }}
                    className="flex h-6 w-6 items-center justify-center rounded-md border-0 bg-transparent text-v4-muted hover:bg-v4-elevated hover:text-v4-heading cursor-pointer transition-colors duration-120"
                  >
                    <ArrowUpRightIcon
                      size={14}
                      className="transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                    />
                  </button>
                </span>
              </div>
              <p className="mt-2 mb-0 text-[11.5px] leading-relaxed text-v4-muted line-clamp-2">
                {card.summary}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Row 2: 4 Live-Scrubbing Monochrome KPI Cards with Interactive SVG Micro-Charts */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {/* Card 1: Today's Outbound + Interactive 7d Sparkline */}
        <div
          onClick={() => openPage('/outbound/picking', 'Outbound Shipping')}
          onMouseLeave={() => setHoverOutIdx(null)}
          className="rounded-xl border p-4 cursor-pointer transition-all duration-150 hover:-translate-y-[1px] hover:shadow-sm"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-v4-muted">
              {outScrubbing
                ? tr(`Outbound · ${labels7[hoverOutIdx!] ?? ''}`, `出库量 · ${labels7[hoverOutIdx!] ?? ''}`)
                : tr("Today's Outbound", '今日出库件数')}
            </span>
            <DeltaPill current={outDisplayVal ?? 0} previous={outComparePrev} />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <AnimatedNumber
              value={outDisplayVal}
              instant={outScrubbing}
              className="text-[24px] font-bold tracking-tight text-v4-heading"
            />
            <span className="text-[12px] text-v4-muted tabular-nums">{outSubLabel}</span>
          </div>
          <div className="mt-3" onClick={(e) => e.stopPropagation()}>
            <MiniSparkline
              values={out7Series}
              hoveredIdx={hoverOutIdx}
              onHoverIdx={setHoverOutIdx}
              strokeColor="var(--text-heading)"
              height={40}
            />
          </div>
        </div>

        {/* Card 2: Today's Inbound + Interactive 7d Mini Bar Chart */}
        <div
          onClick={() => openPage('/inbound/receiving', 'Inbound Receiving')}
          onMouseLeave={() => setHoverInIdx(null)}
          className="rounded-xl border p-4 cursor-pointer transition-all duration-150 hover:-translate-y-[1px] hover:shadow-sm"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-v4-muted">
              {inScrubbing
                ? tr(`Inbound · ${labels7[hoverInIdx!] ?? ''}`, `入库量 · ${labels7[hoverInIdx!] ?? ''}`)
                : tr("Today's Inbound", '今日入库件数')}
            </span>
            <DeltaPill current={inDisplayVal ?? 0} previous={inComparePrev} />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <AnimatedNumber
              value={inDisplayVal}
              instant={inScrubbing}
              className="text-[24px] font-bold tracking-tight text-v4-heading"
            />
            <span className="text-[12px] text-v4-muted tabular-nums">{inSubLabel}</span>
          </div>
          <div className="mt-3" onClick={(e) => e.stopPropagation()}>
            <MiniBarSpark
              values={in7Series}
              hoveredIdx={hoverInIdx}
              onHoverIdx={setHoverInIdx}
              height={40}
            />
          </div>
        </div>

        {/* Card 3: Bin Utilization + Interactive 4x10 Waffle Dot Matrix */}
        <div
          onClick={() => openPage('/warehouse/location', 'Bin Location Map')}
          className="rounded-xl border p-4 cursor-pointer transition-all duration-150 hover:-translate-y-[1px] hover:shadow-sm"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-v4-muted">
              {hoveredZone
                ? tr(`Zone ${hoveredZone}`, `库区 ${hoveredZone}`)
                : tr('Bin Utilization', '库位占用率')}
            </span>
            <span className="text-[11.5px] font-semibold tabular-nums text-v4-heading">
              {capData ? `${capData.utilizationRate}%` : '—'}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <AnimatedNumber
              value={capData ? capUsed : null}
              className="text-[24px] font-bold tracking-tight text-v4-heading"
            />
            <span className="text-[12px] text-v4-muted tabular-nums">
              / {capData ? capData.total.toLocaleString() : '—'} {tr('bins', '库位')}
            </span>
          </div>
          <div className="mt-3" onClick={(e) => e.stopPropagation()}>
            <MiniWaffleGrid
              occupied={capData?.occupied ?? 0}
              reserved={capData?.reserved ?? 0}
              empty={capData?.empty ?? 0}
              total={capData?.total ?? 40}
              activeBucket={activeCapBucket}
              onHoverBucket={setActiveCapBucket}
            />
          </div>
        </div>

        {/* Card 4: Active SKUs & Handover Queue + Interactive Segmented Bar */}
        <div
          onClick={() => openPage('/warehouse/inventory', 'Inventory Stock')}
          className="rounded-xl border p-4 cursor-pointer transition-all duration-150 hover:-translate-y-[1px] hover:shadow-sm"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-v4-muted">
              {tr('In-Stock SKUs', '在库活跃 SKU')}
            </span>
            <span className="text-[11.5px] text-v4-muted tabular-nums">
              {tr(`${stats.data?.pendingSignout ?? 0} handover`, `${stats.data?.pendingSignout ?? 0} 待交接`)}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <AnimatedNumber
              value={stats.data?.totalSkus}
              className="text-[24px] font-bold tracking-tight text-v4-heading"
            />
            <span className="text-[12px] text-v4-muted tabular-nums">
              / {todoMap.inventory ?? 0} {tr('low stock', '低库存')}
            </span>
          </div>
          <div className="mt-4 space-y-1.5" onClick={(e) => e.stopPropagation()}>
            <MiniSegmentedBar
              segments={[
                {
                  key: 'healthy',
                  label: tr('Healthy SKUs', '库存健康'),
                  value: Math.max(0, (stats.data?.totalSkus ?? 0) - (todoMap.inventory ?? 0)),
                  color: 'var(--text-heading)',
                },
                {
                  key: 'low',
                  label: tr('Low Stock', '低库存预警'),
                  value: todoMap.inventory ?? 0,
                  color: 'var(--status-amber)',
                },
                {
                  key: 'exc',
                  label: tr('Exceptions', '异常单'),
                  value: stats.data?.exceptionCount ?? 0,
                  color: 'var(--status-red)',
                },
              ]}
            />
            <div className="flex items-center justify-between text-[10.5px] text-v4-muted tabular-nums">
              <span>{tr('Healthy', '健康')}</span>
              <span>{tr('Low / Exception', '预警 / 异常')}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: 2:1 Magnetic Throughput Combo Chart + Warehouse Capacity & Interactive Per-Zone Bars */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <V4Card
          className="xl:col-span-8"
          title={tr('Inbound & Outbound Throughput', '出入库吞吐量趋势')}
          subtitle={tr(
            `${trendDays}-day window · Outbound ${totalOutPeriod.toLocaleString()} pcs · Inbound ${totalInPeriod.toLocaleString()} pcs`,
            `近 ${trendDays} 天累计 · 出库 ${totalOutPeriod.toLocaleString()} 件 · 入库 ${totalInPeriod.toLocaleString()} 件`,
          )}
        >
          <ThroughputComboChart
            points={comboPoints}
            outboundLabel={tr('Outbound', '出库')}
            inboundLabel={tr('Inbound', '入库')}
            breakdownDimension={activeTrend.data?.breakdownDimension ?? (billingEnabled ? 'customer' : 'carrier')}
            pinnedDateLabel={pinnedDateLabel}
            onTogglePinDate={(label) => {
              setPinnedDateLabel(label);
              if (label) scrollToOrders();
            }}
          />
        </V4Card>

        <V4Card
          className="xl:col-span-4"
          title={tr('Warehouse Capacity by Zone', '库容利用率与库区分布')}
          subtitle={
            capData
              ? tr(
                  `${capUsed} of ${capData.total} bins allocated (${capData.empty} free)`,
                  `已占用/预留 ${capUsed} / 共 ${capData.total} 库位（空闲 ${capData.empty}）`,
                )
              : tr('Syncing bin occupancy…', '正在同步库位数据…')
          }
          overflowItems={[
            {
              key: 'map',
              label: tr('Open Bin Location Map', '打开库位大屏'),
              onClick: () => openPage('/warehouse/location', 'Bin Location Map'),
            },
          ]}
        >
          <div className="space-y-4">
            <V4DonutChart
              percent={capData?.utilizationRate ?? 0}
              centerLabel={tr('Utilized', '库容占用')}
              segments={[
                {
                  label: tr(`Stored ${storedPct}%`, `已占用 ${storedPct}%`),
                  value: capData?.occupied ?? 0,
                  color: 'var(--text-heading)',
                },
                {
                  label: tr(`Reserved ${reservedPct}%`, `预留 ${reservedPct}%`),
                  value: capData?.reserved ?? 0,
                  color: 'var(--status-amber)',
                },
                {
                  label: tr(`Available ${emptyPct}%`, `空闲 ${emptyPct}%`),
                  value: capData?.empty ?? 1,
                  color: 'var(--border-subtle)',
                },
              ]}
            />

            {topZones.length > 0 && (
              <div className="space-y-1.5 border-t border-v4-border pt-3">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-v4-muted">
                  <span>{tr('Top Zones', '核心库区占用')}</span>
                  <span className="font-normal normal-case">{tr('Click to inspect', '点击进入库位')}</span>
                </div>
                {topZones.map((z) => {
                  const pct = Math.min(100, Math.max(0, Math.round(z.utilizationRate)));
                  const isHov = hoveredZone === z.zone;
                  return (
                    <button
                      key={z.zone}
                      type="button"
                      onMouseEnter={() => {
                        setHoveredZone(z.zone);
                        setActiveCapBucket('occupied');
                      }}
                      onMouseLeave={() => {
                        setHoveredZone(null);
                        setActiveCapBucket(null);
                      }}
                      onClick={() =>
                        openPage(
                          `/warehouse/location?zone=${encodeURIComponent(z.zone)}`,
                          'Bin Location Map',
                        )
                      }
                      className="w-full rounded-lg border-0 bg-transparent px-1.5 py-1 text-left cursor-pointer transition-colors duration-120 hover:bg-v4-elevated"
                    >
                      <div className="flex items-center justify-between text-[11.5px] tabular-nums">
                        <span className="font-medium text-v4-heading truncate flex items-center gap-1">
                          <span>{z.zone}</span>
                          {isHov && <ArrowUpRightIcon size={11} className="text-v4-muted" />}
                        </span>
                        <span className="text-v4-muted">
                          {z.occupied + z.reserved}/{z.total} ({pct}%)
                        </span>
                      </div>
                      <div
                        className="mt-1 h-[5px] w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor:
                              pct >= 90
                                ? 'var(--status-red)'
                                : pct >= 75
                                  ? 'var(--status-amber)'
                                  : 'var(--text-heading)',
                            transition: 'width 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </V4Card>
      </div>

      {/* Optional Rolling 30-Day Fulfillment & Quality KPI Strip */}
      {show30DayKpis && (
        <V4Card
          title={tr('30-Day Fulfillment & Quality KPIs', '近 30 天履约与库内质量指标')}
          subtitle={tr('Rolling 30-day operational efficiency & inventory accuracy', '滚动近 30 天履约时效与盘点准确率统计')}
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
                sub: tr('Warehouse local timezone', '按本地仓库时区'),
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
                className="rounded-xl p-3"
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

      {/* Row 4: 2:1 Interactive Orders Queue ↔ Contextual Right Preview / Alerts */}
      <div ref={ordersSectionRef} className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <V4Card
          className="xl:col-span-8"
          title={
            <div className="flex flex-wrap items-center gap-2">
              <span>{tr('Recent Operations Orders', '近期作业单据')}</span>
              {pinnedDateLabel && (
                <button
                  type="button"
                  onClick={() => setPinnedDateLabel(null)}
                  className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                  style={{
                    borderColor: 'var(--text-heading)',
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-heading)',
                  }}
                >
                  <span>{tr(`Filtered: ${pinnedDateLabel}`, `已筛选：${pinnedDateLabel}`)}</span>
                  <span>×</span>
                </button>
              )}
            </div>
          }
          subtitle={tr(
            'Click a row to inspect inline on the right · Use ↑ ↓ Enter Esc for keyboard triage',
            '点击单据右侧原地预览 · 支持键盘 ↑ ↓ 切单、Enter 打开、Esc 返回',
          )}
          extra={
            <SlidingSegmented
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
            dataSource={displayedFeed}
            rowKey="id"
            loading={feedLoading}
            selectedRowKey={selectedOrder?.id ?? null}
            onRowClick={(row) => void handleSelectOrderRow(row)}
            emptyText={
              pinnedDateLabel
                ? tr(
                    `No recent orders created on ${pinnedDateLabel}. Click the date pill above to clear filter.`,
                    `${pinnedDateLabel} 暂无近期作业单据，点击上方日期胶囊可清除筛选。`,
                  )
                : tr('No active orders in this filter', '当前筛选条件下暂无作业单据')
            }
            rowActions={(row) => [
              {
                key: 'preview',
                label: tr('Inline Preview', '右侧原地预览'),
                onClick: () => void handleSelectOrderRow(row),
              },
              {
                key: 'open',
                label:
                  row.sourceType === 'receiving'
                    ? tr('Open Receiving', '进入收货管理')
                    : tr('Open Outbound', '进入出库管理'),
                onClick: () =>
                  openPage(
                    row.sourceType === 'receiving' ? '/inbound/receiving' : '/outbound/picking',
                    row.sourceType === 'receiving' ? 'Receiving Orders' : 'Outbound Orders',
                  ),
              },
            ]}
          />
        </V4Card>

        <V4Card
          className="xl:col-span-4"
          title={
            selectedOrder
              ? tr('Order Inspector', '单据即时预览')
              : tr('Alerts & Low Stock', '异常预警与低库存')
          }
          subtitle={
            selectedOrder
              ? tr('Loaded on demand with local cache', '按需拉取并缓存当前单据明细')
              : tr('Priority exceptions and SKUs below safety threshold', '待处理异常单据与低于安全库存阈值的商品')
          }
        >
          {selectedOrder ? (
            <OrderPreviewPanel
              summary={selectedOrder}
              detail={previewDetail}
              loading={previewLoading}
              tone={statusToTone(previewDetail?.status || selectedOrder.status)}
              hideCustomer={!billingEnabled}
              onClose={() => {
                setSelectedOrder(null);
                setPreviewDetail(null);
              }}
              onOpenFullPage={() =>
                openPage(
                  selectedOrder.sourceType === 'receiving' ? '/inbound/receiving' : '/outbound/picking',
                  selectedOrder.sourceType === 'receiving' ? 'Receiving Orders' : 'Outbound Orders',
                )
              }
              onQuickFloorAction={quickFloorShortcut?.onClick}
              quickFloorLabel={quickFloorShortcut?.label}
            />
          ) : alertItems.length === 0 ? (
            <div className="py-10 text-center text-[13px] text-v4-muted">
              {tr('All stock levels and shipments are healthy.', '当前所有库存与发运状态均正常。')}
            </div>
          ) : (
            <div className="space-y-2.5">
              {alertItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openPage(item.targetPath, item.detail)}
                  className="group flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition-all duration-150 hover:-translate-y-[1px] cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                      style={{
                        backgroundColor:
                          item.tone === 'red' ? 'var(--status-red-bg)' : 'var(--status-amber-bg)',
                        color:
                          item.tone === 'red' ? 'var(--status-red)' : 'var(--status-amber)',
                      }}
                    >
                      <IconAlert size={17} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-semibold text-v4-heading">
                        {item.title}
                      </div>
                      <div className="mt-0.5 truncate v4-mono text-[11px] text-v4-muted">
                        {item.code}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <V4StatusPill label={item.qtyLabel} tone={item.tone} showDot={false} />
                    <ArrowUpRightIcon
                      size={13}
                      className="text-v4-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                    />
                  </div>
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
