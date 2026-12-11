import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Form,
  Input,
  InputNumber,
  Modal,
  Progress,
  Select,
  Tooltip,
} from 'antd';
import {
  DownloadOutlined,
  EditOutlined,
  SafetyOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import request from '../../utils/request';
import { useCan } from '../../router/permissions';
import { message } from '../../utils/feedback';
import { useI18n } from '../../i18n';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4KpiCard,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  IconAlert,
  IconInbound,
  IconOutbound,
  IconTransit,
  IconWarehouse,
  type V4Column,
} from '../../components/v4';

// Mirrors the flattened row returned by InventoryService.toRow().
interface InventoryItem {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  warehouseCode: string;
  locationCode: string;
  batchNo: string;
  availableQty: number;
  frozenQty: number;
  totalQty: number;
  safetyStock: number;
  unit: string;
  lastUpdated: string;
}

interface LowStockRow {
  key: string;
  warehouseId: string | null;
  warehouseCode: string;
  warehouseName: string;
  productId: string;
  sku: string;
  productName: string;
  customerName: string;
  safetyStock: number;
  availableQty: number;
  frozenQty: number;
  deficit: number;
  outOfStock: boolean;
}

// GET /inventory/summary
interface InventorySummary {
  totalSkus: number;
  totalQty: number;
  availableQty: number;
  frozenQty: number;
  lowStockCount: number;
}

