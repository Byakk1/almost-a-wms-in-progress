import React, { useCallback, useEffect, useState } from 'react';
import { Descriptions, Drawer } from 'antd';
import request from '../../../utils/request';
import { useI18n } from '../../../i18n';
import {
  V4Card,
  V4DataTable,
  V4FilterBar,
  V4PageHeader,
  V4StatusPill,
  type V4Column,
} from '../../../components/v4';

interface OperationLog {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  beforeData?: unknown;
  afterData?: unknown;
  description?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
  createdAt: string;
}

const ENTITY_TYPES: Array<{ value: string; en: string; zh: string }> = [
  { value: 'RECEIVING_ORDER', en: 'Receiving Order (RECEIVING_ORDER)', zh: '入库单 (RECEIVING_ORDER)' },
  { value: 'PUTAWAY_TASK', en: 'Putaway Task (PUTAWAY_TASK)', zh: '上架任务 (PUTAWAY_TASK)' },
  { value: 'OUTBOUND_ORDER', en: 'Outbound Order (OUTBOUND_ORDER)', zh: '出库单 (OUTBOUND_ORDER)' },
  { value: 'WAVE', en: 'Wave (WAVE)', zh: '波次 (WAVE)' },
  { value: 'TRANSIT_ORDER', en: 'Transit Order (TRANSIT_ORDER)', zh: '中转单 (TRANSIT_ORDER)' },
  { value: 'BOX', en: 'Box (BOX)', zh: '箱子 (BOX)' },
  { value: 'INVENTORY', en: 'Inventory (INVENTORY)', zh: '库存 (INVENTORY)' },
  { value: 'CUSTOMER', en: 'Customer (CUSTOMER)', zh: '客户 (CUSTOMER)' },
  { value: 'PRODUCT', en: 'Product (PRODUCT)', zh: '商品 (PRODUCT)' },
  { value: 'LOCATION', en: 'Location (LOCATION)', zh: '库位 (LOCATION)' },
  { value: 'DICTIONARY', en: 'Dictionary (DICTIONARY)', zh: '数据字典 (DICTIONARY)' },
  { value: 'CustomerBill', en: 'Monthly Bill (CustomerBill)', zh: '月度账单 (CustomerBill)' },
  { value: 'RateCard', en: 'Rate Card (RateCard)', zh: '价卡 (RateCard)' },
  { value: 'TaxRate', en: 'Tax Rate (TaxRate)', zh: '税率 (TaxRate)' },
  { value: 'Surcharge', en: 'Surcharge (Surcharge)', zh: '附加费 (Surcharge)' },
  { value: 'STORAGE_SNAPSHOT', en: 'Storage Snapshot (STORAGE_SNAPSHOT)', zh: '仓储日快照 (STORAGE_SNAPSHOT)' },
  { value: 'EXCEPTION_CASE', en: 'Exception Case (EXCEPTION_CASE)', zh: '异常工单 (EXCEPTION_CASE)' },
  { value: 'USER', en: 'User & Auth (USER)', zh: '用户与认证 (USER)' },
];

const fmtDateTime = (v?: string | null) =>
  v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';

