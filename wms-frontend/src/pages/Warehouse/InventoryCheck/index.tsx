import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Col,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
} from 'antd';
import {
  CheckCircleOutlined,
  EyeOutlined,
  PlayCircleOutlined,
  RedoOutlined,
} from '@ant-design/icons';
import request from '../../../utils/request';
import { useCan } from '../../../router/permissions';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import {
  V4Card,
  V4DataTable,
  V4ExportButton,
  V4FilterBar,
  V4KpiCard,
  V4PageHeader,
  V4StatusPill,
  IconAlert,
  IconDashboard,
  IconInbound,
  IconPlus,
  IconTransit,
  IconWarehouse,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface StockCountRow {
  id: string;
  countNo: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  type: 'FULL' | 'CYCLE' | 'SPOT';
  blind: boolean;
  isOpening: boolean;
  status: 'DRAFT' | 'COUNTING' | 'REVIEW' | 'APPROVED' | 'CANCELLED';
  thresholdPct: number;
  scopeNote: string | null;
  lineCount: number;
  countedLines: number;
  varianceLines: number | null;
  locationIraPct: number | null;
  skuAccuracyPct: number | null;
  createdBy: string | null;
  approvedBy: string | null;
  createdAt: string;
}

interface StockCountLine {
  id: string;
  locationId: string;
  locationCode: string;
  zone: string | null;
  sku: string;
  productName: string;
  barcode: string | null;
  customerName: string;
  batchNo: string | null;
  snapshotQty: number | null;
  countedQty: number | null;
  recountQty: number | null;
  finalQty: number | null;
  movementSinceStart: number | null;
  varianceQty: number | null;
  status: 'PENDING' | 'COUNTED' | 'RECOUNT_REQUIRED' | 'RECOUNTED' | 'APPROVED';
  note: string | null;
}

interface StockCountDetail
  extends Omit<StockCountRow, 'lineCount' | 'countedLines' | 'varianceLines'> {
  startedAt: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  remark: string | null;
  accuracy: {
    totalLines: number;
    matchedLines: number;
    totalLocations: number;
    matchedLocations: number;
    locationIraPct: number;
    skuAccuracyPct: number;
  } | null;
  lines: StockCountLine[];
}

interface IraSummary {
  approvedCount: number;
  inProgressCount: number;
  reviewCount: number;
  locationIraPct: number | null;
  skuAccuracyPct: number | null;
}

const STATUS_META: Record<
  StockCountRow['status'],
  { tone: V4Tone; en: string; zh: string }
> = {
  DRAFT: { tone: 'neutral', en: 'Draft', zh: '草稿' },
  COUNTING: { tone: 'primary', en: 'Counting', zh: '盘点中' },
  REVIEW: { tone: 'amber', en: 'In Review', zh: '待审批' },
  APPROVED: { tone: 'green', en: 'Approved', zh: '已审批' },
  CANCELLED: { tone: 'neutral', en: 'Cancelled', zh: '已取消' },
};

const TYPE_META: Record<StockCountRow['type'], { en: string; zh: string }> = {
  FULL: { en: 'Full Count', zh: '全盘' },
  CYCLE: { en: 'Cycle Count', zh: '循环盘点' },
  SPOT: { en: 'Spot Check', zh: '抽盘' },
};

const LINE_STATUS_META: Record<
  StockCountLine['status'],
  { tone: V4Tone; en: string; zh: string }
> = {
  PENDING: { tone: 'neutral', en: 'Pending', zh: '待盘点' },
  COUNTED: { tone: 'primary', en: 'Counted', zh: '已初盘' },
  RECOUNT_REQUIRED: { tone: 'red', en: 'Recount Needed', zh: '需复盘' },
  RECOUNTED: { tone: 'chart2', en: 'Recounted', zh: '已复盘' },
  APPROVED: { tone: 'green', en: 'Approved', zh: '已确认' },
};

const InventoryCheckPage: React.FC = () => {
  const { tr, locale } = useI18n();
  const canCreate = useCan('stockCount.create');
  const canCount = useCan('stockCount.count');
  const canApprove = useCan('stockCount.approve');

  const [warehouses, setWarehouses] = useState<
    Array<{ id: string; code: string; name: string }>
  >([]);
  const [ira, setIra] = useState<IraSummary | null>(null);

  // List state
  const [rows, setRows] = useState<StockCountRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  // Filter state
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm();

  // Detail drawer state
  const [detail, setDetail] = useState<StockCountDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [qtyEdits, setQtyEdits] = useState<Record<string, number | null>>({});
  const [dirtyLineIds, setDirtyLineIds] = useState<Set<string>>(new Set());
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [scanCode, setScanCode] = useState('');
  const [linePage, setLinePage] = useState(1);
  const [linePageSize, setLinePageSize] = useState(20);

  const loadIra = useCallback(async () => {
    try {
      const res: any = await request.get('/stock-counts/ira-summary');
      setIra(res?.data ?? null);
    } catch {
      // handled by request interceptor
    }
  }, []);

  const loadList = useCallback(
    async (
      targetPage = page,
      targetPageSize = pageSize,
      filters = {
        warehouseId: warehouseFilter,
        type: typeFilter,
        status: statusFilter,
      }
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/stock-counts', {
          params: {
            page: targetPage,
            pageSize: targetPageSize,
            status: filters.status || undefined,
            type: filters.type || undefined,
            warehouseId: filters.warehouseId || undefined,
          },
        });
        setRows(res?.data ?? []);
        setTotal(res?.pagination?.total ?? 0);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, warehouseFilter, typeFilter, statusFilter]
  );

  useEffect(() => {
    loadIra();
    request
      .get('/warehouses')
      .then((res: any) => setWarehouses(res?.data ?? []))
      .catch(() => {});
  }, [loadIra]);

  useEffect(() => {
    loadList(page, pageSize, {
      warehouseId: warehouseFilter,
      type: typeFilter,
      status: statusFilter,
    });
  }, [loadList, page, pageSize, warehouseFilter, typeFilter, statusFilter]);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const res: any = await request.get(`/stock-counts/${id}`);
      const d: StockCountDetail | undefined = res?.data;
      if (!d) return;
      setDetail(d);
      setLinePage(1);
      const map: Record<string, number | null> = {};
      for (const l of d.lines ?? []) {
        map[l.id] = l.status === 'RECOUNT_REQUIRED' ? null : (l.finalQty ?? null);
      }
      setQtyEdits(map);
      setDirtyLineIds(new Set());
      setSelectedLineIds([]);
    } catch {
      // handled by request interceptor
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const refreshAll = async (openDetailId?: string) => {
    await Promise.all([
      loadList(page, pageSize, {
        warehouseId: warehouseFilter,
        type: typeFilter,
        status: statusFilter,
      }),
      loadIra(),
    ]);
    if (openDetailId) await loadDetail(openDetailId);
  };

  const handleResetFilters = () => {
    setWarehouseFilter('');
    setTypeFilter('');
    setStatusFilter('');
    setPage(1);
  };

  const handleCreate = async () => {
    try {
      const vals = await form.validateFields();
      setCreating(true);
      const res: any = await request.post('/stock-counts', {
        warehouseId: vals.warehouseId,
        type: vals.type,
        blind: vals.blind ?? true,
        isOpening: vals.isOpening ?? false,
        thresholdPct: vals.thresholdPct ?? 5,
        zone: vals.zone?.trim() || undefined,
        scopeNote: vals.scopeNote?.trim() || undefined,
        remark: vals.remark?.trim() || undefined,
      });
      message.success(
        tr(
          `Stock count ${res?.data?.countNo} created`,
          `盘点单 ${res?.data?.countNo} 创建成功`
        )
      );
      setCreateOpen(false);
      form.resetFields();
      await refreshAll(res?.data?.id);
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setCreating(false);
    }
  };

  const runAction = async (
    id: string,
    action: 'start' | 'submit-review' | 'approve' | 'cancel',
    label: string
  ) => {
    setSubmitting(true);
    try {
      await request.post(`/stock-counts/${id}/${action}`, {});
      message.success(tr(`${label} succeeded`, `${label}成功`));
      await refreshAll(detail?.id === id ? id : undefined);
    } catch {
      // handled by request interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveCounts = async () => {
    if (!detail) return;
    const items = Object.entries(qtyEdits)
      .filter(
        ([lineId, q]) =>
          dirtyLineIds.has(lineId) &&
          q !== null &&
          q !== undefined &&
          Number.isInteger(Number(q)) &&
          Number(q) >= 0
      )
      .map(([lineId, q]) => ({ lineId, countedQty: Number(q) }));
    if (items.length === 0) {
      message.warning(
        tr(
          'Please enter or modify at least 1 counted quantity first',
          '请先填写或修改至少 1 条实盘数量'
        )
      );
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/stock-counts/${detail.id}/count`, { items });
      message.success(
        tr(`Saved ${items.length} count lines`, `已保存 ${items.length} 条盘点结果`)
      );
      await refreshAll(detail.id);
    } catch {
      // handled by request interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestRecount = async () => {
    if (!detail || selectedLineIds.length === 0) {
      message.warning(
        tr('Select at least one line to request recount', '请先勾选需要退回复盘的明细行')
      );
      return;
    }
    setSubmitting(true);
    try {
      await request.post(`/stock-counts/${detail.id}/request-recount`, {
        lineIds: selectedLineIds,
        reason: tr('Recount requested during variance review', '差异复核要求复盘'),
      });
      message.success(
        tr(
          `Returned ${selectedLineIds.length} lines for recount`,
          `已退回 ${selectedLineIds.length} 行复盘`
        )
      );
      await refreshAll(detail.id);
    } catch {
      // handled by request interceptor
    } finally {
      setSubmitting(false);
    }
  };

  const handleScanEnter = () => {
    if (!detail || !scanCode.trim()) return;
    const kw = scanCode.trim().toLowerCase();
    const hit = detail.lines.find(
      (l) =>
        (l.barcode && l.barcode.toLowerCase() === kw) ||
        l.sku.toLowerCase() === kw ||
        l.locationCode.toLowerCase() === kw
    );
    if (!hit) {
      message.warning(
        tr(
          `No match for "${scanCode.trim()}" in this stock count`,
          `当前盘点单中未匹配到「${scanCode.trim()}」`
        )
      );
      return;
    }
    const current = qtyEdits[hit.id] ?? 0;
    setQtyEdits((prev) => ({ ...prev, [hit.id]: current + 1 }));
    setDirtyLineIds((prev) => {
      const next = new Set(prev);
      next.add(hit.id);
      return next;
    });
    message.success(
      tr(
        `${hit.locationCode} / ${hit.sku} counted +1 (now ${current + 1})`,
        `${hit.locationCode} / ${hit.sku} 实盘 +1（当前 ${current + 1}）`
      )
    );
    setScanCode('');
  };

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val).then(() => {
      message.success(tr(`Copied ${val}`, `已复制 ${val}`));
    }).catch(() => {});
  };

  const formatDateTime = (iso: string) =>
    new Date(iso).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', {
      hour12: false,
    });

  const pagedLines = useMemo(() => {
    if (!detail) return [];
    const start = (linePage - 1) * linePageSize;
    return detail.lines.slice(start, start + linePageSize);
  }, [detail, linePage, linePageSize]);

  const columns: V4Column<StockCountRow>[] = [
    {
      key: 'countNo',
      title: tr('Count No', '盘点单号'),
      dataIndex: 'countNo',
      sortable: true,
      width: 160,
      render: (r) => (
        <button
          type="button"
          onClick={() => copyText(r.countNo)}
          title={tr('Click to copy', '点击复制')}
          className="v4-mono border-0 bg-transparent p-0 text-left text-[12.5px] font-semibold text-v4-heading hover:underline cursor-pointer"
        >
          {r.countNo}
        </button>
      ),
    },
    {
      key: 'warehouse',
      title: tr('Warehouse', '仓库'),
      width: 155,
      render: (r) => (
        <span className="text-v4-ink">
          <span className="v4-mono font-semibold text-v4-heading">{r.warehouseCode}</span>
          {' · '}
          {r.warehouseName}
        </span>
      ),
    },
    {
      key: 'type',
      title: tr('Type', '盘点类型'),
      width: 165,
      render: (r) => {
        const meta = TYPE_META[r.type];
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-v4-ink">
              {meta ? tr(meta.en, meta.zh) : r.type}
            </span>
            {r.isOpening && (
              <V4StatusPill label={tr('Opening', '期初')} tone="chart2" showDot={false} />
            )}
            {r.blind && (
              <V4StatusPill label={tr('Blind', '盲盘')} tone="neutral" showDot={false} />
            )}
          </div>
        );
      },
    },
    {
      key: 'scopeNote',
      title: tr('Scope', '范围说明'),
      render: (r) => (
        <div
          className="max-w-[200px] truncate text-v4-muted"
          title={r.scopeNote || tr('All stocked bins', '全仓有库存行')}
        >
          {r.scopeNote || tr('All stocked bins', '全仓有库存行')}
        </div>
      ),
    },
    {
      key: 'progress',
      title: tr('Progress', '进度'),
      mono: true,
      width: 95,
      render: (r) => `${r.countedLines}/${r.lineCount}`,
    },
    {
      key: 'varianceLines',
      title: tr('Variances', '差异行数'),
      width: 100,
      render: (r) =>
        r.varianceLines !== null && (r.status === 'APPROVED' || !r.blind) ? (
          <V4StatusPill
            tone={r.varianceLines === 0 ? 'green' : 'red'}
            label={<span className="v4-mono">{r.varianceLines}</span>}
          />
        ) : (
          <span className="text-v4-muted">—</span>
        ),
    },
    {
      key: 'locationIraPct',
      title: tr('Bin IRA', '库位 IRA'),
      mono: true,
      width: 95,
      render: (r) => (r.locationIraPct !== null ? `${r.locationIraPct}%` : '—'),
    },
    {
      key: 'status',
      title: tr('Status', '状态'),
      width: 110,
      render: (r) => {
        const meta = STATUS_META[r.status] ?? {
          tone: 'neutral' as V4Tone,
          en: r.status,
          zh: r.status,
        };
        return <V4StatusPill tone={meta.tone} label={tr(meta.en, meta.zh)} />;
      },
    },
    {
      key: 'createdAt',
      title: tr('Created At', '创建时间'),
      width: 160,
      render: (r) => (
        <span className="v4-mono text-[12px] text-v4-muted">
          {formatDateTime(r.createdAt)}
        </span>
      ),
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      align: 'right',
      width: 220,
      render: (r) => (
        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => loadDetail(r.id)}
            className="v4-btn-ghost h-7 px-2.5 text-[11.5px]"
          >
            <EyeOutlined />
            <span>
              {r.status === 'COUNTING'
                ? tr('Count / View', '录入/查看')
                : tr('Details', '详情')}
            </span>
          </button>
          {canCreate && r.status === 'DRAFT' && (
            <button
              type="button"
              onClick={() => runAction(r.id, 'start', tr('Start count', '开始盘点'))}
              className="v4-btn-primary h-7 px-2.5 text-[11.5px]"
            >
              <PlayCircleOutlined />
              <span>{tr('Start', '开始')}</span>
            </button>
          )}
          {canApprove && r.status === 'REVIEW' && (
            <Popconfirm
              title={tr('Approve and post to inventory ledger?', '审批通过并更新库存账？')}
              description={tr(
                'Inventory will be adjusted per counted quantities with COUNT ledger entries.',
                '系统将按实盘结果扣减/调增库存并写入 COUNT 流水。'
              )}
              onConfirm={() => runAction(r.id, 'approve', tr('Approve & post', '审批过账'))}
            >
              <button
                type="button"
                className="v4-btn-primary h-7 px-2.5 text-[11.5px]"
              >
                <CheckCircleOutlined />
                <span>{tr('Approve', '审批')}</span>
              </button>
            </Popconfirm>
          )}
        </div>
      ),
    },
  ];

  const lineColumns: V4Column<StockCountLine>[] = [
    {
      key: 'locationCode',
      title: tr('Bin', '库位'),
      dataIndex: 'locationCode',
      mono: true,
      width: 105,
    },
    {
      key: 'sku',
      title: 'SKU',
      dataIndex: 'sku',
      mono: true,
      width: 130,
    },
    {
      key: 'productName',
      title: tr('Product', '商品名称'),
      width: 160,
      render: (row) => (
        <div className="max-w-[160px] truncate text-v4-ink" title={row.productName}>
          {row.productName}
        </div>
      ),
    },
    {
      key: 'customerName',
      title: tr('Customer', '货主'),
      width: 125,
      render: (row) => (
        <div className="max-w-[125px] truncate text-v4-muted" title={row.customerName}>
          {row.customerName}
        </div>
      ),
    },
    {
      key: 'batchNo',
      title: tr('Batch', '批次'),
      mono: true,
      width: 110,
      render: (row) => row.batchNo || '—',
    },
    {
      key: 'snapshotQty',
      title: tr('Snapshot', '快照数量'),
      width: 105,
      render: (row) =>
        row.snapshotQty === null ? (
          <V4StatusPill label={tr('Blind Hidden', '盲盘隐藏')} tone="neutral" showDot={false} />
        ) : (
          <span className="v4-mono">{row.snapshotQty}</span>
        ),
    },
    {
      key: 'movementSinceStart',
      title: tr('Net Move', '期间净变动'),
      mono: true,
      width: 95,
      render: (row) => (row.movementSinceStart === null ? '—' : row.movementSinceStart),
    },
    {
      key: 'finalQty',
      title: tr('Counted Qty', '实盘录入'),
      width: 120,
      render: (row) =>
        detail?.status === 'COUNTING' && canCount ? (
          <InputNumber
            size="small"
            min={0}
            precision={0}
            style={{ width: 95 }}
            value={qtyEdits[row.id] ?? undefined}
            onChange={(val) => {
              setQtyEdits((prev) => ({ ...prev, [row.id]: val }));
              setDirtyLineIds((prev) => {
                const next = new Set(prev);
                next.add(row.id);
                return next;
              });
            }}
            placeholder={tr('Count', '实盘数')}
          />
        ) : (
          <span className="v4-mono">{row.finalQty ?? '—'}</span>
        ),
    },
    {
      key: 'varianceQty',
      title: tr('Variance', '差异'),
      width: 90,
      render: (row) => {
        if (row.varianceQty === null) return <span className="text-v4-muted">—</span>;
        if (row.varianceQty === 0) {
          return <V4StatusPill tone="green" label={<span className="v4-mono">0</span>} showDot={false} />;
        }
        return (
          <V4StatusPill
            tone="red"
            label={
              <span className="v4-mono">
                {row.varianceQty > 0 ? `+${row.varianceQty}` : row.varianceQty}
              </span>
            }
            showDot={false}
          />
        );
      },
    },
    {
      key: 'status',
      title: tr('Line Status', '行状态'),
      width: 115,
      render: (row) => {
        const m = LINE_STATUS_META[row.status] ?? {
          tone: 'neutral' as V4Tone,
          en: row.status,
          zh: row.status,
        };
        return <V4StatusPill tone={m.tone} label={tr(m.en, m.zh)} />;
      },
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Cycle Counts', '盘点作业台')}
        subtitle={tr(
          'Full, cycle & spot counts with blind-count isolation, movement reconciliation, threshold approval & IRA analytics',
          '支持全盘 / 循环盘点 / 抽盘、盲盘隔离、期间流水对账、阈值审批与 IRA 统计'
        )}
        extra={
          <Space>
            <V4ExportButton
              entityType="STOCK_COUNT"
              filters={{
                warehouseId: warehouseFilter || undefined,
                type: typeFilter || undefined,
                status: statusFilter || undefined,
              }}
              label={tr('Export Counts', '导出盘点明细')}
            />
            {canCreate && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="v4-btn-primary"
              >
                <IconPlus />
                <span>{tr('New Stock Count', '新建盘点单')}</span>
              </button>
            )}
          </Space>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <V4KpiCard
          icon={<IconDashboard size={22} />}
          value={
            ira?.locationIraPct !== null && ira?.locationIraPct !== undefined
              ? `${ira.locationIraPct}%`
              : '—'
          }
          label={tr('Bin IRA (Last 20)', '近 20 单库位 IRA')}
          tone="primary"
        />
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          value={
            ira?.skuAccuracyPct !== null && ira?.skuAccuracyPct !== undefined
              ? `${ira.skuAccuracyPct}%`
              : '—'
          }
          label={tr('SKU Accuracy (Last 20)', '近 20 单 SKU 准确率')}
          tone="chart2"
        />
        <V4KpiCard
          icon={<IconInbound size={22} />}
          value={ira?.approvedCount ?? 0}
          label={tr('Approved Counts', '已审批盘点')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={ira?.inProgressCount ?? 0}
          label={tr('In Progress', '盘点进行中')}
          tone="amber"
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          value={ira?.reviewCount ?? 0}
          label={tr('Pending Approval', '待主管审批')}
          tone={ira?.reviewCount ? 'red' : 'neutral'}
        />
      </div>

      <V4Card
        title={tr('Stock Count Tasks', '盘点任务清单')}
        subtitle={tr(
          'Filter by warehouse, count type, or workflow status',
          '支持按仓库、盘点类型或任务状态筛选'
        )}
      >
        <V4FilterBar
          className="mb-4"
          filters={
            <>
              <select
                aria-label={tr('Warehouse', '仓库')}
                value={warehouseFilter}
                onChange={(e) => {
                  setWarehouseFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select min-w-[180px]"
              >
                <option value="">{tr('All Warehouses', '全部仓库')}</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} · {w.name}
                  </option>
                ))}
              </select>

              <select
                aria-label={tr('Count Type', '盘点类型')}
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select min-w-[140px]"
              >
                <option value="">{tr('All Types', '全部类型')}</option>
                <option value="FULL">{tr('Full Count', '全盘')}</option>
                <option value="CYCLE">{tr('Cycle Count', '循环盘点')}</option>
                <option value="SPOT">{tr('Spot Check', '抽盘')}</option>
              </select>

              <select
                aria-label={tr('Status', '状态')}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="v4-select min-w-[140px]"
              >
                <option value="">{tr('All Statuses', '全部状态')}</option>
                <option value="DRAFT">{tr('Draft', '草稿')}</option>
                <option value="COUNTING">{tr('Counting', '盘点中')}</option>
                <option value="REVIEW">{tr('In Review', '待审批')}</option>
                <option value="APPROVED">{tr('Approved', '已审批')}</option>
                <option value="CANCELLED">{tr('Cancelled', '已取消')}</option>
              </select>
            </>
          }
          onReset={handleResetFilters}
          onRefresh={() => refreshAll()}
          loading={loading}
        />

        <V4DataTable<StockCountRow>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          emptyText={tr('No stock count tasks found', '暂无盘点任务')}
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
            },
          }}
        />
      </V4Card>

      <Modal
        title={tr('New Stock Count', '新建盘点单')}
        open={createOpen}
        onOk={handleCreate}
        onCancel={() => {
          setCreateOpen(false);
          form.resetFields();
        }}
        confirmLoading={creating}
        okText={tr('Create Draft', '创建草稿')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{ type: 'CYCLE', blind: true, isOpening: false, thresholdPct: 5 }}
        >
          <Form.Item
            name="warehouseId"
            label={tr('Warehouse', '所属仓库')}
            rules={[{ required: true, message: tr('Please select a warehouse', '请选择仓库') }]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              options={warehouses.map((w) => ({ label: `${w.code} ${w.name}`, value: w.id }))}
              placeholder={tr('Select warehouse', '请选择仓库')}
            />
          </Form.Item>
          <Form.Item
            name="type"
            label={tr('Count Type', '盘点类型')}
            rules={[{ required: true }]}
          >
            <Select
              options={[
                { label: tr('Cycle Count (CYCLE)', '循环盘点 (CYCLE)'), value: 'CYCLE' },
                { label: tr('Full Count (FULL)', '全盘 (FULL)'), value: 'FULL' },
                { label: tr('Spot Check (SPOT)', '动碰抽盘 (SPOT)'), value: 'SPOT' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="zone"
            label={tr('Restrict Zone (optional, blank = entire warehouse)', '限定库区（选填，留空=全仓）')}
          >
            <Input placeholder={tr('e.g. A', '例如 A')} />
          </Form.Item>
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item
                name="blind"
                label={tr('Blind Mode', '盲盘模式')}
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="isOpening"
                label={tr('Opening Count', '期初建账盘点')}
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="thresholdPct"
                label={tr('Approval Threshold (%)', '审批阈值 (%)')}
                rules={[{ required: true }]}
              >
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="scopeNote" label={tr('Scope Note', '范围备注')}>
            <Input placeholder={tr('e.g. Weekly count for Class A SKUs', '例如：A 类高动销 SKU 周盘')} />
          </Form.Item>
        </Form>
      </Modal>

      <Drawer
        open={!!detail}
        width={1060}
        title={
          detail
            ? tr(`Stock Count ${detail.countNo}`, `盘点单 ${detail.countNo}`)
            : tr('Stock Count Details', '盘点详情')
        }
        onClose={() => setDetail(null)}
        loading={detailLoading}
        extra={
          detail && (
            <Space>
              {canCreate && detail.status === 'DRAFT' && (
                <Button
                  type="primary"
                  loading={submitting}
                  onClick={() => runAction(detail.id, 'start', tr('Start count', '开始盘点'))}
                >
                  {tr('Start Count', '开始盘点')}
                </Button>
              )}
              {canCount && detail.status === 'COUNTING' && (
                <>
                  <Button loading={submitting} onClick={handleSaveCounts}>
                    {tr('Save Counts', '保存实盘录入')}
                  </Button>
                  <Button
                    type="primary"
                    loading={submitting}
                    onClick={() =>
                      runAction(detail.id, 'submit-review', tr('Submit for review', '提交审批'))
                    }
                  >
                    {tr('Submit for Review', '提交审批')}
                  </Button>
                </>
              )}
              {canApprove && detail.status === 'REVIEW' && (
                <>
                  <Button
                    icon={<RedoOutlined />}
                    loading={submitting}
                    onClick={handleRequestRecount}
                    disabled={selectedLineIds.length === 0}
                  >
                    {tr('Request Recount', '退回复盘')}
                  </Button>
                  <Popconfirm
                    title={tr(
                      'Confirm approval & posting? COUNT ledger entries will be created.',
                      '确认审批过账？将生成 COUNT 库存流水。'
                    )}
                    onConfirm={() =>
                      runAction(detail.id, 'approve', tr('Approve & post', '审批过账'))
                    }
                  >
                    <Button type="primary" loading={submitting}>
                      {tr('Approve & Post', '审批通过')}
                    </Button>
                  </Popconfirm>
                </>
              )}
              {canApprove && ['DRAFT', 'COUNTING', 'REVIEW'].includes(detail.status) && (
                <Popconfirm
                  title={tr('Cancel this stock count?', '确认取消该盘点单？')}
                  onConfirm={() =>
                    runAction(detail.id, 'cancel', tr('Cancel count', '取消盘点单'))
                  }
                >
                  <Button danger loading={submitting}>
                    {tr('Cancel', '取消')}
                  </Button>
                </Popconfirm>
              )}
            </Space>
          )
        }
      >
        {detail && (
          <div className="space-y-4">
            <Descriptions bordered size="small" column={3}>
              <Descriptions.Item label={tr('Warehouse', '仓库')}>
                <span className="v4-mono font-semibold">{detail.warehouseCode}</span>{' '}
                {detail.warehouseName}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Type', '类型')}>
                {TYPE_META[detail.type]
                  ? tr(TYPE_META[detail.type].en, TYPE_META[detail.type].zh)
                  : detail.type}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Status', '状态')}>
                <V4StatusPill
                  tone={STATUS_META[detail.status]?.tone ?? 'neutral'}
                  label={
                    STATUS_META[detail.status]
                      ? tr(STATUS_META[detail.status].en, STATUS_META[detail.status].zh)
                      : detail.status
                  }
                />
              </Descriptions.Item>
              <Descriptions.Item label={tr('Blind Mode', '盲盘')}>
                {detail.blind
                  ? tr('Yes (system qty hidden from counters)', '是（操作员不可见系统账数）')
                  : tr('No', '否')}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Opening Count', '期初建账')}>
                {detail.isOpening ? tr('Yes', '是') : tr('No', '否')}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Admin Threshold', '超阈值需超管')}>
                <span className="v4-mono">{`>${detail.thresholdPct}%`}</span>
              </Descriptions.Item>
              {detail.accuracy && (
                <>
                  <Descriptions.Item label={tr('Bin IRA', '库位 IRA')}>
                    <span className="v4-mono">
                      {`${detail.accuracy.locationIraPct}% (${detail.accuracy.matchedLocations}/${detail.accuracy.totalLocations})`}
                    </span>
                  </Descriptions.Item>
                  <Descriptions.Item label={tr('SKU Accuracy', 'SKU 准确率')}>
                    <span className="v4-mono">{`${detail.accuracy.skuAccuracyPct}%`}</span>
                  </Descriptions.Item>
                  <Descriptions.Item label={tr('Approved By', '审批人')}>
                    {detail.approvedBy || '—'}
                  </Descriptions.Item>
                </>
              )}
            </Descriptions>

            {detail.status === 'COUNTING' && canCount && (
              <Alert
                type="info"
                showIcon
                message={
                  <Space wrap>
                    <span className="font-medium">
                      {tr('Quick Scan Increment (+1):', '扫码快速累加 (+1)：')}
                    </span>
                    <Input
                      size="small"
                      style={{ width: 280 }}
                      value={scanCode}
                      onChange={(e) => setScanCode(e.target.value)}
                      onPressEnter={handleScanEnter}
                      placeholder={tr(
                        'Scan barcode / SKU / bin code & press Enter',
                        '扫条码 / SKU / 库位编码回车'
                      )}
                    />
                  </Space>
                }
              />
            )}

            <V4DataTable<StockCountLine>
              columns={lineColumns}
              dataSource={pagedLines}
              rowKey="id"
              emptyText={tr('No count lines', '暂无盘点明细行')}
              rowSelection={
                detail.status === 'REVIEW' && canApprove
                  ? {
                      selectedKeys: selectedLineIds,
                      onChange: (keys) => setSelectedLineIds(keys),
                    }
                  : undefined
              }
              pagination={{
                current: linePage,
                pageSize: linePageSize,
                total: detail.lines.length,
                onChange: (nextPage, nextSize) => {
                  setLinePage(nextPage);
                  setLinePageSize(nextSize);
                },
              }}
            />
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default InventoryCheckPage;
