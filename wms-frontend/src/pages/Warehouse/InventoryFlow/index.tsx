import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Select } from 'antd';
import request from '../../../utils/request';
import { useI18n } from '../../../i18n';
import { useCan } from '../../../router/permissions';
import {
  V4Card,
  V4DataTable,
  V4ExportButton,
  V4FilterBar,
  V4PageHeader,
  V4Segmented,
  V4StatusPill,
  type V4Column,
  type V4Tone,
} from '../../../components/v4';

interface InventoryTx {
  id: string;
  type: string;
  qtyBefore: number;
  qtyChange: number;
  qtyAfter: number;
  refType?: string | null;
  refNo?: string | null;
  reason?: string | null;
  operatorName?: string | null;
  batchNo?: string | null;
  createdAt: string;
}

interface WarehouseOpt {
  id: string;
  code: string;
  name: string;
}

interface SelectOpt {
  value: string;
  label: string;
}

const TX_TYPE_META: Record<string, { tone: V4Tone; en: string; zh: string }> = {
  INBOUND: { tone: 'green', en: 'Inbound', zh: '入库' },
  OUTBOUND: { tone: 'red', en: 'Outbound', zh: '出库' },
  ADJUST: { tone: 'amber', en: 'Adjust', zh: '调整' },
  FREEZE: { tone: 'primary', en: 'Freeze', zh: '冻结' },
  UNFREEZE: { tone: 'neutral', en: 'Unfreeze', zh: '解冻' },
  TRANSFER: { tone: 'chart2', en: 'Transfer', zh: '移库' },
  PUTAWAY: { tone: 'green', en: 'Putaway', zh: '上架' },
  COUNT: { tone: 'chart2', en: 'Count', zh: '盘点' },
};

interface ReconcileDriftRow {
  warehouseId: string;
  warehouseCode: string;
  productId: string;
  sku: string;
  locationId: string;
  locationCode: string;
  onHandTotalQty: number;
  ledgerNetQty: number;
  driftQty: number;
  txCount: number;
}

interface ReconcileSummary {
  checkedInventoryRows: number;
  conservationViolationCount: number;
  ledgerDriftCount: number;
  ledgerDrifts: ReconcileDriftRow[];
  readyToValidateConstraint: boolean;
}