const InventoryQuery: React.FC = () => {
  const { tr, locale } = useI18n();
  const canAdjust = useCan('inventory.adjust'); // POST /inventory/adjust — admin only
  const canSetSafety = useCan('product.safetyStock'); // PUT /products/:id/safety-stock — admin only

  const [summary, setSummary] = useState<InventorySummary | null>(null);
  const [viewMode, setViewMode] = useState<'detail' | 'lowStock'>('detail');

  // Detail list state (server-paginated)
  const [rows, setRows] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  // Only sku / locationCode / customerName are supported server-side; sending
  // anything else would be silently ignored and make the search bar lie.
  const [skuInput, setSkuInput] = useState('');
  const [locationInput, setLocationInput] = useState('');
  const [customerInput, setCustomerInput] = useState('');
  const [appliedFilters, setAppliedFilters] = useState<{
    sku?: string;
    locationCode?: string;
    customerName?: string;
  }>({});

  // Low stock state (client-paginated)
  const [lowStockRows, setLowStockRows] = useState<LowStockRow[]>([]);
  const [lowStockLoading, setLowStockLoading] = useState(false);
  const [lowPage, setLowPage] = useState(1);
  const [lowPageSize, setLowPageSize] = useState(20);

  // Safety stock modal state
  const [safetyTarget, setSafetyTarget] = useState<{
    productId: string;
    sku: string;
    productName: string;
    safetyStock: number;
  } | null>(null);
  const [savingSafety, setSavingSafety] = useState(false);
  const [safetyForm] = Form.useForm();

  // Stock adjustment modal state
  const [adjustRow, setAdjustRow] = useState<InventoryItem | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [reasonOptions, setReasonOptions] = useState<Array<{ code: string; label: string }>>([]);
  const [form] = Form.useForm();

  const loadSummary = useCallback(async () => {
    try {
      const res: any = await request.get('/inventory/summary');
      setSummary(res?.data ?? null);
    } catch {
      // request.ts interceptor surfaces errors
    }
  }, []);

  const loadLowStock = useCallback(async () => {
    setLowStockLoading(true);
    try {
      const res: any = await request.get('/inventory/low-stock');
      setLowStockRows(res?.data ?? []);
      setLowPage(1);
    } catch {
      setLowStockRows([]);
    } finally {
      setLowStockLoading(false);
    }
  }, []);

  const loadInventory = useCallback(
    async (
      targetPage = page,
      targetPageSize = pageSize,
      filters = appliedFilters
    ) => {
      setLoading(true);
      try {
        const res: any = await request.get('/inventory', {
          params: {
            page: targetPage,
            pageSize: targetPageSize,
            sku: filters.sku || undefined,
            locationCode: filters.locationCode || undefined,
            customerName: filters.customerName || undefined,
          },
        });
        const list: InventoryItem[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, appliedFilters]
  );

  useEffect(() => {
    loadSummary();
    loadLowStock();
    request
      .get('/dictionaries/by-category/ADJUST_REASON')
      .then((res: any) => setReasonOptions(res?.data ?? []))
      .catch(() => {});
  }, [loadSummary, loadLowStock]);

  useEffect(() => {
    loadInventory(page, pageSize, appliedFilters);
  }, [loadInventory, page, pageSize, appliedFilters]);

  const handleSearch = () => {
    const next = {
      sku: skuInput.trim() || undefined,
      locationCode: locationInput.trim() || undefined,
      customerName: customerInput.trim() || undefined,
    };
    setPage(1);
    setAppliedFilters(next);
  };

  const handleReset = () => {
    setSkuInput('');
    setLocationInput('');
    setCustomerInput('');
    setPage(1);
    setAppliedFilters({});
  };

  const handleRefresh = () => {
    loadSummary();
    if (viewMode === 'lowStock') {
      loadLowStock();
    } else {
      loadInventory(page, pageSize, appliedFilters);
    }
  };

  const handleExportCsv = () => {
    const isLow = viewMode === 'lowStock';
    const headers = isLow
      ? ['Warehouse', 'SKU', 'Product', 'Customer', 'Available', 'SafetyStock', 'Deficit']
      : ['SKU', 'Product', 'Warehouse', 'Location', 'BatchNo', 'Available', 'Frozen', 'Total', 'SafetyStock', 'Unit', 'LastUpdated'];

    const lines = isLow
      ? lowStockRows.map((r) => [
          r.warehouseCode,
          r.sku,
          r.productName,
          r.customerName,
          r.availableQty,
          r.safetyStock,
          r.deficit,
        ])
      : rows.map((r) => [
          r.sku,
          r.productName,
          r.warehouseCode,
          r.locationCode,
          r.batchNo || '',
          r.availableQty,
          r.frozenQty,
          r.totalQty,
          r.safetyStock,
          r.unit,
          r.lastUpdated || '',
        ]);

    if (lines.length === 0) {
      message.warning(tr('No records to export', '当前没有可导出的数据'));
      return;
    }

    const csv = [headers, ...lines]
      .map((cols) =>
        cols
          .map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`)
          .join(',')
      )
      .join('\n');

    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = isLow ? 'low-stock-report.csv' : 'inventory-stock.csv';
    a.click();
    URL.revokeObjectURL(url);
    message.success(tr('Exported CSV successfully', 'CSV 导出成功'));
  };

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val).then(() => {
      message.success(tr(`Copied ${val}`, `已复制 ${val}`));
    }).catch(() => {});
  };

  const openSafetyModal = (target: {
    productId: string;
    sku: string;
    productName: string;
    safetyStock: number;
  }) => {
    setSafetyTarget(target);
    safetyForm.setFieldsValue({ safetyStock: target.safetyStock });
  };

  const submitSafety = async () => {
    if (!safetyTarget) return;
    try {
      const vals = await safetyForm.validateFields();
      setSavingSafety(true);
      await request.put(`/products/${safetyTarget.productId}/safety-stock`, {
        safetyStock: Number(vals.safetyStock),
      });
      message.success(
        tr(
          `Safety stock for ${safetyTarget.sku} updated to ${vals.safetyStock}`,
          `${safetyTarget.sku} 安全库存已更新为 ${vals.safetyStock}`
        )
      );
      setSafetyTarget(null);
      loadInventory(page, pageSize, appliedFilters);
      loadSummary();
      loadLowStock();
    } catch (err: any) {
      if (err?.errorFields) return;
    } finally {
      setSavingSafety(false);
    }
  };

  const openAdjust = (row: InventoryItem) => {
    setAdjustRow(row);
    form.resetFields();
  };

  const submitAdjust = async () => {
    try {
      const vals = await form.validateFields();
      if (!adjustRow) return;
      setAdjusting(true);
      const res: any = await request.post('/inventory/adjust', {
        inventoryId: adjustRow.id,
        sku: adjustRow.sku,
        locationCode: adjustRow.locationCode,
        deltaQty: vals.deltaQty,
        reasonCode: vals.reasonCode,
        reason: vals.reason?.trim() || undefined,
      });
      message.success(
        tr(
          `Adjusted ${adjustRow.sku}; available stock is now ${res?.data?.availableQty}`,
          `${adjustRow.sku} 调整完成，可用库存 ${res?.data?.availableQty}`
        )
      );
      setAdjustRow(null);
      form.resetFields();
      loadInventory(page, pageSize, appliedFilters);
      loadSummary();
      loadLowStock();
    } catch (err: any) {
      if (err?.errorFields) return;
      // Negative-stock guard, 404 etc. are surfaced by the interceptor
    } finally {
      setAdjusting(false);
    }
  };

  const formatDateTime = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
  };

  const pageTotals = useMemo(
    () =>
      rows.reduce(
        (acc, r) => ({
          available: acc.available + r.availableQty,
          frozen: acc.frozen + r.frozenQty,
          total: acc.total + r.totalQty,
        }),
        { available: 0, frozen: 0, total: 0 }
      ),
    [rows]
  );

  const pagedLowStockRows = useMemo(() => {
    const start = (lowPage - 1) * lowPageSize;
    return lowStockRows.slice(start, start + lowPageSize);
  }, [lowStockRows, lowPage, lowPageSize]);

  const detailColumns: V4Column<InventoryItem>[] = [
    {
      key: 'sku',
      title: 'SKU',
      dataIndex: 'sku',
      sortable: true,
      width: 135,
      render: (record) => (
        <button
          type="button"
          onClick={() => copyText(record.sku)}
          title={tr('Click to copy SKU', '点击复制 SKU')}
          className="v4-mono border-0 bg-transparent p-0 text-left text-[12.5px] font-semibold text-v4-heading hover:underline cursor-pointer"
        >
          {record.sku}
        </button>
      ),
    },
    {
      key: 'productName',
      title: tr('Product', '商品名称'),
      dataIndex: 'productName',
      width: 210,
      render: (record) => (
        <div className="max-w-[210px] truncate text-v4-ink" title={record.productName}>
          {record.productName}
        </div>
      ),
    },
    {
      key: 'warehouseCode',
      title: tr('Warehouse', '仓库'),
      dataIndex: 'warehouseCode',
      mono: true,
      sortable: true,
      width: 105,
    },
    {
      key: 'locationCode',
      title: tr('Bin Location', '库位'),
      dataIndex: 'locationCode',
      sortable: true,
      width: 120,
      render: (record) => (
        <V4StatusPill
          label={<span className="v4-mono">{record.locationCode}</span>}
          tone="primary"
          showDot={false}
        />
      ),
    },
    {
      key: 'batchNo',
      title: tr('Batch No', '批次号'),
      dataIndex: 'batchNo',
      mono: true,
      width: 155,
      render: (record) => (
        <span className="v4-mono text-[12px] text-v4-muted">
          {record.batchNo || '—'}
        </span>
      ),
    },
    {
      key: 'availableQty',
      title: tr('Available', '可用库存'),
      dataIndex: 'availableQty',
      sortable: true,
      align: 'right',
      width: 110,
      render: (record) => {
        const low = record.safetyStock > 0 && record.availableQty < record.safetyStock;
        return (
          <span className="inline-flex items-center justify-end gap-1.5">
            <span
              className="v4-mono text-[14px] font-bold"
              style={{ color: low ? 'var(--status-red)' : 'var(--status-green)' }}
            >
              {record.availableQty}
            </span>
            {low && (
              <Tooltip
                title={tr(
                  `Below safety stock (${record.safetyStock} ${record.unit})`,
                  `低于安全库存 ${record.safetyStock} ${record.unit}`
                )}
              >
                <WarningOutlined style={{ color: 'var(--status-red)' }} />
              </Tooltip>
            )}
          </span>
        );
      },
    },
    {
      key: 'frozenQty',
      title: tr('Frozen', '冻结库存'),
      dataIndex: 'frozenQty',
      sortable: true,
      align: 'right',
      width: 95,
      render: (record) => (
        <span className="v4-mono font-semibold" style={{ color: 'var(--status-amber)' }}>
          {record.frozenQty}
        </span>
      ),
    },
    {
      key: 'totalQty',
      title: tr('Total', '总库存'),
      dataIndex: 'totalQty',
      sortable: true,
      align: 'right',
      mono: true,
      width: 95,
    },
    {
      key: 'stockLevel',
      title: tr('Stock Level', '库存水位'),
      width: 130,
      render: (record) => {
        // safetyStock 0 means "not configured" — show a full bar rather than
        // implying the row is in trouble.
        const percent =
          record.safetyStock > 0
            ? Math.min(100, Math.round((record.availableQty / (record.safetyStock * 2)) * 100))
            : 100;
        const color =
          record.availableQty === 0
            ? 'var(--status-red)'
            : record.safetyStock > 0 && record.availableQty < record.safetyStock
              ? 'var(--status-amber)'
              : 'var(--status-green)';
        return (
          <Tooltip
            title={
              record.safetyStock > 0
                ? tr(
                    `Safety stock: ${record.safetyStock} ${record.unit}`,
                    `安全库存: ${record.safetyStock} ${record.unit}`
                  )
                : tr('Safety stock not configured', '未设置安全库存')
            }
          >
            <Progress percent={percent} size="small" strokeColor={color} showInfo={false} />
          </Tooltip>
        );
      },
    },
    {
      key: 'unit',
      title: tr('Unit', '单位'),
      dataIndex: 'unit',
      width: 70,
    },
    {
      key: 'lastUpdated',
      title: tr('Updated', '最后更新'),
      dataIndex: 'lastUpdated',
      width: 160,
      render: (record) => (
        <span className="v4-mono text-[12px] text-v4-muted">
          {formatDateTime(record.lastUpdated)}
        </span>
      ),
    },
    {
      key: 'actions',
      title: tr('Actions', '操作'),
      align: 'right',
      width: 165,
      render: (record) => (
        <div className="inline-flex items-center justify-end gap-1.5">
          <button
            type="button"
            disabled={!canAdjust}
            onClick={() => openAdjust(record)}
            className="v4-btn-ghost h-7 px-2.5 text-[11.5px]"
          >
            <EditOutlined />
            <span>{tr('Adjust', '调整')}</span>
          </button>
          {canSetSafety && (
            <button
              type="button"
              onClick={() =>
                openSafetyModal({
                  productId: record.productId,
                  sku: record.sku,
                  productName: record.productName,
                  safetyStock: record.safetyStock,
                })
              }
              className="v4-btn-ghost h-7 px-2.5 text-[11.5px]"
            >
              <SafetyOutlined />
              <span>{tr('Safety', '安全线')}</span>
            </button>
          )}
        </div>
      ),
    },
  ];

  const lowStockColumns: V4Column<LowStockRow>[] = [
    {
      key: 'warehouseCode',
      title: tr('Warehouse', '仓库'),
      dataIndex: 'warehouseCode',
      mono: true,
      sortable: true,
      width: 115,
    },
    {
      key: 'sku',
      title: 'SKU',
      dataIndex: 'sku',
      mono: true,
      sortable: true,
      width: 140,
      render: (record) => (
        <span className="v4-mono font-semibold text-v4-heading">{record.sku}</span>
      ),
    },
    {
      key: 'productName',
      title: tr('Product', '商品名称'),
      dataIndex: 'productName',
      render: (record) => (
        <div className="max-w-[240px] truncate text-v4-ink" title={record.productName}>
          {record.productName}
        </div>
      ),
    },
    {
      key: 'customerName',
      title: tr('Customer', '客户'),
      dataIndex: 'customerName',
      width: 150,
    },
    {
      key: 'availableQty',
      title: tr('Available', '可用库存'),
      dataIndex: 'availableQty',
      sortable: true,
      width: 135,
      render: (record) => (
        <V4StatusPill
          tone={record.outOfStock ? 'red' : 'amber'}
          label={
            <span className="v4-mono">
              {record.availableQty}
              {record.outOfStock ? tr(' (OOS)', '（断货）') : ''}
            </span>
          }
        />
      ),
    },
    {
      key: 'safetyStock',
      title: tr('Safety Threshold', '安全库存阈值'),
      dataIndex: 'safetyStock',
      sortable: true,
      align: 'right',
      mono: true,
      width: 130,
    },
    {
      key: 'deficit',
      title: tr('Deficit', '缺口数量'),
      dataIndex: 'deficit',
      sortable: true,
      align: 'right',
      width: 110,
      render: (record) => (
        <span className="v4-mono font-bold" style={{ color: 'var(--status-red)' }}>
          -{record.deficit}
        </span>
      ),
    },
    ...(canSetSafety
      ? [
          {
            key: 'actions',
            title: tr('Actions', '操作'),
            align: 'right' as const,
            width: 130,
            render: (record: LowStockRow) => (
              <button
                type="button"
                onClick={() =>
                  openSafetyModal({
                    productId: record.productId,
                    sku: record.sku,
                    productName: record.productName,
                    safetyStock: record.safetyStock,
                  })
                }
                className="v4-btn-ghost h-7 px-3 text-[11.5px]"
              >
                {tr('Set Threshold', '调整阈值')}
              </button>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Inventory Stock', '实时库存查询')}
        subtitle={tr(
          'Query real-time available stock, frozen quantities, and bin locations across warehouses',
          '查询各仓库 SKU 的当前可用库存、冻结量与库位信息'
        )}
        extra={
          <>
            <V4Segmented
              value={viewMode}
              onChange={(next) => {
                setViewMode(next);
                if (next === 'lowStock') loadLowStock();
              }}
              options={[
                { value: 'detail', label: tr('Stock Details', '库存明细') },
                {
                  value: 'lowStock',
                  label: tr('Low Stock Alerts', '低库存预警'),
                  count: summary?.lowStockCount ?? 0,
                },
              ]}
            />
            <button
              type="button"
              onClick={handleExportCsv}
              className="v4-btn-ghost"
            >
              <DownloadOutlined />
              <span>{tr('Export CSV', '导出 CSV')}</span>
            </button>
          </>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <V4KpiCard
          icon={<IconWarehouse size={22} />}
          value={summary?.totalSkus ?? '—'}
          label={tr('Total SKUs', 'SKU 种类')}
          tone="primary"
        />
        <V4KpiCard
          icon={<IconOutbound size={22} />}
          value={summary?.totalQty ?? '—'}
          label={tr('Total Stock', '总库存')}
          tone="chart2"
        />
        <V4KpiCard
          icon={<IconInbound size={22} />}
          value={summary?.availableQty ?? '—'}
          label={tr('Available Stock', '可用库存')}
          tone="green"
        />
        <V4KpiCard
          icon={<IconTransit size={22} />}
          value={summary?.frozenQty ?? '—'}
          label={tr('Frozen Stock', '冻结库存')}
          tone="amber"
        />
        <V4KpiCard
          icon={<IconAlert size={22} />}
          value={summary?.lowStockCount ?? '—'}
          label={tr('Below Safety Stock', '低于安全库存')}
          subtext={tr('Click to view report', '点击查看预警报表')}
          tone={summary?.lowStockCount ? 'red' : 'neutral'}
          onClick={() => {
            setViewMode('lowStock');
            loadLowStock();
          }}
          className={viewMode === 'lowStock' ? 'ring-2 ring-[var(--status-red)]' : ''}
        />
      </div>

      {viewMode === 'lowStock' ? (
        <V4Card
          title={tr('Low Stock Alert Report', '低库存预警报表')}
          subtitle={tr(
            'SKUs currently below their configured safety stock threshold',
            '当前可用库存低于安全库存阈值的 SKU 列表'
          )}
          extra={
            <button
              type="button"
              onClick={loadLowStock}
              className="v4-btn-ghost h-8 px-3.5 text-[12px]"
            >
              {tr('Refresh', '刷新')}
            </button>
          }
        >
          <V4DataTable<LowStockRow>
            columns={lowStockColumns}
            dataSource={pagedLowStockRows}
            rowKey="key"
            loading={lowStockLoading}
            emptyText={tr('All SKUs are above safety stock', '所有 SKU 均高于安全库存')}
            pagination={{
              current: lowPage,
              pageSize: lowPageSize,
              total: lowStockRows.length,
              onChange: (nextPage, nextSize) => {
                setLowPage(nextPage);
                setLowPageSize(nextSize);
              },
            }}
          />
        </V4Card>
      ) : (
        <V4Card
          title={tr('Stock Details', '库存明细')}
          subtitle={tr(
            'Filter by SKU, bin location, or customer name',
            '支持按 SKU、库位编码或客户名称筛选'
          )}
        >
          <V4FilterBar
            className="mb-4"
            searchValue={skuInput}
            onSearchChange={setSkuInput}
            onSearchSubmit={handleSearch}
            searchPlaceholder={tr('Search SKU...', '搜索 SKU…')}
            filters={
              <>
                <input
                  type="text"
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSearch();
                  }}
                  placeholder={tr('Bin location...', '库位编码…')}
                  className="v4-input w-[160px]"
                />
                <input
                  type="text"
                  value={customerInput}
                  onChange={(e) => setCustomerInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSearch();
                  }}
                  placeholder={tr('Customer name...', '客户名称…')}
                  className="v4-input w-[170px]"
                />
              </>
            }
            onReset={handleReset}
            onRefresh={handleRefresh}
            loading={loading}
          />

          <V4DataTable<InventoryItem>
            columns={detailColumns}
            dataSource={rows}
            rowKey="id"
            loading={loading}
            emptyText={tr('No inventory records found', '暂无库存记录')}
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

          {rows.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-end gap-5 rounded-[14px] bg-v4-elevated border border-v4-border px-4 py-2.5 text-[12.5px]">
              <span className="font-semibold text-v4-muted">
                {tr('Page Totals:', '本页合计：')}
              </span>
              <span>
                <span className="text-v4-muted mr-1.5">{tr('Available', '可用')}</span>
                <span className="v4-mono font-bold" style={{ color: 'var(--status-green)' }}>
                  {pageTotals.available}
                </span>
              </span>
              <span>
                <span className="text-v4-muted mr-1.5">{tr('Frozen', '冻结')}</span>
                <span className="v4-mono font-bold" style={{ color: 'var(--status-amber)' }}>
                  {pageTotals.frozen}
                </span>
              </span>
              <span>
                <span className="text-v4-muted mr-1.5">{tr('Total', '总计')}</span>
                <span className="v4-mono font-bold text-v4-heading">
                  {pageTotals.total}
                </span>
              </span>
            </div>
          )}
        </V4Card>
      )}

      <Modal
        title={
          safetyTarget
            ? tr(
                `Set Safety Stock · ${safetyTarget.sku}`,
                `设置安全库存阈值 · ${safetyTarget.sku}`
              )
            : tr('Set Safety Stock', '设置安全库存')
        }
        open={!!safetyTarget}
        onCancel={() => setSafetyTarget(null)}
        onOk={submitSafety}
        confirmLoading={savingSafety}
        okText={tr('Save', '保存')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        {safetyTarget && (
          <Form form={safetyForm} layout="vertical">
            <div className="mb-3 rounded-[12px] bg-v4-elevated border border-v4-border px-3.5 py-2.5 text-[12.5px] text-v4-muted">
              {tr('Product:', '商品：')}{' '}
              <span className="font-semibold text-v4-ink">{safetyTarget.productName}</span>
            </div>
            <Form.Item
              name="safetyStock"
              label={tr(
                'Safety Stock Threshold (0 disables alerts)',
                '安全库存阈值（0 表示不预警）'
              )}
              rules={[
                {
                  required: true,
                  message: tr('Please enter safety stock threshold', '请输入安全库存阈值'),
                },
              ]}
            >
              <InputNumber min={0} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Form>
        )}
      </Modal>

      <Modal
        title={
          adjustRow
            ? tr(`Adjust Inventory · ${adjustRow.sku}`, `调整库存 · ${adjustRow.sku}`)
            : tr('Adjust Inventory', '调整库存')
        }
        open={!!adjustRow}
        onCancel={() => setAdjustRow(null)}
        onOk={submitAdjust}
        confirmLoading={adjusting}
        okText={tr('Submit Adjustment', '提交调整')}
        cancelText={tr('Cancel', '取消')}
        destroyOnHidden
      >
        {adjustRow && (
          <>
            <div className="mb-4 space-y-1 rounded-[12px] bg-v4-elevated border border-v4-border px-3.5 py-3 text-[12.5px] text-v4-muted">
              <div>
                {tr('Product:', '商品：')}{' '}
                <span className="font-semibold text-v4-ink">{adjustRow.productName}</span>
              </div>
              <div>
                {tr('Bin:', '库位：')}{' '}
                <span className="v4-mono font-semibold text-v4-heading">
                  {adjustRow.locationCode}
                </span>{' '}
                ({tr('Warehouse', '仓库')}{' '}
                <span className="v4-mono">{adjustRow.warehouseCode}</span>)
              </div>
              <div>
                {tr('Current:', '当前：')}{' '}
                {tr('Available', '可用')}{' '}
                <span className="v4-mono font-semibold text-v4-ink">
                  {adjustRow.availableQty}
                </span>{' '}
                / {tr('Frozen', '冻结')}{' '}
                <span className="v4-mono font-semibold text-v4-ink">
                  {adjustRow.frozenQty}
                </span>{' '}
                / {tr('Total', '总量')}{' '}
                <span className="v4-mono font-semibold text-v4-ink">
                  {adjustRow.totalQty}
                </span>{' '}
                {adjustRow.unit}
              </div>
            </div>
            <Form form={form} layout="vertical">
              <Form.Item
                label={tr('Adjustment Quantity (can be negative)', '调整数量（可为负）')}
                name="deltaQty"
                rules={[
                  {
                    required: true,
                    message: tr('Please enter adjustment quantity', '请输入调整数量'),
                  },
                  {
                    type: 'integer',
                    message: tr('Quantity must be an integer', '调整数量必须为整数'),
                  },
                  {
                    validator: (_, v) =>
                      v === 0
                        ? Promise.reject(
                            new Error(
                              tr('Adjustment quantity cannot be 0', '调整数量不能为 0')
                            )
                          )
                        : Promise.resolve(),
                  },
                ]}
                extra={tr(
                  'Positive to increase, negative to decrease; resulting available and total stock cannot be negative',
                  '正数增加、负数减少；调整后可用库存与总量不得为负'
                )}
              >
                <InputNumber
                  style={{ width: '100%' }}
                  precision={0}
                  placeholder={tr('e.g. 10 or -5', '例如 10 或 -5')}
                />
              </Form.Item>
              <Form.Item
                label={tr('Reason Code', '调整原因码')}
                name="reasonCode"
                rules={[
                  {
                    required: true,
                    message: tr('Please select a reason code', '请选择调整原因码'),
                  },
                ]}
              >
                <Select
                  placeholder={tr('Select reason code', '请选择原因码')}
                  options={reasonOptions.map((d) => ({
                    label: `${d.label} (${d.code})`,
                    value: d.code,
                  }))}
                />
              </Form.Item>
              <Form.Item label={tr('Remarks', '备注说明')} name="reason">
                <Input.TextArea
                  rows={2}
                  placeholder={tr(
                    'Optional, e.g. confirmed damaged quantity after recount',
                    '选填，例如：复盘确认破损数量'
                  )}
                />
              </Form.Item>
            </Form>
          </>
        )}
      </Modal>
    </div>
  );
};

export default InventoryQuery;