const AuditLog: React.FC = () => {
  const { tr } = useI18n();
  const [rows, setRows] = useState<OperationLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);

  const [keyword, setKeyword] = useState('');
  const [entityType, setEntityType] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [selected, setSelected] = useState<OperationLog | null>(null);

  const fetchList = useCallback(
    async (p = page, ps = pageSize, kw = keyword, et = entityType, act = actionFilter) => {
      setLoading(true);
      try {
        const query: Record<string, any> = { page: p, pageSize: ps };
        if (et.trim()) query.entityType = et.trim();
        if (act.trim()) query.action = act.trim();
        if (kw.trim()) query.keyword = kw.trim();

        const res: any = await request.get('/audit/operations', { params: query });
        const data: OperationLog[] = res?.data ?? [];
        setRows(data);
        setTotal(res?.pagination?.total ?? data.length);
      } catch {
        setRows([]);
      } finally {
        setLoading(false);
      }
    },
    [page, pageSize, keyword, entityType, actionFilter],
  );

  useEffect(() => {
    void fetchList(page, pageSize, keyword, entityType, actionFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, entityType]);

  const handleSearch = () => {
    setPage(1);
    void fetchList(1, pageSize, keyword, entityType, actionFilter);
  };

  const handleReset = () => {
    setKeyword('');
    setEntityType('');
    setActionFilter('');
    setPage(1);
    void fetchList(1, pageSize, '', '', '');
  };

  const entityLabel = (et: string) => {
    const found = ENTITY_TYPES.find((e) => e.value === et);
    return found ? tr(found.en, found.zh) : et;
  };

  const columns: V4Column<OperationLog>[] = [
    {
      key: 'createdAt',
      title: tr('Timestamp', '时间'),
      width: 170,
      mono: true,
      render: (r) => fmtDateTime(r.createdAt),
    },
    {
      key: 'entityType',
      title: tr('Entity Type', '实体类型'),
      width: 210,
      render: (r) => <span className="text-[12.5px] font-medium text-v4-heading">{entityLabel(r.entityType)}</span>,
    },
    {
      key: 'entityId',
      title: tr('Entity ID', '实体 ID'),
      width: 165,
      mono: true,
      render: (r) => (
        <span className="v4-mono text-[12px] text-v4-ink truncate block max-w-[155px]" title={r.entityId}>
          {r.entityId}
        </span>
      ),
    },
    {
      key: 'action',
      title: tr('Action', '动作'),
      width: 145,
      render: (r) => <V4StatusPill label={<span className="v4-mono">{r.action}</span>} tone="primary" showDot={false} />,
    },
    {
      key: 'description',
      title: tr('Description', '描述'),
      render: (r) => (
        <span className="text-[12.5px] text-v4-ink line-clamp-2">{r.description || '—'}</span>
      ),
    },
    {
      key: 'operator',
      title: tr('Operator', '操作人'),
      width: 165,
      render: (r) => r.operatorName || r.operatorId || tr('System', '系统'),
    },
  ];

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Audit Logs', '操作日志')}
        subtitle={tr(
          'Global operation audit timeline (newest first); click a row to inspect before/after snapshots',
          '全局操作审计时间线（按时间倒序）；点击行查看变更前后快照',
        )}
      />

      <V4Card title={tr('Operation Records', '操作记录')}>
        <V4FilterBar
          className="mb-4"
          searchValue={keyword}
          onSearchChange={setKeyword}
          onSearchSubmit={handleSearch}
          searchPlaceholder={tr('Description / operator email / entity ID', '描述 / 操作人邮箱 / 实体ID')}
          onReset={handleReset}
          onRefresh={() => void fetchList()}
          loading={loading}
          filters={
            <>
              <select
                aria-label={tr('Entity type', '实体类型')}
                value={entityType}
                onChange={(e) => {
                  setEntityType(e.target.value);
                  setPage(1);
                }}
                className="v4-select max-w-[230px]"
              >
                <option value="">{tr('All Entity Types', '全部实体类型')}</option>
                {ENTITY_TYPES.map((e) => (
                  <option key={e.value} value={e.value}>
                    {tr(e.en, e.zh)}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSearch();
                }}
                placeholder={tr('Action (e.g. CREATE / LOGIN)', '动作（如 CREATE / LOGIN / ADJUST）')}
                className="v4-input w-[210px]"
              />
            </>
          }
        />

        <V4DataTable<OperationLog>
          columns={columns}
          dataSource={rows}
          rowKey="id"
          loading={loading}
          selectedRowKey={selected?.id ?? null}
          onRowClick={(r) => setSelected(r)}
          rowActions={(r) => [
            {
              key: 'snapshot',
              label: tr('View Snapshot', '查看快照'),
              onClick: () => setSelected(r),
            },
          ]}
          pagination={{
            current: page,
            pageSize,
            total,
            onChange: (p, ps) => {
              setPage(p);
              setPageSize(ps);
            },
          }}
        />
      </V4Card>

      <Drawer
        open={!!selected}
        onClose={() => setSelected(null)}
        width={680}
        destroyOnHidden
        title={
          selected ? (
            <div className="flex flex-wrap items-center gap-2">
              <span>{tr('Audit Snapshot', '审计变更快照')}</span>
              <V4StatusPill label={<span className="v4-mono">{selected.action}</span>} tone="primary" showDot={false} />
            </div>
          ) : (
            tr('Audit Snapshot', '审计变更快照')
          )
        }
      >
        {selected && (
          <div className="space-y-4">
            <Descriptions size="small" bordered column={2}>
              <Descriptions.Item label={tr('Timestamp', '时间')}>
                <span className="v4-mono">{fmtDateTime(selected.createdAt)}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Operator', '操作人')}>
                {selected.operatorName || selected.operatorId || tr('System', '系统')}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Entity Type', '实体类型')}>
                {entityLabel(selected.entityType)}
              </Descriptions.Item>
              <Descriptions.Item label={tr('Entity ID', '实体 ID')}>
                <span className="v4-mono">{selected.entityId}</span>
              </Descriptions.Item>
              <Descriptions.Item label={tr('Description', '描述')} span={2}>
                {selected.description || '—'}
              </Descriptions.Item>
            </Descriptions>

            <div>
              <div className="mb-1.5 text-[12px] font-semibold text-v4-muted">
                {tr('Before Snapshot', '变更前')}
              </div>
              <pre className="v4-mono m-0 max-h-64 overflow-auto rounded-[12px] border border-v4-border bg-v4-elevated p-3 text-[12px] text-v4-ink">
                {selected.beforeData ? JSON.stringify(selected.beforeData, null, 2) : '—'}
              </pre>
            </div>

            <div>
              <div className="mb-1.5 text-[12px] font-semibold text-v4-muted">
                {tr('After Snapshot', '变更后')}
              </div>
              <pre className="v4-mono m-0 max-h-64 overflow-auto rounded-[12px] border border-v4-border bg-v4-elevated p-3 text-[12px] text-v4-ink">
                {selected.afterData ? JSON.stringify(selected.afterData, null, 2) : '—'}
              </pre>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default AuditLog;