const InventoryFlow: React.FC = () => {
  const { tr, locale } = useI18n();
  const canReconcile = useCan('inventory.adjust');
  const [activeTab, setActiveTab] = useState<'ledger' | 'reconcile'>('ledger');
  const [reconcileData, setReconcileData] = useState<ReconcileSummary | null>(null);
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [warehouses, setWarehouses] = useState<WarehouseOpt[]>([]);
  const [warehouseId, setWarehouseId] = useState<string>('');
  const [productId, setProductId] = useState<string | undefined>();
  const [productOpts, setProductOpts] = useState<SelectOpt[]>([]);
  const [searching, setSearching] = useState(false);

  const [rows, setRows] = useState<InventoryTx[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    request
      .get('/warehouses')
      .then((res: any) => setWarehouses(res?.data ?? []))
      .catch(() => {});
  }, []);

  const searchProducts = async (kw: string) => {
    if (!kw) {
      setProductOpts([]);
      return;
    }
    setSearching(true);
    try {
      const res: any = await request.get('/products', {
        params: { keyword: kw, pageSize: 20 },
      });
      const list = res?.data ?? [];
      setProductOpts(
        list.map((p: any) => ({
          value: p.id,
          label: `${p.sku}${p.name ? ` · ${p.name}` : ''}`,
        }))
      );
    } catch {
      setProductOpts([]);
    } finally {
      setSearching(false);
    }
  };

  const loadList = useCallback(
    async (
      targetWarehouseId = warehouseId,
      targetProductId = productId,
      targetPage = page,
      targetPageSize = pageSize
    ) => {
      if (!targetWarehouseId || !targetProductId) {
        setRows([]);
        setTotal(0);
        return;
      }
      setLoading(true);
      try {
        const res: any = await request.get('/audit/inventory-transactions', {
          params: {
            warehouseId: targetWarehouseId,
            productId: targetProductId,
            page: targetPage,
            pageSize: targetPageSize,
          },
        });
        const list: InventoryTx[] = res?.data ?? [];
        setRows(list);
        setTotal(res?.pagination?.total ?? list.length);
      } catch {
        setRows([]);
        setTotal(0);
      } finally {
        setLoading(false);
      }
    },
    [warehouseId, productId, page, pageSize]
  );

  useEffect(() => {
    loadList(warehouseId, productId, page, pageSize);
  }, [loadList, warehouseId, productId, page, pageSize]);

  const loadReconcile = useCallback(
    async (targetWh = warehouseId) => {
      if (!canReconcile) return;
      setReconcileLoading(true);
      try {
        const res: any = await request.get('/inventory/reconcile', {
          params: targetWh ? { warehouseId: targetWh } : undefined,
        });
        setReconcileData(res?.data ?? null);
      } catch {
        setReconcileData(null);
      } finally {
        setReconcileLoading(false);
      }
    },
    [canReconcile, warehouseId],
  );

  useEffect(() => {
    if (activeTab === 'reconcile') {
      loadReconcile(warehouseId);
    }
  }, [activeTab, warehouseId, loadReconcile]);

  const handleReset = () => {
    setWarehouseId('');
    setProductId(undefined);
    setProductOpts([]);
    setPage(1);
    setRows([]);
    setTotal(0);
  };

  const formatDateTime = (iso: string) =>
    new Date(iso).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', {
      hour12: false,
    });

  const columns: V4Column<InventoryTx>[] = [
    {
      key: 'createdAt',
      title: tr('Timestamp', '时间'),
      dataIndex: 'createdAt',
      sortable: true,
      width: 170,
      render: (r) => (
        <span className="v4-mono text-[12px] text-v4-muted">
          {formatDateTime(r.createdAt)}
        </span>
      ),
    },
    {
      key: 'type',
      title: tr('Type', '类型'),
      dataIndex: 'type',
      width: 115,
      render: (r) => {
        const meta = TX_TYPE_META[r.type] ?? {
          tone: 'neutral' as V4Tone,
          en: r.type,
          zh: r.type,
        };
        return <V4StatusPill tone={meta.tone} label={tr(meta.en, meta.zh)} />;
      },
    },
    {
      key: 'qtyBefore',
      title: tr('Before', '变更前'),
      dataIndex: 'qtyBefore',
      align: 'right',
      mono: true,
      width: 95,
    },
    {
      key: 'qtyChange',
      title: tr('Delta', '变更量'),
      dataIndex: 'qtyChange',
      align: 'right',
      width: 100,
      render: (r) => (
        <span
          className="v4-mono font-bold"
          style={{
            color: r.qtyChange >= 0 ? 'var(--status-green)' : 'var(--status-red)',
          }}
        >
          {r.qtyChange >= 0 ? `+${r.qtyChange}` : r.qtyChange}
        </span>
      ),
    },
    {
      key: 'qtyAfter',
      title: tr('After', '变更后'),
      dataIndex: 'qtyAfter',
      align: 'right',
      mono: true,
      width: 95,
    },
    {
      key: 'batchNo',
      title: tr('Batch No', '批次'),
      dataIndex: 'batchNo',
      mono: true,
      width: 145,
      render: (r) => (
        <span className="v4-mono text-[12px] text-v4-muted">{r.batchNo || '—'}</span>
      ),
    },
    {
      key: 'refNo',
      title: tr('Reference Doc', '来源单据'),
      width: 175,
      render: (r) => (
        <span className="v4-mono text-[12.5px] text-v4-heading">
          {r.refNo || r.refType || '—'}
        </span>
      ),
    },
    {
      key: 'reason',
      title: tr('Reason', '原因'),
      render: (r) => (
        <div className="max-w-[240px] truncate text-v4-ink" title={r.reason || undefined}>
          {r.reason || '—'}
        </div>
      ),
    },
    {
      key: 'operatorName',
      title: tr('Operator', '操作人'),
      width: 115,
      render: (r) => (
        <span className="text-v4-muted">
          {r.operatorName || tr('System', '系统')}
        </span>
      ),
    },
  ];

  const driftColumns: V4Column<ReconcileDriftRow>[] = [
    { key: 'warehouseCode', title: tr('Warehouse', '仓库'), dataIndex: 'warehouseCode', mono: true, width: 120 },
    { key: 'sku', title: 'SKU', dataIndex: 'sku', mono: true, width: 160 },
    { key: 'locationCode', title: tr('Bin', '库位'), dataIndex: 'locationCode', mono: true, width: 110 },
    { key: 'onHandTotalQty', title: tr('On-Hand Total', '账面总库存'), dataIndex: 'onHandTotalQty', align: 'right', mono: true, width: 120 },
    { key: 'ledgerNetQty', title: tr('Ledger Net', '流水净变动'), dataIndex: 'ledgerNetQty', align: 'right', mono: true, width: 120 },
    {
      key: 'driftQty',
      title: tr('Drift', '差异'),
      align: 'right',
      width: 100,
      render: (r) => (
        <span className="v4-mono font-bold" style={{ color: 'var(--status-red)' }}>
          {r.driftQty > 0 ? `+${r.driftQty}` : r.driftQty}
        </span>
      ),
    },
    { key: 'txCount', title: tr('Tx Count', '流水笔数'), dataIndex: 'txCount', align: 'right', mono: true, width: 100 },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Stock Ledger', '库存变动流水')}
        subtitle={tr(
          'Trace transaction-by-transaction stock movements (inbound, outbound, freeze, adjust, transfer) by warehouse & product',
          '按仓库 + 商品查询库存事务（冻结 / 出库 / 调整等）的逐笔流水'
        )}
        extra={
          <div className="flex items-center gap-2">
            {canReconcile && (
              <V4Segmented
                value={activeTab}
                onChange={(v) => setActiveTab(v as 'ledger' | 'reconcile')}
                options={[
                  { value: 'ledger', label: tr('Ledger', '流水台账') },
                  { value: 'reconcile', label: tr('Reconciliation', '账实核对') },
                ]}
              />
            )}
            <V4ExportButton
              entityType="INVENTORY_FLOW"
              filters={{
                warehouseId: warehouseId || undefined,
                productId: productId || undefined,
              }}
              label={tr('Export Ledger', '导出库存流水')}
            />
          </div>
        }
      />

      {activeTab === 'reconcile' && canReconcile ? (
        <V4Card
          title={tr('Inventory Conservation & Ledger Reconciliation', '库存守恒与流水账实核对')}
          subtitle={tr(
            'Checks non-negative conservation (totalQty = availableQty + frozenQty) and compares on-hand totals against immutable ledger sums',
            '核验每行库存守恒关系（totalQty = availableQty + frozenQty）及账面库存与不可变流水净值差异',
          )}
          extra={
            <Button onClick={() => loadReconcile(warehouseId)} loading={reconcileLoading}>
              {tr('Re-run Audit', '重新核对')}
            </Button>
          }
        >
          {reconcileData && (
            <Alert
              className="mb-4"
              type={
                reconcileData.conservationViolationCount === 0 && reconcileData.ledgerDriftCount === 0
                  ? 'success'
                  : 'warning'
              }
              showIcon
              message={tr(
                `Checked ${reconcileData.checkedInventoryRows} inventory row(s) · Conservation violations: ${reconcileData.conservationViolationCount} · Ledger drifts: ${reconcileData.ledgerDriftCount}`,
                `已核对 ${reconcileData.checkedInventoryRows} 条库存行 · 守恒违规：${reconcileData.conservationViolationCount} · 流水差异：${reconcileData.ledgerDriftCount}`,
              )}
              description={
                reconcileData.readyToValidateConstraint
                  ? tr(
                      'All rows satisfy availableQty >= 0, frozenQty >= 0, and totalQty = availableQty + frozenQty (ready for VALIDATE CONSTRAINT).',
                      '全部库存行满足非负与守恒约束，可执行数据库 VALIDATE CONSTRAINT。',
                    )
                  : tr(
                      'Conservation violations detected — resolve before running VALIDATE CONSTRAINT.',
                      '检测到库存守恒违规行，请先排查修复后再执行 VALIDATE CONSTRAINT。',
                    )
              }
            />
          )}
          <V4DataTable<ReconcileDriftRow>
            columns={driftColumns}
            dataSource={reconcileData?.ledgerDrifts ?? []}
            rowKey={(r) => `${r.warehouseId}-${r.productId}-${r.locationId}`}
            loading={reconcileLoading}
            emptyText={tr('Zero ledger drift detected', '账实完全一致，无流水差异')}
            pagination={false}
          />
        </V4Card>
      ) : (
      <V4Card
        title={tr('Transaction History', '逐笔库存台账')}
        subtitle={tr(
          'Select both a warehouse and a product SKU to query its immutable ledger',
          '请选择仓库与商品 SKU 查询对应库存变动记录'
        )}
      >
        <V4FilterBar
          className="mb-4"
          filters={
            <>
              <select
                aria-label={tr('Select Warehouse', '选择仓库')}
                value={warehouseId}
                onChange={(e) => {
                  setWarehouseId(e.target.value);
                  setPage(1);
                }}
                className="v4-select min-w-[220px]"
              >
                <option value="">{tr('Select Warehouse...', '选择仓库…')}</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code}
                    {w.name ? ` · ${w.name}` : ''}
                  </option>
                ))}
              </select>

              <Select
                showSearch
                allowClear
                placeholder={tr('Search product (SKU / name)', '搜索商品（SKU / 名称）')}
                style={{ width: 300 }}
                value={productId}
                filterOption={false}
                loading={searching}
                onSearch={searchProducts}
                onChange={(val) => {
                  setProductId(val);
                  setPage(1);
                }}
                options={productOpts}
                notFoundContent={
                  searching ? tr('Searching...', '搜索中…') : null
                }
              />
            </>
          }
          onReset={handleReset}
          onRefresh={() => loadList(warehouseId, productId, page, pageSize)}
          loading={loading}
        />

        <V4DataTable<InventoryTx>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          emptyText={
            !warehouseId || !productId
              ? tr(
                  'Select both a warehouse and a product to view transactions',
                  '请先选择仓库和商品'
                )
              : tr('No inventory transactions found', '暂无流水')
          }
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
      )}
    </div>
  );
};

export default InventoryFlow;
